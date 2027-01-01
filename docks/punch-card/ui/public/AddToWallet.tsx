import { callServer } from '@flicker/dock-sdk/ui';
import { useState } from 'react';

const BADGE = new URL('./add-to-google-wallet.svg', import.meta.url).href;

/** An iPad says that it is a Mac, and has a screen to touch. */
const isApple = () =>
  /iPhone|iPad|iPod/.test(navigator.userAgent) ||
  (navigator.userAgent.includes('Macintosh') && navigator.maxTouchPoints > 1);

/** Google's own button, which must look like this. It leads to Google, where the guest agrees. */
export function AddToWallet({ path }: { path: string }) {
  const [state, setState] = useState<'ready' | 'busy' | 'failed'>('ready');
  if (isApple()) return null;
  const add = async () => {
    setState('busy');
    try {
      const { url } = await callServer<{ url: string | null }>(`${path}/wallet`);
      if (url === null) {
        setState('failed');
        return;
      }
      window.location.assign(url);
      // Back from Google, the page may still be as it was left.
      setState('ready');
    } catch {
      setState('failed');
    }
  };
  return (
    <div className="flex flex-col items-center gap-2 py-2">
      <button type="button" disabled={state === 'busy'} onClick={() => void add()}>
        <img src={BADGE} alt="Add to Google Wallet" className="h-12 w-auto" />
      </button>
      <p role="status">
        {state === 'failed' && 'Google Wallet did not answer. Try again in a minute.'}
      </p>
    </div>
  );
}
