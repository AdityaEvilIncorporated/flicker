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
import { AUTOMATIC_FOOTER, AUTOMATIC_TEXTS, automaticMessage, STOP_BUTTON } from '../automatic';
import { FIRST_DAYS, FIRST_HOURS, FIRST_WORDS, wholeMessage } from '../rules';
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
import { NumberSection } from './NumberSection';
import { REASONS } from './reasons';

/** The messages and the rules, or one message: what follows `setup/` says which. */
export default function SetupScreen({ canChange, rest }: ScreenProps) {
  const templates = useServer<{ templates: Template[] }>(`${PATH}/templates`, { live: true });
  const rules = useServer<{ rules: Rules; whatsApp: WhatsAppView }>(`${PATH}/rules`);
  const [first = ''] = rest.split('/');
  const kind = KIND_LIST.find((k) => k === first);
  const found = templates.data?.templates;
  return (
    <div className="column flex flex-col gap-4">
      <NeedsInternet>No internet. Changing this needs a connection.</NeedsInternet>
      {!found ? (
        <Waiting error={templates.error} reload={templates.reload} what="the messages" />
      ) : kind !== undefined ? (
        <MessageForm
          key={kind}
          kind={kind}
          template={found.find((t) => t.kind === kind)}
          automatic={rules.data?.rules.way === 'automatic'}
          canChange={canChange}
          onSaved={templates.reload}
        />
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
                      <span className="text-on-surface-variant">{whenText(k, template)}</span>
                    </span>
                    <span className="shrink-0 text-on-surface-variant">
                      {template?.active === true ? 'On' : 'Off'}
                    </span>
                  </a>
                </li>
              );
            })}
          </ul>
          {rules.data ? (
            <>
              <NumberSection
                whatsApp={rules.data.whatsApp}
                isOwner={isOwner}
                onChange={rules.reload}
              />
              <RulesForm
                key={rules.data.rules.way}
                rules={rules.data.rules}
                whatsApp={rules.data.whatsApp}
                canChange={canChange}
                onSaved={rules.reload}
              />
            </>
          ) : (
            <Waiting error={rules.error} reload={rules.reload} what="the rules" />
          )}
        </>
      )}
    </div>
  );
}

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
  canChange,
  onSaved,
}: {
  kind: Kind;
  template: Template | undefined;
  /** The server sends, and WhatsApp approved the words. */
  automatic: boolean;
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
  });
  const set = (changes: Partial<typeof form>) => {
    setForm({ ...form, ...changes });
    setId(crypto.randomUUID());
  };
  const afterHours = wholeNumber(form.hours, 0, 72);
  const afterDays = wholeNumber(form.days, 14, 365);
  const ok =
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
          ...{ id, kind, active: form.active, words: form.words.trim() },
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
      <section aria-labelledby="example" className="flex flex-col gap-1">
        <h2 id="example" className="text-label-lg">
          How it looks
        </h2>
        <p className="panel p-4 break-words whitespace-pre-line">
          {automatic
            ? `${automaticMessage(kind, 'Meera', 'your restaurant')}\n\n${AUTOMATIC_FOOTER}`
            : wholeMessage(form.words, {
                name: 'Meera',
                restaurant: 'your restaurant',
                page: '(link)',
              })}
        </p>
        <Hint>
          {automatic
            ? `With two buttons: ${AUTOMATIC_TEXTS[kind].button}, and ${STOP_BUTTON}. WhatsApp approved these words, so they cannot be changed here.`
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
  whatsApp: { possible, limit, sent, number },
  canChange,
  onSaved,
}: {
  rules: Rules;
  whatsApp: WhatsAppView;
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
    aMonth: rules.mostAMonth === null ? '' : String(rules.mostAMonth),
  });
  const connected = possible && limit > 0 && number !== null;
  const automatic = form.way === 'automatic';
  const set = (changes: Partial<typeof form>) => {
    setForm({ ...form, ...changes });
    setId(crypto.randomUUID());
  };
  const review = form.review.trim();
  const reviewOk = review === '' || isReviewLink(review);
  const aMonth = form.aMonth.trim() === '' ? null : wholeNumber(form.aMonth, 1, limit);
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
          // Kept as it was while it cannot be typed.
          mostAMonth: automatic ? (aMonth ?? null) : rules.mostAMonth,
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
      {(connected || automatic) && (
        <Toggle
          label="Send by itself"
          hint="WhatsApp charges you for each message. Switched off, staff press Send."
          checked={automatic}
          disabled={off}
          onChange={(on) => set({ way: on ? 'automatic' : 'tap' })}
        />
      )}
      {automatic && limit > 0 && (
        <Field
          label="Most messages in a month"
          inputMode="numeric"
          autoComplete="off"
          maxLength={6}
          value={form.aMonth}
          disabled={off}
          hint={`Left empty, up to ${limit}. Sent this month: ${sent}.`}
          error={aMonth === undefined ? `Type a number from 1 to ${limit}.` : undefined}
          onChange={(e) => set({ aMonth: e.target.value })}
        />
      )}
      <Problem text={problem} />
      <Button busy={busy} disabled={off || !reviewOk || !hoursOk || (automatic && aMonth === undefined)} onClick={save}>
        Save rules
      </Button>
    </>
  );
}
