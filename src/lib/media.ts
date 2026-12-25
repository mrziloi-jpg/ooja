import { randomBytes } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { config } from './config';

/** Most photos a product can have (cover included). */
export const MAX_PHOTOS = 12;
const SIZES = [480, 960, 1600]; // 1600: full-screen zoom on the product page (photos uploaded before it have 480/960 only)
const MAX_BYTES = 10 * 1024 * 1024;
// Checked on the file's content, not the type the browser reports: Windows often sends AVIF (and sometimes WebP)
// with an empty type. sharp reports AVIF as "heif".
const FORMATS = new Set(['jpeg', 'png', 'webp', 'heif', 'avif']);
/** For <input type="file" accept>: types and extensions, so the picker shows AVIF files on Windows too. */
export const IMAGE_ACCEPT = 'image/jpeg,image/png,image/webp,image/avif,.jpg,.jpeg,.png,.webp,.avif';

async function readImage(file: File) {
  if (file.size > MAX_BYTES) throw new Error('حجم تصویر باید کمتر از ۱۰ مگابایت باشد.');
  const input = Buffer.from(await file.arrayBuffer());
  const meta = await sharp(input).metadata().catch(() => null);
  // iPhone HEIC photos are HEIF with HEVC compression, which this server's image library can't decode.
  if (meta?.format === 'heif' && meta.compression === 'hevc') throw new Error('عکس HEIC آیفون پشتیبانی نمی‌شود؛ در تنظیمات دوربین «Most Compatible» را بزنید یا عکس را JPG ذخیره کنید.');
  if (!meta?.width || !meta.format || !FORMATS.has(meta.format)) throw new Error('فقط تصاویر JPG، PNG، WebP یا AVIF مجاز است.');
  return input;
}

export const mediaRoot = () => path.resolve(config.mediaDir);

/**
 * Converts an uploaded product photo once, at upload time, into AVIF + WebP at 480, 960 and 1600 px wide (4:5, padded with white).
 * Returns the public base path, e.g. "/media/p/12/a1b2c3"; files are "<base>-480.avif", "<base>-960.webp", etc.
 */
export async function saveProductImage(productId: number, file: File): Promise<string> {
  return saveProductPhoto(`p/${productId}`, file);
}

/** Same as saveProductImage, into another folder under /media (import batches use "i/<item id>" before the product exists). */
export async function saveProductPhoto(folder: string, file: File): Promise<string> {
  if (!/^[a-z]\/\d+$/.test(folder)) throw new Error('bad media folder');
  const input = await readImage(file);

  const dir = path.join(mediaRoot(), ...folder.split('/'));
  await mkdir(dir, { recursive: true });
  const name = randomBytes(6).toString('hex');
  for (const w of SIZES) {
    // Padded to 4:5 on white, never cropped: a tall tube or a wide jar keeps its cap and base.
    const base = sharp(input).rotate().resize({ width: w, height: Math.round(w * 1.25), fit: 'contain', background: '#FFFFFF' }).flatten({ background: '#FFFFFF' });
    await base.clone().avif({ quality: 55, effort: 4 }).toFile(path.join(dir, `${name}-${w}.avif`));
    await base.clone().webp({ quality: 78 }).toFile(path.join(dir, `${name}-${w}.webp`));
  }
  return `/media/${folder}/${name}`;
}

/** Deletes every size/format of a previously saved image. Ignores missing files. */
export async function deleteProductImage(base: string | null) {
  if (!base || !/^\/media\/[pi]\//.test(base)) return;
  const rel = base.slice('/media/'.length);
  for (const w of SIZES) for (const ext of ['avif', 'webp']) {
    await rm(path.join(mediaRoot(), `${rel}-${w}.${ext}`), { force: true });
  }
}

const BANNER_SIZES = [800, 1600];

/**
 * Converts an uploaded banner image into AVIF + WebP at 800 and 1600 px wide, keeping its proportions.
 * Returns the public base path, e.g. "/media/b/a1b2c3"; files are "<base>-800.avif", "<base>-1600.webp", etc.
 */
export async function saveBannerImage(file: File): Promise<string> {
  const input = await readImage(file);

  const dir = path.join(mediaRoot(), 'b');
  await mkdir(dir, { recursive: true });
  const name = randomBytes(6).toString('hex');
  for (const w of BANNER_SIZES) {
    const base = sharp(input).rotate().resize({ width: w, withoutEnlargement: true });
    await base.clone().avif({ quality: 55, effort: 4 }).toFile(path.join(dir, `${name}-${w}.avif`));
    await base.clone().webp({ quality: 80 }).toFile(path.join(dir, `${name}-${w}.webp`));
  }
  return `/media/b/${name}`;
}

export async function deleteBannerImage(base: string | null | undefined) {
  if (!base?.startsWith('/media/b/')) return;
  const rel = base.slice('/media/'.length);
  for (const w of BANNER_SIZES) for (const ext of ['avif', 'webp']) {
    await rm(path.join(mediaRoot(), `${rel}-${w}.${ext}`), { force: true });
  }
}
