import type { ScreenProps } from '@flicker/dock-sdk/ui';
import { cx } from '@flicker/ui';
import { Categories } from './Categories';
import { ComboEditor, Combos } from './Combos';
import { MenuWaiting, OfflineNote, useMenu } from './common';
import { ItemEditor } from './ItemEditor';
import { ItemList } from './ItemList';
import { TimedEditor, TimedMenus } from './Timed';
import { Archive } from './Archive';
import { Upload } from './Upload';

/** Every page under Menu. What follows `items/` in the address says which. */
export default function ItemsScreen({ canChange, rest }: ScreenProps) {
  const { menu, error, loadedAt, reload } = useMenu();
  if (!menu) return <MenuWaiting error={error} reload={reload} />;
  const [page = '', id = '', part = ''] = rest.split('/');
  const shared = { menu, reload, canChange };

  return (
    // The upload tables use the whole width of a computer. Everything else reads as one column.
    <div
      className={cx(
        'column flex flex-col gap-3',
        (page === '' || page === 'upload') && 'lg:max-w-4xl',
      )}
    >
      <OfflineNote loadedAt={loadedAt} />
      {page === 'item' ? (
        <ItemEditor key={id} {...shared} id={id} part={part} />
      ) : page === 'categories' ? (
        <Categories {...shared} />
      ) : page === 'combos' ? (
        <Combos {...shared} />
      ) : page === 'combo' ? (
        <ComboEditor key={id} {...shared} id={id} />
      ) : page === 'hours' ? (
        <TimedMenus {...shared} />
      ) : page === 'hour' ? (
        <TimedEditor key={id} {...shared} id={id} />
      ) : page === 'archive' ? (
        <Archive {...shared} />
      ) : page === 'upload' ? (
        <Upload {...shared} />
      ) : (
        <ItemList {...shared} />
      )}
    </div>
  );
}
