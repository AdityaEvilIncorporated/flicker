/** The pages of this folder and their addresses. Small: the app reads it on every start. */

export const PAGES = {
  '#/records': { page: 'queue', title: 'On this device', back: '#/settings' },
  '#/records/review': { page: 'review', title: 'To check', back: '#/records' },
  '#/records/send': { page: 'send', title: 'Send by QR', back: '#/records' },
  '#/records/scan': { page: 'scan', title: 'Scan QR', back: '#/records' },
  '#/alerts': { page: 'alerts', title: 'Alerts', back: '#/settings' },
  '#/activity': { page: 'activity', title: 'Activity log', back: '#/settings' },
  '#/data': { page: 'data', title: 'Backup and download', back: '#/settings' },
  '#/install': { page: 'install', title: 'Add to home screen', back: '#/settings' },
  '#/update': { page: 'update', title: 'App update', back: '#/settings' },
} as const;

export type RecordsRoute = (typeof PAGES)[keyof typeof PAGES];

export const recordsRoute = (hash: string): RecordsRoute | undefined =>
  Object.hasOwn(PAGES, hash) ? PAGES[hash as keyof typeof PAGES] : undefined;
