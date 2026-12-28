import { SITE_PAGES, SITE_TEXT_MAX, type SitePage } from '@flicker/schemas';
import { Button, cx, Dialog, Sheet, Tabs, TextArea, useToast } from '@flicker/ui';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { send, useChange, useLoad, wordsFor, type Loaded } from '../api';
import { BackLink, Panel, Ready, Row, Rows } from '../parts';
import { SiteText } from '../SiteText';
import { day, dayAndTime } from '../words';

const NAMES: Record<SitePage, string> = {
  privacy: 'Privacy policy',
  terms: 'Terms of service',
  refunds: 'Refund policy',
  business: 'Business details',
};

type Listed = { pages: { page: SitePage; publishedAt: string | null }[] };
type Version = { number: number; publishedAt: string; by: string | null };
type Detail = { page: SitePage; body: string; versions: Version[] };

/** What is typed and not yet published stays while the panel is open, also on another page. */
const drafts = new Map<SitePage, string>();
window.addEventListener('beforeunload', (event) => {
  if (drafts.size > 0) event.preventDefault();
});

const WIDE = '(min-width: 64rem)';
const useWide = () =>
  useSyncExternalStore(
    (changed) => {
      const query = window.matchMedia(WIDE);
      query.addEventListener('change', changed);
      return () => query.removeEventListener('change', changed);
    },
    () => window.matchMedia(WIDE).matches,
  );

export function Site({ page }: { page: string | undefined }) {
  const list = useLoad<Listed>('site');
  const wide = useWide();
  const chosen = SITE_PAGES.find((p) => p === page) ?? (wide ? 'privacy' : undefined);
  return (
    <Ready from={list}>
      {({ pages }) => {
        const links = (
          <nav aria-label="Site pages">
            <ul className="flex flex-col gap-1">
              {pages.map((p) => (
                <li key={p.page}>
                  <a
                    href={`#/site/${p.page}`}
                    aria-current={p.page === chosen ? 'page' : undefined}
                    className={cx(
                      'flex min-h-touch flex-col justify-center rounded-md px-3 py-2',
                      p.page === chosen && 'bg-primary-container text-on-primary-container',
                    )}
                  >
                    <span className="text-label-lg">{NAMES[p.page]}</span>
                    <span className="text-caption">
                      {p.publishedAt ? `Published ${day(p.publishedAt)}` : 'Nothing published'}
                    </span>
                  </a>
                </li>
              ))}
            </ul>
          </nav>
        );
        if (chosen === undefined) return links;
        return (
          <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
            {wide ? (
              <div className="w-48 shrink-0">{links}</div>
            ) : (
              <BackLink to="site">Site pages</BackLink>
            )}
            <Editor key={chosen} page={chosen} wide={wide} onPublished={list.reload} />
          </div>
        );
      }}
    </Ready>
  );
}

type EditorProps = { page: SitePage; wide: boolean; onPublished: () => void };

function Editor(props: EditorProps) {
  const detail = useLoad<Detail>(`site/${props.page}`);
  return (
    <div className="min-w-0 grow">
      <Ready from={detail}>{(data) => <PageEditor {...props} data={data} detail={detail} />}</Ready>
    </div>
  );
}

/** What is about to be published: the text in the box, or an earlier version. */
type Pending = { body: string; earlier?: Version };

