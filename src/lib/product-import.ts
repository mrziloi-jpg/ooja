// Catalog sheet columns and file reading (Excel .xlsx / CSV) for Admin › Imports. The batch logic (compare with the
// site, checks, publish, undo) is in catalog-sync.ts.
import { unzipSync, strFromU8 } from 'fflate';

// ---- Columns. The first row of the sheet holds these keys (English, so Persian text in cells never breaks matching).
export const COLUMNS: { key: string; label: string; required?: boolean; help: string; example: string }[] = [
  { key: 'row_id', label: 'شماره‌ی ردیف', help: 'برای مرتب بودن شیت؛ اختیاری', example: '1' },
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
  { key: 'size_3', label: 'حجم ۳', help: 'اختیاری', example: '' },
  { key: 'price_3', label: 'قیمت ۳', help: '', example: '' },
  { key: 'compare_at_3', label: 'قیمت قبل از تخفیف ۳', help: '', example: '' },
  { key: 'stock_3', label: 'موجودی ۳', help: '', example: '' },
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
  { key: 'source_url', label: 'منبع اطلاعات', help: 'لینک صفحه‌ای که اطلاعات از آن آمده (برای بررسی)', example: 'https://theordinary.com/…' },
  { key: 'sku', label: 'کد محصول', help: 'یکتا، حروف کوچک لاتین و خط تیره (برند-محصول-حجم)؛ هرگز عوض نشود. خالی = از نام لاتین ساخته می‌شود. نام عکس‌ها با آن شروع می‌شود', example: 'ordinary-niacinamide-10-zinc-30ml' },
  { key: 'status', label: 'وضعیت', help: 'ready = به سایت برود، draft = هنوز نه، hidden = از سایت برداشته شود', example: 'ready' },
  { key: 'confidence', label: 'اطمینان هوش مصنوعی', help: 'بالا، متوسط یا پایین', example: 'بالا' },
  { key: 'ai_notes', label: 'یادداشت هوش مصنوعی', help: 'چه چیزی پیدا نشد یا مطمئن نیست', example: '' },
];
export const KEYS = new Set(COLUMNS.map((c) => c.key));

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

