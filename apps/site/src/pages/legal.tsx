import { PageTitle } from '../parts';
import type { Settings } from '../settings';

/**
 * The words are never written here. A superadmin publishes them in the admin panel, and the Pages
 * Function puts them in place of the `article` below (infra/edge/legal.mjs). This is what shows
 * until then. The release check fails while `data-published` is "no".
 */
function Legal({
  page,
  title,
  email,
}: {
  page: string;
  title: string;
  email?: string | undefined;
}) {
  return (
    <>
      <PageTitle title={title} />
      <article data-legal={page} data-published="no">
        <p>This has not been written yet.</p>
        <p>
          Questions?{' '}
          {email ? (
            <a href={`mailto:${email}`}>{email}</a>
          ) : (
            <a href="/contact">See the contact page</a>
          )}
        </p>
      </article>
    </>
  );
}

export function Privacy({ email }: Settings) {
  return <Legal page="privacy" title="Privacy policy" email={email} />;
}

export function Terms({ email }: Settings) {
  return <Legal page="terms" title="Terms of service" email={email} />;
}

export function Refunds({ email }: Settings) {
  return <Legal page="refunds" title="Refund policy" email={email} />;
}
