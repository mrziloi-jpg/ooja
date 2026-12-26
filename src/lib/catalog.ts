import { asc, eq } from 'drizzle-orm';
import { db, sql, schema as s } from '~/db';
import type { ProductDetails } from '~/db/schema';
import { BADGES } from './format';

export type Variant = { id: number; label: string; price: number; compareAt: number | null; stock: number };
export type Product = {
  id: number; slug: string; nameEn: string; nameFa: string; tagline: string | null; blurb: string | null;
  description: string | null; inci: string | null; category: string; categoryName: string; role: string | null;
  /** The main category above `category` (e.g. "skincare" for "serums"); the category itself when it is a main one. */
  mainCategory: string; mainCategoryName: string;
  shape: string; glass: string; image: string | null; gallery: string[]; badges: string[]; rating: number; reviewsCount: number;
  ircCode: string | null; skinTypes: string[]; salesScore: number; details: ProductDetails; sort: number;
  variants: Variant[]; concerns: string[]; ingredients: string[]; minPrice: number; inStock: boolean; updatedAt: Date; createdAt: Date;
  /** Biggest discount (whole percent) among in-stock sizes with a "price before discount"; 0 when not on sale. */
  salePct: number;
  /** Attributes its main category uses (Admin › Categories); lists for the others are left empty. */
  traits: Trait[];
};

/** Product attributes a main category can use; makeup or hair care switch skin ones off. */
export const TRAITS = [['skin', 'نوع پوست'], ['concern', 'نگرانی پوست'], ['ingredient', 'ترکیب کلیدی']] as const;
export type Trait = (typeof TRAITS)[number][0];
/** A category's attributes: its own when it is a main category, else its main category's. */
export function traitsOf(all: Pick<Category, 'id' | 'parentId' | 'traits'>[], categoryId: number): Trait[] {
  const c = all.find((x) => x.id === categoryId);
  const main = c?.parentId != null ? all.find((x) => x.id === c.parentId) : c;
  return (main?.traits ?? TRAITS.map((x) => x[0])) as Trait[];
}

/** Whole-percent discount of one size, or 0 when it has no valid "price before discount". */
export const variantSalePct = (v: Pick<Variant, 'price' | 'compareAt'>) =>
  v.compareAt && v.compareAt > v.price ? Math.round((1 - v.price / v.compareAt) * 100) : 0;
export type Category = typeof s.categories.$inferSelect;
export type Concern = typeof s.concerns.$inferSelect;
export type Ingredient = typeof s.ingredients.$inferSelect;
export type SkinType = typeof s.skinTypes.$inferSelect;
export type CategoryNode = { main: Category; subs: Category[] };
export type Catalog = {
  products: Product[]; bySlug: Map<string, Product>; byId: Map<number, Product>;
  /** Every category, main ones each followed by their subcategories. */
  categories: Category[];
  /** Main categories with their subcategories, in menu order. */
  tree: CategoryNode[];
  /** Categories a product can be filed under: subcategories, and main categories without any. */
  leaves: Category[];
  /** Not archived (archived ones are left out everywhere on the site, also from products' lists). */
  concerns: Concern[]; ingredients: Ingredient[]; skinTypes: SkinType[];
};

/** Orders categories into main categories with their subcategories (by sort, then id). */
export function categoryTree(all: Category[]): CategoryNode[] {
  const order = (a: Category, b: Category) => a.sort - b.sort || a.id - b.id;
  return all.filter((c) => c.parentId == null).sort(order)
    .map((main) => ({ main, subs: all.filter((c) => c.parentId === main.id).sort(order) }));
}

const TTL_MS = 60_000;
let cache: { at: number; data: Promise<Catalog> } | null = null;

