// Catalog sync (Admin › Imports): the catalog sheet is the source of truth for product data and prices.
// Upload → a batch: each "ready" row is compared with the site and becomes an item (create / update / hide /
// unchanged / skip / error) with its changes, warnings and AI-safety checks. Nothing is live until the admin
// publishes approved items; publishing records what it replaced, so a batch can be undone.
//
// Rules: a blank cell keeps the site's value (so gaps never erase data); "0" in compare_at removes a discount.
// Rows match products by sku; products without one are matched once by their Latin name (slug) and get the sku.
import { and, eq, inArray } from 'drizzle-orm';
import { db, schema as s } from '~/db';
import type { ProductDetails } from '~/db/schema';
import { categoryTree, invalidateCatalog } from './catalog';
import { listCurrencies, TOMAN, toToman } from './currency';
import { BADGES } from './format';
import { COLUMNS, KEYS } from './product-import';

/** A price change bigger than this (either way) needs an explicit OK: it is more likely a typo than a real change. */
export const PRICE_GUARD = 0.3;
/** Words the brand never uses (exaggerated or medical claims); AI text containing them is flagged. */
export const BANNED_WORDS = ['درمان', 'معجزه', 'تضمینی', 'قطعی', '۱۰۰٪', '100%', 'بدون عارضه', 'شفای', 'فوری و دائمی'];

type Variant = { label: string; price: number | null; compareAt: number | null | 'remove'; stock: number | null };
export type ItemData = {
  sku: string; slug: string; nameEn: string; nameFa: string;
  categoryId: number | null; currency: string | null; // null = keep (updates)
  fields: Partial<Record<'tagline' | 'description' | 'inci' | 'ircCode' | 'shape', string>>;
  details: Partial<ProductDetails>;
  skinTypes?: string[]; concernIds?: number[]; ingredientIds?: number[]; badges?: string[];
  variants: Variant[];
};
export type Change = { field: string; label: string; from: string; to: string; pct?: number; fact?: boolean };
type Snapshot = {
  product: typeof s.products.$inferSelect;
  variants: (typeof s.variants.$inferSelect)[];
  concernIds: number[]; ingredientIds: number[];
  addedVariantIds?: number[];
};

const norm = (t: string) => t.normalize('NFC').replace(/ي/g, 'ی').replace(/ك/g, 'ک').replace(/[‌‏‎]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
const toEnDigits = (t: string) => t.replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d))).replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
const number = (t: string) => { const v = toEnDigits(t).replace(/[,٬\s]/g, '').replace('٫', '.'); return v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : NaN; };
const list = (t: string) => t.split(/[,،;؛\n]/).map((x) => x.trim()).filter(Boolean);
const parts = (t: string) => t.split(/\s*\|\s*|\n/).map((x) => x.trim()).filter(Boolean);
export const slugify = (v: string) => v.toLowerCase().replace(/%/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 90);
const SKU = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SHAPES: Record<string, string> = { dropper: 'dropper', tube: 'tube', jar: 'jar', stick: 'stick', 'قطره‌چکان': 'dropper', 'قطره چکان': 'dropper', 'قطرهچکان': 'dropper', 'تیوپ': 'tube', 'ظرف': 'jar', 'کاسه‌ای': 'jar', 'استیک': 'stick' };
const SHAPE_FA: Record<string, string> = { dropper: 'قطره‌چکان', tube: 'تیوپ', jar: 'ظرف', stick: 'استیک' };
const fmt = (n: number | null | undefined) => (n == null ? '—' : n.toLocaleString('fa-IR'));
const joinFa = (xs: string[]) => (xs.length ? xs.join('، ') : '—');

