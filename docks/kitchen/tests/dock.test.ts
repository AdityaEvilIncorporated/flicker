import { describe, expect, test } from 'vitest';
import { kitchenDock } from '../api/index';

describe('kitchen dock', () => {
  test('manifest is valid', () => {
    expect(kitchenDock.manifest.id).toBe('kitchen');
  });
});
