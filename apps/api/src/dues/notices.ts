export type Notice =
  | { readonly kind: 'due' | 'reminder'; readonly dueFrom: string; readonly payBy: string }
  | { readonly kind: 'read_only'; readonly dueFrom: string };

const dayText = (day: string) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });

/** An email holds no name and no amount: whoever reads along learns nothing about the restaurant. */
export function noticeText(notice: Notice, name: string): { subject: string; text: string } {
  const due = dayText(notice.dueFrom);
  const open = `Open ${name} and sign in with this email address to see your plan.`;
  if (notice.kind === 'read_only') {
    return {
      subject: `${name}: Your paid features are read-only`,
      text: `You can see and download everything and finish open orders. Nothing new can be saved until the payment due since ${due} is recorded. ${open}`,
    };
  }
  const by = dayText(notice.payBy);
  return {
    subject: notice.kind === 'due' ? `${name}: Payment due` : `${name}: Payment due by ${by}`,
    text: `A payment for your plan was due on ${due}. Please pay by ${by}. After that your paid features are read-only until paid. ${open}`,
  };
}
