/**
 * Chrome offers to install the app once, early, so the offer is kept from the start of the app until
 * someone opens the page for it.
 */
interface InstallOffer extends Event {
  prompt(): Promise<unknown>;
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let offer: InstallOffer | undefined;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());

export function keepInstallOffer(): void {
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    offer = event as InstallOffer;
    changed();
  });
  window.addEventListener('appinstalled', () => {
    offer = undefined;
    changed();
  });
}

export const installOffer = {
  get: () => offer,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
  async show() {
    const shown = offer;
    if (!shown) return;
    // Each offer can be shown once.
    offer = undefined;
    await shown.prompt();
    await shown.userChoice;
    changed();
  },
};
