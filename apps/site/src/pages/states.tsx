import { Empty } from '@flicker/ui';
import { LinkButton, Notice, PageTitle } from '../parts';

export function NotFound() {
  return (
    <>
      <PageTitle title="This table isn't on the floor">
        Error 404. The link may have moved or expired.
      </PageTitle>
      <LinkButton href="/">Back to home</LinkButton>
      <LinkButton href="/help" look="secondary">
        Open help
      </LinkButton>
    </>
  );
}

export function Maintenance({ phone }: { phone?: string | undefined }) {
  return (
    <>
      <h1 className="sr-only">Scheduled maintenance</h1>
      <Empty title="A short upgrade is under way">We will be back shortly.</Empty>
      {phone && <Notice title="Urgent during a shift?">Call {phone}.</Notice>}
      {/* An empty address loads this page again. */}
      <LinkButton href="">Check again</LinkButton>
    </>
  );
}
