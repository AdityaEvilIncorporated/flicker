import { callServer, useServer, type ScreenProps } from '@flicker/dock-sdk/ui';
import { ErrorState, Loading, useToast } from '@flicker/ui';
import { HelloNotesView, type HelloNoteRow } from '.';

type Page = { notes: HelloNoteRow[]; total: number };

export default function NotesScreen({ canChange }: ScreenProps) {
  const { data, error, reload } = useServer<Page>('/api/docks/hello/notes');
  const toast = useToast();

  if (!data) {
    return error ? (
      <ErrorState title="Could not load the notes">{error.message}</ErrorState>
    ) : (
      <Loading />
    );
  }

  const close = (id: string) =>
    callServer(`/api/docks/hello/notes/${id}/close`, { method: 'PATCH', recordId: id }).then(
      () => reload(),
      () => toast('Could not close the note'),
    );

  return (
    <HelloNotesView
      notes={data.notes}
      total={data.total}
      readOnly={!canChange}
      onClose={(id) => void close(id)}
    />
  );
}
