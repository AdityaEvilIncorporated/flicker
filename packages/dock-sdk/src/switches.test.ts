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

  test('read-only comes last: whatever stops a dock altogether goes first', () => {
    const flags = {
      emergencyStopped: false,
      approved: true,
      enabled: true,
      dependenciesReady: true,
      readOnly: true,
    };
    expect(resolveDockState(flags)).toBe('read_only');
    expect(resolveDockState({ ...flags, emergencyStopped: true })).toBe('stopped');
    expect(resolveDockState({ ...flags, approved: false })).toBe('unapproved');
    expect(resolveDockState({ ...flags, enabled: false })).toBe('off');
    expect(resolveDockState({ ...flags, dependenciesReady: false })).toBe('missing_dependency');
  });

  test('a dock is read-only with the one it needs, since the earlier moment', () => {
    const menu = makeDock({ id: 'm', number: 1, tables: [] });
    const qr = makeDock({ id: 'q', number: 2, tables: [], requiresDocks: ['m'] });
    const other = makeDock({ id: 'o', number: 3, tables: [] });
    const [early, late] = [new Date('2026-12-01'), new Date('2026-12-08')];
    const states = (m: Date | null, q: Date | null, menuOn = true) =>
      resolveAllDockStates(
        [menu, qr, other],
        [],
        [
          { dockId: 'm', approved: true, enabled: menuOn, readOnlySince: m },
          { dockId: 'q', approved: true, enabled: true, readOnlySince: q },
          { dockId: 'o', approved: true, enabled: true, readOnlySince: null },
        ],
      );
    expect(states(late, null)).toMatchObject({
      states: { m: 'read_only', q: 'read_only', o: 'on' },
      readOnlySince: { m: late, q: late },
    });
    expect(states(late, early).readOnlySince).toEqual({ m: late, q: early });
    expect(states(null, late).states).toEqual({ m: 'on', q: 'read_only', o: 'on' });
    // Switched off, it is off, and what needs it cannot finish anything either.
    expect(states(null, late, false)).toMatchObject({
      states: { m: 'off', q: 'missing_dependency' },
      readOnlySince: {},
    });
    // Nobody can switch a read-only dock on.
    expect(states(late, null).docks.find((d) => d.dockId === 'm')).toMatchObject({
      enabled: false,
      state: 'read_only',
    });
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
