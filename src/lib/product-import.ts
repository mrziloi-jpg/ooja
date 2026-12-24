// Bulk product import (Admin › Products › ورود گروهی) from an Excel (.xlsx) or CSV file, e.g. a Google Sheet filled
// with Gemini's help. Rows are checked first (preview), then created as drafts (inactive) for the admin to review.
// Photos are added afterwards on the result page, matched to rows by file name.
import { unzipSync, strFromU8 } from 'fflate';
import { eq } from 'drizzle-orm';
import { db, schema as s } from '~/db';
import type { ProductDetails } from '~/db/schema';
import { categoryTree, invalidateCatalog } from './catalog';
import { listCurrencies, TOMAN, toToman } from './currency';
import { BADGES } from './format';

// ---- Columns. The first row of the sheet holds these keys (English, so Persian text in cells never breaks matching).
export const COLUMNS: { key: string; label: string; required?: boolean; help: string; example: string }[] = [
  { key: 'row_id', label: 'شماره‌ی ردیف', required: true, help: 'عدد یکتا در همین فایل؛ نام عکس‌ها با آن شروع می‌شود (12.jpg، 12-2.jpg)', example: '1' },
  { key: 'name_en', label: 'نام لاتین', required: true, help: 'نام کامل انگلیسی با برند', example: 'The Ordinary Niacinamide 10% + Zinc 1%' },
  { key: 'name_fa', label: 'نام فارسی', required: true, help: 'نام فارسی محصول', example: 'سرم نیاسینامید ۱۰٪ + زینک ۱٪ اوردینری' },
  { key: 'category', label: 'دسته', required: true, help: 'نام یا نامک یک زیردسته از «دسته‌بندی‌ها»', example: 'سرم‌ها' },
  { key: 'currency', label: 'ارز قیمت', required: true, help: 'تومان، دلار یا درهم (IRT، USD، AED)', example: 'دلار' },
  { key: 'size_1', label: 'حجم ۱', required: true, help: 'عنوان حجم', example: '۳۰ میلی‌لیتر' },
  { key: 'price_1', label: 'قیمت ۱', required: true, help: 'قیمت به ارز ستون currency، فقط عدد', example: '12.5' },
  { key: 'compare_at_1', label: 'قیمت قبل از تخفیف ۱', help: 'اختیاری؛ بیشتر از قیمت', example: '' },
  { key: 'stock_1', label: 'موجودی ۱', help: 'عدد؛ خالی = ۰', example: '10' },
  { key: 'size_2', label: 'حجم ۲', help: 'اختیاری', example: '۶۰ میلی‌لیتر' },
  { key: 'price_2', label: 'قیمت ۲', help: '', example: '19' },
  { key: 'compare_at_2', label: 'قیمت قبل از تخفیف ۲', help: '', example: '' },
  { key: 'stock_2', label: 'موجودی ۲', help: '', example: '5' },
  { key: 'tagline', label: 'جمله‌ی کوتاه', help: 'زیر نام در کارت محصول', example: 'شفاف‌کننده، تنظیم چربی' },
  { key: 'kicker', label: 'بالای عنوان', help: 'بالای عنوان صفحه‌ی محصول', example: 'سرم · شفاف‌کننده و تنظیم‌کننده‌ی چربی' },
  { key: 'description', label: 'توضیح', help: '۲ تا ۳ جمله؛ بالای صفحه و توضیح گوگل', example: '' },
  { key: 'what_for', label: 'برای چه کسی و چرا', help: 'پاراگراف‌ها با | جدا', example: '' },
  { key: 'how_to_use', label: 'روش مصرف', help: 'مرحله‌ها با | جدا', example: 'صبح و شب روی پوست تمیز | چند قطره روی کل صورت' },
  { key: 'tips', label: 'نکته‌ها', help: '', example: '' },
  { key: 'good_with', label: 'سازگار با', help: '', example: 'هیالورونیک اسید، سرامید' },
  { key: 'avoid_with', label: 'همراه نکنید با', help: '', example: 'ویتامین C خالص در یک نوبت' },
  { key: 'skin_types', label: 'انواع پوست', help: 'با ، جدا؛ از «انواع پوست» سایت', example: 'چرب، مختلط' },
  { key: 'skin_tags', label: 'برچسب‌های پوست', help: 'متن آزاد برای صفحه‌ی محصول، با ، جدا', example: 'پوست چرب، مستعد آکنه' },
  { key: 'concerns', label: 'نگرانی‌های پوست', help: 'با ، جدا؛ از «نگرانی‌های پوست» سایت', example: 'آکنه و منافذ' },
  { key: 'key_ingredients', label: 'ترکیبات کلیدی', help: 'با ، جدا؛ از واژه‌نامه‌ی سایت', example: 'نیاسینامید' },
  { key: 'inci', label: 'فهرست کامل ترکیبات (INCI)', help: 'همان‌طور که روی بسته آمده', example: '' },
  { key: 'specs', label: 'مشخصات', help: 'هر مورد «عنوان: مقدار»، با | جدا', example: 'حجم: ۳۰ میلی‌لیتر | بافت: سرم آبکی' },
  { key: 'faq_1_q', label: 'سؤال ۱', help: '', example: '' },
  { key: 'faq_1_a', label: 'پاسخ ۱', help: '', example: '' },
  { key: 'faq_2_q', label: 'سؤال ۲', help: '', example: '' },
  { key: 'faq_2_a', label: 'پاسخ ۲', help: '', example: '' },
  { key: 'faq_3_q', label: 'سؤال ۳', help: '', example: '' },
  { key: 'faq_3_a', label: 'پاسخ ۳', help: '', example: '' },
  { key: 'badges', label: 'نشان‌ها', help: 'اختیاری: پرفروش، ترند، جدید، انتخاب تیم', example: 'جدید' },
  { key: 'irc_code', label: 'کد IRC', help: 'اختیاری', example: '' },
  { key: 'shape', label: 'شکل بطری', help: 'برای محصول بدون عکس: قطره‌چکان، تیوپ، ظرف، استیک', example: 'قطره‌چکان' },
  { key: 'source_url', label: 'منبع اطلاعات', help: 'لینک صفحه‌ای که اطلاعات از آن آمده (ذخیره نمی‌شود؛ برای بررسی)', example: 'https://theordinary.com/…' },
];
const KEYS = new Set(COLUMNS.map((c) => c.key));

