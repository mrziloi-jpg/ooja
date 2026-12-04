import type { APIRoute } from 'astro';
import { eq } from 'drizzle-orm';
import { db, schema as s } from '~/db';
import { fail, json } from '~/lib/http';
import { parseAnswers } from '~/lib/quiz';
import { archiveCurrentRoutine } from '~/lib/routine-history';

// Saves quiz answers to the logged-in customer's account (skin type, main concern, full answers).
// Guests get 401 and the browser sends them to log in, keeping the answers locally until they return.
export const POST: APIRoute = async ({ request, locals }) => {
  if (!locals.user) return fail('برای ذخیره، وارد حساب شوید.', 401);
  const a = parseAnswers(await request.json().catch(() => null));
  if (!a) return fail('پاسخ‌ها کامل نیست.');
  const next = { quiz: a, skinType: a.sens === 'often' ? 'sensitive' : a.skin, goal: a.concern[0] };
  // The previous routine is kept in the archive (account › my routine), never overwritten.
  const [cur] = await db.select({ id: s.users.id, quiz: s.users.quiz, quizAt: s.users.quizAt, skinType: s.users.skinType, goal: s.users.goal })
    .from(s.users).where(eq(s.users.id, locals.user.id)).limit(1);
  if (cur) await archiveCurrentRoutine(cur, next);
  await db.update(s.users).set({ ...next, quizAt: new Date() }).where(eq(s.users.id, locals.user.id));
  return json({ ok: true });
};
