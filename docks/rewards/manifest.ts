import type { DockManifest } from '@flicker/dock-sdk';

export const rewardsManifest = {
  id: 'rewards',
  number: 16,
  name: 'Rewards',
  screens: [],
  tables: [
    'dk_rewards_point_rules',
    'dk_rewards_members',
    'dk_rewards_visits',
    'dk_rewards_visit_ends',
    'dk_rewards_lots',
    'dk_rewards_moves',
    'dk_rewards_offers',
    'dk_rewards_offer_terms',
    'dk_rewards_gifts',
    'dk_rewards_picks',
    'dk_rewards_uses',
    'dk_rewards_use_ends',
    'dk_rewards_credit',
  ],
  capabilities: {
    provides: ['rewards.records'],
    requires: [],
  },
  requiresDocks: [],
  usesDocks: ['billing', 'payments', 'orders'],
  events: {
    sends: ['rewards.visit.changed'],
    consumes: ['billing.bill.issued', 'billing.bill.changed', 'payments.bill.paid'],
  },
  settings: {},
  setupQuestions: [],
  offline: {
    mode: 'none',
    qrSupported: false,
  },
  behaviour: {
    alone: 'Staff type the number and the amount of a bill, and see what to take off.',
    whenOff: 'No points are earned and no offer can be used. Guests and points stay readable.',
  },
} as const satisfies DockManifest;
