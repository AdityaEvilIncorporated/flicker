import { describe, expect, test } from 'vitest';
import { rememberBriefly } from './recent';

describe('rememberBriefly', () => {
  test('requests sent together share one lookup, and a failed one is tried again', async () => {
    const remember = rememberBriefly(() => 0);
    let lookups = 0;
    const broken = () => {
      lookups += 1;
      return Promise.reject(new Error('no database'));
    };
    const together = await Promise.allSettled([remember('a', broken), remember('a', broken)]);
    expect(together.map((r) => r.status)).toEqual(['rejected', 'rejected']);
    expect(lookups).toBe(1);

    const found = () => {
      lookups += 1;
      return Promise.resolve('someone');
    };
    expect(await Promise.all([remember('a', found), remember('a', found)])).toEqual([
      'someone',
      'someone',
    ]);
    expect(await remember('a', found)).toBe('someone');
    expect(lookups).toBe(2);
  });
});
