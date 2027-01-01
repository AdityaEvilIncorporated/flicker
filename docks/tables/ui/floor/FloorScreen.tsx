import type { ScreenProps } from '@flicker/dock-sdk/ui';
import { cx, Empty, Loading, useToast } from '@flicker/ui';
import { CalendarDays, Hourglass } from 'lucide-react';
import { useEffect, useState } from 'react';
import { BOOKINGS_HREF, WAITLIST_HREF } from '../guests/model';
import {
  FloorWaiting,
  SectionHead,
  Notes,
  Pill,
  useFloor,
  useMe,
  useNow,
  useCanSave,
  useOnline,
  useSave,
} from './common';
import { FindTable } from './FindTable';
import { TableGrid } from './Grid';
import { bySection, FLOOR_HREF, PLAN_HREF, realFloor, type Floor, type Table } from './model';
import { PracticeTables } from './Practice';
import { SeatSheet } from './SeatSheet';
import { TableCard } from './TableCard';

const tableHref = (sittingId: string) => `${FLOOR_HREF}/table/${sittingId}`;

/** The floor, and one party's table: beside it on a wide screen, in its place on a phone. */
export default function FloorScreen({ canChange, canFinish, rest }: ScreenProps) {
  const { floor, error, loadedAt, reload } = useFloor({ practice: true });
  const me = useMe();
  const online = useOnline();
  const canSave = useCanSave();
  const [filter, setFilter] = useState('all');
  const [seatAt, setSeatAt] = useState<string>();
  const { save, busy } = useSave(() => reload());
  const now = useNow();
  const toast = useToast();
  /** A party just seated, and the floor from before it was. */
  const [seated, setSeated] = useState<{ id: string; here: boolean; before: Floor }>();

  // Somebody else seats the table while the sheet is open: say why it closes.
  const taken = floor?.tables.find((t) => t.id === seatAt && t.sittingId !== null)?.name;
  useEffect(() => {
    if (taken === undefined || busy) return;
    toast(`Someone else has just seated ${taken}`, { failed: true });
    setSeatAt(undefined);
  }, [taken, busy, toast]);

  if (!floor) return <FloorWaiting error={error} reload={reload} />;

  const [page = '', sittingId = '', step = ''] = rest.split('/');
  const open = page === 'table' ? sittingId : undefined;
  const mayServe = canChange && canSave && me.serve;
  const free = floor.tables.find((t) => t.id === seatAt && t.sittingId === null);

  async function seat({ id: tableId, name }: Table, guests: number | null) {
    const before = floor as Floor;
    const saved = await save({
      path: '/sittings',
      body: { tableIds: [tableId], guests },
      withId: true,
      offline: { kind: 'tables.sitting.seat', body: { table: { tableId, name }, guests } },
    });
    setSeatAt(undefined);
    if (!saved) return;
    setSeated({ ...saved, before });
    window.location.hash = tableHref(saved.id);
  }

  const seating = free && mayServe && (
    <SeatSheet
      key={free.id}
      table={free}
      busy={busy}
      onSeat={(guests) => void seat(free, guests)}
      onClose={() => setSeatAt(undefined)}
    />
  );
  if (page === 'practice') {
    return (
      <div className="flex flex-col gap-3">
        <Notes saves floor={floor} error={error} loadedAt={loadedAt} />
        <PracticeTables
          floor={floor}
          now={now}
          mayManage={me.manage && canChange && online}
          owner={me.kind === 'owner'}
          hrefOf={tableHref}
          onFree={mayServe ? setSeatAt : undefined}
          reload={() => reload()}
        />
        {seating}
      </div>
    );
  }

  return (
    <div
      className={cx(
        open !== undefined && 'lg:grid lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start lg:gap-4',
      )}
    >
      <div className={cx('flex flex-col gap-3', open !== undefined && 'hidden lg:flex')}>
        <Notes saves floor={floor} error={error} loadedAt={loadedAt} />
        <Tables
          floor={floor}
          filter={filter}
          setFilter={setFilter}
          now={now}
          current={open}
          onFree={mayServe ? setSeatAt : undefined}
          manage={me.manage && canChange}
        />
        {/* Below the tables: they are what everyone comes here for. */}
        <div className="flex gap-2">
          {[
            { href: WAITLIST_HREF, text: 'Waitlist', Icon: Hourglass },
            ...(me.book ? [{ href: BOOKINGS_HREF, text: 'Reservations', Icon: CalendarDays }] : []),
          ].map(({ href, text, Icon }) => (
            <a
              key={href}
              href={href}
              className="flex min-h-touch flex-1 items-center justify-center gap-2 rounded bg-surface-high px-3 text-label-lg"
            >
              <Icon aria-hidden className="size-5" />
              {text}
            </a>
          ))}
        </div>
      </div>
      {open !== undefined && (
        <div className="flex flex-col gap-3">
          <div className="lg:hidden">
            <Notes saves floor={floor} error={error} loadedAt={loadedAt} />
          </div>
          {seated?.id === open && seated.before === floor && (seated.here || !error) ? (
            <Loading />
          ) : (
            <TableCard
              key={open}
              floor={floor}
              sittingId={open}
              step={step}
              now={now}
              canChange={canChange}
              canFinish={canFinish}
              online={online}
              canSave={canSave}
              me={me}
              reload={() => reload()}
            />
          )}
        </div>
      )}
      {seating}
    </div>
  );
}

