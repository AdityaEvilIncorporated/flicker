import { Button, Checkbox, Field, Sheet } from '@flicker/ui';
import { CircleAlert } from 'lucide-react';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import {
  addCustomer,
  customerErrorMessage,
  isConflictError,
  updateCustomer,
  type AddCustomerResult,
  type Customer,
} from './api';
import { validateCustomerFields } from './format';

interface BaseProps {
  readonly open: boolean;
  readonly onClose: () => void;
}

type Props =
  | (BaseProps & {
      readonly mode: 'add';
      readonly onSaved: (customer: AddCustomerResult) => void;
    })
  | (BaseProps & {
      readonly mode: 'edit';
      readonly customer: Customer;
      readonly revealedPhone: string | null;
      readonly onSaved: (customer: Customer, phoneChanged: boolean) => void;
    });

export function CustomerFormSheet(props: Props) {
  const { open, onClose, mode } = props;
  const formId = useId();
  const currentName = mode === 'edit' ? props.customer.name : null;
  const currentPhone = mode === 'edit' ? props.revealedPhone : null;
  // What the form started from. The page behind it can change while someone is typing, for example
  // when a number that was asked for arrives late, and that must not change the form.
  const [startedWith, setStartedWith] = useState({ name: currentName, phone: currentPhone });
  const hasExistingPhone = mode === 'edit' && props.customer.hasPhone;
  const hadName = startedWith.name !== null;
  const phoneWasRevealed = startedWith.phone !== null;
  const messagesWereAgreed = mode === 'edit' && props.customer.messages.agreed;

  const [name, setName] = useState(currentName ?? '');
  const [phone, setPhone] = useState(currentPhone ?? '');
  const [removeName, setRemoveName] = useState(false);
  const [removePhone, setRemovePhone] = useState(false);
  const [nameError, setNameError] = useState<string>();
  const [phoneError, setPhoneError] = useState<string>();
  const [formError, setFormError] = useState<string>();
  const [busy, setBusy] = useState(false);

  // Kept steady across retries of the same form state so a flaky network writes once.
  const requestIdRef = useRef<string>(crypto.randomUUID());
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const editId = mode === 'edit' ? props.customer.id : 'add';
  const openFor = open ? editId : null;
  const startedForRef = useRef<string | null>(null);

  useEffect(() => {
    // Only when it opens, or opens for someone else.
    if (startedForRef.current === openFor) return;
    startedForRef.current = openFor;
    if (openFor === null) return;
    requestIdRef.current = crypto.randomUUID();
    setStartedWith({ name: currentName, phone: currentPhone });
    setName(currentName ?? '');
    setPhone(currentPhone ?? '');
    setRemoveName(false);
    setRemovePhone(false);
    setNameError(undefined);
    setPhoneError(undefined);
    setFormError(undefined);
    setBusy(false);
  }, [openFor, currentName, currentPhone]);

  function resetRequestId() {
    requestIdRef.current = crypto.randomUUID();
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setNameError(undefined);
    setPhoneError(undefined);
    setFormError(undefined);

    const keepExistingPhone = mode === 'edit' && hasExistingPhone && !phoneWasRevealed;
    const checked = validateCustomerFields({
      name,
      phone,
      keepExistingPhone,
      clearName: mode === 'edit' && removeName,
      clearPhone: mode === 'edit' && removePhone,
    });

    if (checked.nameError || checked.phoneError || checked.formError) {
      setNameError(checked.nameError);
      setPhoneError(checked.phoneError);
      setFormError(checked.formError);
      return;
    }

    setBusy(true);
    try {
      if (mode === 'add') {
        const saved = await addCustomer({
          id: requestIdRef.current,
          ...(checked.normalizedName !== undefined ? { name: checked.normalizedName } : {}),
          ...(checked.normalizedPhone !== undefined ? { phone: checked.normalizedPhone } : {}),
        });
        if (!mountedRef.current) return;
        props.onSaved(saved);
        return;
      }

      const change: { name?: string | null; phone?: string | null } = {};
      if (removeName) {
        if (hadName) change.name = null;
      } else if (checked.normalizedName !== undefined) {
        if (checked.normalizedName !== startedWith.name) change.name = checked.normalizedName;
      } else if (hadName) {
        change.name = null;
      }

      let phoneChanged = false;
      if (removePhone) {
        if (hasExistingPhone) {
          change.phone = null;
          phoneChanged = true;
        }
      } else if (checked.normalizedPhone !== undefined) {
        if (checked.normalizedPhone !== startedWith.phone) {
          change.phone = checked.normalizedPhone;
          phoneChanged = true;
        }
      } else if (phoneWasRevealed) {
        change.phone = null;
        phoneChanged = true;
      }

      if (Object.keys(change).length === 0) {
        onClose();
        return;
      }

      const saved = await updateCustomer(props.customer.id, change, requestIdRef.current);
      if (!mountedRef.current) return;
      props.onSaved(saved, phoneChanged);
    } catch (error) {
      if (!mountedRef.current) return;
      if (isConflictError(error)) {
        setPhoneError('Another customer already has this phone number.');
      } else {
        setFormError(customerErrorMessage(error, 'Could not save customer. Try again.'));
      }
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }

  return (
    <Sheet
      open={open}
      onClose={() => !busy && onClose()}
      title={mode === 'add' ? 'Add customer' : 'Edit customer'}
      actions={
        <>
          <Button look="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" form={formId} busy={busy}>
            {mode === 'add' ? 'Save customer' : 'Save changes'}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-4">
        <Field
          label="Name"
          name="customerName"
          autoComplete="off"
          placeholder="Full name"
          maxLength={120}
          value={name}
          disabled={removeName || busy}
          error={nameError}
          onChange={(e) => {
            resetRequestId();
            setName(e.target.value);
            if (nameError) setNameError(undefined);
            if (formError) setFormError(undefined);
          }}
        />

        {mode === 'edit' && hadName && (
          <Checkbox
            label="Remove name"
            checked={removeName}
            disabled={busy}
            className="rounded-md border border-outline-variant bg-surface-low px-3"
            onChange={(checked) => {
              resetRequestId();
              setRemoveName(checked);
              if (formError) setFormError(undefined);
            }}
          />
        )}

        <Field
          label="Phone number"
          name="customerPhone"
          type="tel"
          inputMode="tel"
          autoComplete="off"
          placeholder={
            mode === 'edit' && hasExistingPhone && !phoneWasRevealed
              ? 'Leave blank to keep current number'
              : '10-digit mobile or +country code'
          }
          hint={
            mode === 'edit' && hasExistingPhone && !phoneWasRevealed
              ? 'Current number is hidden. Leave blank to keep it, or enter a new number to replace it.'
              : 'Indian numbers can be 10 digits. Include + and country code for other countries.'
          }
          maxLength={40}
          value={phone}
          disabled={removePhone || busy}
          error={phoneError}
          onChange={(e) => {
            resetRequestId();
            setPhone(e.target.value);
            if (phoneError) setPhoneError(undefined);
            if (formError) setFormError(undefined);
          }}
        />

        {mode === 'edit' && hasExistingPhone && (
          <Checkbox
            label="Remove phone number"
            checked={removePhone}
            disabled={busy}
            className="rounded-md border border-outline-variant bg-surface-low px-3"
            onChange={(checked) => {
              resetRequestId();
              setRemovePhone(checked);
              if (formError) setFormError(undefined);
            }}
          />
        )}

        {mode === 'add' ? (
          <p className="text-caption text-on-surface-variant">
            Enter a name, a phone number, or both. Message consent stays off until the customer
            agrees.
          </p>
        ) : (
          messagesWereAgreed && (
            <p className="rounded-md border border-secondary bg-secondary-container px-3 py-2 text-caption text-on-secondary-container">
              Changing or removing the phone number turns off message consent automatically.
            </p>
          )
        )}

        {formError && (
          <p
            role="alert"
            className="flex items-start gap-2 rounded-md border border-error bg-error-container px-3 py-2 text-label text-on-error-container"
          >
            <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
            <span>{formError}</span>
          </p>
        )}
      </form>
    </Sheet>
  );
}
