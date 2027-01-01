import type { DockManifest } from '@flicker/dock-sdk';

export const cateringManifest = {
  id: 'catering',
  number: 22,
  name: 'Catering',
  screens: [],
  tables: [
    'dk_catering_events',
    'dk_catering_versions',
    'dk_catering_answers',
    'dk_catering_payments',
  ],
  capabilities: {
    provides: ['catering.money'],
    requires: [],
  },
  requiresDocks: [],
  usesDocks: ['menu'],
  events: {
    sends: [],
    consumes: [],
  },
  settings: {},
  setupQuestions: [],
  offline: {
    mode: 'none',
    qrSupported: false,
  },
  behaviour: {
    alone: 'Dishes and prices are typed into the quote. With Menu on they are suggested.',
    whenOff: 'Nothing new is quoted or agreed. Events, sheets and payments stay readable.',
  },
} as const satisfies DockManifest;
