import type { APIRoute } from 'astro';
import { asc } from 'drizzle-orm';
import { db, schema as s } from '~/db';
import type { ProductDetails } from '~/db/schema';
import { traitsOf } from '~/lib/catalog';
import { listCurrencies, TOMAN } from '~/lib/currency';
import { BADGES } from '~/lib/format';
import { COLUMNS } from '~/lib/product-import';

// "دانلود شیت از سایت": the whole catalog in the sheet's columns, so the Google Sheet starts from what the site has
// (sku, prices, stock) and a re-upload of an unchanged sheet changes nothing. Products without a sku get their slug
// in the sku column; the first upload then links it to them.
export const GET: APIRoute = async () => {
  const [products, variants, cats, skinTypes, concerns, ingredients, pc, pi, currencies] = await Promise.all([
    db.select().from(s.products).orderBy(asc(s.products.id)),
    db.select().from(s.variants).orderBy(asc(s.variants.sort), asc(s.variants.id)),
    db.select({ id: s.categories.id, name: s.categories.name, parentId: s.categories.parentId, traits: s.categories.traits }).from(s.categories),
    db.select({ slug: s.skinTypes.slug, name: s.skinTypes.name }).from(s.skinTypes),
    db.select({ id: s.concerns.id, name: s.concerns.name }).from(s.concerns),
    db.select({ id: s.ingredients.id, name: s.ingredients.nameFa }).from(s.ingredients),
    db.select().from(s.productConcerns),
    db.select().from(s.productIngredients),
    listCurrencies(),
  ]);
  const catName = new Map(cats.map((c) => [c.id, c.name]));
  const skinName = new Map(skinTypes.map((x) => [x.slug, x.name]));
  const concernName = new Map(concerns.map((x) => [x.id, x.name]));
  const ingredientName = new Map(ingredients.map((x) => [x.id, x.name]));
  const curName = Object.fromEntries(currencies.map((c) => [c.code, c.name]));
  const num = (v: string | number | null) => (v == null ? '' : String(Number(v)));

  const rows = products.map((p) => {
    const d = (p.details ?? {}) as ProductDetails;
    const vs = variants.filter((v) => v.productId === p.id);
    const foreign = p.currency !== TOMAN;
    const size = (n: number) => {
      const v = vs[n - 1];
      if (!v) return {};
      return {
        [`size_${n}`]: v.label,
        [`price_${n}`]: num(foreign ? v.basePrice : v.price),
        [`compare_at_${n}`]: num(foreign ? v.baseCompareAt : v.compareAt),
        [`stock_${n}`]: String(v.stock),
      };
    };
    const faqs = d.faqs ?? [];
    const traits = traitsOf(cats, p.categoryId); // attributes the category does not use stay blank
    const has = (k: 'skin' | 'concern' | 'ingredient', text: string) => (traits.includes(k) ? text : '');
    const cell: Record<string, string> = {
      name_en: p.nameEn, name_fa: p.nameFa,
      category: catName.get(p.categoryId) ?? '',
      currency: curName[p.currency] ?? p.currency,
      ...size(1), ...size(2), ...size(3),
      tagline: p.tagline ?? '', kicker: d.kicker ?? '', description: p.description ?? '',
      what_for: (d.whatFor ?? []).join(' | '), how_to_use: (d.steps ?? []).join(' | '),
      tips: d.tips ?? '', good_with: d.compatGood ?? '', avoid_with: d.compatAvoid ?? '',
      skin_types: has('skin', p.skinTypes.map((x) => skinName.get(x) ?? x).join('، ')),
      skin_tags: has('skin', (d.skinTags ?? []).join('، ')),
      concerns: has('concern', pc.filter((x) => x.productId === p.id).map((x) => concernName.get(x.concernId) ?? '').filter(Boolean).join('، ')),
      key_ingredients: has('ingredient', pi.filter((x) => x.productId === p.id).map((x) => ingredientName.get(x.ingredientId) ?? '').filter(Boolean).join('، ')),
      inci: p.inci ?? '',
      specs: (d.specs ?? []).map((x) => `${x.label}: ${x.value}`).join(' | '),
      faq_1_q: faqs[0]?.q ?? '', faq_1_a: faqs[0]?.a ?? '', faq_2_q: faqs[1]?.q ?? '', faq_2_a: faqs[1]?.a ?? '', faq_3_q: faqs[2]?.q ?? '', faq_3_a: faqs[2]?.a ?? '',
      badges: p.badges.map((b) => BADGES[b]?.[0] ?? b).join('، '),
      irc_code: p.ircCode ?? '', shape: p.shape,
      sku: p.sku ?? p.slug,
      status: p.active ? 'ready' : 'hidden',
      // Sizes after the third are not in the sheet; a note keeps them from looking forgotten.
      ai_notes: vs.length > 3 ? `این محصول ${vs.length} حجم دارد؛ حجم‌های بعد از سوم فقط در سایت ویرایش می‌شوند.` : '',
    };
    return COLUMNS.map((c) => cell[c.key] ?? '');
  });

  const esc = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const csv = '﻿' + [COLUMNS.map((c) => c.key), ...rows].map((r) => r.map(esc).join(',')).join('\r\n') + '\r\n';
  const date = new Date().toISOString().slice(0, 10);
  return new Response(csv, {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="tinted-catalog-${date}.csv"`,
      'cache-control': 'no-store',
    },
  });
};
