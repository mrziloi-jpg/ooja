// Multi-currency pricing. Toman products are priced directly. Imported products are priced in their currency (dollar,
// dirham, ...): each size keeps a base price and its toman price = base × rate, rounded UP to the next 10,000 toman.
// The toman price is stored on the variant, so cart, checkout, feeds and orders keep working in toman only.
// Rates are fetched twice a day (09:00 and 21:00 Tehran) from free sources (Wallex, priceto.day; Navasan if a key is
// set) or typed in Admin › Currencies.
import { asc, desc, eq } from 'drizzle-orm';
import { db, sql, schema as s } from '~/db';
import { invalidateCatalog } from './catalog';
import { config } from './config';

export const TOMAN = 'IRT';
export const ROUND_TO = 10_000;
/** A fetched rate that moves more than this from the current one is held back for the admin to confirm. */
export const MAX_JUMP = 0.3;

export type Currency = typeof s.currencies.$inferSelect;

/** Toman price of an amount in a foreign currency: rounded up to the next 10,000 (cents first, to avoid float noise). */
export const toToman = (amount: number, rate: number) => Math.ceil(Math.round(amount * rate * 100) / 100 / ROUND_TO) * ROUND_TO;

export const listCurrencies = () => db.select().from(s.currencies).orderBy(asc(s.currencies.sort), asc(s.currencies.code));

export async function getCurrency(code: string) {
  const [c] = await db.select().from(s.currencies).where(eq(s.currencies.code, code)).limit(1);
  return c ?? null;
}

/** Recomputes the toman price (and "price before discount") of every size priced in this currency. Returns sizes changed. */
export async function repriceCurrency(code: string) {
  if (code === TOMAN) return 0;
  const rows = await sql`
    UPDATE variants v SET
      price = CEIL(ROUND(v.base_price * c.rate, 2) / ${ROUND_TO}) * ${ROUND_TO},
      compare_at = CASE WHEN v.base_compare_at IS NULL THEN NULL ELSE CEIL(ROUND(v.base_compare_at * c.rate, 2) / ${ROUND_TO}) * ${ROUND_TO} END
    FROM products p JOIN currencies c ON c.code = p.currency
    WHERE v.product_id = p.id AND p.currency = ${code} AND c.rate IS NOT NULL AND v.base_price IS NOT NULL
    RETURNING v.id`;
  return rows.length;
}

export type RateSource = 'manual' | 'pricetoday' | 'navasan' | 'wallex';

/** Sets a currency's rate (manual or fetched), records it in the history and reprices its products. */
export async function setRate(code: string, rate: number, source: RateSource) {
  if (code === TOMAN) throw new Error('نرخ تومان ثابت است.');
  if (!(rate > 0)) throw new Error('نرخ باید عددی بزرگ‌تر از صفر باشد.');
  await db.update(s.currencies).set({ rate, rateAt: new Date(), note: null }).where(eq(s.currencies.code, code));
  await db.insert(s.currencyRates).values({ code, rate, source });
  const n = await repriceCurrency(code);
  invalidateCatalog();
  return n;
}

export const rateHistory = (code: string, limit = 10) =>
  db.select().from(s.currencyRates).where(eq(s.currencyRates.code, code)).orderBy(desc(s.currencyRates.createdAt)).limit(limit);

// ---- Rate sources:
// 1. Wallex exchange (free, no key), the main source for dollar and dirham: the USDT/toman market.
//    Dollar ≈ USDT; dirham = dollar ÷ 3.6725 (fixed peg).
//    GET https://api.wallex.ir/v1/markets → result.symbols.USDTTMN.stats.{bidPrice,askPrice}
// 2. priceto.day (free, no key; free-market cash rates from tgju.org; values in rial). May refuse server requests.
//    https://github.com/margani/pricedb  —  GET https://api.priceto.day/v1/latest/irr/usd → { success, price, time }
// 3. Navasan, only if NAVASAN_API_KEY is set (paid after the free 3 months; `source` = its symbol, e.g. usd_sell).
//    https://www.navasan.tech/webserviceguide/  —  { "<symbol>": { "value": "186500", ... }, ... }
// Sources 2-3 price the currencies Wallex doesn't cover, stand in when Wallex is down, and otherwise cross-check it:
// if the two differ by more than MAX_SPREAD, the rate is held back.

