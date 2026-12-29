/**
 * Notes how a backup run ended, for the owners' screen. The backup service runs it after every run,
 * also a failed one, and systemd says how it went in SERVICE_RESULT. A line holds a time and yes or
 * no, nothing else: the API reads this file.
 */
import { readFileSync, writeFileSync } from 'node:fs';

const file = process.env.FLICKER_BACKUP_RUNS ?? '/var/lib/flicker-status/runs';
const KEPT = 10;

const before = readFileSync(file, 'utf8').split('\n').filter(Boolean);
const ok = process.env.SERVICE_RESULT === 'success';
const line = `${Math.floor(Date.now() / 1000)} ${ok ? 'ok' : 'failed'}`;
// Written over in place: this user may change the file but may not make one in that folder.
writeFileSync(file, `${[...before, line].slice(-KEPT).join('\n')}\n`);
