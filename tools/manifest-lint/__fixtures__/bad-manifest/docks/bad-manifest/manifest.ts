export const badManifest = {
  id: 'bad-manifest',
  number: 30,
  name: 'Food & Drink',
  screens: [],
  tables: ['wrong_prefix_notes'],
  capabilities: { provides: [], requires: [] },
  requiresDocks: ['bad-manifest'],
  events: { sends: [], consumes: [] },
  settings: {},
  setupQuestions: [
    { key: 'q1', prompt: 'One?' },
    { key: 'q2', prompt: 'Two?' },
    { key: 'q3', prompt: 'Three?' },
    { key: 'q4', prompt: 'Four?' },
  ],
  offline: { mode: 'none', qrSupported: false },
  behaviour: { alone: 'Alone.', whenOff: 'Off.' },
};
