import { Search } from 'lucide-react';

/** With fewer dishes than this, scrolling is quicker than typing. */
const MANY = 15;

/** Whether a dish has every typed word in its name or description, in any order. */
export const findsDish = (
  dish: { readonly name: string; readonly description: string | null },
  text: string,
) => {
  const all = `${dish.name} ${dish.description ?? ''}`.toLocaleLowerCase();
  return text
    .toLocaleLowerCase()
    .split(/\s+/)
    .every((word) => all.includes(word));
};

/** A guest's way through a long menu. Nothing on a short one. */
export function FindDish({
  dishes,
  text,
  found,
  onText,
}: {
  /** How many the whole menu has. */
  dishes: number;
  text: string;
  found: boolean;
  onText: (text: string) => void;
}) {
  // A menu that got shorter must not stay filtered with no way back.
  if (dishes < MANY && text === '') return null;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex min-h-touch items-center gap-2 rounded border border-outline bg-surface-bright px-3 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-primary">
        <Search aria-hidden className="size-5 shrink-0 text-on-surface-variant" />
        <input
          type="search"
          aria-label="Find a dish"
          placeholder="Find a dish"
          enterKeyHint="search"
          value={text}
          maxLength={60}
          onChange={(e) => onText(e.target.value)}
          className="h-touch w-full min-w-0 bg-transparent text-body-lg outline-none"
        />
      </div>
      <p role="status" className="empty:hidden">
        {found || text === '' ? '' : 'Nothing on the menu matches that.'}
      </p>
    </div>
  );
}
