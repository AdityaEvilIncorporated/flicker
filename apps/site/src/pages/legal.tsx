import { FileWarning } from 'lucide-react';
import { Card, PageTitle } from '../parts';
import type { Settings } from '../settings';

/**
 * Nothing legal is written here until the owner gives the words. Design screens are layout
 * examples and never a source for them. Keep the draft mark until the owner approves.
 */
function Draft({ title, email }: { title: string; email?: string | undefined }) {
  return (
    <>
      <div className="flex gap-3 rounded-md border border-error bg-error-container p-4 text-on-error-container">
        <FileWarning aria-hidden className="size-5 shrink-0" />
        <div>
          <p className="text-title">Draft, not in force</p>
          <p>Nothing on this page is an agreement or a promise.</p>
        </div>
      </div>
      <PageTitle title={title} />
      <Card className="flex flex-col gap-2">
        <p>This has not been written yet.</p>
        <p className="text-on-surface-variant">
          Questions?{' '}
          {email ? (
            <a className="underline" href={`mailto:${email}`}>
              {email}
            </a>
          ) : (
            <a className="underline" href="/contact">
              See the contact page
            </a>
          )}
        </p>
      </Card>
    </>
  );
}

export function Privacy({ email }: Settings) {
  return <Draft title="Privacy policy" email={email} />;
}

export function Terms({ email }: Settings) {
  return <Draft title="Terms of service" email={email} />;
}

export function Refunds({ email }: Settings) {
  return <Draft title="Refund policy" email={email} />;
}
