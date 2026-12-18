import type { APIRoute } from 'astro';
import { db, schema as s } from '~/db';
import { isUniqueViolation, str } from '~/lib/admin';
import { invalidateCatalog } from '~/lib/catalog';

// "+ new" from the product editor: creates a skin concern, key ingredient or skin type with just the essentials and
// returns it, so the editor can tick it right away. Everything else is filled in later on its own admin page.
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const slugify = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
const fail = (error: string, status = 400) => Response.json({ error }, { status });

export const POST: APIRoute = async ({ request }) => {
  const f = await request.formData().catch(() => null);
  if (!f) return fail('درخواست نامعتبر است.');
  const kind = str(f.get('kind'));
  try {
    if (kind === 'ingredient') {
      const nameFa = str(f.get('nameFa')).slice(0, 80);
      const nameEn = str(f.get('nameEn')).slice(0, 80);
      const does = str(f.get('does')).slice(0, 300);
      const slug = slugify(str(f.get('slug')) || nameEn);
      if (!nameFa || !nameEn || !does) return fail('نام فارسی، نام لاتین و «چه می‌کند» لازم است.');
      if (!slug) return fail('نام لاتین باید حروف لاتین داشته باشد.');
      const [row] = await db.insert(s.ingredients).values({ slug, nameEn, nameFa, does, sort: 100 }).returning({ id: s.ingredients.id });
      invalidateCatalog();
      return Response.json({ value: String(row.id), label: nameFa, edit: `/admin/ingredients/${row.id}` });
    }
    if (kind === 'concern') {
      const name = str(f.get('name')).slice(0, 60);
      const slug = str(f.get('slug')).toLowerCase();
      if (!name) return fail('نام را بنویسید.');
      if (!SLUG.test(slug) || slug.length > 40) return fail('نامک آدرس فقط حروف کوچک لاتین، عدد و خط تیره (مثلاً dark-circles).');
      const [row] = await db.insert(s.concerns).values({ name, slug, sub: str(f.get('sub')).slice(0, 120) || null, sort: 100 }).returning({ id: s.concerns.id });
      invalidateCatalog();
      return Response.json({ value: String(row.id), label: name, edit: '/admin/concerns' });
    }
    if (kind === 'skin') {
      const name = str(f.get('name')).slice(0, 40);
      const slug = str(f.get('slug')).toLowerCase();
      if (!name) return fail('نام را بنویسید.');
      if (!SLUG.test(slug) || slug.length > 30) return fail('شناسه فقط حروف کوچک لاتین، عدد و خط تیره (مثلاً acne-prone).');
      await db.insert(s.skinTypes).values({ name, slug, sort: 100 });
      invalidateCatalog();
      return Response.json({ value: slug, label: name, edit: '/admin/skin-types' });
    }
    return fail('نوع نامعتبر است.');
  } catch (e) {
    if (isUniqueViolation(e)) return fail('این نامک قبلاً استفاده شده است؛ نامک دیگری بنویسید.');
    console.error('[admin] quick add failed', e);
    return fail('ذخیره انجام نشد.', 500);
  }
};
