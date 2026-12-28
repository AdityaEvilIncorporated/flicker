import { describe, expect, test } from 'vitest';
import { cleanJpeg } from '../api/photo';
import { isOnAt } from '../api/rules';
import { testJpeg } from './jpeg';

/** A time in India. */
const india = (text: string) => new Date(`${text}+05:30`);

describe('timed menus', () => {
  const MONDAY = 1;
  const FRIDAY = 5;

  test('a menu is on from its first minute until just before its last, on its days', () => {
    const breakfast = { fromMinute: 7 * 60, toMinute: 11 * 60 + 30, days: [MONDAY] };
    expect(isOnAt(breakfast, india('2026-12-28T06:59:59'))).toBe(false);
    expect(isOnAt(breakfast, india('2026-12-28T07:00:00'))).toBe(true);
    expect(isOnAt(breakfast, india('2026-12-28T11:29:59'))).toBe(true);
    expect(isOnAt(breakfast, india('2026-12-28T11:30:00'))).toBe(false);
    expect(isOnAt(breakfast, india('2026-12-29T08:00:00'))).toBe(false);
  });

  test('the day is the one in India, not in London', () => {
    const early = { fromMinute: 60, toMinute: 120, days: [MONDAY] };
    // 01:30 on Monday in India is still Sunday evening in UTC.
    expect(india('2026-12-28T01:30:00').getUTCDay()).toBe(0);
    expect(isOnAt(early, india('2026-12-28T01:30:00'))).toBe(true);
    expect(isOnAt(early, india('2026-12-29T01:30:00'))).toBe(false);
  });

  test('a menu that runs past midnight belongs to the evening it started on', () => {
    const late = { fromMinute: 22 * 60, toMinute: 2 * 60, days: [FRIDAY] };
    expect(isOnAt(late, india('2027-01-01T21:59:00'))).toBe(false);
    expect(isOnAt(late, india('2027-01-01T22:00:00'))).toBe(true);
    expect(isOnAt(late, india('2027-01-01T23:59:59'))).toBe(true);
    expect(isOnAt(late, india('2027-01-02T00:00:00'))).toBe(true);
    expect(isOnAt(late, india('2027-01-02T01:59:59'))).toBe(true);
    expect(isOnAt(late, india('2027-01-02T02:00:00'))).toBe(false);
    // Saturday evening, and the early hours of Friday.
    expect(isOnAt(late, india('2027-01-02T22:30:00'))).toBe(false);
    expect(isOnAt(late, india('2027-01-01T01:00:00'))).toBe(false);
  });

  test('Saturday night runs into Sunday, and a whole day is possible', () => {
    const saturday = { fromMinute: 23 * 60, toMinute: 60, days: [6] };
    expect(isOnAt(saturday, india('2027-01-03T00:30:00'))).toBe(true);
    const allSunday = { fromMinute: 0, toMinute: 1440, days: [0] };
    expect(isOnAt(allSunday, india('2027-01-03T00:00:00'))).toBe(true);
    expect(isOnAt(allSunday, india('2027-01-03T23:59:59'))).toBe(true);
    expect(isOnAt(allSunday, india('2027-01-04T00:00:00'))).toBe(false);
  });
});

describe('photos', () => {
  const start = Buffer.from([0xff, 0xd8]);
  const segment = (marker: number, body: Buffer | string) => {
    const bytes = Buffer.from(body as string);
    const head = Buffer.from([0xff, marker, 0, 0]);
    head.writeUInt16BE(bytes.length + 2, 2);
    return Buffer.concat([head, bytes]);
  };
  const withSegments = (...segments: Buffer[]) =>
    Buffer.concat([start, ...segments, testJpeg.subarray(2)]);

  test('a real photo comes through as it is', () => {
    expect(cleanJpeg(testJpeg)?.equals(testJpeg)).toBe(true);
  });

  test('its place, comments and anything after its end are taken out', () => {
    const marked = Buffer.concat([
      withSegments(segment(0xe1, 'Exif\0\0GPS 12.97 77.59'), segment(0xfe, 'my kitchen')),
      Buffer.from('<script>alert(1)</script>'),
    ]);
    const clean = cleanJpeg(marked);
    expect(clean?.equals(testJpeg)).toBe(true);
  });

  test('anything that is not one whole, small JPEG is refused', () => {
    const frameAt = testJpeg.indexOf(Buffer.from([0xff, 0xc0]));
    const huge = Buffer.from(testJpeg);
    huge.writeUInt16BE(20_000, frameAt + 5);
    const noFrame = Buffer.from(testJpeg);
    noFrame[frameAt + 1] = 0xe5;
    const bad = {
      empty: Buffer.alloc(0),
      png: Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'),
      html: Buffer.from('<!doctype html><script>alert(1)</script>'),
      'html behind the first bytes': Buffer.concat([start, Buffer.from('<script></script>')]),
      'cut off': testJpeg.subarray(0, testJpeg.length - 2),
      'only a start and an end': Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
      'far too many pixels': huge,
      'no size': noFrame,
      'a segment longer than the file': Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0xff, 0xff, 0, 0]),
      'too heavy': withSegments(segment(0xe0, Buffer.alloc(61_440))),
    };
    for (const [what, bytes] of Object.entries(bad)) {
      expect(cleanJpeg(bytes) === undefined, what).toBe(true);
    }
  });
});
