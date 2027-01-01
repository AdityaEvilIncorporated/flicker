import type { DockManifest } from '@flicker/dock-sdk';

export const staffManifest = {
  id: 'staff',
  number: 12,
  name: 'Staff',
  screens: [],
  tables: [
    'dk_staff_entries',
    'dk_staff_changes',
    'dk_staff_keys',
    'dk_staff_points',
    'dk_staff_shifts',
    'dk_staff_tips',
    'dk_staff_tip_shares',
    'dk_staff_file_names',
  ],
  capabilities: {
    provides: ['staff.records'],
    requires: [],
  },
  requiresDocks: [],
  events: {
    sends: [],
    consumes: [],
  },
  settings: {
    printedCode: {
      label: 'Also take a printed code, new each day. Weaker, because anyone can photograph it',
      type: 'boolean',
      default: false,
    },
    lateMinutes: {
      label: 'Minutes after the start of a shift until someone counts as late',
      type: 'number',
      default: 10,
    },
  },
  setupQuestions: [],
  offline: {
    mode: 'queue',
    qrSupported: false,
  },
  behaviour: {
    alone: 'Staff check in and out, see their shifts, and the owner shares out tips typed by hand.',
    whenOff: 'Nobody can check in and nothing can be changed. Old hours and tips stay readable.',
  },
} as const satisfies DockManifest;
