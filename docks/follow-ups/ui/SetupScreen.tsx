import { callServer, useOnline, useServer, type ScreenProps } from '@flicker/dock-sdk/ui';
import {
  CARD,
  Hint,
  NeedsInternet,
  Problem,
  ROW,
  useWork,
  Waiting,
  wholeNumber,
} from '@flicker/dock-sdk/counter';
import { Button, Empty, Field, PageHeader, Select, TextArea, Toggle, useToast } from '@flicker/ui';
import { useState } from 'react';
import {
  AUTOMATIC_FOOTER,
  AUTOMATIC_TEXTS,
  automaticMessage,
  STOP_BUTTON,
  textFor,
} from '../automatic';
import { giftName } from '../gift';
import { FIRST_DAYS, FIRST_HOURS, FIRST_WORDS, wholeMessage } from '../rules';
import { AssistantPage } from './AssistantForm';
import { GiftFields, giftForm, readGift, sampleGift } from './Gift';
import {
  KIND_LIST,
  KIND_NAMES,
  minuteText,
  PATH,
  SETUP,
  type Kind,
  type Rules,
  type Template,
  type WhatsAppView,
} from './model';
import { REASONS } from './reasons';

/** The messages and the rules, or one message: what follows `setup/` says which. */
export default function SetupScreen({ canChange, rest }: ScreenProps) {
  const templates = useServer<{ templates: Template[] }>(`${PATH}/templates`, { live: true });
  const rules = useServer<{ rules: Rules; whatsApp: WhatsAppView; canGive: boolean }>(
    `${PATH}/rules`,
  );
  const [first = ''] = rest.split('/');
  const kind = KIND_LIST.find((k) => k === first);
  const found = templates.data?.templates;
  return (
    <div className="column flex flex-col gap-4">
      <NeedsInternet>No internet. Changing this needs a connection.</NeedsInternet>
      {!found ? (
        <Waiting error={templates.error} reload={templates.reload} what="the messages" />
      ) : kind !== undefined && !rules.data ? (
        <Waiting error={rules.error} reload={rules.reload} what="the message" />
      ) : kind !== undefined ? (
        <MessageForm
          key={kind}
          kind={kind}
          template={found.find((t) => t.kind === kind)}
          automatic={rules.data?.rules.way === 'automatic'}
          canGive={rules.data?.canGive === true}
          canChange={canChange}
          onSaved={templates.reload}
        />
      ) : first === 'answers' ? (
        <AssistantPage canChange={canChange} />
      ) : first !== '' ? (
        <>
          <PageHeader back={SETUP} title="Message" />
          <Empty title="This message is not there">Go back to the list.</Empty>
        </>
      ) : (
        <>
          <ul aria-label="Messages" className={CARD}>
            {KIND_LIST.map((k) => {
              const template = found.find((t) => t.kind === k);
              return (
                <li key={k}>
                  <a href={`${SETUP}/${k}`} className={`${ROW} justify-between`}>
                    <span className="flex min-w-0 flex-col">
                      <span className="text-label-lg">{KIND_NAMES[k]}</span>
                      <span className="text-on-surface-variant">
                        {whenText(k, template)}
                        {template?.gift ? `, with ${giftName(template.gift)}` : ''}
                      </span>
                    </span>
                    <span className="shrink-0 text-on-surface-variant">
                      {template?.active === true ? 'On' : 'Off'}
                    </span>
                  </a>
                </li>
              );
            })}
            {rules.data && isConnected(rules.data.whatsApp) && (
              <li>
                <a href={`${SETUP}/answers`} className={ROW}>
                  <span className="flex min-w-0 flex-col">
                    <span className="text-label-lg">Automatic answers</span>
                    <span className="text-on-surface-variant">When a guest writes on WhatsApp</span>
                  </span>
                </a>
              </li>
            )}
          </ul>
          {rules.data ? (
            <RulesForm
              rules={rules.data.rules}
              whatsApp={rules.data.whatsApp}
              templates={found}
              canChange={canChange}
              onSaved={rules.reload}
            />
          ) : (
            <Waiting error={rules.error} reload={rules.reload} what="the rules" />
          )}
        </>
      )}
    </div>
  );
}

const isConnected = ({ phone, limit }: Pick<WhatsAppView, 'phone' | 'limit'>) =>
  phone !== null && limit > 0;

function whenText(kind: Kind, template: Template | undefined): string {
  if (kind === 'birthday') return 'On the day';
  if (kind === 'win_back') {
    return `After ${template?.afterDays ?? FIRST_DAYS} days without a visit`;
  }
  const hours = template?.afterHours ?? FIRST_HOURS;
  return hours === 0
    ? 'Right after a visit'
    : `${hours} ${hours === 1 ? 'hour' : 'hours'} after a visit`;
}