/** CSV template: UTF-8 with BOM (so Excel shows Persian), header row of keys, one example row. */
export function templateCsv() {
  const cell = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return '﻿' + [COLUMNS.map((c) => c.key), COLUMNS.map((c) => c.example)].map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
}

// ---- Reading files into a grid of strings.

/** RFC 4180 CSV (quotes, doubled quotes, line breaks inside quotes); also accepts ; or tab as the separator. */
export function parseCsv(text: string): string[][] {
  text = text.replace(/^﻿/, '');
  const first = text.split(/\r?\n/, 1)[0] ?? '';
  const sep = [',', ';', '\t'].sort((a, b) => first.split(b).length - first.split(a).length)[0];
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === sep) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

const unescapeXml = (t: string) => t.replace(/&(lt|gt|quot|apos|amp|#(\d+)|#x([0-9a-f]+));/gi, (m, n, d, h) =>
  d ? String.fromCodePoint(Number(d)) : h ? String.fromCodePoint(parseInt(h, 16)) : ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' } as Record<string, string>)[n.toLowerCase()] ?? m);
/** Text of an <si>/<is> element: all its <t> runs joined (rich text is several runs). */
const runs = (xml: string) => [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => unescapeXml(m[1])).join('');
const colIndex = (ref: string) => [...ref.replace(/\d+/g, '')].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;

/** First worksheet of an .xlsx file (Excel, Google Sheets download), read in memory. */
export function parseXlsx(data: Uint8Array): string[][] {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(data, { filter: (f) => f.name === 'xl/sharedStrings.xml' || f.name === 'xl/workbook.xml' || f.name === 'xl/_rels/workbook.xml.rels' || f.name.startsWith('xl/worksheets/sheet') });
  } catch {
    throw new Error('فایل Excel قابل خواندن نیست.');
  }
  const shared = files['xl/sharedStrings.xml'] ? [...strFromU8(files['xl/sharedStrings.xml']).matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => runs(m[1])) : [];
  // The first sheet in workbook order (its file is not always sheet1.xml).
  const wb = files['xl/workbook.xml'] ? strFromU8(files['xl/workbook.xml']) : '';
  const rels = files['xl/_rels/workbook.xml.rels'] ? strFromU8(files['xl/_rels/workbook.xml.rels']) : '';
  const rid = wb.match(/<sheet\b[^>]*r:id="([^"]+)"/)?.[1];
  const target = rid ? rels.match(new RegExp(`Id="${rid}"[^>]*Target="([^"]+)"|Target="([^"]+)"[^>]*Id="${rid}"`)) : null;
  const path = target ? `xl/${(target[1] ?? target[2]).replace(/^\/?xl\//, '')}` : 'xl/worksheets/sheet1.xml';
  const sheet = files[path] ?? files['xl/worksheets/sheet1.xml'];
  if (!sheet) throw new Error('برگه‌ای در فایل Excel پیدا نشد.');
  const rows: string[][] = [];
  for (const r of strFromU8(sheet).matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const row: string[] = [];
    for (const c of r[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = c[1], body = c[2] ?? '';
      const ref = attrs.match(/\br="([A-Z]+\d+)"/)?.[1];
      const type = attrs.match(/\bt="([^"]+)"/)?.[1];
      const v = body.match(/<v>([\s\S]*?)<\/v>/)?.[1];
      const value = type === 's' ? shared[Number(v)] ?? '' : type === 'inlineStr' ? runs(body) : type === 'str' || type === 'b' ? unescapeXml(v ?? '') : unescapeXml(v ?? '');
      row[ref ? colIndex(ref) : row.length] = value;
    }
    rows.push(Array.from(row, (x) => x ?? ''));
  }
  return rows;
}

