import {
  Component,
  createContext,
  lazy,
  Suspense,
  useContext,
  type ComponentType,
  type ReactNode,
} from 'react';
import { DockLiveScope } from './live';
import { canFinish, slotParts, type Entry } from './registry';
import type { DinerUi, DockSwitch, DockUi, PartProps, Role } from './types';

const loaded = new WeakMap<() => unknown, ComponentType<never>>();

/** The component behind `load`, fetched on first use. The same one every time. */
export function lazyOnce<Props>(
  load: () => Promise<{ default: ComponentType<Props> }>,
): ComponentType<Props> {
  let component = loaded.get(load);
  if (!component) {
    component = lazy(load) as unknown as ComponentType<never>;
    loaded.set(load, component);
  }
  return component as unknown as ComponentType<Props>;
}

/** Keeps one dock's failure from blanking the whole app. */
export class Contain extends Component<
  { fallback: ReactNode; children: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

export interface Docks {
  readonly uis: readonly DockUi[];
  readonly switches: readonly DockSwitch[];
  readonly role: Role;
  readonly person: DockPerson;
  /** Our team has turned off ordering in the app: diners can send nothing. Staff go on. */
  readonly orderingOff?: boolean;
}

/** Who is signed in, also without the internet. */
export interface DockPerson {
  /** Restaurant and person in one, to keep something for them alone. */
  readonly key: string;
  /** Missing for an owner on their own computer. */
  readonly staffId?: string;
  readonly permissions: readonly string[];
}

const DocksContext = createContext<Docks | undefined>(undefined);
export const DocksProvider = DocksContext.Provider;

/** Who is looking at this screen, and which docks take new work. No request, so it works offline. */
export function useSignedIn() {
  const docks = useContext(DocksContext);
  if (!docks) throw new Error('Only inside the staff app');
  const { person, switches, orderingOff = false } = docks;
  return {
    person,
    orderingOff,
    can: (permission: string) => person.permissions.includes(permission),
    isOn: (dockId: string) => switches.some((d) => d.dockId === dockId && d.state === 'on'),
    /** Also true while that dock is read-only: what was begun in it can still be finished. */
    canFinish: (dockId: string) => switches.some((d) => d.dockId === dockId && canFinish(d)),
  };
}

/**
 * A place where other docks may show something small, without either side importing the other.
 * Shows nothing when no working dock has a part for it.
 */
export function DockSlot({
  name,
  context = {},
  onPick,
}: {
  name: string;
  context?: Readonly<Record<string, string>>;
  /** Takes what a part hands over, in the shape that the contract of its dock gives. */
  onPick?: (picked: unknown) => void;
}) {
  const docks = useContext(DocksContext);
  if (!docks) return null;
  return slotParts(docks.uis, docks.switches, docks.role, name).map(
    ({ dockId, part, canChange }, i) => {
      const Part = lazyOnce<PartProps>(part.load);
      return (
        <Contain key={`${dockId}-${i}`} fallback={null}>
          <Suspense fallback={null}>
            <DockLiveScope dockId={dockId}>
              <Part
                context={context}
                canChange={canChange}
                {...(onPick === undefined ? {} : { onPick })}
              />
            </DockLiveScope>
          </Suspense>
        </Contain>
      );
    },
  );
}

/** How a screen stands now, in words, for the home screen. Nothing while its dock does not work. */
export function ScreenNow({ dock, screen }: Pick<Entry, 'dock' | 'screen'>) {
  if (!screen.now || !canFinish(dock)) return screen.hint ?? null;
  const Now = lazyOnce<object>(screen.now);
  return (
    <Contain fallback={null}>
      <Suspense fallback={null}>
        <DockLiveScope dockId={dock.dockId}>
          <Now />
        </DockLiveScope>
      </Suspense>
    </Contain>
  );
}

const DinerDocksContext = createContext<readonly DinerUi[]>([]);
export const DinerDocksProvider = DinerDocksContext.Provider;

/**
 * The same on a diner's page. A diner's phone does not know which docks are on, so the page that
 * holds the place shows it only once the server has said that there is something for it. `only`: the
 * docks that are on, from `guestDocks` in the page's own answer, which spares a request.
 */
export function DinerSlot({
  name,
  context = {},
  only,
  onPick,
}: {
  name: string;
  context?: Readonly<Record<string, string>>;
  only?: readonly string[];
  onPick?: (picked: unknown) => void;
}) {
  return useContext(DinerDocksContext).flatMap(({ id, parts = [] }) =>
    parts
      .filter((part) => part.slot === name && (only?.includes(id) ?? true))
      .map((part, i) => {
        const Part = lazyOnce<PartProps>(part.load);
        return (
          <Contain key={`${id}-${i}`} fallback={null}>
            <Suspense fallback={null}>
              <DockLiveScope dockId={id}>
                <Part context={context} canChange {...(onPick === undefined ? {} : { onPick })} />
              </DockLiveScope>
            </Suspense>
          </Contain>
        );
      }),
  );
}
