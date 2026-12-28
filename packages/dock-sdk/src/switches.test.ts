import { describe, expect, test } from 'vitest';
import { defineDock, dockManifestSchema, dockTablePrefix, type DockManifest } from './manifest';
import { resolveAllDockStates, resolveDockState } from './switches';

function validManifest(overrides: Partial<DockManifest> = {}): DockManifest {
  return {
    id: 'alpha',
    number: 100,
    name: 'Alpha Notes',
    screens: ['alpha_list'],
    tables: ['dk_alpha_items'],
    capabilities: { provides: ['alpha.items'], requires: [] },
    requiresDocks: [],
    events: { sends: ['alpha.created'], consumes: [] },
    settings: { enabledByDefault: { label: 'Default on', type: 'boolean', default: true } },
    setupQuestions: [{ key: 'welcome', prompt: 'Show greeting?' }],
    offline: { mode: 'queue', qrSupported: false },
    behaviour: { alone: 'Works standalone.', whenOff: 'Blocks new writes; keeps reads.' },
    ...overrides,
  };
}

function makeDock(overrides: Partial<DockManifest> = {}) {
  return defineDock({
    manifest: validManifest(overrides),
    registerRoutes: () => undefined,
    openItems: async () => [],
  });
}

describe('dock manifest validation', () => {
  test('accepts a valid manifest and computes underscore prefix', () => {
    expect(dockTablePrefix('table-map')).toBe('dk_table_map_');
    expect(dockManifestSchema.parse(validManifest()).id).toBe('alpha');
  });

  test.each(['A & B', 'A < B', 'A > B'])('refuses unsafe dock name %s (L-053)', (name) => {
    expect(() => dockManifestSchema.parse(validManifest({ name }))).toThrow();
  });

  test('refuses reserved dock id switches', () => {
    expect(() => dockManifestSchema.parse(validManifest({ id: 'switches', tables: [] }))).toThrow(
      'reserved',
    );
  });

  test('refuses tables without dk_<id>_ prefix', () => {
    expect(() => dockManifestSchema.parse(validManifest({ tables: ['items'] }))).toThrow();
    expect(() => dockManifestSchema.parse(validManifest({ tables: ['dk_beta_items'] }))).toThrow();
  });

  test('refuses more than 3 setup questions', () => {
    const setupQuestions = [
      { key: 'q1', prompt: 'Q1?' },
      { key: 'q2', prompt: 'Q2?' },
      { key: 'q3', prompt: 'Q3?' },
      { key: 'q4', prompt: 'Q4?' },
    ];
    expect(() => dockManifestSchema.parse(validManifest({ setupQuestions }))).toThrow();
  });

  test('refuses self-dependency in requiresDocks and capabilities', () => {
    expect(() => dockManifestSchema.parse(validManifest({ requiresDocks: ['alpha'] }))).toThrow();
    expect(() =>
      dockManifestSchema.parse(
        validManifest({ capabilities: { provides: ['alpha.x'], requires: ['alpha.x'] } }),
      ),
    ).toThrow();
  });

  test('refuses mismatched setting default type', () => {
    expect(() =>
      dockManifestSchema.parse(
        validManifest({
          settings: { maxItems: { label: 'Max', type: 'number', default: 'ten' } },
        }),
      ),
    ).toThrow();
  });
});

describe('resolveDockState order', () => {
  test('checks emergency stop -> approved -> enabled -> dependencies', () => {
    expect(
      resolveDockState({
        emergencyStopped: true,
        approved: false,
        enabled: false,
        dependenciesReady: false,
      }),
    ).toBe('stopped');
    expect(
      resolveDockState({
        emergencyStopped: false,
        approved: false,
        enabled: true,
        dependenciesReady: true,
      }),
    ).toBe('unapproved');
    expect(
      resolveDockState({
        emergencyStopped: false,
        approved: true,
        enabled: false,
        dependenciesReady: false,
      }),
    ).toBe('off');
    expect(
      resolveDockState({
        emergencyStopped: false,
        approved: true,
        enabled: true,
        dependenciesReady: false,
      }),
    ).toBe('missing_dependency');
    expect(
      resolveDockState({
        emergencyStopped: false,
        approved: true,
        enabled: true,
        dependenciesReady: true,
      }),
    ).toBe('on');
  });

  test('resolves transitive dependencies and fails closed on cycles', () => {
    const a = makeDock({
      id: 'a',
      number: 1,
      tables: [],
      capabilities: { provides: ['cap.a'], requires: ['cap.b'] },
    });
    const b = makeDock({
      id: 'b',
      number: 2,
      tables: [],
      capabilities: { provides: ['cap.b'], requires: [] },
      requiresDocks: ['c'],
    });
    const c = makeDock({
      id: 'c',
      number: 3,
      tables: [],
      capabilities: { provides: [], requires: ['base.auth'] },
    });

    const on = resolveAllDockStates(
      [a, b, c],
      [],
      [
        { dockId: 'a', approved: true, enabled: true },
        { dockId: 'b', approved: true, enabled: true },
        { dockId: 'c', approved: true, enabled: true },
      ],
      { baseCapabilities: ['base.auth'] },
    );
    expect(on.states).toEqual({ a: 'on', b: 'on', c: 'on' });

    const cOff = resolveAllDockStates(
      [a, b, c],
      [],
      [
        { dockId: 'a', approved: true, enabled: true },
        { dockId: 'b', approved: true, enabled: true },
        { dockId: 'c', approved: true, enabled: false },
      ],
      { baseCapabilities: ['base.auth'] },
    );
    expect(cOff.states).toEqual({ a: 'missing_dependency', b: 'missing_dependency', c: 'off' });

    // Mutual cycle fails closed to missing_dependency.
    const x = makeDock({
      id: 'x',
      number: 4,
      tables: [],
      capabilities: { provides: [], requires: [] },
      requiresDocks: ['y'],
    });
    const y = makeDock({
      id: 'y',
      number: 5,
      tables: [],
      capabilities: { provides: [], requires: [] },
      requiresDocks: ['x'],
    });
    const cycle = resolveAllDockStates(
      [x, y],
      [],
      [
        { dockId: 'x', approved: true, enabled: true },
        { dockId: 'y', approved: true, enabled: true },
      ],
    );
    expect(cycle.states).toEqual({ x: 'missing_dependency', y: 'missing_dependency' });
  });
});