async function load(): Promise<Catalog> {
  const [rows, variants, pc, pi, categories, concerns, ingredients, skinTypes] = await Promise.all([
    db.select({ p: s.products, c: s.categories }).from(s.products)
      .innerJoin(s.categories, eq(s.categories.id, s.products.categoryId))
      .where(eq(s.products.active, true)).orderBy(asc(s.products.sort), asc(s.products.id)),
    db.select().from(s.variants).orderBy(asc(s.variants.sort), asc(s.variants.id)),
    sql<{ product_id: number; slug: string }[]>`SELECT pc.product_id, c.slug FROM product_concerns pc JOIN concerns c ON c.id = pc.concern_id WHERE NOT c.archived`,
    sql<{ product_id: number; slug: string }[]>`SELECT pi.product_id, i.slug FROM product_ingredients pi JOIN ingredients i ON i.id = pi.ingredient_id WHERE NOT i.archived`,
    db.select().from(s.categories).orderBy(asc(s.categories.sort)),
    db.select().from(s.concerns).where(eq(s.concerns.archived, false)).orderBy(asc(s.concerns.sort)),
    db.select().from(s.ingredients).where(eq(s.ingredients.archived, false)).orderBy(asc(s.ingredients.sort), asc(s.ingredients.id)),
    db.select().from(s.skinTypes).where(eq(s.skinTypes.archived, false)).orderBy(asc(s.skinTypes.sort), asc(s.skinTypes.id)),
  ]);
  const activeSkins = new Set(skinTypes.map((t) => t.slug));
  const group = <T,>(list: { product_id: number }[], pick: (x: any) => T) => {
    const m = new Map<number, T[]>();
    for (const x of list) (m.get(x.product_id) ?? m.set(x.product_id, []).get(x.product_id)!).push(pick(x));
    return m;
  };
  const vBy = group(variants.map((v) => ({ ...v, product_id: v.productId })), (v) => ({ id: v.id, label: v.label, price: v.price, compareAt: v.compareAt, stock: v.stock }));
  const cBy = group(pc, (x) => x.slug as string);
  const iBy = group(pi, (x) => x.slug as string);

  const tree = categoryTree(categories);
  const mainOf = new Map(tree.flatMap(({ main, subs }) => [main, ...subs].map((c) => [c.id, main] as const)));

  const products: Product[] = rows.map(({ p, c }) => {
    const vs = vBy.get(p.id) ?? [];
    const main = mainOf.get(c.id) ?? c;
    const traits = main.traits as Trait[];
    const details: ProductDetails = p.details ?? {};
    return {
      id: p.id, slug: p.slug, nameEn: p.nameEn, nameFa: p.nameFa, tagline: p.tagline, blurb: p.blurb, description: p.description,
      inci: p.inci, category: c.slug, categoryName: c.name, role: c.role,
      mainCategory: main.slug, mainCategoryName: main.name, shape: p.shape, glass: p.glass, image: p.image, gallery: p.gallery,
      badges: Object.keys(BADGES).filter((b) => p.badges.includes(b)), rating: p.rating, reviewsCount: p.reviewsCount, ircCode: p.ircCode,
      // Attributes the category does not use are dropped here (kept in the database, so switching one back restores it).
      skinTypes: traits.includes('skin') ? p.skinTypes.filter((t) => activeSkins.has(t)) : [],
      salesScore: p.salesScore, details: traits.includes('skin') ? details : { ...details, skinTags: [] }, sort: p.sort, variants: vs,
      concerns: traits.includes('concern') ? cBy.get(p.id) ?? [] : [], ingredients: traits.includes('ingredient') ? iBy.get(p.id) ?? [] : [], traits,
      minPrice: vs.length ? Math.min(...vs.map((v) => v.price)) : 0, inStock: vs.some((v) => v.stock > 0), updatedAt: p.updatedAt, createdAt: p.createdAt,
      salePct: Math.max(0, ...vs.filter((v) => v.stock > 0).map(variantSalePct)),
    };
  }).filter((p) => p.variants.length > 0);

  return {
    products, bySlug: new Map(products.map((p) => [p.slug, p])), byId: new Map(products.map((p) => [p.id, p])),
    categories: tree.flatMap(({ main, subs }) => [main, ...subs]), tree,
    leaves: tree.flatMap(({ main, subs }) => (subs.length ? subs : [main])),
    concerns, ingredients, skinTypes,
  };
}

