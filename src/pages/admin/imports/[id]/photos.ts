import type { APIRoute } from 'astro';
import { and, eq, inArray, sql as dsql } from 'drizzle-orm';
import { db, schema as s } from '~/db';
import { deleteProductImage, MAX_PHOTOS, saveProductPhoto } from '~/lib/media';

// One photo per request for an item of an open import batch, found by its sku (the file name's start). Saved under
// /media/i/<item id>/ and added to the product when the item is published.
export const POST: APIRoute = async ({ params, request }) => {
  const batchId = Number(params.id);
  const f = await request.formData().catch(() => null);
  const sku = String(f?.get('sku') ?? '');
  const file = f?.get('image');
  if (!Number.isInteger(batchId) || !sku) return Response.json({ error: 'درخواست نامعتبر است.' }, { status: 400 });
  const [batch] = await db.select({ status: s.importBatches.status }).from(s.importBatches).where(eq(s.importBatches.id, batchId));
  if (batch?.status !== 'open') return Response.json({ error: 'این دسته دیگر باز نیست.' }, { status: 400 });
  const [item] = await db.select().from(s.importItems)
    .where(and(eq(s.importItems.batchId, batchId), eq(s.importItems.sku, sku), inArray(s.importItems.kind, ['create', 'update'])));
  if (!item) return Response.json({ error: `کد «${sku}» در این دسته (جدید یا تغییرکرده) نیست.` }, { status: 404 });
  if (item.published) return Response.json({ error: 'این مورد منتشر شده؛ عکس را از فرم محصول اضافه کنید.' }, { status: 400 });
  if (item.photos.length >= MAX_PHOTOS) return Response.json({ error: `حداکثر ${MAX_PHOTOS.toLocaleString('fa-IR')} عکس.` }, { status: 400 });
  if (!(file instanceof File) || file.size === 0) return Response.json({ error: 'فایلی انتخاب نشده است.' }, { status: 400 });
  let base: string;
  try {
    base = await saveProductPhoto(`i/${item.id}`, file);
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : 'ذخیره‌ی عکس انجام نشد.' }, { status: 400 });
  }
  await db.update(s.importItems).set({ photos: dsql`array_append(${s.importItems.photos}, ${base})` }).where(eq(s.importItems.id, item.id));
  return Response.json({ base, itemId: item.id });
};

// Removes one photo (by its base path) from an unpublished item, before it reaches the product.
export const DELETE: APIRoute = async ({ params, request }) => {
  const batchId = Number(params.id);
  const body = await request.json().catch(() => null);
  const itemId = Number(body?.itemId), base = String(body?.base ?? '');
  if (!Number.isInteger(batchId) || !Number.isInteger(itemId) || !base) return Response.json({ error: 'درخواست نامعتبر است.' }, { status: 400 });
  const [item] = await db.select().from(s.importItems).where(and(eq(s.importItems.id, itemId), eq(s.importItems.batchId, batchId)));
  if (!item || item.published || !item.photos.includes(base)) return Response.json({ error: 'این عکس پیدا نشد.' }, { status: 404 });
  await db.update(s.importItems).set({ photos: item.photos.filter((x) => x !== base) }).where(eq(s.importItems.id, item.id));
  await deleteProductImage(base);
  return Response.json({ ok: true });
};
