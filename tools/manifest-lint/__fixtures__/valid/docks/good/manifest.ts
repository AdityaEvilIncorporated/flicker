export const goodManifest = {
  id: 'good',
  number: 10,
  name: 'Good Notes',
  screens: ['good_list'],
  tables: ['dk_good_notes'],
  capabilities: { provides: ['good.notes'], requires: [] },
  requiresDocks: [],
  events: { sends: ['good.created'], consumes: [] },
  settings: { enabled: { label: 'Enabled', type: 'boolean', default: true } },
  setupQuestions: [{ key: 'welcome', prompt: 'Welcome?' }],
  offline: { mode: 'queue', qrSupported: false },
  behaviour: { alone: 'Works alone.', whenOff: 'Reads stay open.' },
};