export function readSheet(name: string, data: Uint8Array): string[][] {
  if (/\.xlsx$/i.test(name) || (data[0] === 0x50 && data[1] === 0x4b)) return parseXlsx(data);
  if (/\.xls$/i.test(name)) throw new Error('فرمت قدیمی .xls پشتیبانی نمی‌شود؛ فایل را با فرمت .xlsx یا CSV ذخیره کنید.');
  return parseCsv(new TextDecoder('utf-8').decode(data));
}

// ---- Checking rows.

const norm = (t: string) => t.normalize('NFC').replace(/ي/g, 'ی').replace(/ك/g, 'ک').replace(/[‌‏‎]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
const toEnDigits = (t: string) => t.replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d))).replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
const number = (t: string) => { const v = toEnDigits(t).replace(/[,٬\s]/g, '').replace('٫', '.'); return v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : NaN; };
const list = (t: string) => t.split(/[,،;؛\n]/).map((x) => x.trim()).filter(Boolean);
const parts = (t: string) => t.split(/\s*\|\s*|\n/).map((x) => x.trim()).filter(Boolean);
const slugify = (v: string) => v.toLowerCase().replace(/%/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 90);
const SHAPES: Record<string, string> = { dropper: 'dropper', tube: 'tube', jar: 'jar', stick: 'stick', 'قطره‌چکان': 'dropper', 'قطره چکان': 'dropper', 'تیوپ': 'tube', 'ظرف': 'jar', 'کاسه‌ای': 'jar', 'استیک': 'stick' };

export type ImportRow = {
  line: number; // line in the file (header = 1)
  rowId: string;
  nameEn: string; nameFa: string; slug: string;
  errors: string[]; warnings: string[];
  sourceUrl: string;
  data?: {
    categoryId: number; categoryName: string; currency: string; currencyName: string;
    variants: { label: string; price: number; compareAt: number | null; stock: number }[];
    values: Record<string, unknown>; concernIds: number[]; ingredientIds: number[];
  };
};

