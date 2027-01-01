import type { DockManifest } from '@flicker/dock-sdk';

export const gamesManifest = {
  id: 'games',
  number: 18,
  name: 'Games',
  screens: [],
  tables: [
    'dk_games_terms',
    'dk_games_members',
    'dk_games_bills',
    'dk_games_visits',
    'dk_games_visit_ends',
    'dk_games_cards',
    'dk_games_referrals',
    'dk_games_wins',
    'dk_games_win_ends',
  ],
  capabilities: {
    provides: ['games.records'],
    requires: [],
  },
  requiresDocks: [],
  usesDocks: ['billing', 'payments'],
  events: {
    sends: [],
    consumes: ['billing.bill.changed'],
  },
  settings: {},
  setupQuestions: [],
  offline: {
    mode: 'none',
    qrSupported: false,
  },
  behaviour: {
    alone: 'Staff type the number and the amount of a paid bill, and the guest plays for it.',
    whenOff: 'Nobody can play and no prize is handed over. Prizes and guests stay readable.',
  },
} as const satisfies DockManifest;
