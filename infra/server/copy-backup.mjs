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
  if (r.ok) return 'copied';
  // The account may not replace files, so for one that is already there Google may answer either.
  if (r.status === 412) return 'there';
  if (r.status === 403) return 'refused';
  throw new Error(`${folder}/${file} was not copied: ${r.status}`);
}

try {
  if (!directory || !bucket) {
    throw new Error('FLICKER_BACKUP_DIR or FLICKER_BACKUP_BUCKET is not set');
  }
  const marks = join(directory, '.copied');
  await mkdir(marks, { recursive: true });
  const folders = (await readdir(directory)).filter((name) => FOLDER.test(name)).sort();
  for (const name of await readdir(marks)) {
    if (!folders.includes(name)) await rm(join(marks, name), { recursive: true });
  }

  const waiting = [];
  for (const folder of folders) {
    await mkdir(join(marks, folder), { recursive: true });
    const done = new Set(await readdir(join(marks, folder)));
    for (const file of await readdir(join(directory, folder))) {
      if (!done.has(file)) waiting.push({ folder, file });
    }
  }

  const access = waiting.length ? await token() : '';
  const mark = ({ folder, file }) => writeFile(join(marks, folder, file), '');
  let copied = 0;
  /** Copies what it can and returns what was refused. One bad file must not hold up the others. */
  const pass = async (items) => {
    const refused = [];
    for (const item of items) {
      try {
        const answer = await copy(item.folder, item.file, access);
        if (answer === 'refused') refused.push(item);
        else await mark(item);
        if (answer === 'copied') copied += 1;
      } catch (e) {
        console.error(e.message);
        process.exitCode = 1;
      }
    }
    return refused;
  };
  // Asked twice, because a refusal can also be a short hiccup at Google.
  const refused = await pass(await pass(waiting));
  console.log(`Copied ${copied} files`);
  for (const item of refused) {
    // Others went through, so the account works, and this one was refused because it is there:
    // it arrived just before an earlier run was cut off. Google never keeps half a file.
    if (copied > 0) await mark(item);
    else {
      console.error(`${item.folder}/${item.file} was refused`);
      process.exitCode = 1;
    }
  }
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
