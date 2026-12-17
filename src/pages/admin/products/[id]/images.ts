import type { APIRoute } from 'astro';
import { eq, sql as dsql } from 'drizzle-orm';
import { db, schema as s } from '~/db';
import { invalidateCatalog } from '~/lib/catalog';
import { MAX_PHOTOS, saveProductImage } from '~/lib/media';

// One photo per request (the product editor uploads a multi-selection one by one, so each request stays under the
// proxies' 12 MB body limit). The photo is added at the end of the gallery, or becomes the cover if there is none.
// Order, cover and removal are then set by saving the product form.
export const POST: APIRoute = async ({ params, request }) => {
  const id = Number(params.id);
  if (!Number.isInteger(id)) return new Response(null, { status: 404 });
  const [p] = await db.select({ image: s.products.image, gallery: s.products.gallery }).from(s.products).where(eq(s.products.id, id));
  if (!p) return Response.json({ error: 'محصول پیدا نشد.' }, { status: 404 });
  if ((p.image ? 1 : 0) + p.gallery.length >= MAX_PHOTOS) return Response.json({ error: `حداکثر ${MAX_PHOTOS.toLocaleString('fa-IR')} عکس برای هر محصول.` }, { status: 400 });

  const file = (await request.formData().catch(() => null))?.get('image');
  if (!(file instanceof File) || file.size === 0) return Response.json({ error: 'فایلی انتخاب نشده است.' }, { status: 400 });
  let base: string;
  try {
    base = await saveProductImage(id, file);
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : 'ذخیره‌ی عکس انجام نشد.' }, { status: 400 });
  }
  // One statement (both sides read the old row), so uploads finishing together never overwrite each other.
  await db.update(s.products).set({
    image: dsql`coalesce(${s.products.image}, ${base})`,
    gallery: dsql`CASE WHEN ${s.products.image} IS NULL THEN ${s.products.gallery} ELSE array_append(${s.products.gallery}, ${base}) END`,
    updatedAt: new Date(),
  }).where(eq(s.products.id, id));
  invalidateCatalog();
  return Response.json({ base });
};
