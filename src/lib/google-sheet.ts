import { createHash } from 'node:crypto';
import { and, eq, inArray, sql as dsql } from 'drizzle-orm';
import { db, schema as s } from '~/db';
import { createBatch } from './catalog-sync';
import { readSheet } from './product-import';
import { getSettings, saveSettings } from './settings';

// The catalog Google Sheet: the admin saves its link once, the panel reads it directly (no download / upload),
// and a job looks every 30 minutes whether it changed since the last review. Nothing is ever published from here:
// "check" only creates a review batch, exactly like uploading the file.

const MAX_BYTES = 5 * 1024 * 1024;
const MAX_ROWS = 500;

/** The CSV export address for a sheet link, or null if it is not a Google Sheets link. Only docs.google.com is ever fetched. */
export function sheetCsvUrl(link: string): string | null {
  let u: URL;
  try { u = new URL(link.trim()); } catch { return null; }
  if (u.protocol !== 'https:' || u.hostname !== 'docs.google.com') return null;
  const gid = (u.hash.match(/gid=(\d+)/) ?? u.search.match(/gid=(\d+)/))?.[1];
  const pub = u.pathname.match(/^\/spreadsheets\/d\/e\/([\w-]+)/);
  if (pub) return `https://docs.google.com/spreadsheets/d/e/${pub[1]}/pub?output=csv${gid ? `&single=true&gid=${gid}` : ''}`;
  const id = u.pathname.match(/^\/spreadsheets\/d\/([\w-]{20,})/);
  if (id) return `https://docs.google.com/spreadsheets/d/${id[1]}/export?format=csv${gid ? `&gid=${gid}` : ''}`;
  return null;
}

const NOT_SHARED = 'گوگل شیت باز نشد. در گوگل شیت: Share › General access › «Anyone with the link» › Viewer را بزنید و دوباره امتحان کنید.';

/** Downloads the sheet as CSV. Throws a Persian message the admin can act on. */
export async function fetchSheet(link: string): Promise<{ data: Uint8Array; hash: string }> {
  const url = sheetCsvUrl(link);
  if (!url) throw new Error('این لینک گوگل شیت نیست. لینک را از نوار آدرس مرورگر، وقتی شیت باز است، کپی کنید.');
  let res: Response;
  try {
    res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(20_000) });
  } catch {
    throw new Error('اتصال به گوگل شیت برقرار نشد؛ چند دقیقه‌ی دیگر دوباره امتحان کنید.');
  }
  // A private sheet answers with Google's sign-in page (HTML) or 401/403/404, not CSV.
  if (!res.ok || !/text\/csv/.test(res.headers.get('content-type') ?? '')) throw new Error(NOT_SHARED);
  const data = new Uint8Array(await res.arrayBuffer());
  if (data.byteLength > MAX_BYTES) throw new Error('شیت بزرگ‌تر از ۵ مگابایت است.');
  return { data, hash: createHash('sha256').update(data).digest('hex') };
}

export type SheetState = { pulledHash?: string; latestHash?: string; checkedAt?: string; pulledAt?: string; batchId?: number; error?: string };

export async function sheetStatus() {
  const st = await getSettings();
  const state = st.catalogSheetState ?? {};
  return { link: st.catalogSheet, state, changed: !!(st.catalogSheet && state.latestHash && state.latestHash !== state.pulledHash) };
}

/** "بررسی تغییرات": reads the sheet and opens a review batch. No batch when nothing in it would change the site. */
export async function pullSheet(userId: number | null): Promise<{ batchId?: number; nothing?: boolean }> {
  const st = await getSettings();
  if (!st.catalogSheet) throw new Error('اول لینک گوگل شیت را ذخیره کنید.');
  const { data, hash } = await fetchSheet(st.catalogSheet);
  // Same sheet as the last check and its review is still open: go back to that review instead of a duplicate.
  const last = st.catalogSheetState ?? {};
  if (hash === last.pulledHash && last.batchId) {
    const [b] = await db.select({ status: s.importBatches.status }).from(s.importBatches).where(eq(s.importBatches.id, last.batchId));
    if (b?.status === 'open') return { batchId: last.batchId };
  }
  const grid = readSheet('sheet.csv', data);
  if (grid.length - 1 > MAX_ROWS) throw new Error(`حداکثر ${MAX_ROWS.toLocaleString('fa-IR')} ردیف در شیت.`);
  const { batchId, problem } = await createBatch('Google Sheet', grid, userId);
  if (problem || !batchId) throw new Error(problem ?? 'خواندن شیت انجام نشد.');
  const now = new Date().toISOString();
  await saveSettings({ catalogSheetState: { pulledHash: hash, latestHash: hash, checkedAt: now, pulledAt: now, batchId } });
  const [{ n }] = await db.select({ n: dsql<number>`count(*)::int` }).from(s.importItems)
    .where(and(eq(s.importItems.batchId, batchId), inArray(s.importItems.kind, ['create', 'update', 'hide', 'error'])));
  if (n === 0) {
    await db.delete(s.importBatches).where(eq(s.importBatches.id, batchId));
    return { nothing: true };
  }
  return { batchId };
}

/** Job: notes whether the sheet changed since the last review (menu badge + notice). Reads only; creates nothing. */
export async function checkSheet() {
  const st = await getSettings();
  if (!st.catalogSheet) return;
  const state: SheetState = { ...(st.catalogSheetState ?? {}), checkedAt: new Date().toISOString() };
  try {
    state.latestHash = (await fetchSheet(st.catalogSheet)).hash;
    delete state.error;
  } catch (e) {
    state.error = e instanceof Error ? e.message : 'خواندن شیت انجام نشد.';
  }
  await saveSettings({ catalogSheetState: state });
}
