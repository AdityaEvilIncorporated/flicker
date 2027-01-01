import { defineDinerUi } from '@flicker/dock-sdk/ui';

export default defineDinerUi({
  id: 'rewards',
  // One guest's points: `#/d/rewards/wallet/<restaurant's code>/<guest's code>`.
  screens: [{ path: 'wallet', load: () => import('./public/WalletScreen') }],
});