// ---- AI-safety checks on one row's text (warnings, never blocking: a person decides).
function aiChecks(v: (k: string) => string, warn: (m: string) => void) {
  const textCols = ['tagline', 'kicker', 'description', 'what_for', 'how_to_use', 'tips', 'good_with', 'avoid_with', 'faq_1_a', 'faq_2_a', 'faq_3_a'];
  const hits = new Set<string>();
  for (const c of textCols) for (const w of BANNED_WORDS) if (v(c).includes(w)) hits.add(w);
  if (hits.size) warn(`کلمه‌ی ممنوع (ادعای اغراق‌آمیز یا پزشکی): ${[...hits].join('، ')}`);
  const inci = v('inci');
  if (inci) {
    const letters = inci.replace(/[^A-Za-z؀-ۿ]/g, '');
    const latin = letters.replace(/[^A-Za-z]/g, '').length / Math.max(1, letters.length);
    if (latin < 0.9) warn('INCI باید به انگلیسی باشد (همان فهرست روی بسته).');
    else if (inci.split(',').length < 4) warn('INCI خیلی کوتاه است؛ احتمالاً فهرست کامل نیست.');
    else if (!/^\s*(aqua|water|eau)\b/i.test(inci)) warn('INCI معمولاً با Aqua/Water شروع می‌شود؛ با بسته مقایسه کنید.');
  }
  // A percentage in the marketing text that is not in the name or the INCI may be invented.
  const known = toEnDigits(`${v('name_en')} ${v('name_fa')} ${inci}`);
  for (const c of ['tagline', 'kicker', 'description', 'what_for']) {
    for (const m of toEnDigits(v(c)).matchAll(/(\d+(?:[.,]\d+)?)\s*[%٪]/g)) {
      if (!known.includes(m[1])) { warn(`عدد «${m[0]}» در متن هست ولی در نام یا INCI نیست؛ ممکن است ساختگی باشد.`); break; }
    }
  }
}

/** Reads the product as it is now: the "before" for updates and the base of the comparison. */
async function snapshot(productId: number): Promise<Snapshot | null> {
  const [product] = await db.select().from(s.products).where(eq(s.products.id, productId));
  if (!product) return null;
  const [variants, pc, pi] = await Promise.all([
    db.select().from(s.variants).where(eq(s.variants.productId, productId)),
    db.select({ id: s.productConcerns.concernId }).from(s.productConcerns).where(eq(s.productConcerns.productId, productId)),
    db.select({ id: s.productIngredients.ingredientId }).from(s.productIngredients).where(eq(s.productIngredients.productId, productId)),
  ]);
  return { product, variants: variants.sort((a, b) => a.sort - b.sort), concernIds: pc.map((x) => x.id), ingredientIds: pi.map((x) => x.id) };
}

