import type { DockManifest } from '@flicker/dock-sdk';

export const printingManifest = {
  id: 'printing',
  number: 7,
  name: 'Printing',
  screens: [],
  tables: ['dk_printing_printers', 'dk_printing_settings', 'dk_printing_jobs', 'dk_printing_tries'],
  capabilities: {
    provides: ['printing.jobs'],
    requires: [],
  },
  requiresDocks: [],
  usesDocks: [],
  events: {
    sends: [],
    consumes: [],
  },
  settings: {},
  setupQuestions: [],
  offline: {
    mode: 'queue',
    qrSupported: false,
  },
  behaviour: {
    alone: 'Printers can be set up and tested. Other features give it bills and kitchen slips.',
    whenOff: 'Nothing is printed. What was printed before stays readable.',
  },
} as const satisfies DockManifest;
