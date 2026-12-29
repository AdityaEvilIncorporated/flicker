/**
 * The diner app's address, from the staff app's own. Live, the two are `app.` and `order.` of one
 * name. On a developer's computer they are two ports.
 */
export function menuLink(
  staff: { protocol: string; hostname: string },
  code: string,
  table = '',
): string {
  const host = staff.hostname.startsWith('app.')
    ? `${staff.protocol}//order.${staff.hostname.slice(4)}`
    : staff.hostname.includes('flicker-app')
      ? `${staff.protocol}//${staff.hostname.replace('flicker-app', 'flicker-order')}`
      : `${staff.protocol}//${staff.hostname}:5174`;
  const at = table ? `/t/${encodeURIComponent(table)}` : '';
  return `${host}/#/d/menu/view/${code}${at}`;
}
