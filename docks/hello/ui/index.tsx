import { Button, Chip, Empty, Table, type Column } from '@flicker/ui';

export interface HelloNoteRow {
  readonly id: string;
  readonly title: string;
  readonly status: 'open' | 'closed';
}

export interface HelloNotesViewProps {
  readonly notes: readonly HelloNoteRow[];
  /** How many there are in all, which may be more than `notes` holds. */
  readonly total: number;
  readonly readOnly?: boolean;
  readonly onClose?: (id: string) => void;
  readonly onMore?: () => void;
}

export function HelloNotesView({
  notes,
  total,
  readOnly = false,
  onClose,
  onMore,
}: HelloNotesViewProps) {
  if (notes.length === 0) {
    return <Empty title="No notes yet">Add a quick note when the dock is switched on.</Empty>;
  }

  const columns: Column<HelloNoteRow>[] = [
    { head: 'Note', cell: (row) => row.title },
    {
      head: 'Status',
      cell: (row) => (
        <Chip
          status={row.status === 'open' ? 'queued' : 'paid'}
          label={row.status === 'open' ? 'Open' : 'Closed'}
        />
      ),
    },
    {
      head: 'Action',
      hideHead: true,
      cell: (row) =>
        row.status === 'open' && !readOnly && onClose ? (
          <Button look="secondary" onClick={() => onClose(row.id)}>
            Close note
          </Button>
        ) : null,
    },
  ];

  return (
    <div className="grid gap-3">
      <Table caption="Hello notes" columns={columns} rows={[...notes]} rowKey={(row) => row.id} />
      {notes.length < total && (
        <div className="flex items-center justify-between gap-3">
          <p className="text-on-surface-variant">
            Showing {notes.length} of {total}
          </p>
          {onMore && (
            <Button look="secondary" onClick={onMore}>
              Show more
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
