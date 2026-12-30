import { Empty } from '@flicker/ui';
import { LinkButton, PageTitle } from '../parts';

export function NotFound() {
  return (
    <>
      <PageTitle title="Page not found">Error 404. There is nothing at this address.</PageTitle>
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
      <Empty title="Down for maintenance">Please try again in a while.</Empty>
      {phone && <p className="text-center">Need help now? Call {phone}.</p>}
      {/* An empty address loads this page again. */}
      <LinkButton href="">Check again</LinkButton>
    </>
  );
}