/** Reads a sheet into a new open batch. Returns the batch id, or a message for a file that can't be used at all. */
export async function createBatch(fileName: string, grid: string[][], userId: number | null): Promise<{ batchId?: number; problem?: string }> {
  const [header, ...body] = grid;
  if (!header) return { problem: 'فایل خالی است.' };
  const keys = header.map((h) => {
    const k = norm(h).replace(/\s+/g, '_');
    return KEYS.has(k) ? k : COLUMNS.find((c) => norm(c.label) === norm(h))?.key ?? '';
  });
  if (!keys.includes('sku') && !keys.includes('name_en')) return { problem: 'ردیف اول باید نام ستون‌های قالب باشد (حداقل sku یا name_en).' };
  const hasStatus = keys.includes('status');

  const [cats, currencies, skinTypes, concerns, ingredients, products] = await Promise.all([
    db.select().from(s.categories), listCurrencies(),
    db.select().from(s.skinTypes).where(eq(s.skinTypes.archived, false)),
    db.select().from(s.concerns).where(eq(s.concerns.archived, false)),
    db.select().from(s.ingredients).where(eq(s.ingredients.archived, false)),
    db.select({ id: s.products.id, sku: s.products.sku, slug: s.products.slug }).from(s.products),
  ]);
  const leaves = categoryTree(cats).flatMap(({ main, subs }) => (subs.length ? subs : [main]));
  const catName = new Map(cats.map((c) => [c.id, c.name]));
  const skinName = new Map(skinTypes.map((x) => [x.slug, x.name]));
  const concernName = new Map(concerns.map((x) => [x.id, x.name]));
  const ingredientName = new Map(ingredients.map((x) => [x.id, x.nameFa]));
  const bySku = new Map(products.filter((p) => p.sku).map((p) => [p.sku!, p.id]));
  const bySlug = new Map(products.map((p) => [p.slug, { id: p.id, sku: p.sku }]));
  const find = <T,>(items: T[], name: string, keysOf: (x: T) => string[]) => items.find((x) => keysOf(x).some((k) => norm(k) === norm(name)));
  const ALIASES: Record<string, string> = { 'تومان': TOMAN, toman: TOMAN, irr: TOMAN, 'ریال': TOMAN, 'دلار': 'USD', dollar: 'USD', 'درهم': 'AED', dirham: 'AED' };
  const findCurrency = (t: string) => find(currencies, t, (c) => [c.code, c.name, c.symbol])
    ?? currencies.find((c) => c.code === ALIASES[norm(t)])
    ?? (norm(t).length >= 3 ? currencies.find((c) => norm(c.name).startsWith(norm(t))) : undefined);
  const badgeKey = Object.fromEntries(Object.entries(BADGES).flatMap(([k, [label]]) => [[norm(label), k], [k, k]]));
  const rateOf = Object.fromEntries(currencies.map((c) => [c.code, c.rate]));
  const curName = Object.fromEntries(currencies.map((c) => [c.code, c.name]));

  const [batch] = await db.insert(s.importBatches).values({ fileName: fileName.slice(0, 200), createdBy: userId }).returning({ id: s.importBatches.id });
  const seenSku = new Set<string>();
  const items: (typeof s.importItems.$inferInsert)[] = [];

  for (const [i, cells] of body.entries()) {
    if (!cells.some((c) => c && c.trim())) continue;
    const v = (k: string) => (cells[keys.indexOf(k)] ?? '').trim();
    const errors: string[] = [], warnings: string[] = [];
    const err = (m: string) => errors.push(m), warn = (m: string) => warnings.push(m);
    const nameEn = v('name_en'), nameFa = v('name_fa');
    const status = hasStatus ? norm(v('status')) : 'ready';
    let sku = v('sku').toLowerCase();
    if (!sku && nameEn) { sku = slugify(nameEn); warn(`کد محصول خالی بود؛ «${sku}» ساخته شد. همین را در ستون sku شیت بنویسید.`); }
    const base = { batchId: batch.id, line: i + 2, sku: sku || `(خط ${i + 2})`, nameEn, nameFa, sourceUrl: v('source_url') || null, confidence: v('confidence') || null, aiNotes: v('ai_notes') || null };

    if (!sku) { items.push({ ...base, kind: 'error', errors: ['کد محصول (sku) یا نام لاتین لازم است.'] }); continue; }
    if (!SKU.test(sku)) err('کد محصول فقط حروف کوچک لاتین، عدد و خط تیره (مثلاً ordinary-niacinamide-30ml).');
    if (seenSku.has(sku)) err('این کد محصول در همین فایل تکراری است.');
    seenSku.add(sku);

    // Which product is this? By sku, else once by its Latin name.
    let productId = bySku.get(sku) ?? null;
    let linkSku = false; // matched by name: publishing saves the sku on the product
    if (!productId && nameEn) {
      const hit = bySlug.get(slugify(nameEn));
      if (hit && !hit.sku) { productId = hit.id; linkSku = true; }
      else if (hit && hit.sku !== sku) err(`محصولی با همین نام لاتین با کد دیگری («${hit.sku}») هست.`);
    }

    if (status === 'draft' || status === '' || status === 'پیش‌نویس') { items.push({ ...base, kind: 'skip', productId, warnings: ['وضعیت draft است؛ این بار وارد نمی‌شود.'] }); continue; }
    if (status === 'hidden' || status === 'پنهان') {
      if (!productId) items.push({ ...base, kind: 'skip', warnings: ['وضعیت hidden است ولی این محصول در سایت نیست.'] });
      else {
        const snap = await snapshot(productId);
        items.push(snap?.product.active
          ? { ...base, kind: 'hide', productId, changes: [{ field: 'active', label: 'نمایش در فروشگاه', from: 'روشن', to: 'خاموش' }] }
          : { ...base, kind: 'unchanged', productId, warnings: ['از قبل در سایت پنهان است.'] });
      }
      continue;
    }
    if (status !== 'ready' && status !== 'آماده') { items.push({ ...base, kind: 'error', productId, errors: [`وضعیت «${v('status')}» شناخته نشد (ready، draft یا hidden).`] }); continue; }

    const isNew = !productId;
    if (isNew && (!nameEn || !nameFa)) err('برای محصول جدید، نام لاتین و نام فارسی لازم است.');
    const slug = slugify(nameEn);
    if (isNew && nameEn && !slug) err('نام لاتین باید حروف لاتین داشته باشد.');
    if (isNew && slug && bySlug.has(slug)) err(`محصولی با همین نام لاتین («${slug}») در سایت هست.`);

    // Category and currency: required for new products, blank = keep for updates.
    let categoryId: number | null = null;
    if (v('category')) {
      const cat = find(leaves, v('category'), (c) => [c.name, c.slug]);
      if (!cat) err(`دسته‌ی «${v('category')}» پیدا نشد (باید یک زیردسته باشد).`); else categoryId = cat.id;
    } else if (isNew) err('دسته لازم است.');
    let currency: string | null = null;
    if (v('currency')) {
      const cur = findCurrency(v('currency'));
      if (!cur) err(`ارز «${v('currency')}» پیدا نشد (تومان، دلار یا درهم).`);
      else if (cur.code !== TOMAN && !cur.rate) err(`نرخ ${cur.name} ثبت نشده است.`);
      else currency = cur.code;
    } else if (isNew) err('ارز لازم است.');

    const variants: Variant[] = [];
    for (const n of [1, 2]) {
      const label = v(`size_${n}`), price = number(v(`price_${n}`)), compareRaw = v(`compare_at_${n}`), compareAt = number(compareRaw), stock = number(v(`stock_${n}`));
      if (!label && price === null && stock === null) continue;
      if (!label) { err(`حجم ${n}: عنوان حجم لازم است.`); continue; }
      if (price !== null && (Number.isNaN(price) || price <= 0)) { err(`حجم ${n}: قیمت باید عدد مثبت باشد.`); continue; }
      if (stock !== null && (Number.isNaN(stock) || stock < 0 || !Number.isInteger(stock))) { err(`حجم ${n}: موجودی باید عدد صحیح باشد.`); continue; }
      let cmp: Variant['compareAt'] = null;
      if (compareAt !== null) {
        if (Number.isNaN(compareAt)) { err(`حجم ${n}: قیمت قبل از تخفیف عدد نیست.`); continue; }
        if (compareAt === 0) cmp = 'remove';
        else if (price !== null && compareAt <= price) { err(`حجم ${n}: قیمت قبل از تخفیف باید بیشتر از قیمت باشد.`); continue; }
        else cmp = compareAt;
      }
      variants.push({ label, price, compareAt: cmp, stock });
    }
    if (isNew) {
      if (!variants.some((x) => x.price)) err('برای محصول جدید، حداقل یک حجم با قیمت لازم است.');
      for (const x of variants) if (x.price === null) err(`حجم «${x.label}»: قیمت لازم است.`);
    }

    const pick = <T,>(col: string, items: T[], keysOf: (x: T) => string[], what: string) => {
      if (!v(col)) return undefined; // blank = keep
      return list(v(col)).flatMap((name) => {
        const hit = find(items, name, keysOf);
        if (!hit) warn(`${what} «${name}» در سایت نیست و نادیده گرفته شد (از «+ جدید» در فرم محصول اضافه کنید).`);
        return hit ? [hit] : [];
      });
    };
    const skins = pick('skin_types', skinTypes, (x) => [x.name, x.slug], 'نوع پوست')?.map((x) => x.slug);
    const concernIds = pick('concerns', concerns, (x) => [x.name, x.slug], 'نگرانی')?.map((x) => x.id);
    const ingredientIds = pick('key_ingredients', ingredients, (x) => [x.nameFa, x.nameEn, x.slug], 'ترکیب')?.map((x) => x.id);
    const badges = v('badges') ? list(v('badges')).flatMap((b) => { const k = badgeKey[norm(b)]; if (!k) warn(`نشان «${b}» شناخته نشد.`); return k ? [k] : []; }) : undefined;
    let shape: string | undefined;
    if (v('shape')) { shape = SHAPES[norm(v('shape'))] ?? SHAPES[v('shape')]; if (!shape) warn(`شکل «${v('shape')}» شناخته نشد.`); }

    const fields: ItemData['fields'] = {};
    if (v('tagline')) fields.tagline = v('tagline');
    if (v('description')) fields.description = v('description');
    if (v('inci')) fields.inci = v('inci');
    if (v('irc_code')) fields.ircCode = v('irc_code');
    if (shape) fields.shape = shape;
    const details: Partial<ProductDetails> = {};
    if (v('kicker')) details.kicker = v('kicker');
    if (v('skin_tags')) details.skinTags = list(v('skin_tags'));
    if (v('specs')) details.specs = parts(v('specs')).map((l) => { const [label, ...rest] = l.split(/[:：]/); return { label: label.trim(), value: rest.join(':').trim() }; }).filter((x) => x.label && x.value);
    if (v('what_for')) details.whatFor = parts(v('what_for'));
    if (v('how_to_use')) details.steps = parts(v('how_to_use'));
    if (v('tips')) details.tips = v('tips');
    if (v('good_with')) details.compatGood = v('good_with');
    if (v('avoid_with')) details.compatAvoid = v('avoid_with');
    const faqs = [1, 2, 3].map((n) => ({ q: v(`faq_${n}_q`), a: v(`faq_${n}_a`) })).filter((x) => x.q && x.a);
    if (faqs.length) details.faqs = faqs;

    aiChecks(v, warn);
    const conf = norm(v('confidence'));
    if (conf === 'پایین' || conf === 'low') warn('اطمینان هوش مصنوعی «پایین» است؛ همه‌ی اطلاعات را با بسته یا سایت برند چک کنید.');
    if (!v('source_url') && (fields.inci || details.specs || isNew)) warn('منبع اطلاعات (source_url) خالی است.');
    if (isNew && !fields.inci) warn('فهرست کامل ترکیبات (INCI) خالی است.');

    const data: ItemData = { sku, slug, nameEn, nameFa, categoryId, currency, fields, details, skinTypes: skins, concernIds, ingredientIds, badges, variants };

    // ---- Changes against the site.
    const changes: Change[] = [];
    let needsPriceOk = false;
    if (isNew) {
      changes.push({ field: 'new', label: 'محصول جدید', from: '', to: `${catName.get(categoryId ?? 0) ?? ''} · ${curName[currency ?? ''] ?? ''}` });
      for (const x of variants) changes.push({ field: `size:${x.label}`, label: `حجم ${x.label}`, from: '', to: `${fmt(x.price)}${x.compareAt && x.compareAt !== 'remove' ? ` (قبل از تخفیف ${fmt(x.compareAt)})` : ''} · موجودی ${fmt(x.stock ?? 0)}`, fact: true });
    } else {
      const snap = (await snapshot(productId!))!;
      const p = snap.product, d = (p.details ?? {}) as ProductDetails;
      const add = (field: string, label: string, from: string, to: string, fact = false) => { if (norm(from) !== norm(to)) changes.push({ field, label, from: from || '—', to: to || '—', fact }); };
      if (nameEn && nameEn !== p.nameEn) add('nameEn', 'نام لاتین', p.nameEn, nameEn);
      if (nameFa) add('nameFa', 'نام فارسی', p.nameFa, nameFa);
      if (categoryId) add('category', 'دسته', catName.get(p.categoryId) ?? '', catName.get(categoryId) ?? '');
      const curNow = p.currency, curNext = currency ?? p.currency;
      if (curNext !== curNow) {
        add('currency', 'ارز', curName[curNow] ?? curNow, curName[curNext] ?? curNext);
        needsPriceOk = true;
        const given = new Set(variants.filter((x) => x.price !== null).map((x) => norm(x.label)));
        const missing = snap.variants.filter((x) => !given.has(norm(x.label)));
        if (missing.length) err(`با تغییر ارز، قیمت همه‌ی حجم‌ها لازم است (${missing.map((x) => x.label).join('، ')}).`);
      }
      for (const [k, label, fact] of [['tagline', 'جمله‌ی کوتاه'], ['description', 'توضیح'], ['inci', 'فهرست کامل ترکیبات (INCI)', true], ['ircCode', 'کد IRC']] as const) {
        const next = fields[k as keyof typeof fields];
        if (next !== undefined) add(k, label, String((p as any)[k] ?? ''), next, !!fact);
      }
      if (fields.shape) add('shape', 'شکل بطری', SHAPE_FA[p.shape] ?? p.shape, SHAPE_FA[fields.shape]);
      if (details.kicker) add('kicker', 'بالای عنوان', d.kicker ?? '', details.kicker);
      if (details.skinTags) add('skinTags', 'برچسب‌های پوست', joinFa(d.skinTags ?? []), joinFa(details.skinTags));
      if (details.specs) add('specs', 'مشخصات', (d.specs ?? []).map((x) => `${x.label}: ${x.value}`).join(' | '), details.specs.map((x) => `${x.label}: ${x.value}`).join(' | '), true);
      if (details.whatFor) add('whatFor', 'برای چه کسی', (d.whatFor ?? []).join(' | '), details.whatFor.join(' | '));
      if (details.steps) add('steps', 'روش مصرف', (d.steps ?? []).join(' | '), details.steps.join(' | '));
      if (details.tips) add('tips', 'نکته‌ها', d.tips ?? '', details.tips);
      if (details.compatGood) add('compatGood', 'سازگار با', d.compatGood ?? '', details.compatGood);
      if (details.compatAvoid) add('compatAvoid', 'همراه نکنید با', d.compatAvoid ?? '', details.compatAvoid, true);
      if (details.faqs) add('faqs', 'سؤال‌ها', (d.faqs ?? []).map((x) => x.q).join(' | '), details.faqs.map((x) => x.q).join(' | '), true);
      if (skins) add('skinTypes', 'انواع پوست', joinFa(p.skinTypes.map((x) => skinName.get(x) ?? x)), joinFa(skins.map((x) => skinName.get(x) ?? x)), true);
      if (concernIds) add('concerns', 'نگرانی‌ها', joinFa(snap.concernIds.map((x) => concernName.get(x) ?? '')), joinFa(concernIds.map((x) => concernName.get(x) ?? '')), true);
      if (ingredientIds) add('ingredients', 'ترکیبات کلیدی', joinFa(snap.ingredientIds.map((x) => ingredientName.get(x) ?? '')), joinFa(ingredientIds.map((x) => ingredientName.get(x) ?? '')), true);
      if (badges) add('badges', 'نشان‌ها', joinFa(p.badges.map((b) => BADGES[b]?.[0] ?? b)), joinFa(badges.map((b) => BADGES[b][0])));
      // Sizes: prices compare in the price currency (base price for foreign currencies).
      for (const x of variants) {
        const old = snap.variants.find((y) => norm(y.label) === norm(x.label));
        const oldPrice = old ? (curNow === TOMAN ? old.price : old.basePrice) : null;
        const oldCmp = old ? (curNow === TOMAN ? old.compareAt : old.baseCompareAt) : null;
        if (!old) {
          if (x.price === null) { err(`حجم «${x.label}» در سایت نیست؛ برای حجم جدید قیمت لازم است.`); continue; }
          changes.push({ field: `size:${x.label}`, label: `حجم جدید ${x.label}`, from: '', to: `${fmt(x.price)} · موجودی ${fmt(x.stock ?? 0)}`, fact: true });
          continue;
        }
        if (x.price !== null && x.price !== oldPrice) {
          const pct = oldPrice ? (x.price - oldPrice) / oldPrice : undefined;
          if (pct !== undefined && Math.abs(pct) > PRICE_GUARD) needsPriceOk = true;
          changes.push({ field: `price:${x.label}`, label: `قیمت ${x.label}`, from: fmt(oldPrice), to: fmt(x.price), pct });
          const cmpAfter = x.compareAt === 'remove' ? null : x.compareAt ?? oldCmp;
          if (cmpAfter !== null && cmpAfter <= x.price) err(`حجم «${x.label}»: قیمت جدید از «قیمت قبل از تخفیف» فعلی (${fmt(cmpAfter)}) کمتر نیست؛ آن را هم عوض کنید یا ۰ بگذارید.`);
        }
        if (x.compareAt === 'remove' && oldCmp !== null) changes.push({ field: `cmp:${x.label}`, label: `تخفیف ${x.label}`, from: fmt(oldCmp), to: 'بدون تخفیف' });
        else if (typeof x.compareAt === 'number' && x.compareAt !== oldCmp) changes.push({ field: `cmp:${x.label}`, label: `قیمت قبل از تخفیف ${x.label}`, from: fmt(oldCmp), to: fmt(x.compareAt) });
        if (x.stock !== null && x.stock !== old.stock) changes.push({ field: `stock:${x.label}`, label: `موجودی ${x.label}`, from: fmt(old.stock), to: fmt(x.stock) });
      }
      if (!p.active) changes.push({ field: 'active', label: 'نمایش در فروشگاه', from: 'خاموش', to: 'روشن' });
      if (linkSku) changes.push({ field: 'sku', label: 'کد محصول (با نام لاتین پیدا شد)', from: '—', to: sku });
    }
    // Toman preview for foreign prices.
    const cur = currency ?? null;
    if (cur && cur !== TOMAN && rateOf[cur]) for (const x of variants) if (x.price) warn(`${x.label}: ${fmt(x.price)} ${curName[cur]} ≈ ${fmt(toToman(x.price, rateOf[cur]!))} تومان با نرخ امروز`);

    const facts = changes.filter((c) => c.fact).length > 0;
    const kind = errors.length ? 'error' : isNew ? 'create' : changes.length ? 'update' : 'unchanged';
    items.push({ ...base, sku, kind, productId, data, changes: kind === 'error' ? [] : changes, errors, warnings, needsFacts: kind === 'create' || (kind === 'update' && facts), needsPriceOk: kind === 'update' && needsPriceOk });
  }
  if (items.length) await db.insert(s.importItems).values(items);
  return { batchId: batch.id };
}

