import { Chip, Empty, useToast } from '@flicker/ui';
import { useState } from 'react';
import { useChange, useLoad, wordsFor } from '../api';
import {
  BackLink,
  Facts,
  LegalFacts,
  LINK_BUTTON,
  Panel,
  Ready,
  ReasonButton,
  Row,
  Rows,
} from '../parts';
import type { SentLine } from '../plan';
import { goTo } from '../route';
import type { Me, RequestPage, RequestRow } from '../types';
import { dayAndTime, featureName } from '../words';
import { AgreementForm, agreementOf, startAgreement, type AgreementDraft } from './AgreementForm';
import { PlanEditor } from './PlanEditor';

function RequestChip({ state, answered }: Pick<RequestRow, 'state' | 'answered'>) {
  if (state === 'new') return <Chip status="newOrder" label="New" />;
  return answered ? (
    <Chip status="newOrder" label="Answered" />
  ) : (
    <Chip status="free" label="Question sent" />
  );
}

export function Requests() {
  const page = useLoad<{ requests: RequestRow[] }>('requests');
  return (
    <Ready from={page}>
      {({ requests }) =>
        requests.length === 0 ? (
          <Empty title="No open requests">New signups appear here.</Empty>
        ) : (
          <Panel>
            <Rows>
              {requests.map((r) => (
                <Row
                  key={r.id}
                  title={r.name}
                  text={[
                    r.city,
                    r.businessType,
                    r.dockIds.map(featureName).join(', '),
                    dayAndTime(r.createdAt),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                  end={
                    <span className="flex items-center gap-3">
                      <RequestChip state={r.state} answered={r.answered} />
                      <a
                        className={LINK_BUTTON}
                        href={`#/requests/${r.id}`}
                        aria-label={`Open ${r.name}`}
                      >
                        Open
                      </a>
                    </span>
                  }
                />
              ))}
            </Rows>
          </Panel>
        )
      }
    </Ready>
  );
}

export function Request({ id, me }: { id: string; me: Me }) {
  const page = useLoad<RequestPage>(`requests/${id}`);
  const { busy, run } = useChange();
  const toast = useToast();
  const [typed, setTyped] = useState<AgreementDraft>();
  return (
    <div className="flex flex-col gap-4">
      <BackLink to="requests">Requests</BackLink>
      <Ready from={page}>
        {(request) => {
          const open = request.state === 'new' || request.state === 'question';
          const draft = typed ?? startAgreement(request);
          const agreement = agreementOf(draft);
          const approve = (lines: SentLine[], _: unknown, pricePaise: number) =>
            run(`requests/${id}/approve`, {
              lines,
              seen: request.seen,
              setup: { pricePaise, seen: null },
              agreement,
            }).then(
              () => {
                toast(`${request.name} is approved`);
                goTo(`restaurants/${id}`);
                return true;
              },
              (error: unknown) => {
                toast(wordsFor(error), { failed: true });
                return false;
              },
            );
          return (
            <>
              <Panel title={request.name}>
                <Facts
                  items={[
                    ['Contact', request.contactName],
                    ['Email', request.contactEmail],
                    ['Phone', request.contactPhone ?? 'Not given'],
                    ['City', request.city ?? 'Not given'],
                    ['Type', request.businessType ?? 'Not given'],
                    ['Asked on', dayAndTime(request.createdAt)],
                  ]}
                />
                <div className="mt-4 flex flex-col gap-3 border-t border-outline-variant pt-3">
                  <h3 className="text-title">Legal details</h3>
                  <LegalFacts legal={request.legal} />
                </div>
                {request.question && (
                  <div className="mt-4 border-t border-outline-variant pt-3">
                    <p className="text-label-lg wrap-anywhere">You asked: {request.question}</p>
                    <p className="wrap-anywhere">{request.answer ?? 'No answer yet'}</p>
                  </div>
                )}
                {open && (
                  <div className="mt-4 flex flex-wrap gap-2">
                    <ReasonButton
                      label="Ask a question"
                      field="Question"
                      path={`requests/${id}/ask`}
                      body={(question) => ({ question })}
                      done="Question saved"
                      onDone={page.reload}
                    >
                      The owner sees it on their waiting page.
                    </ReasonButton>
                    <ReasonButton
                      label="Decline request"
                      look="danger"
                      path={`requests/${id}/decline`}
                      body={(reason) => ({ reason })}
                      done="Request declined"
                      onDone={() => goTo('requests')}
                    >
                      This cannot be undone here. The owner sees the reason.
                    </ReasonButton>
                  </div>
                )}
              </Panel>
              {open ? (
                <PlanEditor
                  key={request.seen}
                  me={me}
                  restaurant={request.name}
                  lines={[]}
                  list={request.list}
                  setupList={request.setupList}
                  asked={request.dockIds}
                  action="Approve"
                  ready={agreement !== undefined}
                  more={<AgreementForm draft={draft} onChange={setTyped} />}
                  busy={busy}
                  onSave={approve}
                />
              ) : (
                <Panel>
                  {request.state === 'approved'
                    ? 'This request is approved.'
                    : `This request was declined: ${request.declineReason ?? ''}`}
                </Panel>
              )}
            </>
          );
        }}
      </Ready>
    </div>
  );
}
