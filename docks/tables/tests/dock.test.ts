import { describe, expect, test } from 'vitest';
import { tablesDock } from '../api/index';

describe('tables dock', () => {
  test('manifest is valid', () => {
    expect(tablesDock.manifest.id).toBe('tables');
  });
});