// ---- Publish and undo.

/** Applies one approved item. Returns the product id. */
async function publishItem(item: typeof s.importItems.$inferSelect, rates: Record<string, number | null>) {
  const d = item.data as ItemData | null;
  return db.transaction(async (tx) => {
    if (item.kind === 'hide') {
      const snap = await snapshot(item.productId!);
      await tx.update(s.products).set({ active: false, updatedAt: new Date() }).where(eq(s.products.id, item.productId!));
      await tx.update(s.importItems).set({ published: true, before: snap }).where(eq(s.importItems.id, item.id));
      return item.productId!;
    }
    if (!d) throw new Error('item without data');
    const priceFor = (cur: string, price: number) => (cur === TOMAN ? { price: Math.round(price), basePrice: null } : { price: toToman(price, rates[cur]!), basePrice: price });
    const cmpFor = (cur: string, cmp: number | null) => (cmp === null ? { compareAt: null, baseCompareAt: null } : cur === TOMAN ? { compareAt: Math.round(cmp), baseCompareAt: null } : { compareAt: toToman(cmp, rates[cur]!), baseCompareAt: cmp });
    const photos = item.photos;

    if (item.kind === 'create') {
      const cur = d.currency!;
      const [{ id }] = await tx.insert(s.products).values({
        slug: d.slug, sku: d.sku, nameEn: d.nameEn, nameFa: d.nameFa, categoryId: d.categoryId!, currency: cur,
        tagline: d.fields.tagline ?? null, description: d.fields.description ?? null, inci: d.fields.inci ?? null, ircCode: d.fields.ircCode ?? null,
        shape: d.fields.shape ?? 'dropper', glass: '#FFFFFF', badges: d.badges ?? [], skinTypes: d.skinTypes ?? [],
        details: d.details as ProductDetails, sort: 100, active: true, image: photos[0] ?? null, gallery: photos.slice(1),
      }).returning({ id: s.products.id });
      await tx.insert(s.variants).values(d.variants.map((x, i) => ({
        productId: id, label: x.label, stock: x.stock ?? 0, sort: i, ...priceFor(cur, x.price!), ...cmpFor(cur, typeof x.compareAt === 'number' ? x.compareAt : null),
      })));
      if (d.concernIds?.length) await tx.insert(s.productConcerns).values(d.concernIds.map((concernId) => ({ productId: id, concernId })));
      if (d.ingredientIds?.length) await tx.insert(s.productIngredients).values(d.ingredientIds.map((ingredientId) => ({ productId: id, ingredientId })));
      await tx.update(s.importItems).set({ published: true, productId: id }).where(eq(s.importItems.id, item.id));
      return id;
    }

    // Update: only what the sheet filled in.
    const snap = (await snapshot(item.productId!))!;
    const p = snap.product;
    const cur = d.currency ?? p.currency;
    const next: Partial<typeof s.products.$inferInsert> = { sku: d.sku, active: true, updatedAt: new Date(), currency: cur };
    if (d.nameEn) next.nameEn = d.nameEn;
    if (d.nameFa) next.nameFa = d.nameFa;
    if (d.categoryId) next.categoryId = d.categoryId;
    for (const k of ['tagline', 'description', 'inci', 'ircCode', 'shape'] as const) if (d.fields[k] !== undefined) (next as any)[k] = d.fields[k];
    if (d.badges) next.badges = d.badges;
    if (d.skinTypes) next.skinTypes = d.skinTypes;
    if (Object.keys(d.details).length) next.details = { ...(p.details ?? {}), ...d.details } as ProductDetails;
    if (photos.length) { const all = [p.image, ...p.gallery, ...photos].filter((x): x is string => !!x); next.image = all[0]; next.gallery = all.slice(1); }
    await tx.update(s.products).set(next).where(eq(s.products.id, p.id));

    const added: number[] = [];
    for (const x of d.variants) {
      const old = snap.variants.find((y) => norm(y.label) === norm(x.label));
      if (!old) {
        const [{ id }] = await tx.insert(s.variants).values({ productId: p.id, label: x.label, stock: x.stock ?? 0, sort: snap.variants.length + added.length, ...priceFor(cur, x.price!), ...cmpFor(cur, typeof x.compareAt === 'number' ? x.compareAt : null) }).returning({ id: s.variants.id });
        added.push(id);
        continue;
      }
      const set: Partial<typeof s.variants.$inferInsert> = {};
      if (x.price !== null) Object.assign(set, priceFor(cur, x.price));
      if (x.compareAt === 'remove') Object.assign(set, cmpFor(cur, null));
      else if (typeof x.compareAt === 'number') Object.assign(set, cmpFor(cur, x.compareAt));
      else if (x.price !== null && cur !== p.currency) Object.assign(set, cmpFor(cur, null)); // currency changed: the old discount is in the old currency
      if (x.stock !== null) set.stock = x.stock;
      if (Object.keys(set).length) await tx.update(s.variants).set(set).where(eq(s.variants.id, old.id));
    }
    if (d.concernIds) {
      await tx.delete(s.productConcerns).where(eq(s.productConcerns.productId, p.id));
      if (d.concernIds.length) await tx.insert(s.productConcerns).values(d.concernIds.map((concernId) => ({ productId: p.id, concernId })));
    }
    if (d.ingredientIds) {
      await tx.delete(s.productIngredients).where(eq(s.productIngredients.productId, p.id));
      if (d.ingredientIds.length) await tx.insert(s.productIngredients).values(d.ingredientIds.map((ingredientId) => ({ productId: p.id, ingredientId })));
    }
    await tx.update(s.importItems).set({ published: true, before: { ...snap, addedVariantIds: added } }).where(eq(s.importItems.id, item.id));
    return p.id;
  });
}

