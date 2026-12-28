import { Button, Empty, ErrorState, Field, Loading, OfflineBanner, useToast } from '@flicker/ui';
import { ChevronRight, Eye, EyeOff, Lock, Plus, Search, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  customerErrorMessage,
  isForbiddenError,
  isOfflineError,
  revealCustomerPhone,
  searchCustomers,
  type AddCustomerResult,
  type Customer,
} from './api';
import { ConsentBadge } from './ConsentBadge';
import { CustomerFormSheet } from './CustomerFormSheet';
import { customerDetailsHash, customerDisplayName, formatPhone } from './format';

interface CustomerListProps {
  readonly canSeePhone: boolean;
  readonly online: boolean;
}

export function CustomerList({ canSeePhone, online }: CustomerListProps) {
  const toast = useToast();
  const [queryInput, setQueryInput] = useState('');
  const [activeQuery, setActiveQuery] = useState('');
  const [customers, setCustomers] = useState<readonly Customer[]>([]);
  const [total, setTotal] = useState(0);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<unknown>();
  const [addOpen, setAddOpen] = useState(false);

  // Kept only in memory and cleared when hidden or when the screen unmounts.
  const [revealedPhones, setRevealedPhones] = useState<ReadonlyMap<string, string>>(new Map());
  const [revealingIds, setRevealingIds] = useState<ReadonlySet<string>>(new Set());

  const abortRef = useRef<AbortController>(undefined);

  const load = useCallback(
    async (text: string, after?: string) => {
      const isNextPage = after !== undefined;
      if (!isNextPage) {
        abortRef.current?.abort();
        setLoading(true);
        setError(undefined);
      } else {
        setLoadingMore(true);
      }

      const abort = new AbortController();
      if (!isNextPage) abortRef.current = abort;

      try {
        const result = await searchCustomers({ text, ...(after ? { after } : {}) }, abort.signal);
        if (abort.signal.aborted) return;
        setActiveQuery(text.trim());
        setTotal(result.total);
        setNextCursor(result.next);
        setCustomers((prev) => (isNextPage ? [...prev, ...result.customers] : result.customers));
        if (!isNextPage) setRevealedPhones(new Map());
        setError(undefined);
      } catch (err) {
        if (abort.signal.aborted) return;
        if (isNextPage) {
          toast(customerErrorMessage(err, 'Could not load more customers.'), { failed: true });
        } else {
          setError(err);
        }
      } finally {
        if (!abort.signal.aborted) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [toast],
  );

  useEffect(() => {
    void load('');
    return () => abortRef.current?.abort();
  }, [load]);

  function handleSearchSubmit(event: FormEvent) {
    event.preventDefault();
    void load(queryInput);
  }

  function handleClear() {
    setQueryInput('');
    void load('');
  }

  function handleAdded(saved: AddCustomerResult) {
    setAddOpen(false);
    if (saved.existing) {
      toast('Already saved — opened existing customer');
      window.location.hash = customerDetailsHash(saved.id);
      return;
    }
    toast('Customer added');
    void load(activeQuery);
  }

  async function togglePhone(customer: Customer) {
    if (!canSeePhone || !customer.hasPhone) return;
    if (revealedPhones.has(customer.id)) {
      setRevealedPhones((prev) => {
        const next = new Map(prev);
        next.delete(customer.id);
        return next;
      });
      return;
    }
    if (revealingIds.has(customer.id)) return;
    setRevealingIds((prev) => new Set(prev).add(customer.id));
    try {
      const { phone } = await revealCustomerPhone(customer.id);
      if (phone === null) {
        toast('No phone number saved for this customer.');
      } else {
        setRevealedPhones((prev) => {
          const next = new Map(prev);
          next.set(customer.id, phone);
          return next;
        });
      }
    } catch (err) {
      toast(customerErrorMessage(err, 'Could not show phone number.'), { failed: true });
    } finally {
      setRevealingIds((prev) => {
        const next = new Set(prev);
        next.delete(customer.id);
        return next;
      });
    }
  }

  const offline = !online || isOfflineError(error);
  const showAddButton = (
    <Button
      icon={<Plus aria-hidden className="size-5" />}
      onClick={() => setAddOpen(true)}
      disabled={!online}
    >
      Add customer
    </Button>
  );

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
      {offline && <OfflineBanner onRetry={() => void load(queryInput || activeQuery)} />}

      <section
        aria-label="Search and add customers"
        className="flex flex-col gap-3 rounded-md border border-outline-variant bg-surface-bright p-4"
      >
        <form
          onSubmit={handleSearchSubmit}
          className="flex flex-col gap-2 sm:flex-row sm:items-end"
        >
          <Field
            className="grow"
            label="Search customers"
            name="customerSearch"
            type="text"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            placeholder="Name or full phone number"
            maxLength={120}
            value={queryInput}
            onChange={(e) => setQueryInput(e.target.value)}
          />
          <div className="flex flex-wrap gap-2">
            <Button
              type="submit"
              icon={<Search aria-hidden className="size-5" />}
              disabled={!online}
            >
              Search
            </Button>
            {(queryInput !== '' || activeQuery !== '') && (
              <Button
                look="secondary"
                icon={<X aria-hidden className="size-5" />}
                onClick={handleClear}
                disabled={!online}
              >
                Clear
              </Button>
            )}
          </div>
        </form>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-caption text-on-surface-variant">
            Search by part of a name, or enter a full phone number.
          </p>
          {(loading || error !== undefined || customers.length > 0 || activeQuery !== '') &&
            showAddButton}
        </div>
      </section>

      {loading ? (
        <Loading rows={4} label="Loading customers" />
      ) : error ? (
        isForbiddenError(error) ? (
          <ErrorState title="Access denied">Your role cannot view customer records.</ErrorState>
        ) : isOfflineError(error) ? (
          <Empty
            title="Cannot load customers offline"
            action={<Button onClick={() => void load(queryInput || activeQuery)}>Try again</Button>}
          >
            Customer lookup needs an internet connection so records stay private and up to date.
          </Empty>
        ) : (
          <ErrorState
            title="Could not load customers"
            action={
              <Button look="danger" onClick={() => void load(queryInput || activeQuery)}>
                Retry loading
              </Button>
            }
          >
            {customerErrorMessage(error, 'The server did not answer. Try again in a moment.')}
          </ErrorState>
        )
      ) : customers.length === 0 ? (
        activeQuery !== '' ? (
          <Empty
            title="No matching customers"
            action={
              <Button look="secondary" onClick={handleClear}>
                Clear search
              </Button>
            }
          >
            Check the spelling, or enter a full phone number to search by number.
          </Empty>
        ) : (
          <Empty title="No customers yet" action={showAddButton}>
            Add a customer name or phone number to keep records safely for this restaurant.
          </Empty>
        )
      ) : (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2 px-1">
            <p className="text-label text-on-surface-variant tabular-nums">
              {total === 1 ? '1 customer' : `${total} customers`}
              {activeQuery !== '' ? ' found' : ''}
            </p>
            <p className="text-caption text-on-surface-variant">
              Phone numbers stay hidden until tapped.
            </p>
          </div>

          <ul
            aria-label="Customers"
            className="divide-y divide-outline-variant overflow-hidden rounded-md border border-outline-variant bg-surface-bright"
          >
            {customers.map((customer) => {
              const displayName = customerDisplayName(customer.name);
              const revealed = revealedPhones.get(customer.id);
              const revealing = revealingIds.has(customer.id);
              return (
                <li key={customer.id} className="flex flex-col gap-3 p-4">
                  <div className="flex items-start justify-between gap-3">
                    <a
                      href={customerDetailsHash(customer.id)}
                      className="flex min-h-touch min-w-0 grow items-center justify-between gap-3 rounded -mx-2 px-2 py-1 hover:bg-surface-low"
                    >
                      <span className="min-w-0">
                        <span
                          className={
                            customer.name === null
                              ? 'block truncate text-title text-on-surface-variant'
                              : 'block truncate text-title text-on-surface'
                          }
                        >
                          {displayName}
                        </span>
                        <span className="mt-1 inline-flex flex-wrap items-center gap-2">
                          <ConsentBadge agreed={customer.messages.agreed} />
                        </span>
                      </span>
                      <ChevronRight
                        aria-hidden
                        className="size-5 shrink-0 text-on-surface-variant"
                      />
                    </a>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-outline-variant pt-3">
                    {!customer.hasPhone ? (
                      <span className="text-caption text-on-surface-variant">No phone saved</span>
                    ) : canSeePhone ? (
                      <>
                        <div className="min-w-0">
                          {revealed !== undefined ? (
                            <span className="block text-body-lg font-medium text-on-surface tabular-nums">
                              {formatPhone(revealed)}
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1.5 text-body text-on-surface-variant">
                              <Lock aria-hidden className="size-4 shrink-0" />
                              <span aria-hidden>Hidden number</span>
                              <span className="sr-only">Phone number hidden</span>
                            </span>
                          )}
                        </div>
                        <Button
                          look="secondary"
                          busy={revealing}
                          disabled={!online && revealed === undefined}
                          aria-label={
                            revealed !== undefined
                              ? `Hide number for ${displayName}`
                              : `Show number for ${displayName}`
                          }
                          icon={
                            revealed !== undefined ? (
                              <EyeOff aria-hidden className="size-4" />
                            ) : (
                              <Eye aria-hidden className="size-4" />
                            )
                          }
                          onClick={() => void togglePhone(customer)}
                        >
                          {revealed !== undefined ? 'Hide number' : 'Show number'}
                        </Button>
                      </>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 text-caption text-on-surface-variant">
                        <Lock aria-hidden className="size-4 shrink-0" />
                        Phone saved · restricted
                      </span>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>

          {nextCursor !== null && (
            <div className="flex justify-center">
              <Button
                look="secondary"
                busy={loadingMore}
                disabled={!online}
                onClick={() => void load(activeQuery, nextCursor)}
              >
                Load more
              </Button>
            </div>
          )}
        </div>
      )}

      <CustomerFormSheet
        open={addOpen}
        mode="add"
        onClose={() => setAddOpen(false)}
        onSaved={handleAdded}
      />
    </div>
  );
}