function MessageForm({
  kind,
  template,
  automatic,
  canGive,
  canChange,
  onSaved,
}: {
  kind: Kind;
  template: Template | undefined;
  /** The server sends, and WhatsApp approved the words. */
  automatic: boolean;
  /** Rewards is on. */
  canGive: boolean;
  canChange: boolean;
  onSaved: () => void;
}) {
  const online = useOnline();
  const toast = useToast();
  const { run, busy } = useWork(REASONS);
  const [problem, setProblem] = useState<string>();
  const [id, setId] = useState(() => crypto.randomUUID());
  const [form, setForm] = useState({
    // Whoever opens it for the first time wants it on.
    active: template?.active ?? true,
    words: template?.words ?? FIRST_WORDS[kind],
    hours: String(template?.afterHours ?? FIRST_HOURS),
    days: String(template?.afterDays ?? FIRST_DAYS),
    gift: giftForm(template?.gift ?? null),
  });
  const set = (changes: Partial<typeof form>) => {
    setForm({ ...form, ...changes });
    setId(crypto.randomUUID());
  };
  const afterHours = wholeNumber(form.hours, 0, 72);
  const afterDays = wholeNumber(form.days, 14, 365);
  const gift = readGift(form.gift);
  const shown = canGive && gift ? sampleGift(gift) : null;
  const ok =
    gift !== undefined &&
    form.words.trim() !== '' &&
    (kind !== 'thank_you' || afterHours !== undefined) &&
    (kind !== 'win_back' || afterDays !== undefined);
  const off = !canChange || !online || busy;
  const save = () =>
    void run(async () => {
      setProblem(undefined);
      await callServer(`${PATH}/templates`, {
        method: 'POST',
        body: {
          ...{ id, kind, active: form.active, words: form.words.trim(), gift },
          ...(kind === 'thank_you' ? { afterHours } : {}),
          ...(kind === 'win_back' ? { afterDays } : {}),
        },
      });
      toast('Saved');
      onSaved();
      window.location.hash = SETUP;
    }, setProblem);
  return (
    <>
      <PageHeader back={SETUP} title={KIND_NAMES[kind]} />
      <Toggle
        label={automatic ? 'Send this message' : 'Suggest this message'}
        checked={form.active}
        disabled={off}
        onChange={(active) => set({ active })}
      />
      {kind === 'thank_you' && (
        <Field
          label="Hours after the visit"
          inputMode="numeric"
          autoComplete="off"
          maxLength={2}
          value={form.hours}
          disabled={off}
          error={afterHours === undefined ? 'Type a number from 0 to 72.' : undefined}
          onChange={(e) => set({ hours: e.target.value })}
        />
      )}
      {kind === 'win_back' && (
        <Field
          label="Days without a visit"
          inputMode="numeric"
          autoComplete="off"
          maxLength={3}
          value={form.days}
          disabled={off}
          error={afterDays === undefined ? 'Type a number from 14 to 365.' : undefined}
          onChange={(e) => set({ days: e.target.value })}
        />
      )}
      {!automatic && (
        <TextArea
          label="Message"
          hint="{name} and {restaurant} are filled in for each guest."
          rows={4}
          maxLength={600}
          value={form.words}
          disabled={off}
          onChange={(e) => set({ words: e.target.value })}
        />
      )}
      {canGive ? (
        <GiftFields
          form={form.gift}
          onChange={(next) => set({ gift: next })}
          disabled={off}
          mayBeNone
        />
      ) : (
        gift && <Hint>Rewards is off, so this goes without its gift.</Hint>
      )}
      <section aria-labelledby="example" className="flex flex-col gap-1">
        <h2 id="example" className="text-label-lg">
          How it looks
        </h2>
        <p className="panel p-4 break-words whitespace-pre-line">
          {automatic
            ? `${automaticMessage(kind, { name: 'Meera', restaurant: 'your restaurant', gift: shown })}\n\n${AUTOMATIC_FOOTER}`
            : wholeMessage(form.words, {
                name: 'Meera',
                restaurant: 'your restaurant',
                page: '(link)',
                gift: shown,
              })}
        </p>
        <Hint>
          {automatic
            ? `With two buttons: ${AUTOMATIC_TEXTS[textFor(kind, shown !== null)].button}, and ${STOP_BUTTON}. WhatsApp approved these words, so they cannot be changed here.`
            : 'The last line is in every message, so that a guest can always stop.'}
        </Hint>
      </section>
      <Problem text={problem} />
      <Button busy={busy} disabled={off || !ok} onClick={save}>
        Save message
      </Button>
    </>
  );
}