/**
 * Publishes the chosen items of an open batch. Items needing a facts check or a price OK are published only when
 * that box was ticked. Returns how many were published and why the others were not.
 */
export async function publishBatch(batchId: number, choose: Set<number>, factsOk: Set<number>, priceOk: Set<number>) {
  const [batch] = await db.select().from(s.importBatches).where(eq(s.importBatches.id, batchId));
  if (!batch || batch.status !== 'open') throw new Error('این دسته باز نیست.');
  const items = await db.select().from(s.importItems).where(and(eq(s.importItems.batchId, batchId), inArray(s.importItems.kind, ['create', 'update', 'hide'])));
  const rates = Object.fromEntries((await listCurrencies()).map((c) => [c.code, c.rate]));
  let done = 0;
  const held: string[] = [];
  for (const item of items) {
    if (item.published || !choose.has(item.id)) continue;
    if (item.needsFacts && !factsOk.has(item.id)) { held.push(`${item.sku}: تأیید اطلاعات زده نشده`); continue; }
    if (item.needsPriceOk && !priceOk.has(item.id)) { held.push(`${item.sku}: تأیید تغییر بزرگ قیمت زده نشده`); continue; }
    const d = item.data as ItemData | null;
    if (d?.currency && d.currency !== TOMAN && !rates[d.currency]) { held.push(`${item.sku}: نرخ ارز ثبت نشده`); continue; }
    try {
      await publishItem(item, rates);
      done++;
    } catch (e) {
      console.error('[imports] publish failed', item.id, e);
      held.push(`${item.sku}: ذخیره نشد (${(e as Error).message.slice(0, 80)})`);
    }
  }
  const left = await db.select({ id: s.importItems.id }).from(s.importItems)
    .where(and(eq(s.importItems.batchId, batchId), eq(s.importItems.published, false), inArray(s.importItems.kind, ['create', 'update', 'hide'])));
  if (done && !left.length) await db.update(s.importBatches).set({ status: 'published', publishedAt: new Date() }).where(eq(s.importBatches.id, batchId));
  else if (done) await db.update(s.importBatches).set({ publishedAt: new Date() }).where(eq(s.importBatches.id, batchId));
  invalidateCatalog();
  return { done, held };
}

