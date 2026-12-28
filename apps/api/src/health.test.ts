import { createLogger } from '@flicker/station';
import { describe, expect, test } from 'vitest';
import { createFaultWatch } from './health';

const START = Date.UTC(2030, 0, 1);

function setup() {
  let at = START;
  const lines: string[] = [];
  const watch = createFaultWatch(createLogger({ write: (l) => lines.push(l) }), () => at);
  return { watch, lines, later: (minutes: number) => (at += minutes * 60_000) };
}

describe('counting faults', () => {
  test('adds up the same fault and names the latest first', () => {
    const { watch, lines, later } = setup();
    const broken = { status: 500, errorCode: 'INTERNAL_ERROR', route: '/api/x/:id' } as const;
    watch.logger.error('http.error', broken);
    later(1);
    watch.logger.error('events.delivery_failed', { dockId: 'menu', eventType: 'menu.changed' });
    later(1);
    watch.logger.error('http.error', broken);
    expect(watch.report()).toEqual({
      since: '2030-01-01T00:00:00.000Z',
      ok: true,
      faults: [
        {
          event: 'http.error',
          errorCode: 'INTERNAL_ERROR',
          route: '/api/x/:id',
          count: 2,
          lastAt: '2030-01-01T00:02:00.000Z',
        },
        {
          event: 'events.delivery_failed',
          dockId: 'menu',
          eventType: 'menu.changed',
          count: 1,
          lastAt: '2030-01-01T00:01:00.000Z',
        },
      ],
    });
    expect(lines).toHaveLength(3);
  });

  test('leaves out refused requests, ordinary lines, and anything the log would leave out', () => {
    const { watch, lines } = setup();
    watch.logger.error('http.error', { status: 401, errorCode: 'PIN_REQUIRED' });
    watch.logger.info('http.request', { status: 200 });
    watch.logger.warn('staff.pin_incorrect');
    expect(watch.report().faults).toEqual([]);
    expect(lines).toHaveLength(3);
    watch.logger.error('events.delivery_failed', {
      dockId: 'Asha 9000012345',
      note: 'Asha',
    } as never);
    expect(JSON.stringify(watch.report())).not.toContain('Asha');
  });

  test('asks for a person after ten faults in ten minutes, and calms down again', () => {
    const { watch, later } = setup();
    for (let i = 0; i < 9; i++) watch.logger.error('events.dispatch_failed');
    expect(watch.report().ok).toBe(true);
    watch.logger.error('events.dispatch_failed');
    expect(watch.report().ok).toBe(false);
    later(10);
    expect(watch.report().ok).toBe(true);
    for (let i = 0; i < 30; i++) {
      later(2);
      watch.logger.error('events.dispatch_failed');
    }
    expect(watch.report().ok).toBe(true);
  });

  test('the pages of one restaurant cannot set off the alarm, those of several can', () => {
    const { watch } = setup();
    const report = (tenantId: string) => {
      for (let i = 0; i < 30; i++)
        watch.screenFault({ tenantId, personId: `owner-of-${tenantId}` }, { eventType: 'crash' });
    };
    report('a');
    expect(watch.report()).toMatchObject({
      ok: true,
      faults: [{ event: 'health.screen_fault', eventType: 'crash', count: 30 }],
    });
    for (const tenantId of ['b', 'c', 'd']) report(tenantId);
    expect(watch.report().ok).toBe(false);
  });

  test('one person with several restaurants cannot set off the alarm', () => {
    const { watch } = setup();
    for (const tenantId of ['a', 'b', 'c', 'd', 'e']) {
      for (let i = 0; i < 30; i++) {
        watch.screenFault({ tenantId, personId: 'one-owner' }, { eventType: 'crash' });
      }
    }
    expect(watch.report().ok).toBe(true);
  });

  test('does not grow without end', () => {
    const { watch } = setup();
    for (let i = 0; i < 300; i++) {
      watch.logger.error('events.delivery_failed', { dockId: `dock-${i}` });
    }
    const { faults } = watch.report();
    expect(faults).toHaveLength(200);
    expect(faults[0]?.dockId).toBe('dock-299');
  });
});
