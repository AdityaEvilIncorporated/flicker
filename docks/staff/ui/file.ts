import { addDays, LONGEST_STAY_MS, momentOf } from '../rules';

/** Reads what a fingerprint machine exports. No two are alike, so it goes by the headings. */

export interface FileEntry {
  readonly name: string;
  readonly inAt: string;
  readonly outAt: string | null;
}
export interface FileRead {
  readonly entries: readonly FileEntry[];
  /** Lines with a name that could not be read. */
  readonly skipped: number;
}

const MINUTE = 60_000;
/** Somebody who was not sure and put their finger on it twice. */
const TWICE_MS = 3 * MINUTE;

export function splitCells(text: string): string[][] {
  const clean = text.replace(/^\uFEFF/, '');
  const firstLine = clean.slice(0, clean.search(/[\r\n]|$/));
  const mark = ['\t', ';', ','].find((one) => firstLine.includes(one)) ?? ',';
  const rows: string[][] = [[]];
  let cell = '';
  let quoted = false;
  const endCell = () => {
    rows.at(-1)?.push(cell.trim());
    cell = '';
  };
  for (let i = 0; i < clean.length; i += 1) {
    const char = clean[i] ?? '';
    if (quoted) {
      if (char !== '"') cell += char;
      else if (clean[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else quoted = false;
    } else if (char === '"' && cell.trim() === '') {
      cell = '';
      quoted = true;
    } else if (char === mark) endCell();
    else if (char === '\n') {
      endCell();
      rows.push([]);
    } else if (char !== '\r') cell += char;
  }
  endCell();
  return rows.filter((row) => row.some((one) => one !== ''));
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DATE = /(?<![\d:])(\d{1,4})[-/. ](\d{1,2}|[a-z]{3,9})[-/. ](\d{4}|\d{2})(?!\d|:)/i;
const TIME = /(?<!\d)(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?\s*([ap])?\.?m?\.?/i;

/** In India the day comes first. A file where that cannot be has the month first. */
function readDate(text: string, monthFirst: boolean): string | undefined {
  const found = DATE.exec(text);
  if (!found) return undefined;
  const [a = '', b = '', c = ''] = found.slice(1);
  const [y, m, day] = a.length === 4 ? [a, b, c] : monthFirst ? [c, a, b] : [c, b, a];
  const year = y.length === 2 ? `20${y}` : y;
  const month = /[a-z]/i.test(m) ? String(MONTHS.indexOf(m.slice(0, 3).toLowerCase()) + 1) : m;
  const date = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
  const time = Date.parse(`${date}T00:00:00Z`);
  // 31 February becomes another day.
  if (Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== date) return undefined;
  return date;
}

/** Seconds after midnight. */
function readClock(text: string): number | undefined {
  const found = TIME.exec(text.replace(DATE, ' '));
  if (!found) return undefined;
  let hour = Number(found[1]);
  const half = found[4]?.toLowerCase();
  if (half === 'p' && hour < 12) hour += 12;
  if (half === 'a' && hour === 12) hour = 0;
  const [minute, second] = [Number(found[2]), Number(found[3] ?? 0)];
  return hour > 23 || minute > 59 || second > 59 ? undefined : hour * 3600 + minute * 60 + second;
}

const HEADS = {
  name: /^(employee|emp|staff|user|person|full)?[ ._-]*name$/,
  id: /^(employee|emp|staff|user|enroll?|ac|person|badge|bio)?[ ._-]*(no|id|code|number|employee|staff)\.?$/,
  date: /^(attendance|att|punch|log|work)?[ ._-]*(date|day)$/,
  in: /^((check|clock|punch|first|time)?[ ._-]*in([ ._-]*(time|punch))?|arrival([ ._-]*time)?)$/,
  out: /^((check|clock|punch|last|time)?[ ._-]*out([ ._-]*(time|punch))?|departure([ ._-]*time)?)$/,
  time: /^(attendance|att|punch|log|date)?[ ._/-]*(and)?[ ._/-]*(time|punch|timestamp)$/,
} as const;
type Head = keyof typeof HEADS;

function headsOf(row: readonly string[]): Partial<Record<Head, number>> {
  const found: Partial<Record<Head, number>> = {};
  for (const [i, cell] of row.entries()) {
    const text = cell.toLowerCase().trim();
    for (const head of Object.keys(HEADS) as Head[]) {
      if (found[head] === undefined && HEADS[head].test(text)) {
        found[head] = i;
        break;
      }
    }
  }
  return found;
}

/** Undefined when it is no list of who came and when. */
export function readAttendance(text: string): FileRead | undefined {
  const rows = splitCells(text);
  const monthFirst = rows.some((row) =>
    row.some((cell) => {
      const found = DATE.exec(cell);
      return found !== null && found[1]?.length !== 4 && Number(found[2]) > 12;
    }),
  );
  const at = (day: string, seconds: number) =>
    new Date(momentOf(day, 0).getTime() + seconds * 1_000);

  for (const [line, row] of rows.slice(0, 15).entries()) {
    const heads = headsOf(row);
    const who = heads.name ?? heads.id;
    if (who === undefined) continue;
    const body = rows.slice(line + 1);
    const cell = (of: readonly string[], head: Head) => of[heads[head] ?? -1] ?? '';
    if (heads.in !== undefined && heads.out !== undefined) return byDay(body, who, cell);
    if (heads.time !== undefined || heads.date !== undefined) {
      return byPunch(body, who, (one) => `${cell(one, 'date')} ${cell(one, 'time')}`);
    }
  }
  // Without headings, as from the machine itself: who, and the moment.
  const first = rows[0];
  const moment = first?.findIndex((one) => readDate(one, monthFirst) !== undefined) ?? -1;
  if (moment < 1) return undefined;
  return byPunch(rows, 0, (one) => `${one[moment] ?? ''} ${one[moment + 1] ?? ''}`);

  function byDay(
    body: readonly string[][],
    who: number,
    cell: (row: readonly string[], head: Head) => string,
  ): FileRead {
    const entries: FileEntry[] = [];
    let skipped = 0;
    for (const row of body) {
      const name = row[who] ?? '';
      const [inText, outText] = [cell(row, 'in'), cell(row, 'out')];
      const [from, to] = [readClock(inText), readClock(outText)];
      // A day off has no times.
      if (name === '' || (from === undefined && to === undefined)) continue;
      const day = readDate(inText, monthFirst) ?? readDate(cell(row, 'date'), monthFirst);
      if (day === undefined || from === undefined) {
        skipped += 1;
        continue;
      }
      const lastDay = readDate(outText, monthFirst);
      const inAt = at(day, from);
      const outAt =
        to === undefined || to === from
          ? null
          : at(lastDay ?? (to > from ? day : addDays(day, 1)), to);
      entries.push({ name, inAt: inAt.toISOString(), outAt: outAt?.toISOString() ?? null });
    }
    return { entries, skipped };
  }

  function byPunch(
    body: readonly string[][],
    who: number,
    momentText: (row: readonly string[]) => string,
  ): FileRead {
    const punches = new Map<string, number[]>();
    let skipped = 0;
    for (const row of body) {
      const name = row[who] ?? '';
      if (name === '') continue;
      const text = momentText(row);
      const [day, seconds] = [readDate(text, monthFirst), readClock(text)];
      if (day === undefined || seconds === undefined) {
        skipped += 1;
        continue;
      }
      punches.set(name, [...(punches.get(name) ?? []), at(day, seconds).getTime()]);
    }
    const entries: FileEntry[] = [];
    for (const [name, times] of punches) {
      let inAt: number | undefined;
      let before = -Infinity;
      const add = (outAt: number | null) => {
        if (inAt === undefined) return;
        const end = outAt === null ? null : new Date(outAt).toISOString();
        entries.push({ name, inAt: new Date(inAt).toISOString(), outAt: end });
        inAt = undefined;
      };
      for (const time of times.toSorted((a, b) => a - b)) {
        if (time - before < TWICE_MS) continue;
        before = time;
        if (inAt !== undefined && time - inAt < LONGEST_STAY_MS) add(time);
        else {
          // Nobody stays that long: they did not check out, and this is the next day.
          add(null);
          inAt = time;
        }
      }
      add(null);
    }
    return { entries, skipped };
  }
}

/** The text of a file, also in the encoding that older Windows programs save. */
export function decodeFile(bytes: Uint8Array): string | undefined {
  // An Excel workbook, or a PDF.
  const start = String.fromCharCode(...bytes.slice(0, 4));
  if (start.startsWith('PK') || start.startsWith('%PDF') || start.startsWith('\u00D0\u00CF')) {
    return undefined;
  }
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  return new TextDecoder().decode(bytes);
}
