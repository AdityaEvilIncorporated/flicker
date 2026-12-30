import {
  Button,
  Dialog,
  Empty,
  ErrorState,
  Loading,
  OfflineBanner,
  Toggle,
  useToast,
} from '@flicker/ui';
import { ArrowLeft, Eye, EyeOff, Lock, Pencil, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  customerErrorMessage,
  deleteCustomerRecord,
  getCustomer,
  isForbiddenError,
  isNotFoundError,
  isOfflineError,
  revealCustomerPhone,
  setCustomerConsent,
  type Customer,
} from './api';
import { ConsentBadge } from './ConsentBadge';
import { CustomerFormSheet } from './CustomerFormSheet';
import {
  customerDisplayName,
  CUSTOMERS_HASH,
  formatConsentDate,
  formatOutletPlace,
  formatPhone,
  isRecordId,
} from './format';

interface CustomerDetailsProps {
  readonly customerId: string;
  readonly canSeePhone: boolean;
  readonly canDelete: boolean;
  readonly hasDeviceOutlet: boolean;
  readonly online: boolean;
}

export function CustomerDetails({
  customerId,
  canSeePhone,
  canDelete,
  hasDeviceOutlet,
  online,
}: CustomerDetailsProps) {
  const toast = useToast();
  const [customer, setCustomer] = useState<Customer>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>();

  // Kept only in memory; cleared when hidden or when leaving this customer.
  const [revealedPhone, setRevealedPhone] = useState<string | null>(null);
  const [revealing, setRevealing] = useState(false);

  const [editOpen, setEditOpen] = useState(false);
  const [savingConsent, setSavingConsent] = useState(false);
  const consentRecordIdRef = useRef<{ agreed: boolean; id: string } | undefined>(undefined);

  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const deleteRecordIdRef = useRef<string>(crypto.randomUUID());
  const mountedRef = useRef(true);
  const genRef = useRef(0);
  const loadAbortRef = useRef<AbortController>(undefined);
  const revealAbortRef = useRef<AbortController>(undefined);

  const validId = isRecordId(customerId);

  const load = useCallback(async () => {
    genRef.current += 1;
    loadAbortRef.current?.abort();
    revealAbortRef.current?.abort();
    revealAbortRef.current = undefined;
    setRevealing(false);
    setRevealedPhone(null);
    if (!validId) {
      setLoading(false);
      setCustomer(undefined);
      setError(undefined);
      return;
    }
    setLoading(true);
    setError(undefined);
    const gen = genRef.current;
    const abort = new AbortController();
    loadAbortRef.current = abort;
    try {
      const found = await getCustomer(customerId, abort.signal);
      if (abort.signal.aborted || !mountedRef.current || gen !== genRef.current) return;
      setCustomer(found);
      setRevealedPhone(null);
      setError(undefined);
    } catch (err) {
      if (abort.signal.aborted || !mountedRef.current || gen !== genRef.current) return;
      setError(err);
    } finally {
      if (!abort.signal.aborted && mountedRef.current && gen === genRef.current) {
        setLoading(false);
      }
    }
  }, [customerId, validId]);

  useEffect(() => {
    mountedRef.current = true;
    deleteRecordIdRef.current = crypto.randomUUID();
    consentRecordIdRef.current = undefined;
    void load();
    return () => {
      mountedRef.current = false;
      genRef.current += 1;
      loadAbortRef.current?.abort();
      revealAbortRef.current?.abort();
      revealAbortRef.current = undefined;
    };
  }, [load]);

  async function handleTogglePhone() {
    if (!customer || !canSeePhone || !customer.hasPhone) return;
    if (revealedPhone !== null) {
      setRevealedPhone(null);
      return;
    }
    if (revealAbortRef.current) return;
    const gen = genRef.current;
    const abort = new AbortController();
    revealAbortRef.current = abort;
    setRevealing(true);
    try {
      const answer = await revealCustomerPhone(customer.id, abort.signal);
      if (abort.signal.aborted || !mountedRef.current || gen !== genRef.current) return;
      if (answer.phone === null) {
        toast('No phone number saved for this customer.');
      } else {
        toast.worked('customer phone');
        setRevealedPhone(answer.phone);
      }
    } catch (err) {
      if (abort.signal.aborted || !mountedRef.current || gen !== genRef.current) return;
      toast(customerErrorMessage(err, 'Could not show phone number.'), {
        failed: true,
        about: 'customer phone',
      });
    } finally {
      if (revealAbortRef.current === abort) revealAbortRef.current = undefined;
      if (!abort.signal.aborted && mountedRef.current && gen === genRef.current) {
        setRevealing(false);
      }
    }
  }

  async function handleToggleConsent() {
    if (!customer || savingConsent) return;
    const nextAgreed = !customer.messages.agreed;
    if (nextAgreed && !customer.hasPhone) return;
    if (nextAgreed && !hasDeviceOutlet) return;

    const recordId =
      consentRecordIdRef.current?.agreed === nextAgreed
        ? consentRecordIdRef.current.id
        : crypto.randomUUID();
    consentRecordIdRef.current = { agreed: nextAgreed, id: recordId };

    const gen = genRef.current;
    setSavingConsent(true);
    try {
      const updated = await setCustomerConsent(customer.id, nextAgreed, recordId);
      if (!mountedRef.current || gen !== genRef.current) return;
      setCustomer(updated);
      consentRecordIdRef.current = undefined;
      toast(nextAgreed ? 'Messages turned on' : 'Message consent withdrawn', { about: 'consent' });
    } catch (err) {
      if (!mountedRef.current || gen !== genRef.current) return;
      toast(customerErrorMessage(err, 'Could not update message consent.'), {
        failed: true,
        about: 'consent',
      });
    } finally {
      if (mountedRef.current && gen === genRef.current) setSavingConsent(false);
    }
  }

  function handleEdited(updated: Customer, phoneChanged: boolean) {
    setEditOpen(false);
    setCustomer(updated);
    if (phoneChanged || !updated.hasPhone) {
      // Hide again and drop any stale reveal/consent retry id after a phone change.
      revealAbortRef.current?.abort();
      revealAbortRef.current = undefined;
      setRevealing(false);
      setRevealedPhone(null);
      consentRecordIdRef.current = undefined;
    }
    toast(phoneChanged ? 'Customer updated. Check message consent.' : 'Customer updated');
  }

  async function handleDelete() {
    if (!customer || !canDelete || deleting) return;
    const gen = genRef.current;
    setDeleting(true);
    try {
      await deleteCustomerRecord(customer.id, deleteRecordIdRef.current);
      if (!mountedRef.current || gen !== genRef.current) return;
      revealAbortRef.current?.abort();
      revealAbortRef.current = undefined;
      setDeleteOpen(false);
      setRevealedPhone(null);
      toast('Customer deleted');
      window.location.hash = CUSTOMERS_HASH;
    } catch (err) {
      if (!mountedRef.current || gen !== genRef.current) return;
      toast(customerErrorMessage(err, 'Could not delete customer.'), {
        failed: true,
        about: 'customer delete',
      });
    } finally {
      if (mountedRef.current && gen === genRef.current) setDeleting(false);
    }
  }

  const backLink = (
    <a
      href={CUSTOMERS_HASH}
      className="inline-flex min-h-touch w-fit items-center gap-2 rounded px-2 text-label-lg text-primary hover:bg-surface-mid"
    >
      <ArrowLeft aria-hidden className="size-5 shrink-0" />
      Back to customers
    </a>
  );

  if (!validId) {
    return (
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-4">
        {backLink}
        <Empty title="Customer not found">This customer address is not valid.</Empty>
      </div>
    );
  }

  const offline = !online || isOfflineError(error);

  if (loading) {
    return (
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-4">
        {backLink}
        <Loading rows={3} label="Loading customer details" />
      </div>
    );
  }

  if (error || !customer) {
    return (
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-4">
        {backLink}
        {offline && <OfflineBanner onRetry={() => void load()} />}
        {isNotFoundError(error) ? (
          <Empty title="Customer not found">
            This customer may have been deleted or belongs to another restaurant.
          </Empty>
        ) : isForbiddenError(error) ? (
          <ErrorState title="Access denied">Your role cannot open customer records.</ErrorState>
        ) : isOfflineError(error) ? (
          <Empty
            title="Cannot load customer offline"
            action={<Button onClick={() => void load()}>Try again</Button>}
          >
            Customer details need an internet connection so records stay private and up to date.
          </Empty>
        ) : (
          <ErrorState
            title="Could not load customer"
            action={
              <Button look="danger" onClick={() => void load()}>
                Retry loading
              </Button>
            }
          >
            {customerErrorMessage(error, 'The server did not answer. Try again in a moment.')}
          </ErrorState>
        )}
      </div>
    );
  }

  const displayName = customerDisplayName(customer.name);
  const agreed = customer.messages.agreed;
  const cannotTurnOn = !agreed && (!customer.hasPhone || !hasDeviceOutlet);
  const toggleDisabled = !online || cannotTurnOn;

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-4">
      {backLink}
      {offline && <OfflineBanner onRetry={() => void load()} />}

      <section
        aria-labelledby="customer-identity-heading"
        className="flex flex-col gap-4 rounded-md border border-outline-variant bg-surface-bright p-4"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2
              id="customer-identity-heading"
              className="text-headline break-words text-on-surface"
            >
              {displayName}
            </h2>
            <div className="mt-2">
              <ConsentBadge agreed={agreed} />
            </div>
          </div>
          {canSeePhone && (
            <Button
              look="secondary"
              disabled={!online}
              icon={<Pencil aria-hidden className="size-4" />}
              onClick={() => setEditOpen(true)}
            >
              Edit details
            </Button>
          )}
        </div>

        <div className="flex flex-col gap-3 border-t border-outline-variant pt-4">
          <h3 className="text-label text-on-surface-variant">Phone number</h3>
          {!customer.hasPhone ? (
            <p className="text-body text-on-surface-variant">No phone number saved.</p>
          ) : canSeePhone ? (
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center justify-between gap-3">
                {revealedPhone !== null ? (
                  <p className="text-heading font-medium text-on-surface tabular-nums">
                    {formatPhone(revealedPhone)}
                  </p>
                ) : (
                  <p className="inline-flex items-center gap-2 text-body-lg text-on-surface-variant">
                    <Lock aria-hidden className="size-4 shrink-0" />
                    <span aria-hidden>Hidden number</span>
                    <span className="sr-only">Phone number hidden</span>
                  </p>
                )}
                <Button
                  look="secondary"
                  busy={revealing}
                  disabled={!online && revealedPhone === null}
                  icon={
                    revealedPhone !== null ? (
                      <EyeOff aria-hidden className="size-4" />
                    ) : (
                      <Eye aria-hidden className="size-4" />
                    )
                  }
                  onClick={() => void handleTogglePhone()}
                >
                  {revealedPhone !== null ? 'Hide number' : 'Show number'}
                </Button>
              </div>
              <p className="text-caption text-on-surface-variant">
                Viewing a phone number is recorded in the activity log.
              </p>
            </div>
          ) : (
            <div className="flex items-start gap-2 text-body text-on-surface-variant">
              <Lock aria-hidden className="mt-0.5 size-4 shrink-0" />
              <p>Phone number saved. Only owners, managers, and cashiers can view phone numbers.</p>
            </div>
          )}
        </div>
      </section>

      <section
        aria-labelledby="customer-consent-heading"
        className="flex flex-col gap-4 rounded-md border border-outline-variant bg-surface-bright p-4"
      >
        <div className="flex flex-col gap-1">
          <h2 id="customer-consent-heading" className="text-title text-on-surface">
            Messages
          </h2>
          <Toggle
            label="Allow messages"
            hint={
              savingConsent
                ? 'Saving…'
                : 'Off by default. Record a yes only after the customer agrees.'
            }
            checked={agreed}
            disabled={toggleDisabled || savingConsent}
            onChange={() => void handleToggleConsent()}
          />
        </div>

        <dl className="grid grid-cols-1 gap-3 border-t border-outline-variant pt-4 sm:grid-cols-2">
          <div>
            <dt className="text-caption text-on-surface-variant">Last updated</dt>
            <dd className="mt-0.5 text-body text-on-surface tabular-nums">
              {customer.messages.since === null
                ? 'Never asked'
                : formatConsentDate(customer.messages.since)}
            </dd>
          </div>
          <div>
            <dt className="text-caption text-on-surface-variant">Place</dt>
            <dd className="mt-0.5 text-body text-on-surface tabular-nums">
              {customer.messages.since === null
                ? 'Not recorded yet'
                : formatOutletPlace(customer.messages.outletId)}
            </dd>
          </div>
        </dl>

        {!agreed && !customer.hasPhone && (
          <p className="text-caption text-on-surface-variant">
            Add a phone number before turning on messages.
          </p>
        )}
        {!agreed && customer.hasPhone && !hasDeviceOutlet && (
          <p className="rounded-md border border-secondary bg-secondary-container px-3 py-2 text-caption text-on-secondary-container">
            To turn on messages, sign in on a restaurant device with your PIN so the outlet is
            recorded. You can still withdraw consent here.
          </p>
        )}
      </section>

      {canDelete && (
        <section
          aria-labelledby="customer-delete-heading"
          className="flex flex-col gap-3 rounded-md border border-outline-variant bg-surface-bright p-4"
        >
          <h2 id="customer-delete-heading" className="text-title text-on-surface">
            Delete customer
          </h2>
          <p className="text-body text-on-surface-variant">
            Removes this customer’s name and phone number permanently. Past bills stay kept without
            their personal details.
          </p>
          <div>
            <Button
              look="danger"
              disabled={!online}
              icon={<Trash2 aria-hidden className="size-4" />}
              onClick={() => {
                deleteRecordIdRef.current = crypto.randomUUID();
                setDeleteOpen(true);
              }}
            >
              Delete customer
            </Button>
          </div>
        </section>
      )}

      {canSeePhone && (
        <CustomerFormSheet
          open={editOpen}
          mode="edit"
          customer={customer}
          revealedPhone={revealedPhone}
          onClose={() => setEditOpen(false)}
          onSaved={handleEdited}
        />
      )}

      {canDelete && (
        <Dialog
          open={deleteOpen}
          onClose={() => !deleting && setDeleteOpen(false)}
          title="Delete customer?"
          actions={
            <>
              <Button look="secondary" disabled={deleting} onClick={() => setDeleteOpen(false)}>
                Keep customer
              </Button>
              <Button look="danger" busy={deleting} onClick={() => void handleDelete()}>
                Delete permanently
              </Button>
            </>
          }
        >
          <div className="flex flex-col gap-2 text-body text-on-surface">
            <p>
              This permanently erases the customer’s name and phone number and cannot be undone.
              Past bills remain linked only by an anonymous id.
            </p>
            <p className="text-caption text-on-surface-variant">
              Encrypted backups made before deletion are removed automatically after about five
              weeks. On the server disk, database cleanup clears the old copy usually within
              minutes. Delete any earlier downloads yourself.
            </p>
          </div>
        </Dialog>
      )}
    </div>
  );
}
