import { callServer, useOnline, useServer, type ScreenProps } from '@flicker/dock-sdk/ui';
import {
  dayInWords,
  Hint,
  NeedsInternet,
  Problem,
  useWork,
  Waiting,
  whatsAppLink,
} from '@flicker/dock-sdk/counter';
import { Button, Empty, Loading, Sheet } from '@flicker/ui';
import { useEffect, useState } from 'react';
import {
  guestHref,
  guestPage,
  isOpen,
  momentText,
  nameOf,
  PATH,
  REASONS,
  type Pass,
} from './model';
import { LINE, LIST, PAGE, Words } from './parts';
import { mealsText, untilText } from './words';

interface Ending {
  readonly guestId: string;
  readonly customerId: string;
  readonly name: string | null;
  readonly hasPhone: boolean;
  readonly agreed: boolean;
  readonly pass: Pass;
}

const nameFor = (one: Ending) => nameOf({ name: one.name, deleted: false });

/** Whose plan is nearly used or over, so that somebody can ask them. */
export default function RenewScreen({ canChange }: ScreenProps) {
  const { data, error, reload } = useServer<{ soon: Ending[]; more: boolean }>(`${PATH}/soon`, {
    live: true,
  });
  const online = useOnline();
  const [asking, setAsking] = useState<Ending>();
  if (!data) {
    return (
      <div className={PAGE}>
        <Waiting error={error} reload={reload} what="the list" />
      </div>
    );
  }
  const groups = [
    { title: 'Ending soon', list: data.soon.filter((one) => isOpen(one.pass)) },
    { title: 'Ended in the last 7 days', list: data.soon.filter((one) => !isOpen(one.pass)) },
  ].filter((group) => group.list.length > 0);
  return (
    <div className={PAGE}>
      <NeedsInternet>No internet. This list may have changed.</NeedsInternet>
      {groups.length === 0 && (
        <Empty title="Nobody to remind">
          A guest shows here with 3 days or 3 meals to go, unless they have another plan.
        </Empty>
      )}
      {groups.map(({ title, list }) => (
        <section key={title} aria-label={title} className="flex flex-col gap-2">
          <h2 className="text-title">{title}</h2>
          <ul className={LIST}>
            {list.map((one) => (
              <li key={one.guestId} className="flex items-center gap-2 pr-4">
                <a href={guestHref(one.guestId)} className={`${LINE} min-w-0`}>
                  <Words name={nameFor(one)} under={<Standing {...one} />} />
                </a>
                {canChange && one.hasPhone && one.agreed && (
                  <Button
                    look="secondary"
                    disabled={!online}
                    aria-label={`Remind ${nameFor(one)}`}
                    onClick={() => setAsking(one)}
                  >
                    Remind
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
      {data.more && <Hint>There are more. These are the ones that end first.</Hint>}
      {asking && (
        <RemindSheet
          ending={asking}
          onClose={() => {
            setAsking(undefined);
            reload();
          }}
        />
      )}
    </div>
  );
}

function Standing({ pass, hasPhone, agreed }: Ending) {
  return (
    <>
      {pass.name}. {isOpen(pass) ? `${mealsText(pass.left)} left. ` : ''}
      {untilText(pass)}
      <span className="block">
        {pass.remindedAt !== null
          ? `Reminder opened ${momentText(pass.remindedAt)}`
          : !hasPhone
            ? 'No phone number'
            : !agreed
              ? 'Has not agreed to messages. Ask them at the counter'
              : null}
      </span>
    </>
  );
}

/** Opens WhatsApp with the words in it. A person presses Send there. */
function RemindSheet({ ending, onClose }: { ending: Ending; onClose: () => void }) {
  const { pass, customerId, guestId, name } = ending;
  const { run } = useWork(REASONS);
  const [id] = useState(() => crypto.randomUUID());
  const [to, setTo] = useState<{ phone: string; restaurant: string; page: string }>();
  const [problem, setProblem] = useState<string>();
  useEffect(() => {
    void run(async () => {
      const [{ phone }, { place, guest }] = await Promise.all([
        callServer<{ phone: string | null }>(`/api/customers/${customerId}/phone`, {
          ...{ method: 'POST', body: {} },
        }),
        callServer<{ place: string; guest: string }>(`${PATH}/guests/${guestId}/link`, {
          ...{ method: 'POST', body: {} },
        }),
      ]);
      if (phone === null) return setProblem('There is no number any more.');
      const { restaurant } = await callServer<{ restaurant: { name: string } }>(
        `/api/public/${place}`,
      );
      setTo({ phone, restaurant: restaurant.name, page: guestPage(place, guest) });
    }, setProblem);
    // Once: the sheet is opened anew each time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customerId, guestId]);
  const standing = isOpen(pass)
    ? `has ${mealsText(pass.left)} left, until ${dayInWords(pass.lastDay)}`
    : 'has ended';
  const text =
    to &&
    `Hello${name === null ? '' : ` ${name}`}, your meal plan “${pass.name}” at ${to.restaurant} ${standing}. Would you like another one? Just tell us at the counter. Your plan: ${to.page}`;
  return (
    <Sheet open onClose={onClose} title={`Remind ${nameFor(ending)}`}>
      <Problem text={problem} />
      {!text && !problem && <Loading />}
      {text && (
        <>
          <p className="break-words">{text}</p>
          <a
            href={whatsAppLink(to.phone, text)}
            target="_blank"
            rel="noreferrer"
            onClick={() =>
              // That it was opened is only a note. WhatsApp opens whether it is saved or not.
              void callServer(`${PATH}/passes/${pass.id}/reminded`, {
                ...{ method: 'POST', body: { id } },
              }).catch(() => undefined)
            }
            className="flex min-h-touch items-center justify-center rounded bg-primary px-4 text-label-lg text-on-primary"
          >
            Open WhatsApp
          </a>
          <Hint>You press Send there yourself.</Hint>
        </>
      )}
    </Sheet>
  );
}
