import { defineDinerUi } from '@flicker/dock-sdk/ui';

export default defineDinerUi({
  id: 'catering',
  // One event's quote: `#/d/catering/quote/<restaurant's code>/<event's code>`.
  screens: [{ path: 'quote', load: () => import('./public/QuoteScreen') }],
});
