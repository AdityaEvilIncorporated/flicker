import { describe, expect, it } from 'vitest';
import { decodeFile, readAttendance } from './file';

const india = (text: string) => new Date(`${text}+05:30`).toISOString();

describe('reading the file of a fingerprint machine', () => {
  it('reads a line for each day, with the day first and a night shift', () => {
    const text = [
      'Attendance report,,,',
      'Emp Name,Date,In Time,Out Time',
      'Ravi,28/12/2026,09:02,17:05',
      '"Kiran, S",28/12/2026,5:30 PM,1:10 AM',
      'Asha,28/12/2026,,',
      'Farah,28/12/2026,10:00,',
      'Imran,soon,10:00,11:00',
    ].join('\r\n');
    expect(readAttendance(text)).toEqual({
      entries: [
        { name: 'Ravi', inAt: india('2026-12-28T09:02:00'), outAt: india('2026-12-28T17:05:00') },
        {
          name: 'Kiran, S',
          inAt: india('2026-12-28T17:30:00'),
          outAt: india('2026-12-29T01:10:00'),
        },
        { name: 'Farah', inAt: india('2026-12-28T10:00:00'), outAt: null },
      ],
      skipped: 1,
    });
  });

  it('pairs the single moments that the machine itself saves, in any order', () => {
    const text = [
      ' 7\t2026-12-28 17:01:09\t1\t1\t1\t0',
      ' 7\t2026-12-28 09:00:00\t1\t0\t1\t0',
      ' 7\t2026-12-28 09:01:30\t1\t0\t1\t0',
      ' 7\t2026-12-29 09:10:00\t1\t0\t1\t0',
      ' 7\t2026-12-30 09:20:00\t1\t0\t1\t0',
      ' 12\t2026-12-28 22:00:00\t1\t0\t1\t0',
      ' 12\t2026-12-29 02:30:00\t1\t0\t1\t0',
    ].join('\n');
    expect(readAttendance(text)?.entries).toEqual([
      { name: '7', inAt: india('2026-12-28T09:00:00'), outAt: india('2026-12-28T17:01:09') },
      { name: '7', inAt: india('2026-12-29T09:10:00'), outAt: null },
      { name: '7', inAt: india('2026-12-30T09:20:00'), outAt: null },
      { name: '12', inAt: india('2026-12-28T22:00:00'), outAt: india('2026-12-29T02:30:00') },
    ]);
  });

  it('reads moments under headings, with months in letters or first', () => {
    const letters =
      'User ID;Name;Date/Time;State\n1;Ravi;28-Dec-2026 9:05 AM;In\n1;Ravi;28-Dec-2026 6:00 PM;Out';
    const first = 'Name,Date,Time\nRavi,12/28/2026,09:05\nRavi,12/28/2026,18:00';
    const entry = {
      ...{ name: 'Ravi', inAt: india('2026-12-28T09:05:00') },
      outAt: india('2026-12-28T18:00:00'),
    };
    expect(readAttendance(letters)?.entries).toEqual([entry]);
    expect(readAttendance(first)?.entries).toEqual([entry]);
  });

  it('says so when it is something else', () => {
    expect(readAttendance('Item,Price\nDosa,140')).toBeUndefined();
    expect(readAttendance('')).toBeUndefined();
    expect(decodeFile(new TextEncoder().encode('PK\u0003\u0004'))).toBeUndefined();
  });
});