export function getCatalog(): Promise<Catalog> {
  if (!cache || Date.now() - cache.at > TTL_MS) {
    const data = load();
    cache = { at: Date.now(), data };
    data.catch(() => { cache = null; }); // don't cache failures
  }
  return cache.data;
}

/** Call after any admin change to products, variants, stock or taxonomy. */
export function invalidateCatalog() {
  cache = null;
}

// ---- Shop filtering (pure; runs over the in-memory catalog) ----

/** `main`: fixed main category of a page like /shop/skincare (its own products and its subcategories'). */
export type ShopQuery = { q: string; main: string; cat: string[]; concern: string[]; skin: string[]; ing: string[]; price: string; sort: string; sale: boolean };

export const PRICE_RANGES: [string, string, number, number][] = [
  ['all', 'همه', 0, Infinity],
  ['low', 'زیر ۵۰۰ هزار تومان', 0, 499_999],
  ['mid', '۵۰۰ تا ۸۰۰ هزار تومان', 500_000, 800_000],
  ['high', 'بالای ۸۰۰ هزار تومان', 800_001, Infinity],
];

export function parseShopQuery(u: URL): ShopQuery {
  const list = (k: string) => u.searchParams.getAll(k).flatMap((v) => v.split(',')).filter(Boolean);
  return {
    q: (u.searchParams.get('q') ?? '').trim().slice(0, 80),
    main: '',
    cat: list('cat'), concern: list('concern'), skin: list('skin'), ing: list('ing'),
    price: u.searchParams.get('price') ?? 'all',
    sort: u.searchParams.get('sort') ?? 'rec',
    sale: u.searchParams.get('sale') === '1',
  };
}

const norm = (t: string) => t.toLowerCase().replace(/ي/g, 'ی').replace(/ك/g, 'ک').replace(/‌/g, ' ');

export function matches(p: Product, q: ShopQuery, cat: Catalog, skip?: keyof ShopQuery) {
  if (q.q) {
    const ingNames = p.ingredients.map((slug) => cat.ingredients.find((i) => i.slug === slug)?.nameFa ?? '').join(' ');
    const concernNames = p.concerns.map((slug) => cat.concerns.find((c) => c.slug === slug)?.name ?? '').join(' ');
    const hay = norm(`${p.nameEn} ${p.nameFa} ${p.tagline ?? ''} ${p.categoryName} ${ingNames} ${concernNames}`);
    if (!norm(q.q).split(/\s+/).every((w) => hay.includes(w))) return false;
  }
  if (q.main && p.mainCategory !== q.main) return false;
  if (skip !== 'cat' && q.cat.length && !q.cat.includes(p.category) && !q.cat.includes(p.mainCategory)) return false;
  if (skip !== 'concern' && q.concern.length && !q.concern.some((c) => p.concerns.includes(c))) return false;
  if (skip !== 'skin' && q.skin.length && !q.skin.some((c) => p.skinTypes.includes(c))) return false;
  if (skip !== 'ing' && q.ing.length && !q.ing.some((c) => p.ingredients.includes(c))) return false;
  if (skip !== 'sale' && q.sale && !p.salePct) return false;
  if (skip !== 'price') {
    const r = PRICE_RANGES.find((x) => x[0] === q.price) ?? PRICE_RANGES[0];
    if (p.minPrice < r[2] || p.minPrice > r[3]) return false;
  }
  return true;
}

const SORTS: Record<string, (a: Product, b: Product) => number> = {
  rec: (a, b) => a.sort - b.sort,
  // Newest first; products created in the same moment (e.g. the initial seed) fall back to the newest id.
  new: (a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id - a.id,
  best: (a, b) => b.salesScore - a.salesScore,
  sale: (a, b) => b.salePct - a.salePct,
  rating: (a, b) => b.rating - a.rating,
  low: (a, b) => a.minPrice - b.minPrice,
  high: (a, b) => b.minPrice - a.minPrice,
};

export function filterProducts(cat: Catalog, q: ShopQuery) {
  return cat.products.filter((p) => matches(p, q, cat)).sort(SORTS[q.sort] ?? SORTS.rec);
}