/** Reverses every published item of a batch: new products are hidden, updated ones get back their old values. */
export async function undoBatch(batchId: number) {
  const items = await db.select().from(s.importItems).where(and(eq(s.importItems.batchId, batchId), eq(s.importItems.published, true)));
  for (const item of items.reverse()) {
    await db.transaction(async (tx) => {
      if (item.kind === 'create') {
        if (item.productId) await tx.update(s.products).set({ active: false, updatedAt: new Date() }).where(eq(s.products.id, item.productId));
      } else if (item.before) {
        const b = item.before as Snapshot;
        const { id, createdAt, ...product } = b.product;
        await tx.update(s.products).set({ ...product, updatedAt: new Date() }).where(eq(s.products.id, id));
        if (b.addedVariantIds?.length) await tx.delete(s.variants).where(inArray(s.variants.id, b.addedVariantIds));
        for (const v of b.variants) {
          const { id: vid, productId, ...rest } = v;
          await tx.update(s.variants).set(rest).where(eq(s.variants.id, vid));
        }
        await tx.delete(s.productConcerns).where(eq(s.productConcerns.productId, id));
        if (b.concernIds.length) await tx.insert(s.productConcerns).values(b.concernIds.map((concernId) => ({ productId: id, concernId })));
        await tx.delete(s.productIngredients).where(eq(s.productIngredients.productId, id));
        if (b.ingredientIds.length) await tx.insert(s.productIngredients).values(b.ingredientIds.map((ingredientId) => ({ productId: id, ingredientId })));
      }
      await tx.update(s.importItems).set({ published: false }).where(eq(s.importItems.id, item.id));
    });
  }
  await db.update(s.importBatches).set({ status: 'undone', undoneAt: new Date() }).where(eq(s.importBatches.id, batchId));
  invalidateCatalog();
  return items.length;
}
