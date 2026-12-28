/**
 * Copies finished backups to the bucket in Google Storage, as the server's own account, which may
 * add files there and nothing else. Runs after each backup. What could not be copied is tried
 * again the next time. The files are already encrypted.
 */
import { createReadStream } from 'node:fs';
import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';

const FOLDER = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z$/;
const METADATA = process.env.FLICKER_METADATA_ADDRESS ?? 'http://metadata.google.internal';
const STORAGE = process.env.FLICKER_STORAGE_ADDRESS ?? 'https://storage.googleapis.com';
const { FLICKER_BACKUP_DIR: directory, FLICKER_BACKUP_BUCKET: bucket } = process.env;

async function token() {
  const r = await fetch(`${METADATA}/computeMetadata/v1/instance/service-accounts/default/token`, {
    headers: { 'Metadata-Flavor': 'Google' },
    signal: AbortSignal.timeout(10_000),
  });
  if (!r.ok) throw new Error(`Google gave no access: ${r.status}`);
  return (await r.json()).access_token;
}

async function copy(folder, file, access) {
  const path = join(directory, folder, file);
  const query = new URLSearchParams({
    uploadType: 'media',
    name: `${folder}/${file}`,
    // Never replaces a file that is already there.
    ifGenerationMatch: '0',
  });
  const r = await fetch(`${STORAGE}/upload/storage/v1/b/${bucket}/o?${query}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${access}`,
      'Content-Type': 'application/octet-stream',
      'Content-Length': String((await stat(path)).size),
    },
    body: Readable.toWeb(createReadStream(path)),
    duplex: 'half',
    signal: AbortSignal.timeout(20 * 60_000),
  });
  await r.arrayBuffer();
  // 412: it was copied before.
  if (!r.ok && r.status !== 412) throw new Error(`${folder}/${file} was not copied: ${r.status}`);
}

try {
  if (!directory || !bucket)
    throw new Error('FLICKER_BACKUP_DIR or FLICKER_BACKUP_BUCKET is not set');
  const marks = join(directory, '.copied');
  await mkdir(marks, { recursive: true });
  const folders = (await readdir(directory)).filter((name) => FOLDER.test(name)).sort();
  const copied = new Set(await readdir(marks));
  const waiting = folders.filter((name) => !copied.has(name));
  const access = waiting.length ? await token() : '';
  for (const folder of waiting) {
    for (const file of await readdir(join(directory, folder))) await copy(folder, file, access);
    await writeFile(join(marks, folder), '');
    console.log(`Copied ${folder}`);
  }
  for (const name of copied) if (!folders.includes(name)) await rm(join(marks, name));
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
