import type { DockManifest } from '@flicker/dock-sdk';

export const helloManifest = {
  id: 'hello',
  number: 900,
  name: 'Hello Notes',
  screens: ['hello_notes'],
  tables: ['dk_hello_notes'],
  capabilities: {
    provides: ['hello.notes'],
    requires: [],
  },
  requiresDocks: [],
  events: {
    sends: ['hello.note.created', 'hello.note.closed'],
    consumes: [],
  },
  settings: {
    showClosed: {
      label: 'Show closed notes',
      type: 'boolean',
      default: true,
    },
  },
  setupQuestions: [
    {
      key: 'welcomeNote',
      prompt: 'Show a welcome note on first launch?',
      required: false,
    },
  ],
  offline: {
    mode: 'queue',
    qrSupported: false,
  },
  behaviour: {
    alone: 'Creates, lists, and closes simple restaurant notes with no other docks required.',
    whenOff: 'New notes and closures are blocked; existing notes remain readable.',
  },
} as const satisfies DockManifest;
