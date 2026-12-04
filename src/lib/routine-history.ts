import { and, desc, eq } from 'drizzle-orm';
import { db, schema as s } from '~/db';
import { parseAnswers, profileTitle } from './quiz';
import { GOALS } from './routine';
import { SKIN_TYPES } from './format';

type Current = { id: number; quiz: unknown; quizAt: Date | null; skinType: string | null; goal: string | null };
type Next = { quiz: unknown; skinType: string | null; goal: string | null };

// Key order independent: Postgres jsonb does not keep the key order the answers were written in.
const stable = (v: unknown): string =>
  Array.isArray(v) ? `[${v.map(stable).join(',')}]`
  : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`).join(',')}}`
  : JSON.stringify(v ?? null);
const same = (a: Current, b: Next) =>
  stable(a.quiz) === stable(b.quiz) && (a.skinType ?? null) === (b.skinType ?? null) && (a.goal ?? null) === (b.goal ?? null);

/** Copies the user's current routine into the archive before it is replaced (skipped if there is none or nothing changes). */
export async function archiveCurrentRoutine(u: Current, next: Next) {
  const hasQuiz = !!parseAnswers(u.quiz);
  if (!hasQuiz && !(u.skinType && u.goal)) return;
  if (same(u, next)) return;
  await db.insert(s.routineHistory).values({
    userId: u.id, quiz: hasQuiz ? u.quiz : null, skinType: u.skinType, goal: u.goal, savedAt: u.quizAt ?? new Date(),
  });
}

/** Archived routines, newest first, with a readable title. */
export async function listRoutineHistory(userId: number) {
  const rows = await db.select().from(s.routineHistory).where(eq(s.routineHistory.userId, userId)).orderBy(desc(s.routineHistory.createdAt)).limit(30);
  return rows.map((r) => {
    const q = parseAnswers(r.quiz);
    const goal = GOALS.find((g) => g.id === r.goal)?.label;
    const title = q ? profileTitle(q) : r.skinType && goal ? `پوست ${SKIN_TYPES[r.skinType] ?? r.skinType}، ${goal}` : 'روتین';
    return { ...r, title, fromQuiz: !!q };
  });
}

export async function getArchivedRoutine(userId: number, id: number) {
  if (!Number.isInteger(id) || id <= 0) return null; // tampered or empty form value
  const [r] = await db.select().from(s.routineHistory).where(and(eq(s.routineHistory.id, id), eq(s.routineHistory.userId, userId))).limit(1);
  return r ?? null;
}