function PageEditor({
  page,
  wide,
  onPublished,
  data,
  detail,
}: EditorProps & { data: Detail; detail: Loaded<Detail> }) {
  const [typed, setTyped] = useState(() => drafts.get(page));
  const [pending, setPending] = useState<Pending>();
  const [viewing, setViewing] = useState<Pending>();
  const { busy, run } = useChange();
  const toast = useToast();
  const name = NAMES[page];
  const newest = data.versions[0];
  const text = typed ?? data.body;
  const changed = typed !== undefined && typed.trim() !== data.body;

  useEffect(() => {
    if (changed) drafts.set(page, typed);
    else drafts.delete(page);
  }, [page, typed, changed]);

  const fetchVersion = (version: Version, then: (found: Pending) => void) =>
    send<{ body: string }>('GET', `admin/site/${page}/${version.number}`).then(
      ({ body }) => then({ body, earlier: version }),
      (error: unknown) => toast(wordsFor(error), { failed: true }),
    );

  const publish = ({ body }: Pending) =>
    run(`site/${page}`, { body, seen: newest?.number ?? 0 }).then(
      () => {
        setPending(undefined);
        toast(`${name} published`);
        detail.reload();
        onPublished();
      },
      (error: unknown) => {
        setPending(undefined);
        toast(wordsFor(error), { failed: true });
        // Shows what the other person published. What was typed here stays.
        detail.reload();
      },
    );

  const edit = (
    <TextArea
      label={wide ? 'Edit' : `Text of the ${name.toLowerCase()}`}
      hint="Plain text. Start a line with ## for a heading and - for a list. Links are allowed."
      rows={18}
      maxLength={SITE_TEXT_MAX}
      value={text}
      onChange={(e) => setTyped(e.target.value)}
    />
  );
  const preview = (
    <div className="flex flex-col gap-1">
      {wide && <p className="text-label">Preview</p>}
      <div
        // Reachable by keyboard, so that a long text can be scrolled.
        tabIndex={0}
        role="region"
        aria-label="Preview"
        className="max-h-[32rem] overflow-y-auto rounded-md border border-outline-variant bg-surface-bright p-4"
      >
        <h3 className="text-heading">{name}</h3>
        {page !== 'business' && (
          <p className="pb-3 text-caption text-on-surface-variant">
            Last updated {day(new Date().toISOString())}
          </p>
        )}
        <SiteText text={text} />
      </div>
    </div>
  );
  const history = (
    <Panel title="Earlier versions">
      {data.versions.length === 0 ? (
        <p className="text-on-surface-variant">Nothing has been published yet.</p>
      ) : (
        <Rows>
          {data.versions.map((version, at) => (
            <Row
              key={version.number}
              title={dayAndTime(version.publishedAt)}
              text={`by ${version.by ?? 'someone who has left'}${at === 0 ? ' · live now' : ''}`}
              end={
                <span className="flex gap-2">
                  <Button
                    look="secondary"
                    aria-label={`View the version of ${dayAndTime(version.publishedAt)}`}
                    onClick={() => void fetchVersion(version, setViewing)}
                  >
                    View
                  </Button>
                  {at > 0 && (
                    <Button
                      look="secondary"
                      aria-label={`Publish again the version of ${dayAndTime(version.publishedAt)}`}
                      onClick={() => void fetchVersion(version, setPending)}
                    >
                      Publish again
                    </Button>
                  )}
                </span>
              }
            />
          ))}
        </Rows>
      )}
    </Panel>
  );

  const Confirm = wide ? Dialog : Sheet;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-heading">{name}</h2>
        <div className="flex items-center gap-3">
          <p role="status" className="text-caption text-on-surface-variant">
            {changed ? 'Unpublished changes' : ''}
          </p>
          <Button
            disabled={!changed || text.trim() === ''}
            onClick={() => setPending({ body: text })}
          >
            Publish
          </Button>
        </div>
      </div>
      {wide ? (
        <>
          <div className="grid grid-cols-2 items-start gap-4">
            {edit}
            {preview}
          </div>
          {history}
        </>
      ) : (
        <Tabs
          label={name}
          tabs={[
            { id: 'edit', label: 'Edit', content: edit },
            { id: 'preview', label: 'Preview', content: preview },
            { id: 'history', label: 'History', content: history },
          ]}
        />
      )}
      <Confirm
        open={pending !== undefined}
        onClose={() => setPending(undefined)}
        title={`Publish the ${name.toLowerCase()}?`}
        actions={
          <>
            <Button look="secondary" onClick={() => setPending(undefined)}>
              Keep editing
            </Button>
            <Button busy={busy} onClick={() => pending && void publish(pending)}>
              Publish now
            </Button>
          </>
        }
      >
        <p>
          {pending?.earlier
            ? `Visitors will see the version of ${dayAndTime(pending.earlier.publishedAt)} again. The one they see now stays in history.`
            : 'Visitors will see this version. The old one stays in history.'}
        </p>
      </Confirm>
      <Sheet
        open={viewing !== undefined}
        onClose={() => setViewing(undefined)}
        title={viewing?.earlier ? dayAndTime(viewing.earlier.publishedAt) : name}
      >
        {viewing && <SiteText text={viewing.body} />}
      </Sheet>
    </div>
  );
}
