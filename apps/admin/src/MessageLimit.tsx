import { Chip, Field } from '@flicker/ui';
import { useState } from 'react';
import { Panel, ReasonButton, Row, Rows } from './parts';
import type { RestaurantPage } from './types';
import { count } from './words';

const PROBLEMS: Record<string, string> = {
  payment: 'WhatsApp has no working card. Add one in WhatsApp Manager',
  access: 'WhatsApp refuses our token. Make a new one and save it',
  blocked: 'WhatsApp blocked our account. WhatsApp Manager says why',
  name: 'WhatsApp has not approved our name yet',
  number: 'Our number does not work at WhatsApp',
  busy: 'WhatsApp asked us to send less for now',
};

/** How many messages may go out for this restaurant without staff. */
export function MessageLimit({
  id,
  messages: { limit, sent, phone, problem },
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
          text="Follow-ups that go out without staff. We pay WhatsApp for each"
          end={
            <Chip status={limit === 0 ? 'overdue' : 'ready'} label={limit === 0 ? 'Off' : 'On'} />
          }
        />
        {(problem !== null || phone === null) && (
          <Row
            title={
              problem === null
                ? 'The server has no WhatsApp number yet'
                : (PROBLEMS[problem] ?? 'Something is wrong at WhatsApp')
            }
            text="Nothing goes out for any restaurant until this is mended"
            end={<Chip status="overdue" label="Problem" />}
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
                : `Up to ${count(next, 'message')} a month can go out, to guests who asked for them on WhatsApp.`}
            </ReasonButton>
          )}
        </div>
      )}
    </Panel>
  );
}
