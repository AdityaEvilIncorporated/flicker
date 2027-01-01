/** Reads a list of guests that a restaurant saved from a spreadsheet, as CSV. */

export interface FileGuest {
  readonly name?: string;
  readonly phone: string;
  /** `MM-DD`. */
  readonly birthday?: string;
  readonly agreed: boolean;
}
export interface FileGuests {
  readonly guests: readonly FileGuest[];
  /** Lines of the file, counted from 1, without a number that can be used, or with one a second time. */
  readonly wrong: readonly number[];
  readonly problem?: 'no_phone_column';
}

const COLUMNS = {
  phone: /^(phone|mobile|number|phone number|mobile number|whatsapp|whatsapp number)$/,
  name: /^(name|guest|customer|guest name|customer name)$/,
  birthday: /^(birthday|birth date|date of birth|dob)$/,
  agreed: /^(agreed|agreed to messages|consent|messages)$/,
};

/** Cells of each line. Quotes may hold the mark between cells, and new lines. */
function cellsOf(text: string): { line: number; cells: string[] }[] {
  const first = text.split(/\r?\n/, 1)[0] ?? '';
  const count = (mark: string) => first.split(mark).length;
  const mark = [',', ';', '\t'].reduce((a, b) => (count(b) > count(a) ? b : a));
  const rows: { line: number; cells: string[] }[] = [];
  let [cell, quoted, line] = ['', false, 1];
  let row = { line, cells: [] as string[] };
  const endRow = () => {
    row.cells.push(cell.trim());
    if (row.cells.some((c) => c !== '')) rows.push(row);
    cell = '';
  };
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charAt(i);
    if (c === '\n') line += 1;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else quoted = false;
    } else if (c === '"' && cell.trim() === '') {
      quoted = true;
      cell = '';
    } else if (c === mark) {
      row.cells.push(cell.trim());
      cell = '';
    } else if (c === '\n') {
      endRow();
      row = { line, cells: [] };
    } else if (c !== '\r') cell += c;
  }
  endRow();
  return rows;
}

/** As the server takes it: Indian without a country code, or any with a plus. */
function readPhone(text: string): string | undefined {
  const digits = text.replace(/[\s().\-\p{Cf}\p{Pd}]/gu, '');
  return /^(\+91|91|0)?[2-9]\d{9}$/.test(digits) || /^\+(?!91)[1-9]\d{7,14}$/.test(digits)
    ? digits
    : undefined;
}
/** So that one number written in two ways counts once. */
const sameAs = (phone: string) => phone.replace(/^(\+91|91|0)(?=\d{10}$)/, '');

/** `14/05`, `14-05-1990` and `1990-05-14`. The day comes first, as in India. */
function readBirthday(text: string): string | undefined {
  const iso = /^\d{4}-(\d{1,2})-(\d{1,2})$/.exec(text);
  const usual = /^(\d{1,2})[/.-](\d{1,2})(?:[/.-]\d{2,4})?$/.exec(text);
  const [month, day] = iso ? [iso[1], iso[2]] : usual ? [usual[2], usual[1]] : [];
  if (month === undefined || day === undefined) return undefined;
  // The year 2000 has a 29 February.
  const at = new Date(Date.UTC(2000, Number(month) - 1, Number(day)));
  if (at.getUTCMonth() !== Number(month) - 1 || at.getUTCDate() !== Number(day)) return undefined;
  return at.toISOString().slice(5, 10);
}

export function readGuests(text: string): FileGuests {
  const [head, ...rows] = cellsOf(text.replace(/^\uFEFF/, ''));
  const titles = (head?.cells ?? []).map((c) => c.toLowerCase().replace(/[\s_]+/g, ' '));
  const at = (column: keyof typeof COLUMNS) => titles.findIndex((c) => COLUMNS[column].test(c));
  const [phoneAt, nameAt, birthdayAt, agreedAt] = [
    ...[at('phone'), at('name'), at('birthday'), at('agreed')],
  ] as [number, number, number, number];
  if (phoneAt < 0) return { guests: [], wrong: [], problem: 'no_phone_column' };
  const guests: FileGuest[] = [];
  const wrong: number[] = [];
  const seen = new Set<string>();
  for (const { line, cells } of rows) {
    const phone = readPhone(cells[phoneAt] ?? '');
    if (phone === undefined || seen.has(sameAs(phone))) {
      wrong.push(line);
      continue;
    }
    seen.add(sameAs(phone));
    const name = (cells[nameAt] ?? '').slice(0, 120).trim();
    const birthday = readBirthday(cells[birthdayAt] ?? '');
    guests.push({
      ...(name !== '' ? { name } : {}),
      phone,
      ...(birthday !== undefined ? { birthday } : {}),
      agreed: /^(yes|y|true|1|haan|ha)$/i.test(cells[agreedAt] ?? ''),
    });
  }
  return { guests, wrong };
}
