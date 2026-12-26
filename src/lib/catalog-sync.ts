// Catalog sync (Admin › Imports): the catalog sheet is the source of truth for product data and prices.
// Upload → a batch: each "ready" row is compared with the site and becomes an item (create / update / hide /
// unchanged / skip / error) with its changes, warnings and AI-safety checks. Nothing is live until the admin
// publishes approved items; publishing records what it replaced, so a batch can be undone.
//
// Rules: a blank cell keeps the site's value (so gaps never erase data); "0" in compare_at removes a discount.
// Rows match products by sku; products without one are matched once by their Latin name (slug) and get the sku.
import { and, eq, inArray, lt, or } from 'drizzle-orm';
import { db, schema as s } from '~/db';
import type { ProductDetails } from '~/db/schema';
import { categoryTree, invalidateCatalog, traitsOf } from './catalog';
import { listCurrencies, TOMAN, toToman } from './currency';
import { isUniqueViolation } from './admin';
import { BADGES } from './format';
import { deleteProductImage } from './media';
import { COLUMNS, KEYS } from './product-import';

/** A price change bigger than this (either way) needs an explicit OK: it is more likely a typo than a real change. */
export const PRICE_GUARD = 0.3;
/** Words the brand never uses (exaggerated or medical claims); AI text containing them is flagged. */
export const BANNED_WORDS = ['درمان', 'معجزه', 'تضمینی', 'قطعی', '۱۰۰٪', '100%', 'بدون عارضه', 'شفای', 'فوری و دائمی'];

