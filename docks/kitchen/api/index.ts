import { defineDock } from '@flicker/dock-sdk';
import { kitchenManifest } from '../manifest';

export const kitchenDock = defineDock({
  manifest: kitchenManifest,
  registerRoutes(app, deps) {
    app.get('/status', (c) => {
      deps.getSession(c);
      return c.json({ dockId: 'kitchen', state: deps.getState(c) });
    });
  },
  async openItems() {
    return [];
  },
});
