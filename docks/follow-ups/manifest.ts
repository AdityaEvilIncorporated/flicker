import type { DockManifest } from '@flicker/dock-sdk';

export const followUpsManifest = {
  id: 'follow-ups',
  number: 17,
  name: 'Follow-ups',
  screens: [],
  tables: [
    'dk_follow_ups_rules',
    'dk_follow_ups_templates',
    'dk_follow_ups_guests',
    'dk_follow_ups_visits',
    'dk_follow_ups_offers',
    'dk_follow_ups_offer_guests',
    'dk_follow_ups_messages',
    'dk_follow_ups_replies',
    'dk_follow_ups_answers',
    'dk_follow_ups_assistants',
    'dk_follow_ups_feedback',
    'dk_follow_ups_stops',
  ],
  capabilities: {
    provides: ['follow-ups.records'],
    requires: [],
  },
  requiresDocks: [],
  usesDocks: ['rewards', 'punch-card', 'menu'],
  events: {
    sends: [],
    consumes: ['rewards.visit.changed', 'punch-card.stamp.changed'],
  },
  settings: {},
  setupQuestions: [],
  offline: {
    mode: 'none',
    qrSupported: false,
  },
  behaviour: {
    alone: 'Staff add guests by hand or from a file, and note when somebody was here.',
    whenOff: 'No message is suggested or sent. Guests, answers and results stay readable.',
  },
} as const satisfies DockManifest;