function Tables({
  floor: all,
  filter,
  setFilter,
  now,
  current,
  onFree,
  manage,
}: {
  floor: Floor;
  filter: string;
  setFilter: (filter: string) => void;
  now: number;
  current: string | undefined;
  onFree: ((tableId: string) => void) | undefined;
  manage: boolean;
}) {
  const floor = realFloor(all);
  const sittings = new Map(all.sittings.map((s) => [s.sittingId, s]));
  const practice = all.tables.filter((t) => t.practice);
  const practising = practice.length > 0 && (
    <section className="flex flex-col gap-2">
      <div className="flex min-h-touch items-center justify-between gap-2">
        <h2 className="text-title">Practice</h2>
        <span className="text-caption text-on-surface-variant">Not real tables</span>
      </div>
      <TableGrid
        practice
        label="Practice"
        tables={practice}
        sittings={sittings}
        now={now}
        current={current}
        hrefOf={tableHref}
        onFree={onFree}
      />
    </section>
  );
  if (floor.tables.length === 0) {
    return (
      <>
        <Empty
          title="No tables yet"
          action={
            manage ? (
              <a href={PLAN_HREF} className="min-h-touch content-center text-label-lg text-primary">
                Set up tables
              </a>
            ) : undefined
          }
        >
          {manage
            ? 'Add them once, then seat guests from here.'
            : 'Ask the owner or a manager to add them.'}
        </Empty>
        {practising}
      </>
    );
  }
  const needs = floor.tables.filter((t) => t.needsMe);
  const section = floor.sections.find((s) => s.id === filter);
  const shown =
    filter === 'needs'
      ? needs
      : section
        ? floor.tables.filter((t) => t.sectionId === section.id)
        : floor.tables;

  return (
    <>
      <FindTable
        tables={all.tables}
        maySeat={onFree !== undefined}
        onPick={({ id, sittingId }) => {
          if (sittingId !== null) window.location.hash = tableHref(sittingId);
          else onFree?.(id);
        }}
      />
      <div role="group" aria-label="Show" className="-mx-1 flex gap-2 overflow-x-auto p-1">
        <Pill on={filter === 'needs'} onClick={() => setFilter('needs')}>
          Needs me ({needs.length})
        </Pill>
        <Pill on={filter !== 'needs' && !section} onClick={() => setFilter('all')}>
          All ({floor.tables.length})
        </Pill>
        {floor.sections.map((s) => (
          <Pill key={s.id} on={filter === s.id} onClick={() => setFilter(s.id)}>
            {s.name}
          </Pill>
        ))}
      </div>
      {shown.length === 0 && (
        <p className="py-6 text-center text-on-surface-variant">
          {filter === 'needs' ? 'No table needs you now.' : 'No tables here.'}
        </p>
      )}
      {bySection(floor, shown).map((group) => (
        <section key={group.id ?? 'none'} className="flex flex-col gap-2">
          {floor.sections.length > 0 && !section && <SectionHead title={group.name} />}
          <TableGrid
            label={group.name}
            tables={group.tables}
            sittings={sittings}
            now={now}
            current={current}
            hrefOf={tableHref}
            onFree={onFree}
          />
        </section>
      ))}
      {filter !== 'needs' && !section && practising}
    </>
  );
}