const HOURS = Array.from({ length: 14 }, (_, i) => (8 + i) * 60);
const optionsOf = (now: number) =>
  [...new Set([...HOURS, now])]
    .sort((a, b) => a - b)
    .map((m) => ({ value: String(m), label: minuteText(m) }));
const MOST = Array.from({ length: 10 }, (_, i) => ({
  value: String(i + 1),
  label: String(i + 1),
}));

function isReviewLink(text: string): boolean {
  if (!/^https:\/\/\S+$/.test(text) || !URL.canParse(text)) return false;
  const { username, password, hostname } = new URL(text);
  return username === '' && password === '' && hostname.includes('.');
}

function RulesForm({
  rules,
  whatsApp: { phone, name, limit, sent, stuck, texts },
  templates,
  canChange,
  onSaved,
}: {
  rules: Rules;
  whatsApp: WhatsAppView;
  templates: readonly Template[];
  canChange: boolean;
  onSaved: () => void;
}) {
  const online = useOnline();
  const toast = useToast();
  const { run, busy } = useWork(REASONS);
  const [problem, setProblem] = useState<string>();
  const [id, setId] = useState(() => crypto.randomUUID());
  const [form, setForm] = useState({
    way: rules.way,
    most: String(rules.mostMessages),
    from: String(rules.fromMinute),
    to: String(rules.toMinute),
    review: rules.reviewUrl ?? '',
  });
  const connected = isConnected({ phone, limit });
  const automatic = form.way === 'automatic';
  const waiting = templates
    .filter((m) => m.active && texts[textFor(m.kind, m.gift !== null)] !== 'approved')
    .map((m) => KIND_NAMES[m.kind]);
  const set = (changes: Partial<typeof form>) => {
    setForm({ ...form, ...changes });
    setId(crypto.randomUUID());
  };
  const review = form.review.trim();
  const reviewOk = review === '' || isReviewLink(review);
  const hoursOk = Number(form.from) < Number(form.to);
  const off = !canChange || !online || busy;
  const save = () =>
    void run(async () => {
      setProblem(undefined);
      await callServer(`${PATH}/rules`, {
        method: 'POST',
        body: {
          ...{ id, way: form.way, mostMessages: Number(form.most) },
          ...{ fromMinute: Number(form.from), toMinute: Number(form.to) },
          reviewUrl: review === '' ? null : review,
        },
      });
      toast('Saved');
      setId(crypto.randomUUID());
      onSaved();
    }, setProblem);
  return (
    <>
      <h2 className="text-title">For all messages</h2>
      <Select
        label="Most messages to one guest in 30 days"
        value={form.most}
        options={MOST}
        disabled={off}
        onChange={(most) => set({ most })}
      />
      <div className="grid grid-cols-2 gap-3">
        <Select
          label="Send from"
          value={form.from}
          options={optionsOf(rules.fromMinute)}
          disabled={off}
          onChange={(from) => set({ from })}
        />
        <Select
          label="Until"
          value={form.to}
          options={optionsOf(rules.toMinute)}
          disabled={off}
          onChange={(to) => set({ to })}
        />
      </div>
      {!hoursOk && <Problem text="The end is before the beginning." />}
      <Field
        label="Review link"
        type="url"
        inputMode="url"
        autoComplete="off"
        maxLength={500}
        value={form.review}
        disabled={off}
        hint="For example your page on Google Maps. Every guest sees it, whatever they answer."
        error={reviewOk ? undefined : 'Paste the whole address, beginning with https.'}
        onChange={(e) => set({ review: e.target.value })}
      />
      <Toggle
        label="Send by itself"
        hint={
          connected
            ? `To guests who tap "Get messages on WhatsApp" on your menu or punch card. Messages come from ${name ?? phone} and name your restaurant. Staff can still write to the others.`
            : 'Not switched on for your restaurant yet. Ask us for it. Until then staff press Send.'
        }
        checked={automatic}
        disabled={off || (!connected && form.way === 'tap')}
        onChange={(on) => set({ way: on ? 'automatic' : 'tap' })}
      />
      {automatic && connected && (
        <p role="status" className="text-on-surface-variant">
          {stuck
            ? 'Messages wait just now, because something is wrong at WhatsApp. We are on it.'
            : waiting.length > 0
              ? `WhatsApp has not approved these yet: ${waiting.join(', ')}.`
              : `${sent} of ${limit} sent this month.`}
        </p>
      )}
      <Problem text={problem} />
      <Button busy={busy} disabled={off || !reviewOk || !hoursOk} onClick={save}>
        Save rules
      </Button>
    </>
  );
}
