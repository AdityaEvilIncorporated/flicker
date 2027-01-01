import { callsAreHeld, restaurantHeader } from '@flicker/dock-sdk/ui';
import type { Span } from '../figures';
import { REPORTS_PATH } from './model';

/** Saves the Excel file that the server makes of these days. */
export async function downloadExcel({ fromDay, toDay }: Span): Promise<void> {
  if (callsAreHeld()) throw new Error('No connection');
  const res = await fetch(`${REPORTS_PATH}/excel`, {
    ...{ method: 'POST', credentials: 'same-origin', cache: 'no-store' },
    headers: {
      ...{ 'Content-Type': 'application/json', 'X-Record-Id': crypto.randomUUID() },
      ...restaurantHeader(),
    },
    body: JSON.stringify({ fromDay, toDay }),
  });
  if (!res.ok) throw new Error(String(res.status));
  const given = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1];
  const url = URL.createObjectURL(await res.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = given ?? 'report.xlsx';
  link.click();
  // The browser may still be reading it.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