/** Checks every row against the site's categories, currencies and taxonomy. Nothing is written. */
export async function checkRows(grid: string[][]): Promise<{ rows: ImportRow[]; problem?: string }> {
  const [header, ...body] = grid;
  if (!header) return { rows: [], problem: 'فایل خالی است.' };
  const keys = header.map((h) => {
    const k = norm(h).replace(/\s+/g, '_');
    return KEYS.has(k) ? k : COLUMNS.find((c) => norm(c.label) === norm(h))?.key ?? '';
  });
  const missing = COLUMNS.filter((c) => c.required && !keys.includes(c.key)).map((c) => c.key);
  if (missing.length) return { rows: [], problem: `ستون‌های لازم در ردیف اول نیستند: ${missing.join('، ')}. ردیف اول باید نام ستون‌های قالب باشد.` };

  const [cats, currencies, skinTypes, concerns, ingredients, existing] = await Promise.all([
    db.select().from(s.categories), listCurrencies(),
    db.select().from(s.skinTypes).where(eq(s.skinTypes.archived, false)),
    db.select().from(s.concerns).where(eq(s.concerns.archived, false)),
    db.select().from(s.ingredients).where(eq(s.ingredients.archived, false)),
    db.select({ slug: s.products.slug }).from(s.products),
  ]);
  const leaves = categoryTree(cats).flatMap(({ main, subs }) => (subs.length ? subs : [main]));
  const taken = new Set(existing.map((x) => x.slug));
  const seenIds = new Set<string>();
  const find = <T,>(items: T[], name: string, keysOf: (x: T) => string[]) => items.find((x) => keysOf(x).some((k) => norm(k) === norm(name)));
  const badgeByLabel = Object.fromEntries(Object.entries(BADGES).flatMap(([k, [label]]) => [[norm(label), k], [k, k]]));

  const rows: ImportRow[] = [];
  body.forEach((cells, i) => {
    const v = (k: string) => (cells[keys.indexOf(k)] ?? '').trim();
    if (!cells.some((c) => c.trim())) return; // blank line
    const r: ImportRow = { line: i + 2, rowId: toEnDigits(v('row_id')), nameEn: v('name_en'), nameFa: v('name_fa'), slug: slugify(v('name_en')), errors: [], warnings: [], sourceUrl: v('source_url') };
    rows.push(r);
    const err = (m: string) => r.errors.push(m), warn = (m: string) => r.warnings.push(m);

    if (!/^\d{1,6}$/.test(r.rowId)) err('row_id باید عدد باشد.');
    else if (seenIds.has(r.rowId)) err(`row_id ${r.rowId} تکراری است.`);
    seenIds.add(r.rowId);
    if (!r.nameEn || !r.nameFa) err('نام لاتین و نام فارسی لازم است.');
    if (!r.slug) err('نام لاتین باید حروف لاتین داشته باشد.');
    else if (taken.has(r.slug)) err(`محصولی با همین نام لاتین قبلاً در سایت هست (${r.slug}).`);
    else taken.add(r.slug);

    const cat = find(leaves, v('category'), (c) => [c.name, c.slug]);
    if (!cat) err(`دسته‌ی «${v('category')}» پیدا نشد (باید یک زیردسته باشد).`);
    // Exact code / name / symbol, the usual short names (دلار، درهم، تومان), or the start of a name (e.g. "دلار" for "دلار آمریکا").
    const curText = v('currency');
    const ALIASES: Record<string, string> = { 'تومان': TOMAN, 'toman': TOMAN, 'irr': TOMAN, 'ریال': TOMAN, 'دلار': 'USD', 'dollar': 'USD', 'درهم': 'AED', 'dirham': 'AED' };
    const cur = find(currencies, curText, (c) => [c.code, c.name, c.symbol])
      ?? currencies.find((c) => c.code === ALIASES[norm(curText)])
      ?? (norm(curText).length >= 3 ? currencies.find((c) => norm(c.name).startsWith(norm(curText))) : undefined);
    if (!cur) err(`ارز «${curText}» پیدا نشد (تومان، دلار یا درهم).`);
    else if (cur.code !== TOMAN && !cur.rate) err(`نرخ ${cur.name} ثبت نشده است.`);

    const variants: { label: string; price: number; compareAt: number | null; stock: number }[] = [];
    for (const n of [1, 2]) {
      const label = v(`size_${n}`), price = number(v(`price_${n}`)), compareAt = number(v(`compare_at_${n}`)), stock = number(v(`stock_${n}`));
      if (!label && price === null) continue;
      if (!label || !price || Number.isNaN(price) || price <= 0) { err(`حجم ${n}: عنوان و قیمت (عدد مثبت) لازم است.`); continue; }
      if (compareAt !== null && (Number.isNaN(compareAt) || compareAt <= price)) err(`حجم ${n}: قیمت قبل از تخفیف باید بیشتر از قیمت باشد.`);
      if (stock !== null && (Number.isNaN(stock) || stock < 0 || !Number.isInteger(stock))) err(`حجم ${n}: موجودی باید عدد صحیح باشد.`);
      variants.push({ label, price, compareAt: compareAt && !Number.isNaN(compareAt) ? compareAt : null, stock: stock && !Number.isNaN(stock) ? stock : 0 });
    }
    if (!variants.length) err('حداقل یک حجم با قیمت لازم است.');
    else if (variants.every((x) => x.stock === 0)) warn('موجودی صفر است؛ محصول «ناموجود» نشان داده می‌شود.');

    const pick = <T extends { id?: number },>(col: string, items: T[], keysOf: (x: T) => string[], what: string) => list(v(col)).flatMap((name) => {
      const hit = find(items, name, keysOf);
      if (!hit) warn(`${what} «${name}» در سایت نیست و نادیده گرفته شد (از دکمه‌ی «+ جدید» در فرم محصول اضافه کنید).`);
      return hit ? [hit] : [];
    });
    const skins = pick('skin_types', skinTypes, (x) => [x.name, x.slug], 'نوع پوست').map((x) => x.slug);
    const concernIds = pick('concerns', concerns, (x) => [x.name, x.slug], 'نگرانی').map((x) => x.id);
    const ingredientIds = pick('key_ingredients', ingredients, (x) => [x.nameFa, x.nameEn, x.slug], 'ترکیب').map((x) => x.id);
    const badges = list(v('badges')).flatMap((b) => {
      const k = badgeByLabel[norm(b)];
      if (!k) warn(`نشان «${b}» شناخته نشد.`);
      return k ? [k] : [];
    });
    const shapeRaw = v('shape');
    const shape = shapeRaw ? SHAPES[norm(shapeRaw)] ?? SHAPES[shapeRaw] : 'dropper';
    if (!shape) warn(`شکل «${shapeRaw}» شناخته نشد؛ قطره‌چکان در نظر گرفته شد.`);
    if (!v('description')) warn('توضیح خالی است.');
    if (!v('inci')) warn('فهرست کامل ترکیبات (INCI) خالی است.');
    if (!r.sourceUrl) warn('منبع اطلاعات (source_url) خالی است؛ اطلاعات را با سایت برند چک کنید.');

    const specs = parts(v('specs')).map((l) => { const [label, ...rest] = l.split(/[:：]/); return { label: label.trim(), value: rest.join(':').trim() }; }).filter((x) => x.label && x.value);
    const faqs = [1, 2, 3].map((n) => ({ q: v(`faq_${n}_q`), a: v(`faq_${n}_a`) })).filter((x) => x.q && x.a);
    const details: ProductDetails = {
      kicker: v('kicker') || undefined,
      skinTags: list(v('skin_tags')),
      specs, whatFor: parts(v('what_for')), steps: parts(v('how_to_use')),
      tips: v('tips') || undefined, compatGood: v('good_with') || undefined, compatAvoid: v('avoid_with') || undefined,
      faqs,
    };
    if (r.errors.length || !cat || !cur) return;
    r.data = {
      categoryId: cat.id, categoryName: cat.name, currency: cur.code, currencyName: cur.name, variants, concernIds, ingredientIds,
      values: {
        slug: r.slug, nameEn: r.nameEn.slice(0, 200), nameFa: r.nameFa.slice(0, 200), categoryId: cat.id,
        tagline: v('tagline') || null, description: v('description') || null, inci: v('inci') || null, ircCode: v('irc_code') || null,
        badges, shape: shape ?? 'dropper', glass: '#FFFFFF', skinTypes: skins, sort: 100, active: false, details, currency: cur.code,
      },
    };
  });
  return { rows };
}

