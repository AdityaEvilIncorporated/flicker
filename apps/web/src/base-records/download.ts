import { callsAreHeld, restaurantHeader } from '@flicker/dock-sdk/ui';

/** Saves what the server sends as a file. A refusal is an error with the status as its message. */
export async function downloadFile(
  path: string,
  method: 'GET' | 'POST',
  name: string,
): Promise<void> {
  if (callsAreHeld()) throw new Error('No connection');
  const res = await fetch(path, {
    method,
    credentials: 'same-origin',
    cache: 'no-store',
    ...(method === 'POST'
      ? { headers: { 'X-Record-Id': crypto.randomUUID(), ...restaurantHeader() } }
      : {}),
  });
  if (!res.ok) throw new Error(String(res.status));
  const given = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1];
  const url = URL.createObjectURL(await res.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = given ?? name;
  link.click();
  // The browser may still be reading it.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
