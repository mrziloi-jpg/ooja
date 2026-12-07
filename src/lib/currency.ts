// Multi-currency pricing. Toman products are priced directly. Imported products are priced in their currency (dollar,
// dirham, ...): each size keeps a base price and its toman price = base × rate, rounded UP to the next 10,000 toman.
// The toman price is stored on the variant, so cart, checkout, feeds and orders keep working in toman only.
// Rates come from Navasan twice a day (09:00 and 21:00 Tehran) or are typed in Admin › Currencies.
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

/** Sets a currency's rate (manual or fetched), records it in the history and reprices its products. */
export async function setRate(code: string, rate: number, source: 'manual' | 'navasan') {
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

// ---- Navasan (https://www.navasan.tech/webserviceguide/): one request returns every item as
// { "<symbol>": { "value": "186500", "change": -250, "timestamp": 1765000000, "date": "1405-09-16 21:00:00" }, ... }

export type FetchResult = { ok: boolean; message: string; updated: { code: string; rate: number; repriced: number }[]; held: { code: string; rate: number }[] };

export async function fetchRates(): Promise<FetchResult> {
  const result: FetchResult = { ok: false, message: '', updated: [], held: [] };
  if (!config.navasanKey) { result.message = 'کلید API نوسان (NAVASAN_API_KEY) روی سرور تنظیم نشده است.'; return result; }
  const targets = (await listCurrencies()).filter((c) => c.code !== TOMAN && c.auto && c.source);
  if (!targets.length) { result.message = 'هیچ ارزی برای به‌روزرسانی خودکار تنظیم نشده است.'; return result; }

  let data: Record<string, { value?: string | number } | undefined>;
  try {
    const res = await fetch(`https://api.navasan.tech/latest/?api_key=${encodeURIComponent(config.navasanKey)}`, { signal: AbortSignal.timeout(20_000) });
    if (!res.ok) {
      const why = res.status === 401 ? 'کلید API نامعتبر است' : res.status === 429 || res.status === 503 ? 'سقف درخواست‌های نوسان پر شده است' : `خطای ${res.status}`;
      result.message = `دریافت نرخ از نوسان انجام نشد: ${why}.`;
      return result;
    }
    data = await res.json();
  } catch (e) {
    result.message = 'ارتباط با نوسان برقرار نشد.';
    console.error('[rates] navasan fetch failed', e);
    return result;
  }

  for (const c of targets) {
    const raw = data?.[c.source!]?.value;
    const rate = Number(String(raw ?? '').replace(/[,٬\s]/g, ''));
    if (!(rate > 0)) {
      await db.update(s.currencies).set({ note: `نماد «${c.source}» در پاسخ نوسان پیدا نشد.` }).where(eq(s.currencies.code, c.code));
      continue;
    }
    // Safety check: a big jump is more likely a bad value than a real move; keep the current rate and let the admin decide.
    if (c.rate && Math.abs(rate / c.rate - 1) > MAX_JUMP) {
      await db.insert(s.currencyRates).values({ code: c.code, rate, source: 'held' });
      await db.update(s.currencies).set({ note: `نرخ جدید ${rate.toLocaleString('fa-IR')} تومان بیش از ${(MAX_JUMP * 100).toLocaleString('fa-IR')}٪ با نرخ فعلی فاصله داشت و اعمال نشد. در صورت درستی، آن را دستی ثبت کنید.` }).where(eq(s.currencies.code, c.code));
      result.held.push({ code: c.code, rate });
      continue;
    }
    if (rate === c.rate) { await db.update(s.currencies).set({ rateAt: new Date(), note: null }).where(eq(s.currencies.code, c.code)); continue; }
    result.updated.push({ code: c.code, rate, repriced: await setRate(c.code, rate, 'navasan') });
  }
  result.ok = true;
  result.message = 'نرخ‌ها از نوسان دریافت شد.';
  return result;
}

// ---- Schedule: two slots a day, 09:00 and 21:00 Tehran. The last handled slot is kept in the database so restarts
// don't fetch again, and each slot gets at most 3 attempts (20 minutes apart) so an outage can't burn the monthly quota.

const MAX_ATTEMPTS = 3;

/** The 12-hour slot "now" falls in: from 09:00 to 21:00 Tehran ("am") or from 21:00 to 09:00 the next day ("pm"). */
export function currentSlot(now = new Date()) {
  const shifted = new Date(now.getTime() - 9 * 3600_000); // slots start at 09:00, so shift them to start at midnight
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tehran', year: 'numeric', month: '2-digit', day: '2-digit', hour: 'numeric', hourCycle: 'h23' })
    .formatToParts(shifted).map((x) => [x.type, x.value]));
  return `${parts.year}-${parts.month}-${parts.day} ${Number(parts.hour) < 12 ? '09:00' : '21:00'}`;
}

export async function scheduledRateFetch() {
  if (!config.navasanKey) return;
  const slot = currentSlot();
  const [row] = await sql<{ value: { slot: string; attempts: number; done: boolean } }[]>`SELECT value FROM settings WHERE key = 'rates.fetch'`;
  const st = row?.value?.slot === slot ? row.value : { slot, attempts: 0, done: false };
  if (st.done || st.attempts >= MAX_ATTEMPTS) return;
  const r = await fetchRates();
  const next = { slot, attempts: st.attempts + 1, done: r.ok };
  await sql`INSERT INTO settings (key, value, updated_at) VALUES ('rates.fetch', ${JSON.stringify(next)}::jsonb, now())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`;
  if (!r.ok) console.error('[rates]', r.message);
  else console.log(`[rates] ${r.updated.map((u) => `${u.code}=${u.rate} (${u.repriced} sizes)`).join(', ') || 'no change'}${r.held.length ? `; held: ${r.held.map((h) => `${h.code}=${h.rate}`).join(', ')}` : ''}`);
}
