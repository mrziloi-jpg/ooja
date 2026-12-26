// Home page banners, editable in Admin › Banners: the hero, the two cards beside it (on phones, all three are the
// slides of one carousel) and the routine strip under the best sellers. Saved values (settings key "banners")
// override these defaults field by field. Art: an uploaded image, or else the bottles of the chosen products.

export type Banner = {
  kicker: string;
  title: string; // line breaks are kept
  cta: string; // button / link text
  link: string; // where the banner and its button go
  cta2: string; // hero only: second button
  link2: string;
  theme: 'light' | 'dark';
  image: string | null; // uploaded image base path (/media/b/<name>), replaces the product art
  products: string[]; // product slugs whose bottles are drawn when there is no image (hero: up to 3, cards: 1–2)
};
export type BannerSlot = 'hero' | 'side1' | 'side2' | 'routine' | 'makeup';

export const BANNER_DEFAULTS: Record<BannerSlot, Banner> = {
  hero: {
    kicker: '', title: 'اول پوست\nبعد آرایش', cta: 'خرید پرفروش‌ها', link: '#shop', cta2: 'ساخت روتین من', link2: '/quiz',
    theme: 'light', image: null, products: ['ceramide-oat-cleanser', 'niacinamide-10-zinc-1', 'retinal-0-1-emulsion'],
  },
  side1: {
    kicker: 'راهنمای شروع', title: 'شروع رتینال، بدون حدس و گمان.', cta: 'مشاهده‌ی محصول', link: '/p/retinal-0-1-emulsion', cta2: '', link2: '',
    theme: 'dark', image: null, products: ['retinal-0-1-emulsion'],
  },
  side2: {
    kicker: 'تازه رسیده', title: 'جدیدترین محصولات', cta: 'خرید', link: '/shop?sort=new', cta2: '', link2: '',
    theme: 'light', image: null, products: [], // none chosen: the newest products are drawn (liveBanner)
  },
  routine: {
    kicker: 'روتین‌ساز · ۶۰ ثانیه', title: 'روتین صبح و شب مخصوص پوست خودت را بساز.', cta: 'شروع تست پوست', link: '/quiz', cta2: '', link2: '',
    theme: 'dark', image: null, products: [],
  },
  makeup: {
    kicker: 'آرایشی · آرایش پوست‌دوست', title: 'وقت درخشش', cta: 'همه‌ی آرایشی‌ها', link: '/shop/makeup', cta2: '', link2: '',
    theme: 'light', image: null, products: [], // none chosen: the newest makeup products
  },
};

export const BANNER_LABELS: Record<BannerSlot, { title: string; note: string; maxProducts: number }> = {
  hero: { title: 'بنر اصلی (هیرو)', note: 'بزرگ‌ترین بنر بالای صفحه؛ در موبایل اسلاید اول', maxProducts: 3 },
  side1: { title: 'کارت کناری بالا', note: 'کنار بنر اصلی؛ در موبایل اسلاید دوم', maxProducts: 2 },
  side2: { title: 'کارت کناری پایین', note: 'کنار بنر اصلی؛ در موبایل اسلاید سوم', maxProducts: 2 },
  routine: { title: 'نوار روتین‌ساز', note: 'نوار زیر پرفروش‌ها (بدون تصویر)', maxProducts: 0 },
  makeup: { title: 'بخش آرایشی', note: 'بلوک آرایشی صفحه‌ی اول، بعد از ترندها: عکس، عنوان و محصولات', maxProducts: 6 },
};

/** Defaults with the saved fields applied (empty text fields fall back to the default). */
export function bannerTexts(saved: Partial<Record<BannerSlot, Partial<Banner>>> | undefined): Record<BannerSlot, Banner> {
  const out = {} as Record<BannerSlot, Banner>;
  for (const slot of Object.keys(BANNER_DEFAULTS) as BannerSlot[]) {
    const d = BANNER_DEFAULTS[slot];
    const s = saved?.[slot] ?? {};
    const text = (k: 'kicker' | 'title' | 'cta' | 'link' | 'cta2' | 'link2') => (typeof s[k] === 'string' ? (s[k] as string) : d[k]);
    out[slot] = {
      kicker: text('kicker'), title: text('title') || d.title, cta: text('cta'), link: text('link') || d.link, cta2: text('cta2'), link2: text('link2'),
      theme: s.theme === 'light' || s.theme === 'dark' ? s.theme : d.theme,
      image: s.image === undefined ? d.image : s.image,
      products: Array.isArray(s.products) ? s.products : d.products,
    };
  }
  return out;
}

/** Only site-relative links, anchors and http(s) URLs are kept. */
export const safeLink = (v: string) => (/^(\/(?!\/)|#|https?:\/\/)\S*$/.test(v) ? v.slice(0, 300) : '');

/** The product slug of a "/p/<slug>" link, or null for any other link. */
export const productSlugOf = (link: string) => {
  const m = link.match(/^\/p\/([^/?#]+)/);
  return m ? decodeURIComponent(m[1]) : null;
};

/**
 * What the home page shows: a link to a hidden or deleted product would be a 404, so it goes to the banner's first
 * product still on sale, else the shop; with no such product to draw (and no image), `fallback` products are drawn.
 */
export function liveBanner(b: Banner, isLive: (slug: string) => boolean, fallback: string[]): Banner {
  const products = b.products.filter(isLive);
  const fix = (link: string) => {
    const slug = productSlugOf(link);
    return slug && !isLive(slug) ? (products[0] ? `/p/${products[0]}` : '/shop') : link;
  };
  return { ...b, link: fix(b.link), link2: b.link2 && fix(b.link2), products: products.length || b.image ? products : fallback };
}