/** Creates the checked rows as inactive products. Returns row_id → product id for the photo step. */
export async function importRows(rows: ImportRow[]) {
  const ready = rows.filter((r) => r.data && !r.errors.length);
  const rates = Object.fromEntries((await listCurrencies()).map((c) => [c.code, c.rate]));
  const created: { rowId: string; id: number; nameEn: string; slug: string }[] = [];
  await db.transaction(async (tx) => {
    for (const r of ready) {
      const d = r.data!;
      const [{ id }] = await tx.insert(s.products).values(d.values as typeof s.products.$inferInsert).returning({ id: s.products.id });
      const foreign = d.currency !== TOMAN;
      await tx.insert(s.variants).values(d.variants.map((x, i) => ({
        productId: id, label: x.label, stock: x.stock, sort: i,
        ...(foreign
          ? { basePrice: x.price, baseCompareAt: x.compareAt, price: toToman(x.price, rates[d.currency]!), compareAt: x.compareAt ? toToman(x.compareAt, rates[d.currency]!) : null }
          : { basePrice: null, baseCompareAt: null, price: Math.round(x.price), compareAt: x.compareAt ? Math.round(x.compareAt) : null }),
      })));
      if (d.concernIds.length) await tx.insert(s.productConcerns).values(d.concernIds.map((concernId) => ({ productId: id, concernId })));
      if (d.ingredientIds.length) await tx.insert(s.productIngredients).values(d.ingredientIds.map((ingredientId) => ({ productId: id, ingredientId })));
      created.push({ rowId: r.rowId, id, nameEn: r.nameEn, slug: r.slug });
    }
  });
  invalidateCatalog();
  return created;
}

