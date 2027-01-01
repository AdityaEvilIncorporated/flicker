import { Chip, Field } from '@flicker/ui';
import { useState } from 'react';
import { Panel, ReasonButton, Row, Rows } from './parts';
import type { RestaurantPage } from './types';
import { count } from './words';

const PROBLEMS: Record<string, string> = {
  payment: 'WhatsApp has no working payment method for it',
  access: 'We have no access any more. The owner has to connect it again',
  blocked: 'WhatsApp blocked the account',
  name: 'WhatsApp has not approved the name',
  number: 'The number does not work at WhatsApp',
  busy: 'WhatsApp asked us to send less for now',
};

/** The restaurant's own WhatsApp number, and how many messages may go out without staff. */
export function MessageLimit({
  id,
  messages: { limit, sent, number },
  boss,
  onDone,
}: {
  id: string;
  messages: RestaurantPage['messages'];
  boss: boolean;
  onDone: () => void;
}) {
  const [typed, setTyped] = useState(String(limit));
  const next = /^\d{1,6}$/.test(typed.trim()) ? Number(typed) : NaN;
  const ok = next <= 100_000;
  return (
    <Panel title="WhatsApp messages">
      <Rows>
        <Row
          title={limit === 0 ? 'Not allowed' : `${sent} of ${limit} sent this month`}
          text="Follow-ups that go out without staff. The restaurant pays WhatsApp for each"
          end={<Chip status={limit === 0 ? 'overdue' : 'ready'} label={limit === 0 ? 'Off' : 'On'} />}
        />
        {number && (
          <Row
            title={number.name ? `${number.name}, ${number.phone}` : number.phone}
            text={
              number.problem
                ? (PROBLEMS[number.problem] ?? 'Something is wrong at WhatsApp')
                : number.status === 'ready'
                  ? 'The restaurant’s own number'
                  : 'Being set up at WhatsApp'
            }
            end={
              number.problem ? <Chip status="overdue" label="Problem" /> : undefined
            }
          />
        )}
      </Rows>
      {boss && (
        <div className="flex flex-wrap items-end gap-3">
          <Field
            label="Most messages a month"
            inputMode="numeric"
            autoComplete="off"
            maxLength={6}
            value={typed}
            hint="0 stops them at once."
            error={ok ? undefined : 'Type a number up to 100000.'}
            onChange={(e) => setTyped(e.target.value)}
          />
          {ok && next !== limit && (
            <ReasonButton
              label="Change limit"
              path={`restaurants/${id}/messages`}
              body={(reason) => ({ reason, limit: next })}
              done="Limit changed"
              onDone={onDone}
            >
              {next === 0
                ? 'No more messages go out without staff.'
                : `Up to ${count(next, 'message')} a month can go out without staff, once the owner has connected a number.`}
            </ReasonButton>
          )}
        </div>
      )}
    </Panel>
  );
}