export const MAX_SPREAD = 0.1;
const AED_PER_USD = 3.6725;
export const SOURCE_LABELS: Record<string, string> = { pricetoday: 'priceto.day', navasan: 'نوسان', wallex: 'والکس (تتر)', manual: 'دستی', held: 'نگه داشته شد' };

async function getJson(url: string): Promise<any> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(20_000), headers: { accept: 'application/json' } });
    if (!res.ok) { console.error(`[rates] ${new URL(url).host} answered ${res.status}`); return null; }
    return await res.json();
  } catch (e) {
    console.error(`[rates] ${new URL(url).host} unreachable`, (e as Error).message);
    return null;
  }
}
const positive = (v: unknown) => { const n = Number(String(v ?? '').replace(/[,٬\s]/g, '')); return n > 0 ? n : null; };

async function fromPriceToDay(code: string) {
  const j = await getJson(`https://api.priceto.day/v1/latest/irr/${code.toLowerCase()}`);
  const rial = j?.success ? positive(j.price) : null;
  return rial ? rial / 10 : null;
}

async function wallexUsd() {
  const st = (await getJson('https://api.wallex.ir/v1/markets'))?.result?.symbols?.USDTTMN?.stats;
  const bid = positive(st?.bidPrice), ask = positive(st?.askPrice);
  return bid && ask ? (bid + ask) / 2 : bid ?? ask ?? positive(st?.lastPrice);
}

export type FetchResult = {
  ok: boolean; message: string;
  updated: { code: string; rate: number; via: string; repriced: number }[];
  held: { code: string; rate: number }[];
  failed: string[];
};

export async function fetchRates(): Promise<FetchResult> {
  const result: FetchResult = { ok: false, message: '', updated: [], held: [], failed: [] };
  const targets = (await listCurrencies()).filter((c) => c.code !== TOMAN && c.auto);
  if (!targets.length) { result.message = 'هیچ ارزی برای به‌روزرسانی خودکار تنظیم نشده است.'; return result; }

  // Fetched once per run and shared by all currencies.
  const usdt = await wallexUsd();
  let navasan: Record<string, { value?: unknown } | undefined> | null | undefined;
  const navasanRate = async (symbol: string | null) => {
    if (!config.navasanKey || !symbol) return null;
    if (navasan === undefined) navasan = await getJson(`https://api.navasan.tech/latest/?api_key=${encodeURIComponent(config.navasanKey)}`);
    return positive(navasan?.[symbol]?.value);
  };

  for (const c of targets) {
    const wallex = c.code === 'USD' ? usdt : c.code === 'AED' && usdt ? usdt / AED_PER_USD : null;
    let alt: { rate: number; via: RateSource } | null = null;
    let n: number | null;
    if ((n = await fromPriceToDay(c.code))) alt = { rate: n, via: 'pricetoday' };
    else if ((n = await navasanRate(c.source))) alt = { rate: n, via: 'navasan' };
    const rate = wallex ?? alt?.rate ?? null;
    const via: RateSource = wallex ? 'wallex' : alt?.via ?? 'pricetoday';
    if (!rate) {
      result.failed.push(c.code);
      await db.update(s.currencies).set({ note: 'هیچ منبعی نرخ این ارز را برنگرداند؛ نرخ فعلی حفظ شد. در صورت نیاز آن را دستی وارد کنید.' }).where(eq(s.currencies.code, c.code));
      continue;
    }
    const r = Math.round(rate);
    const fmt = (n: number) => Math.round(n).toLocaleString('fa-IR');
    const hold = async (note: string) => {
      await db.insert(s.currencyRates).values({ code: c.code, rate: r, source: 'held' });
      await db.update(s.currencies).set({ note }).where(eq(s.currencies.code, c.code));
      result.held.push({ code: c.code, rate: r });
    };
    // Two independent sources should roughly agree; if not, one of them is probably wrong.
    if (wallex && alt && Math.abs(r / alt.rate - 1) > MAX_SPREAD) {
      await hold(`نرخ والکس (${fmt(r)} تومان) با نرخ ${SOURCE_LABELS[alt.via]} (${fmt(alt.rate)} تومان) بیش از ${(MAX_SPREAD * 100).toLocaleString('fa-IR')}٪ اختلاف داشت و اعمال نشد. نرخ درست را دستی وارد کنید.`);
      continue;
    }
    // A big jump from the current rate is more likely a bad value than a real move.
    if (c.rate && Math.abs(r / c.rate - 1) > MAX_JUMP) {
      await hold(`نرخ جدید ${fmt(r)} تومان (${SOURCE_LABELS[via]}) بیش از ${(MAX_JUMP * 100).toLocaleString('fa-IR')}٪ با نرخ فعلی فاصله داشت و اعمال نشد. در صورت درستی، آن را دستی ثبت کنید.`);
      continue;
    }
    if (r === c.rate) { await db.update(s.currencies).set({ rateAt: new Date(), note: null }).where(eq(s.currencies.code, c.code)); continue; }
    result.updated.push({ code: c.code, rate: r, via, repriced: await setRate(c.code, r, via) });
  }
  result.ok = result.failed.length < targets.length;
  result.message = result.ok ? 'نرخ‌ها دریافت شد.' : 'هیچ منبعی در دسترس نبود؛ نرخ‌ها تغییری نکردند.';
  return result;
}

