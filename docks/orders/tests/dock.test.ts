import { describe, expect, test } from 'vitest';
import { ordersDock } from '../api/index';

describe('orders dock', () => {
  test('manifest is valid', () => {
    expect(ordersDock.manifest.id).toBe('orders');
  });
});
