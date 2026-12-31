import { TableDrawing, type Picture } from '@flicker/ui';
import type { ReactNode } from 'react';
import { LinkButton, PageTitle, PlainLink } from '../parts';

function State({
  picture,
  title,
  children,
  actions,
}: {
  picture: Picture;
  title: string;
  children: ReactNode;
  actions: ReactNode;
}) {
  return (
    <div className="flex w-full max-w-md flex-col gap-6 lg:py-8">
      <TableDrawing of={picture} className="w-72" />
      <PageTitle title={title}>{children}</PageTitle>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3">{actions}</div>
    </div>
  );
}

export function NotFound() {
  return (
    <State
      picture="missing"
      title="This table isn’t on the floor"
      actions={
        <>
          <LinkButton href="/">Go to the home page</LinkButton>
          <PlainLink href="/help">Help</PlainLink>
        </>
      }
    >
      There is no page at this address. The link may be old or mistyped.
    </State>
  );
}

export function Maintenance({ phone }: { phone?: string | undefined }) {
  return (
    <State
      picture="closed"
      title="Closed for a few minutes"
      // An empty address loads this page again.
      actions={<LinkButton href="">Check now</LinkButton>}
    >
      We are working on the server. Please check again in a few minutes.
      {phone && ` Need help now? Call ${phone}.`}
    </State>
  );
}