// ---- Schedule: two slots a day, 09:00 and 21:00 Tehran. The last handled slot is kept in the database so restarts
// don't fetch again, and each slot gets at most 3 attempts (20 minutes apart) if every source is down.

const MAX_ATTEMPTS = 3;

/** The 12-hour slot "now" falls in: from 09:00 to 21:00 Tehran ("am") or from 21:00 to 09:00 the next day ("pm"). */
export function currentSlot(now = new Date()) {
  const shifted = new Date(now.getTime() - 9 * 3600_000); // slots start at 09:00, so shift them to start at midnight
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tehran', year: 'numeric', month: '2-digit', day: '2-digit', hour: 'numeric', hourCycle: 'h23' })
    .formatToParts(shifted).map((x) => [x.type, x.value]));
  return `${parts.year}-${parts.month}-${parts.day} ${Number(parts.hour) < 12 ? '09:00' : '21:00'}`;
}

export async function scheduledRateFetch() {
  const slot = currentSlot();
  const [row] = await sql<{ value: { slot: string; attempts: number; done: boolean } }[]>`SELECT value FROM settings WHERE key = 'rates.fetch'`;
  const st = row?.value?.slot === slot ? row.value : { slot, attempts: 0, done: false };
  if (st.done || st.attempts >= MAX_ATTEMPTS) return;
  const r = await fetchRates();
  const next = { slot, attempts: st.attempts + 1, done: r.ok };
  await sql`INSERT INTO settings (key, value, updated_at) VALUES ('rates.fetch', ${JSON.stringify(next)}::jsonb, now())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`;
  if (!r.ok) console.error('[rates]', r.message);
  else console.log(`[rates] ${r.updated.map((u) => `${u.code}=${u.rate} via ${u.via} (${u.repriced} sizes)`).join(', ') || 'no change'}${r.held.length ? `; held: ${r.held.map((h) => `${h.code}=${h.rate}`).join(', ')}` : ''}${r.failed.length ? `; failed: ${r.failed.join(', ')}` : ''}`);
}
