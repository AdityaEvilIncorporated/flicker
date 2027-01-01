import type { NewText } from '../agreement/texts';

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
  const open = `Open ${name} and sign in with this email address to see your plan and how to pay.`;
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

/** Before trials end. Which features they are is on the plan page. */
export function trialNotice(lastDay: string, name: string): { subject: string; text: string } {
  const day = dayText(lastDay);
  return {
    subject: `${name}: Your trial ends on ${day}`,
    text: `After that, what you tried takes no new work. Everything you saved stays and can be read. To keep it, tell us before that day: we send you the price, and nothing is charged before you agree to it. Open ${name} and sign in with this email address to see your plan.`,
  };
}

const TEXT_NAMES = {
  terms: 'terms of service',
  privacy: 'privacy policy',
  refunds: 'refund policy',
} as const;

/** New texts, with what changed as our team wrote it. It is public, so it may be in an email. */
export function textsNotice(texts: readonly NewText[], name: string) {
  const [first] = texts;
  const names = [...new Set(texts.map((t) => TEXT_NAMES[t.page]))].join(' and ');
  const changes = texts
    .map((t) => `From ${dayText(t.startsOn)}, ${TEXT_NAMES[t.page]}:\n${t.what}`)
    .join('\n\n');
  return {
    subject: `${name}: New ${names} from ${dayText(first?.startsOn ?? '')}`,
    text: `${changes}\n\nOpen ${name} and sign in with this email address to read and accept. Until you do, your staff can go on working.`,
  };
}