export type Taxonomy = 'skin' | 'concern' | 'ingredient';
type Variant = { label: string; price: number | null; compareAt: number | null | 'remove'; stock: number | null };
export type ItemData = {
  sku: string; slug: string; nameEn: string; nameFa: string;
  categoryId: number | null; currency: string | null; // null = keep (updates)
  fields: Partial<Record<'tagline' | 'description' | 'inci' | 'ircCode' | 'shape', string>>;
  details: Partial<ProductDetails>;
  skinTypes?: string[]; concernIds?: number[]; ingredientIds?: number[]; badges?: string[];
  variants: Variant[];
  /** Left blank in the sheet, typed on the review page before publishing: the currency (new products) and the
   * prices of these sizes (indexes into variants). fixedCurrency: the product's currency when it isn't asked. */
  ask?: {
    currency: boolean; sizes: number[]; fixedCurrency?: string;
    category?: boolean; // the sheet's category was blank or unknown (new products)
    unknown?: { kind: Taxonomy; name: string }[]; // names not on the site: map to an existing one, create, or ignore
  };
};
export type Change = { field: string; label: string; from: string; to: string; pct?: number; fact?: boolean };
type Snapshot = {
  product: typeof s.products.$inferSelect;
  variants: (typeof s.variants.$inferSelect)[];
  concernIds: number[]; ingredientIds: number[];
  addedVariantIds?: number[];
  after?: Snapshot; // the product right after publishing: undo only reverts what is still as the sheet left it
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
const sizeText = (x: Variant) => (x.price === null ? 'قیمت: در همین صفحه' : `${fmt(x.price)}${typeof x.compareAt === 'number' ? ` (قبل از تخفیف ${fmt(x.compareAt)})` : ''} · موجودی ${fmt(x.stock ?? 0)}`);
/** Whether an item still waits for something from the review page before it can be published (currency, prices, category). */
export const needsInput = (d: ItemData | null | undefined) => !!d?.ask && (d.ask.currency || d.ask.sizes.length > 0 || !!d.ask.category);
/** A message the admin can act on (shown as is), unlike unexpected errors. */
export class SyncError extends Error {}
const words = (t: string) => new Set(t.toLowerCase().replace(/[^a-z0-9%+ ]/g, ' ').split(/s+/).filter((w) => w.length > 1 && !['the', 'and', 'with', 'for'].includes(w)));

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
    db.select({ id: s.products.id, sku: s.products.sku, slug: s.products.slug, nameEn: s.products.nameEn, updatedAt: s.products.updatedAt, categoryId: s.products.categoryId }).from(s.products),
  ]);
  const leaves = categoryTree(cats).flatMap(({ main, subs }) => (subs.length ? subs : [main]));
  const catName = new Map(cats.map((c) => [c.id, c.name]));
  const skinName = new Map(skinTypes.map((x) => [x.slug, x.name]));
  const concernName = new Map(concerns.map((x) => [x.id, x.name]));
  const ingredientName = new Map(ingredients.map((x) => [x.id, x.nameFa]));
  const bySku = new Map(products.filter((p) => p.sku).map((p) => [p.sku!, p.id]));
  const bySlug = new Map(products.map((p) => [p.slug, { id: p.id, sku: p.sku }]));
  const updatedOf = new Map(products.map((p) => [p.id, p.updatedAt]));
  const categoryOf = new Map(products.map((p) => [p.id, p.categoryId]));
  const productWords = products.map((p) => ({ ...p, words: words(p.nameEn) }));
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
    let linkSku = false; // matched by slug or name: publishing saves the sku on the product
    const bySkuSlug = !productId ? bySlug.get(sku) : undefined; // "دانلود شیت از سایت" writes the slug for products without a sku
    if (bySkuSlug && !bySkuSlug.sku) { productId = bySkuSlug.id; linkSku = true; }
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
          ? { ...base, kind: 'hide', productId, baseUpdatedAt: snap.product.updatedAt, changes: [{ field: 'active', label: 'نمایش در فروشگاه', from: 'روشن', to: 'خاموش' }] }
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
    // A new product whose name shares most words with an existing one is probably the same product renamed.
    if (isNew && nameEn) {
      const mine = words(nameEn);
      const near = productWords.map((p) => ({ p, score: [...mine].filter((w) => p.words.has(w)).length / Math.max(1, Math.min(mine.size, p.words.size)) }))
        .filter((x) => x.score >= 0.7).sort((a, b) => b.score - a.score)[0];
      if (near) warn(`شبیه «${near.p.nameEn}» (کد ${near.p.sku ?? near.p.slug}) در سایت است. اگر همان محصول است، کد آن را در ستون sku بنویسید تا محصول تکراری ساخته نشود.`);
    }
    const ask: NonNullable<ItemData['ask']> = { currency: false, sizes: [], unknown: [] };

    // Category and currency: required for new products, blank = keep for updates.
    let categoryId: number | null = null;
    if (v('category')) {
      const cat = find(leaves, v('category'), (c) => [c.name, c.slug]);
      if (cat) categoryId = cat.id;
      else if (isNew) { ask.category = true; warn(`دسته‌ی «${v('category')}» در سایت نیست؛ در همین صفحه انتخاب کنید.`); }
      else warn(`دسته‌ی «${v('category')}» در سایت نیست؛ دسته‌ی فعلی می‌ماند.`);
    } else if (isNew) ask.category = true;
    let currency: string | null = null;
    if (v('currency')) {
      const cur = findCurrency(v('currency'));
      if (!cur) err(`ارز «${v('currency')}» پیدا نشد (تومان، دلار یا درهم).`);
      else if (cur.code !== TOMAN && !cur.rate) err(`نرخ ${cur.name} ثبت نشده است.`);
      else currency = cur.code;
    }

    const variants: Variant[] = [];
    for (const n of [1, 2, 3]) {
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
    if (isNew && !variants.length) err('برای محصول جدید، حداقل یک حجم (size_1) لازم است.');
    // Blank currency / prices are typed on the review page (a size the site doesn't have yet needs a price).
    ask.currency = isNew && !currency;

    // Columns for attributes the category does not use (Admin › Categories: makeup has no skin concerns) are ignored.
    const catFor = categoryId ?? (productId ? categoryOf.get(productId) : undefined);
    const traits = catFor ? traitsOf(cats, catFor) : ['skin', 'concern', 'ingredient'];
    const pick = <T,>(col: string, items: T[], keysOf: (x: T) => string[], kind: Taxonomy) => {
      if (!v(col) || !traits.includes(kind)) return undefined; // blank = keep
      const hits = list(v(col)).flatMap((name) => {
        const hit = find(items, name, keysOf);
        if (!hit) ask.unknown!.push({ kind, name });
        return hit ? [hit] : [];
      });
      return hits.length || isNew ? hits : undefined;
    };
    const skins = pick('skin_types', skinTypes, (x) => [x.name, x.slug], 'skin')?.map((x) => x.slug);
    const concernIds = pick('concerns', concerns, (x) => [x.name, x.slug], 'concern')?.map((x) => x.id);
    const ingredientIds = pick('key_ingredients', ingredients, (x) => [x.nameFa, x.nameEn, x.slug], 'ingredient')?.map((x) => x.id);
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

    const data: ItemData = { sku, slug, nameEn, nameFa, categoryId, currency, fields, details, skinTypes: skins, concernIds, ingredientIds, badges, variants, ask };

    // ---- Changes against the site.
    const changes: Change[] = [];
    let needsPriceOk = false;
    if (isNew) {
      changes.push({ field: 'new', label: 'محصول جدید', from: '', to: `${categoryId ? catName.get(categoryId) ?? '' : 'دسته: در همین صفحه'} · ${curName[currency ?? ''] ?? 'ارز: در همین صفحه'}` });
      for (const [n, x] of variants.entries()) {
        if (x.price === null) ask.sizes.push(n);
        changes.push({ field: `size:${x.label}`, label: `حجم ${x.label}`, from: '', to: sizeText(x), fact: true });
      }
    } else {
      const snap = (await snapshot(productId!))!;
      const p = snap.product, d = (p.details ?? {}) as ProductDetails;
      const add = (field: string, label: string, from: string, to: string, fact = false) => { if (norm(from) !== norm(to)) changes.push({ field, label, from: from || '—', to: to || '—', fact }); };
      // Lists (skin types, concerns, ingredients, badges, tags): the same items in another order are not a change.
      const addList = (field: string, label: string, from: string[], to: string[], fact = false) => {
        const key = (xs: string[]) => [...new Set(xs.map(norm))].sort().join('|');
        if (key(from) !== key(to)) changes.push({ field, label, from: joinFa(from), to: joinFa(to), fact });
      };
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
      if (details.skinTags) addList('skinTags', 'برچسب‌های پوست', d.skinTags ?? [], details.skinTags);
      if (details.specs) add('specs', 'مشخصات', (d.specs ?? []).map((x) => `${x.label}: ${x.value}`).join(' | '), details.specs.map((x) => `${x.label}: ${x.value}`).join(' | '), true);
      if (details.whatFor) add('whatFor', 'برای چه کسی', (d.whatFor ?? []).join(' | '), details.whatFor.join(' | '));
      if (details.steps) add('steps', 'روش مصرف', (d.steps ?? []).join(' | '), details.steps.join(' | '));
      if (details.tips) add('tips', 'نکته‌ها', d.tips ?? '', details.tips);
      if (details.compatGood) add('compatGood', 'سازگار با', d.compatGood ?? '', details.compatGood);
      if (details.compatAvoid) add('compatAvoid', 'همراه نکنید با', d.compatAvoid ?? '', details.compatAvoid, true);
      if (details.faqs) add('faqs', 'سؤال‌ها', (d.faqs ?? []).map((x) => x.q).join(' | '), details.faqs.map((x) => x.q).join(' | '), true);
      if (skins) addList('skinTypes', 'انواع پوست', p.skinTypes.map((x) => skinName.get(x) ?? x), skins.map((x) => skinName.get(x) ?? x), true);
      if (concernIds) addList('concerns', 'نگرانی‌ها', snap.concernIds.map((x) => concernName.get(x) ?? ''), concernIds.map((x) => concernName.get(x) ?? ''), true);
      if (ingredientIds) addList('ingredients', 'ترکیبات کلیدی', snap.ingredientIds.map((x) => ingredientName.get(x) ?? ''), ingredientIds.map((x) => ingredientName.get(x) ?? ''), true);
      if (badges) addList('badges', 'نشان‌ها', p.badges.map((b) => BADGES[b]?.[0] ?? b), badges.map((b) => BADGES[b][0]));
      // Sizes: prices compare in the price currency (base price for foreign currencies).
      for (const x of variants) {
        const old = snap.variants.find((y) => norm(y.label) === norm(x.label));
        const oldPrice = old ? (curNow === TOMAN ? old.price : old.basePrice) : null;
        const oldCmp = old ? (curNow === TOMAN ? old.compareAt : old.baseCompareAt) : null;
        if (!old) {
          if (x.price === null) { ask.sizes.push(variants.indexOf(x)); ask.fixedCurrency = curNext; }
          changes.push({ field: `size:${x.label}`, label: `حجم جدید ${x.label}`, from: '', to: sizeText(x), fact: true });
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
    items.push({ ...base, sku, kind, productId, baseUpdatedAt: productId ? updatedOf.get(productId) : null, data, changes: kind === 'error' ? [] : changes, errors, warnings, needsFacts: kind === 'create' || (kind === 'update' && facts), needsPriceOk: kind === 'update' && needsPriceOk });
  }
  if (items.length) await db.insert(s.importItems).values(items);
  return { batchId: batch.id };
}

// ---- Publish and undo.

type Rates = Record<string, number | null>;

/** Applies one approved item. Returns the product id and whether a new product was created hidden. */
async function publishItem(item: typeof s.importItems.$inferSelect, rates: Rates, hideNew: boolean) {
  const d = item.data as ItemData | null;
  const result = await db.transaction(async (tx) => {
    if (item.kind === 'hide') {
      const snap = await snapshot(item.productId!);
      await tx.update(s.products).set({ active: false, updatedAt: new Date() }).where(eq(s.products.id, item.productId!));
      await tx.update(s.importItems).set({ published: true, before: snap }).where(eq(s.importItems.id, item.id));
      return { id: item.productId!, hidden: false };
    }
    if (!d) throw new Error('item without data');
    const priceFor = (cur: string, price: number) => (cur === TOMAN ? { price: Math.round(price), basePrice: null } : { price: toToman(price, rates[cur]!), basePrice: price });
    const cmpFor = (cur: string, cmp: number | null) => (cmp === null ? { compareAt: null, baseCompareAt: null } : cur === TOMAN ? { compareAt: Math.round(cmp), baseCompareAt: null } : { compareAt: toToman(cmp, rates[cur]!), baseCompareAt: cmp });
    const photos = item.photos;

    if (item.kind === 'create') {
      // Another sheet (or the product form) may have created it since this sheet was read.
      const [taken] = await tx.select({ id: s.products.id }).from(s.products).where(or(eq(s.products.sku, d.sku), eq(s.products.slug, d.slug))).limit(1);
      if (taken) throw new SyncError('محصولی با همین کد یا نام لاتین الان در سایت هست (شاید از شیت دیگری منتشر شده)؛ شیت را دوباره بارگذاری کنید.');
      // Without a photo the shop would show a placeholder, so such products start hidden.
      const hidden = hideNew || photos.length === 0;
      const cur = d.currency!;
      const [{ id }] = await tx.insert(s.products).values({
        slug: d.slug, sku: d.sku, nameEn: d.nameEn, nameFa: d.nameFa, categoryId: d.categoryId!, currency: cur,
        tagline: d.fields.tagline ?? null, description: d.fields.description ?? null, inci: d.fields.inci ?? null, ircCode: d.fields.ircCode ?? null,
        shape: d.fields.shape ?? 'dropper', glass: '#FFFFFF', badges: d.badges ?? [], skinTypes: d.skinTypes ?? [],
        details: d.details as ProductDetails, sort: 100, active: !hidden, image: photos[0] ?? null, gallery: photos.slice(1),
      }).returning({ id: s.products.id });
      await tx.insert(s.variants).values(d.variants.map((x, i) => ({
        productId: id, label: x.label, stock: x.stock ?? 0, sort: i, ...priceFor(cur, x.price!), ...cmpFor(cur, typeof x.compareAt === 'number' ? x.compareAt : null),
      })));
      if (d.concernIds?.length) await tx.insert(s.productConcerns).values(d.concernIds.map((concernId) => ({ productId: id, concernId })));
      if (d.ingredientIds?.length) await tx.insert(s.productIngredients).values(d.ingredientIds.map((ingredientId) => ({ productId: id, ingredientId })));
      await tx.update(s.importItems).set({ published: true, productId: id }).where(eq(s.importItems.id, item.id));
      return { id, hidden };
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
    return { id: p.id, hidden: false };
  });
  // What the sheet left behind, for a safe undo later.
  if (item.kind !== 'create') {
    const [row] = await db.select({ before: s.importItems.before }).from(s.importItems).where(eq(s.importItems.id, item.id));
    const after = await snapshot(result.id);
    if (row?.before && after) await db.update(s.importItems).set({ before: { ...(row.before as Snapshot), after } }).where(eq(s.importItems.id, item.id));
  }
  return result;
}

const catName = (cats: { id: number; name: string }[], id: number) => cats.find((c) => c.id === id)?.name ?? '';

/**
 * Saves what was chosen on the review page into the items that asked for it: currency and prices (pp_<item>_cur,
 * pp_<item>_<size>_price / _cmp / _stock), the category (pp_<item>_cat) and names not on the site (pp_<item>_u<n>:
 * an existing id/slug, "new" with a Latin name in pp_<item>_u<n>_en, or blank to ignore). Blank boxes are left for
 * later. Returns messages for bad values.
 */
export async function applyChoices(batchId: number, f: FormData) {
  const items = await db.select().from(s.importItems).where(and(eq(s.importItems.batchId, batchId), eq(s.importItems.published, false), inArray(s.importItems.kind, ['create', 'update'])));
  const [currencies, cats, skinTypes, concerns, ingredients] = await Promise.all([
    listCurrencies(), db.select().from(s.categories),
    db.select().from(s.skinTypes), db.select().from(s.concerns), db.select().from(s.ingredients),
  ]);
  const leaves = categoryTree(cats).flatMap(({ main, subs }) => (subs.length ? subs : [main]));
  const curName = Object.fromEntries(currencies.map((c) => [c.code, c.name]));
  const problems: string[] = [];
  let created = false;
  for (const item of items) {
    const d = item.data as ItemData | null;
    if (!d?.ask) continue;
    const ask = d.ask;
    const val = (k: string) => String(f.get(`pp_${item.id}_${k}`) ?? '').trim();
    const bad = (m: string) => problems.push(`${item.sku}: ${m}`);
    let typed = false;
    if (ask.currency && val('cur')) {
      typed = true;
      const cur = currencies.find((c) => c.code === val('cur'));
      if (!cur || (cur.code !== TOMAN && !cur.rate)) bad('ارز انتخاب‌شده نرخ ندارد.');
      else { d.currency = cur.code; ask.currency = false; }
    }
    if (ask.category && val('cat')) {
      typed = true;
      const cat = leaves.find((c) => String(c.id) === val('cat'));
      if (!cat) bad('دسته‌ی انتخاب‌شده پیدا نشد.');
      else { d.categoryId = cat.id; ask.category = false; }
    }
    const left: number[] = [];
    for (const n of ask.sizes) {
      const x = d.variants[n];
      const price = number(val(`${n}_price`)), cmp = number(val(`${n}_cmp`)), stock = number(val(`${n}_stock`));
      if (price === null) { left.push(n); continue; }
      typed = true;
      if (Number.isNaN(price) || price <= 0) { bad(`حجم «${x.label}»: قیمت باید عدد مثبت باشد.`); left.push(n); continue; }
      if (cmp !== null && cmp !== 0 && (Number.isNaN(cmp) || cmp <= price)) { bad(`حجم «${x.label}»: قیمت قبل از تخفیف باید بیشتر از قیمت باشد.`); left.push(n); continue; }
      if (stock !== null && (Number.isNaN(stock) || stock < 0 || !Number.isInteger(stock))) { bad(`حجم «${x.label}»: موجودی باید عدد صحیح باشد.`); left.push(n); continue; }
      x.price = price;
      if (cmp) x.compareAt = cmp;
      if (stock !== null) x.stock = stock;
    }
    ask.sizes = left;

    // Names not on the site: map to an existing one, or create it.
    const stillUnknown: NonNullable<typeof ask.unknown> = [];
    const current = item.productId ? await snapshot(item.productId) : null;
    for (const [n, u] of (ask.unknown ?? []).entries()) {
      const choice = val(`u${n}`);
      if (!choice) { stillUnknown.push(u); continue; }
      typed = true;
      const latin = slugify(val(`u${n}_en`)).slice(0, 40);
      try {
        if (u.kind === 'ingredient') {
          let id = Number(choice);
          if (choice === 'new') {
            if (!latin) { bad(`برای ساخت «${u.name}» نام لاتین لازم است.`); stillUnknown.push(u); continue; }
            const nameEn = val(`u${n}_en`).slice(0, 80);
            [{ id }] = await db.insert(s.ingredients).values({ slug: latin, nameEn, nameFa: u.name.slice(0, 80), does: '', sort: 100 }).returning({ id: s.ingredients.id });
            ingredients.push({ ...ingredients[0], id, slug: latin, nameEn, nameFa: u.name });
            created = true;
          } else if (!ingredients.some((x) => x.id === id)) { stillUnknown.push(u); continue; }
          d.ingredientIds = [...new Set([...(d.ingredientIds ?? current?.ingredientIds ?? []), id])];
        } else if (u.kind === 'concern') {
          let id = Number(choice);
          if (choice === 'new') {
            if (!latin) { bad(`برای ساخت «${u.name}» نامک لاتین لازم است.`); stillUnknown.push(u); continue; }
            [{ id }] = await db.insert(s.concerns).values({ slug: latin, name: u.name.slice(0, 60), sort: 100 }).returning({ id: s.concerns.id });
            concerns.push({ ...concerns[0], id, slug: latin, name: u.name });
            created = true;
          } else if (!concerns.some((x) => x.id === id)) { stillUnknown.push(u); continue; }
          d.concernIds = [...new Set([...(d.concernIds ?? current?.concernIds ?? []), id])];
        } else {
          let slug = choice;
          if (choice === 'new') {
            slug = latin.slice(0, 30);
            if (!slug) { bad(`برای ساخت «${u.name}» شناسه‌ی لاتین لازم است.`); stillUnknown.push(u); continue; }
            await db.insert(s.skinTypes).values({ slug, name: u.name.slice(0, 40), sort: 100 });
            skinTypes.push({ ...skinTypes[0], slug, name: u.name });
            created = true;
          } else if (!skinTypes.some((x) => x.slug === slug)) { stillUnknown.push(u); continue; }
          d.skinTypes = [...new Set([...(d.skinTypes ?? current?.product.skinTypes ?? []), slug])];
        }
      } catch (e) {
        if (!isUniqueViolation(e)) throw e;
        bad(`«${u.name}»: این نام لاتین قبلاً استفاده شده؛ همان مورد موجود را انتخاب کنید.`);
        stillUnknown.push(u);
      }
    }
    ask.unknown = stillUnknown;
    if (!typed) continue;

    // Refresh the comparison rows for what was chosen.
    const names = {
      skin: (xs: string[]) => joinFa(xs.map((x) => skinTypes.find((t) => t.slug === x)?.name ?? x)),
      concern: (xs: number[]) => joinFa(xs.map((x) => concerns.find((t) => t.id === x)?.name ?? '')),
      ingredient: (xs: number[]) => joinFa(xs.map((x) => ingredients.find((t) => t.id === x)?.nameFa ?? '')),
    };
    let changes = (item.changes as Change[]).map((c) => {
      if (c.field === 'new') return { ...c, to: `${d.categoryId ? catName(cats, d.categoryId) : 'دسته: در همین صفحه'} · ${d.currency ? curName[d.currency] ?? d.currency : 'ارز: در همین صفحه'}` };
      const x = c.field.startsWith('size:') ? d.variants.find((v) => `size:${v.label}` === c.field) : undefined;
      return x ? { ...c, to: sizeText(x) } : c;
    });
    let needsFacts = item.needsFacts;
    if (current) {
      const row = (field: string, label: string, from: string, to: string) => {
        changes = changes.filter((c) => c.field !== field);
        const key = (x: string) => x.split('، ').map(norm).sort().join('|'); // same items in another order: no change
        if (key(from) !== key(to)) { changes.push({ field, label, from: from || '—', to: to || '—', fact: true }); needsFacts = true; }
      };
      if (d.skinTypes) row('skinTypes', 'انواع پوست', names.skin(current.product.skinTypes), names.skin(d.skinTypes));
      if (d.concernIds) row('concerns', 'نگرانی‌ها', names.concern(current.concernIds), names.concern(d.concernIds));
      if (d.ingredientIds) row('ingredients', 'ترکیبات کلیدی', names.ingredient(current.ingredientIds), names.ingredient(d.ingredientIds));
    }
    await db.update(s.importItems).set({ data: d, changes, needsFacts }).where(eq(s.importItems.id, item.id));
  }
  if (created) invalidateCatalog();
  return problems;
}

/**
 * Publishes the chosen items of an open batch. Items needing a facts check or a price OK are published only when
 * that box was ticked; products changed on the site after the sheet was read are held (the sheet would overwrite
 * newer values). Returns how many were published, how many new ones were created hidden, and why others were not.
 */
export async function publishBatch(batchId: number, choose: Set<number>, factsOk: Set<number>, priceOk: Set<number>, hideNew = false) {
  const [batch] = await db.select().from(s.importBatches).where(eq(s.importBatches.id, batchId));
  if (!batch || batch.status !== 'open') throw new SyncError('این شیت دیگر باز نیست.');
  const items = await db.select().from(s.importItems).where(and(eq(s.importItems.batchId, batchId), inArray(s.importItems.kind, ['create', 'update', 'hide'])));
  const rates = Object.fromEntries((await listCurrencies()).map((c) => [c.code, c.rate]));
  let done = 0, hidden = 0;
  const held: string[] = [];
  for (const item of items) {
    if (item.published || item.ignored || !choose.has(item.id)) continue;
    if (item.needsFacts && !factsOk.has(item.id)) { held.push(`${item.sku}: تأیید اطلاعات زده نشده`); continue; }
    if (item.needsPriceOk && !priceOk.has(item.id)) { held.push(`${item.sku}: تأیید تغییر بزرگ قیمت زده نشده`); continue; }
    const d = item.data as ItemData | null;
    if (needsInput(d)) { held.push(`${item.sku}: ${d!.ask!.category ? 'دسته' : 'قیمت'} انتخاب نشده`); continue; }
    if (d?.currency && d.currency !== TOMAN && !rates[d.currency]) { held.push(`${item.sku}: نرخ ارز ثبت نشده`); continue; }
    if (await isStale(item)) { held.push(`${item.sku}: بعد از بارگذاری شیت در سایت تغییر کرده؛ شیت را دوباره بارگذاری کنید`); continue; }
    try {
      const r = await publishItem(item, rates, hideNew);
      done++;
      if (r.hidden) hidden++;
    } catch (e) {
      if (e instanceof SyncError) { held.push(`${item.sku}: ${e.message}`); continue; }
      if (isUniqueViolation(e)) { held.push(`${item.sku}: کد یا نام لاتین تکراری است؛ شیت را دوباره بارگذاری کنید`); continue; }
      console.error('[imports] publish failed', item.id, e);
      held.push(`${item.sku}: ذخیره نشد؛ دوباره امتحان کنید`);
    }
  }
  const left = await db.select({ id: s.importItems.id }).from(s.importItems)
    .where(and(eq(s.importItems.batchId, batchId), eq(s.importItems.published, false), eq(s.importItems.ignored, false), inArray(s.importItems.kind, ['create', 'update', 'hide'])));
  if (done && !left.length) await db.update(s.importBatches).set({ status: 'published', publishedAt: new Date() }).where(eq(s.importBatches.id, batchId));
  else if (done) await db.update(s.importBatches).set({ publishedAt: new Date() }).where(eq(s.importBatches.id, batchId));
  invalidateCatalog();
  return { done, hidden, held };
}

/** Open sheets older than this are closed: they are out of date by then, and their unused photos take disk space. */
export const OPEN_DAYS = 30;

/**
 * Closes sheets left open for OPEN_DAYS: unpublished photos are deleted; a sheet with published items becomes
 * "published" (so it can still be undone), one without becomes "discarded". Returns how many were closed.
 */
export async function expireOldBatches() {
  const old = await db.select({ id: s.importBatches.id }).from(s.importBatches)
    .where(and(eq(s.importBatches.status, 'open'), lt(s.importBatches.createdAt, new Date(Date.now() - OPEN_DAYS * 86_400_000))));
  for (const b of old) {
    const items = await db.select({ id: s.importItems.id, photos: s.importItems.photos, published: s.importItems.published }).from(s.importItems).where(eq(s.importItems.batchId, b.id));
    for (const it of items.filter((x) => !x.published && x.photos.length)) {
      for (const base of it.photos) await deleteProductImage(base);
      await db.update(s.importItems).set({ photos: [] }).where(eq(s.importItems.id, it.id));
    }
    await db.update(s.importBatches).set({ status: items.some((x) => x.published) ? 'published' : 'discarded' }).where(eq(s.importBatches.id, b.id));
  }
  return old.length;
}

/** True when the product was edited (product form, list switch, another sheet) after this sheet was read. */
export async function isStale(item: { productId: number | null; baseUpdatedAt: Date | null; kind: string }) {
  if (!item.productId || !item.baseUpdatedAt || item.kind === 'create') return false;
  const [p] = await db.select({ updatedAt: s.products.updatedAt }).from(s.products).where(eq(s.products.id, item.productId));
  return !p || p.updatedAt.getTime() > item.baseUpdatedAt.getTime() + 1000;
}

// Undo compares three states of each value: before the sheet (b), right after it (a) and now (c). A value the sheet
// didn't change is left alone; one still as the sheet left it goes back; one changed since (a sale, an edit) is kept
// and reported, so undo never wipes out newer work.
const stable = (v: unknown): string => JSON.stringify(v, (_, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([p], [q]) => p.localeCompare(q))) : x)) ?? 'null';
const same = (x: unknown, y: unknown) => stable(x ?? null) === stable(y ?? null);
const sameSet = (x: number[], y: number[]) => same([...x].sort((p, q) => p - q), [...y].sort((p, q) => p - q));
const FIELD_FA: Record<string, string> = {
  nameEn: 'نام لاتین', nameFa: 'نام فارسی', categoryId: 'دسته', currency: 'ارز', tagline: 'جمله‌ی کوتاه', description: 'توضیح', inci: 'INCI',
  ircCode: 'کد IRC', shape: 'شکل بطری', badges: 'نشان‌ها', skinTypes: 'انواع پوست', details: 'محتوای صفحه', image: 'عکس اصلی', gallery: 'عکس‌ها',
  active: 'نمایش در فروشگاه', sku: 'کد محصول',
};

/**
 * Reverses the published items of a batch: new products are hidden; for updated ones, each value still as the sheet
 * left it gets its old value back. Returns how many items were undone and what was kept because it changed since.
 */
export async function undoBatch(batchId: number) {
  const items = await db.select().from(s.importItems).where(and(eq(s.importItems.batchId, batchId), eq(s.importItems.published, true)));
  const rates = Object.fromEntries((await listCurrencies()).map((c) => [c.code, c.rate]));
  const kept: string[] = [];
  for (const item of items.reverse()) {
    const keep = (what: string) => kept.push(`${item.sku}: ${what}`);
    if (item.kind === 'create') {
      if (item.productId) await db.update(s.products).set({ active: false, updatedAt: new Date() }).where(eq(s.products.id, item.productId));
    } else if (item.before) {
      const b = item.before as Snapshot, a = b.after, c = await snapshot(b.product.id);
      if (!c) keep('محصول دیگر در سایت نیست');
      else if (!a) keep('پیش از به‌روزرسانی منتشر شده؛ دستی بررسی کنید');
      else await db.transaction(async (tx) => {
        const set: Record<string, unknown> = {};
        for (const k of Object.keys(b.product)) {
          if (k === 'id' || k === 'createdAt' || k === 'updatedAt') continue;
          const bv = (b.product as any)[k], av = (a.product as any)[k], cv = (c.product as any)[k];
          if (same(bv, av)) continue;
          if (same(cv, av)) set[k] = bv; else keep(`«${FIELD_FA[k] ?? k}» بعد از انتشار عوض شده بود و دست نخورد`);
        }
        if (Object.keys(set).length) await tx.update(s.products).set({ ...set, updatedAt: new Date() }).where(eq(s.products.id, c.product.id));

        // Sizes. The toman price of a foreign-currency size follows the rate, so prices compare in the price currency.
        const priceOf = (v: Snapshot['variants'][number], cur: string) => (cur === TOMAN ? [v.price, v.compareAt] : [v.basePrice, v.baseCompareAt]);
        const bCur = b.product.currency, aCur = a.product.currency;
        for (const bv of b.variants) {
          const av = a.variants.find((x) => x.id === bv.id), cv = c.variants.find((x) => x.id === bv.id);
          if (!av || !cv) continue;
          const vset: Partial<typeof s.variants.$inferInsert> = {};
          if (!same(bv.stock, av.stock)) {
            if (same(cv.stock, av.stock)) vset.stock = bv.stock;
            else keep(`موجودی «${bv.label}» بعد از انتشار عوض شده بود (مثلاً فروش) و دست نخورد`);
          }
          if (bCur !== aCur || !same(priceOf(bv, bCur), priceOf(av, aCur))) {
            if (same(priceOf(cv, aCur), priceOf(av, aCur))) {
              const base = bv.basePrice == null ? null : Number(bv.basePrice), baseCmp = bv.baseCompareAt == null ? null : Number(bv.baseCompareAt);
              Object.assign(vset, bCur === TOMAN || !rates[bCur] || base == null
                ? { price: bv.price, compareAt: bv.compareAt, basePrice: bv.basePrice, baseCompareAt: bv.baseCompareAt }
                : { basePrice: bv.basePrice, baseCompareAt: bv.baseCompareAt, price: toToman(base, rates[bCur]!), compareAt: baseCmp == null ? null : toToman(baseCmp, rates[bCur]!) });
            } else keep(`قیمت «${bv.label}» بعد از انتشار عوض شده بود و دست نخورد`);
          }
          if (Object.keys(vset).length) await tx.update(s.variants).set(vset).where(eq(s.variants.id, bv.id));
        }
        // Sizes the sheet added go away, unless they changed since (stock moved = it sold).
        for (const vid of b.addedVariantIds ?? []) {
          const av = a.variants.find((x) => x.id === vid), cv = c.variants.find((x) => x.id === vid);
          if (!cv) continue;
          if (av && same([cv.stock, cv.price, cv.basePrice, cv.label], [av.stock, av.price, av.basePrice, av.label])) await tx.delete(s.variants).where(eq(s.variants.id, vid));
          else keep(`حجم «${cv.label}» بعد از انتشار فروش یا تغییر داشت و ماند`);
        }
        if (!sameSet(b.concernIds, a.concernIds)) {
          if (sameSet(c.concernIds, a.concernIds)) {
            await tx.delete(s.productConcerns).where(eq(s.productConcerns.productId, c.product.id));
            if (b.concernIds.length) await tx.insert(s.productConcerns).values(b.concernIds.map((concernId) => ({ productId: c.product.id, concernId })));
          } else keep('«نگرانی‌ها» بعد از انتشار عوض شده بود و دست نخورد');
        }
        if (!sameSet(b.ingredientIds, a.ingredientIds)) {
          if (sameSet(c.ingredientIds, a.ingredientIds)) {
            await tx.delete(s.productIngredients).where(eq(s.productIngredients.productId, c.product.id));
            if (b.ingredientIds.length) await tx.insert(s.productIngredients).values(b.ingredientIds.map((ingredientId) => ({ productId: c.product.id, ingredientId })));
          } else keep('«ترکیبات کلیدی» بعد از انتشار عوض شده بود و دست نخورد');
        }
      });
    }
    await db.update(s.importItems).set({ published: false }).where(eq(s.importItems.id, item.id));
  }
  await db.update(s.importBatches).set({ status: 'undone', undoneAt: new Date() }).where(eq(s.importBatches.id, batchId));
  invalidateCatalog();
  return { undone: items.length, kept };
}
