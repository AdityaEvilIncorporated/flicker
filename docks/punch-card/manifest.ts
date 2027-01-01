import type { DockManifest } from '@flicker/dock-sdk';

export const punchCardManifest = {
  id: 'punch-card',
  number: 15,
  name: 'Punch card',
  screens: [],
  tables: [
    'dk_punch_card_rules',
    'dk_punch_card_cards',
    'dk_punch_card_stamps',
    'dk_punch_card_rewards',
    'dk_punch_card_uses',
    'dk_punch_card_taken_back',
  ],
  capabilities: {
    provides: ['punch-card.records'],
    requires: [],
  },
  requiresDocks: [],
  usesDocks: ['orders', 'billing', 'tables'],
  events: {
    sends: ['punch-card.stamp.changed'],
    consumes: [],
  },
  settings: {},
  setupQuestions: [],
  offline: {
    mode: 'queue',
    qrSupported: false,
  },
  behaviour: {
    alone: 'Staff type the bill number that a stamp is for.',
    whenOff: 'No stamp or reward can be given or used. Cards stay readable for staff.',
  },
} as const satisfies DockManifest;
