import { Button, cx } from '@flicker/ui';
import { useState } from 'react';
import type { TableRef } from '../../offline-bodies';
import { Header, StateChip, useSave, type Change } from './common';
import {
  FLOOR_HREF,
  freeLine,
  partyLine,
  refsOf,
  rupees,
  sameKind,
  sittingsOf,
  tableNames,
  type Sitting,
  type Table,
} from './model';
import type { CardProps } from './TableCard';

const hrefOf = (party: Sitting) => `${FLOOR_HREF}/table/${party.sittingId}`;
const idsOf = (tables: readonly TableRef[]) => tables.map((t) => t.tableId);

/** From the party as it was shown when this was picked, to all the tables they have afterwards. */
export function moveTo(shown: Sitting, to: TableRef[]): Change {
  const { sittingId } = shown;
  const from = refsOf(shown);
  return {
    path: `/sittings/${sittingId}/move`,
    body: { from: idsOf(from), to: idsOf(to) },
    offline: {
      kind: 'tables.sitting.move',
      body: { sittingId, sittings: sittingsOf(shown), from, to },
    },
  };
}

interface Choice {
  id: string;
  title: string;
  note: string;
  state: Table['state'];
}

function Choices({
  label,
  choices,
  chosen,
  onChoose,
}: {
  label: string;
  choices: Choice[];
  chosen: string | undefined;
  onChoose: (id: string) => void;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-col gap-2">
      {choices.map((c) => (
        <label
          key={c.id}
          className={cx(
            'flex min-h-14 cursor-pointer items-center gap-3 rounded-md border-2 bg-surface-bright px-3 py-2',
            chosen === c.id ? 'border-primary' : 'border-outline-variant',
          )}
        >
          <input
            type="radio"
            name={label}
            className="size-5 accent-primary"
            checked={chosen === c.id}
            onChange={() => onChoose(c.id)}
          />
          <span className="min-w-0 grow">
            <span className="block text-label-lg">{c.title}</span>
            <span className="block text-caption text-on-surface-variant">{c.note}</span>
          </span>
          <StateChip state={c.state} />
        </label>
      ))}
    </div>
  );
}

const freeChoices = (tables: readonly Table[]): Choice[] =>
  tables
    .filter((t) => t.sittingId === null)
    .map((t) => ({
      id: t.id,
      title: t.name,
      note: [freeLine(t), t.sectionName].filter(Boolean).join(' · '),
      state: t.state,
    }));

export function MoveTable({ floor: all, party, canSave, reload }: CardProps) {
  const floor = sameKind(all, party);
  const { save, busy } = useSave(reload);
  // The party as it was when the table was picked: a move made meanwhile is not undone.
  const [picked, setPicked] = useState<{ to: string; shown: Sitting }>();
  const free = freeChoices(floor.tables);
  const target = free.find((c) => c.id === picked?.to);

  async function go() {
    if (!picked || !target) return;
    const to = [{ tableId: target.id, name: target.title }];
    const done = await save(moveTo(picked.shown, to));
    if (done) window.location.hash = hrefOf(party);
    else setPicked(undefined);
  }

  return (
    <section className="flex flex-col gap-3">
      <Header back={hrefOf(party)} title={`Move ${tableNames(party)}`} />
      <p className="text-on-surface-variant">Their orders and calls go with them.</p>
      {free.length === 0 ? (
        <p className="py-6 text-center">No table is free.</p>
      ) : (
        <Choices
          label="Free tables"
          choices={free}
          chosen={picked?.to}
          onChoose={(to) => setPicked({ to, shown: party })}
        />
      )}
      <Button block busy={busy} disabled={!target || !canSave} onClick={() => void go()}>
        {target ? `Move to ${target.title}` : 'Pick a table'}
      </Button>
    </section>
  );
}

export function JoinTables({ floor: all, party, canSave, reload }: CardProps) {
  const floor = sameKind(all, party);
  const { save, busy } = useSave(reload);
  const [picked, setPicked] = useState<{ id: string; shown: Sitting }>();
  const parties: Choice[] = floor.sittings
    .filter((s) => s.sittingId !== party.sittingId)
    .map((s) => ({
      id: s.sittingId,
      title: tableNames(s),
      note: [partyLine(s), s.owedPaise === null ? undefined : rupees(s.owedPaise)]
        .filter(Boolean)
        .join(' · '),
      state: s.state,
    }));
  const choices = [...parties, ...freeChoices(floor.tables)];
  const target = choices.find((c) => c.id === picked?.id);
  const other = floor.sittings.find((s) => s.sittingId === picked?.id);
  const total =
    other && (other.owedPaise !== null || party.owedPaise !== null)
      ? (other.owedPaise ?? 0) + (party.owedPaise ?? 0)
      : undefined;

  async function go() {
    if (!picked || !target) return;
    // A party joins this one; a free table is added to it.
    const done = await save(
      other
        ? {
            path: `/sittings/${picked.id}/merge`,
            body: { into: party.sittingId },
            once: true,
            offline: {
              kind: 'tables.sitting.merge',
              body: {
                sittingId: picked.id,
                into: party.sittingId,
                tables: refsOf(other),
                intoTables: refsOf(party),
              },
            },
          }
        : moveTo(picked.shown, [
            ...refsOf(picked.shown),
            { tableId: target.id, name: target.title },
          ]),
    );
    if (done) window.location.hash = hrefOf(party);
    else setPicked(undefined);
  }

  return (
    <section className="flex flex-col gap-3">
      <Header back={hrefOf(party)} title={`Join with ${tableNames(party)}`} />
      <p className="text-on-surface-variant">
        Another party pays on one bill with this one. A free table gives them more seats.
      </p>
      {choices.length === 0 ? (
        <p className="py-6 text-center">There is no other table.</p>
      ) : (
        <Choices
          label="Tables to join"
          choices={choices}
          chosen={picked?.id}
          onChoose={(id) => setPicked({ id, shown: party })}
        />
      )}
      {total !== undefined && (
        <p className="flex justify-between gap-2 rounded-md border border-outline-variant bg-surface-bright p-3">
          <span>Together, before any added tax</span>
          <span className="text-title">{rupees(total)}</span>
        </p>
      )}
      <Button block busy={busy} disabled={!target || !canSave} onClick={() => void go()}>
        {target ? `Join ${target.title}` : 'Pick a table'}
      </Button>
    </section>
  );
}
