import { defineDock } from '@flicker/dock-sdk';
import { billingManifest } from '../manifest';

export const billingDock = defineDock({
  manifest: billingManifest,
  registerRoutes(app, deps) {
    app.get('/status', (c) => {
      deps.getSession(c);
      return c.json({ dockId: 'billing', state: deps.getState(c) });
    });
  },
  async openItems() {
    return [];
  },
});
