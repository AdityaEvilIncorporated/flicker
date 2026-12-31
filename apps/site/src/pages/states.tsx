import { TableDrawing, type Picture } from '@flicker/ui';
import type { ReactNode } from 'react';
import { LinkButton, PageTitle, PlainLink } from '../parts';
import type { Settings } from '../settings';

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

export function MessageSent() {
  return (
    <>
      <PageTitle title="We have your message">
        We read each one ourselves and answer on the number or email you gave.
      </PageTitle>
      <LinkButton href="/" className="self-start">
        Go to the home page
      </LinkButton>
    </>
  );
}

export function MessageNotSent({ phone, email }: Settings) {
  const other = [phone && `call ${phone}`, email && `write to ${email}`].filter(Boolean);
  return (
    <PageTitle title="Your message was not sent">
      Go back to the form, where your words should still be, and check the phone number or email. If
      it still fails, try again in an hour{other.length > 0 && `, or ${other.join(' or ')}`}.
    </PageTitle>
  );
}
