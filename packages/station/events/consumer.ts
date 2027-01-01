import type { TenantSession, Tx } from '@flicker/db';
import type { Callable, DockCallSet } from '@flicker/schemas';

/** The parts of a dock's manifest that messages need. */
export interface EventManifest {
  readonly id: string;
  readonly events: {
    readonly sends: readonly string[];
    readonly consumes: readonly string[];
  };
}

export interface DockEvent {
  /** Pass this as `changeId` when the handler sends an event of its own. */
  readonly id: string;
  readonly type: string;
  readonly recordId: string;
  /** The change that caused it, as the sending dock named it. */
  readonly changeId?: string;
  readonly sentAt: Date;
  /** Set when it came of a record saved without internet: when that was made, before it arrived. */
  readonly madeAt?: Date | null;
}

/** Gives the calls of another dock, which the asking dock's manifest must name. */
export type CallDock = <S extends DockCallSet>(dockId: string, contract: S) => Callable<S>;

export interface EventHandlerContext {
  /** Everything done through this is saved together with "delivered", or not at all. */
  readonly tx: Tx;
  /** The restaurant the event belongs to. */
  readonly session: TenantSession;
  readonly event: DockEvent;
  /**
   * Asks another dock, for the restaurant and not for a person. What it changes is saved with the
   * rest of this delivery. If you need an answer and get `not_available`, throw: the event is then
   * tried again.
   */
  readonly callDock: CallDock;
  /**
   * False while this dock is read-only and the message comes from one that still works. Then change
   * only what is here already, such as stopping a line, and begin nothing, such as a ticket.
   */
  readonly mayBegin: boolean;
}

/** Works only through `tx`. Never call an outside service or open a second connection (L-067). */
export type EventHandler = (context: EventHandlerContext) => Promise<void>;

export interface EventConsumer {
  readonly dockId: string;
  readonly handlers: ReadonlyMap<string, EventHandler>;
}

/** Ties a dock to its handlers: one for each event its manifest consumes, and no others. */
export function defineEventConsumer<const M extends EventManifest>(
  manifest: M,
  handlers: Readonly<Record<M['events']['consumes'][number], EventHandler>>,
): EventConsumer {
  const map = new Map<string, EventHandler>(Object.entries<EventHandler>(handlers));
  const consumes = new Set(manifest.events.consumes);
  for (const type of consumes) {
    if (!map.has(type)) throw new Error(`${manifest.id} has no handler for ${type}`);
  }
  for (const type of map.keys()) {
    if (!consumes.has(type)) throw new Error(`${manifest.id} does not declare ${type}`);
  }
  return { dockId: manifest.id, handlers: map };
}
