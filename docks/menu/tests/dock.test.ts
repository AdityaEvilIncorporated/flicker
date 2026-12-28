import { describe, expect, test } from 'vitest';
import { menuDock } from '../api/index';

describe('menu dock', () => {
  test('manifest is valid', () => {
    expect(menuDock.manifest.id).toBe('menu');
  });
});
