import { expect, test } from 'vitest';
import { birthdaysOn, FIRST_WORDS, fillWords, isQuiet, minuteInIndia, wholeMessage } from './rules';
import { readGuests } from './ui/file';

const restaurant = 'Test Cafe';

test('the words get the names, and read well without one', () => {
  const words = (kind: keyof typeof FIRST_WORDS, name: string | null) =>
    fillWords(FIRST_WORDS[kind], { name, restaurant });
  expect(words('thank_you', 'Meera')).toMatch(/^Hi Meera, thank you for coming to Test Cafe\./);
  expect(words('thank_you', null)).toMatch(/^Hi, thank you/);
  expect(words('birthday', 'Meera')).toMatch(/^Happy birthday, Meera!/);
  expect(words('birthday', null)).toMatch(/^Happy birthday! Best wishes/);
  // A name is never read as a pattern.
  expect(fillWords('{name}', { name: '$& {name}', restaurant })).toBe('$& {name}');
});

test('every message has the way to stop, whatever the template says', () => {
  const text = wholeMessage('Hello', {
    name: null,
    restaurant,
    page: 'https://order.example.com/x',
  });
  expect(text).toBe(
    'Hello\n\nTell us how it was, or stop these messages: https://order.example.com/x',
  );
});

test('hours and birthdays are those of India', () => {
  expect(minuteInIndia(new Date('2026-12-28T18:30:00Z'))).toBe(0);
  const rules = { fromMinute: 540, toMinute: 1260 };
  expect(isQuiet(new Date('2026-12-28T03:29:59Z'), rules)).toBe(true);
  expect(isQuiet(new Date('2026-12-28T03:30:00Z'), rules)).toBe(false);
  expect(isQuiet(new Date('2026-12-28T15:29:59Z'), rules)).toBe(false);
  expect(isQuiet(new Date('2026-12-28T15:30:00Z'), rules)).toBe(true);
  expect(birthdaysOn('2027-02-28')).toEqual(['02-28', '02-29']);
  expect(birthdaysOn('2028-02-28')).toEqual(['02-28']);
  expect(birthdaysOn('2028-02-29')).toEqual(['02-29']);
});

test('a file of guests: columns in any order, and only a clear yes is a yes', () => {
  const { guests, wrong } = readGuests(
    [
      '\uFEFFPhone,Name,Birthday,Agreed',
      '90000 00001,"Rao, Meera",14/05,Yes',
      '+919000000002,Arjun,1990-02-29,no',
      '9000000003,,,',
      '12,Too short,,yes',
      '9000000004,Kiran,31/02,yes',
      '9000000001,Again,,yes',
      '',
    ].join('\r\n'),
  );
  expect(guests).toEqual([
    { name: 'Rao, Meera', phone: '9000000001', birthday: '05-14', agreed: true },
    { name: 'Arjun', phone: '+919000000002', birthday: '02-29', agreed: false },
    { phone: '9000000003', agreed: false },
    // A wrong day is left out, and the guest stays.
    { name: 'Kiran', phone: '9000000004', agreed: true },
  ]);
  expect(wrong).toEqual([5, 7]);
  expect(readGuests('a,b\n1,2')).toEqual({ guests: [], wrong: [], problem: 'no_phone_column' });
  expect(readGuests('Mobile;Name\n9000000001;Meera').guests).toHaveLength(1);
});
