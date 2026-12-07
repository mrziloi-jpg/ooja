import type { APIRoute } from 'astro';
import { getCatalog } from '~/lib/catalog';

// The public ingredient glossary was removed. Old links (and search results) go to the shop instead:
// /ingredients → /shop, /ingredients/<slug> → the shop filtered by that ingredient.
export const GET: APIRoute = async ({ params, redirect }) => {
  const slug = params.path?.split('/')[0];
  const known = slug && (await getCatalog()).ingredients.some((i) => i.slug === slug);
  return redirect(known ? `/shop?ing=${encodeURIComponent(slug)}` : '/shop', 301);
};
