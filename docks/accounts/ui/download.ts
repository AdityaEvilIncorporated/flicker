import { callsAreHeld, restaurantHeader } from '@flicker/dock-sdk/ui';
import { ACCOUNTS_PATH } from './model';

/** Saves a file that the server makes. */
export async function download(path: string, body: object): Promise<void> {
  if (callsAreHeld()) throw new Error('No connection');
  const res = await fetch(`${ACCOUNTS_PATH}${path}`, {
    ...{ method: 'POST', credentials: 'same-origin', cache: 'no-store' },
    headers: {
      ...{ 'Content-Type': 'application/json', 'X-Record-Id': crypto.randomUUID() },
      ...restaurantHeader(),
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(String(res.status));
  const given = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1];
  const url = URL.createObjectURL(await res.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = given ?? 'accounts';
  link.click();
  // The browser may still be reading it.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
