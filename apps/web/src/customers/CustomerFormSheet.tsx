import { Button, Field, Sheet } from '@flicker/ui';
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
  const initialName = mode === 'edit' ? (props.customer.name ?? '') : '';
  const initialPhone = mode === 'edit' ? (props.revealedPhone ?? '') : '';
  const hasExistingPhone = mode === 'edit' && props.customer.hasPhone;
  const hadName = mode === 'edit' && props.customer.name !== null;
  const phoneWasRevealed = mode === 'edit' && props.revealedPhone !== null;
  const messagesWereAgreed = mode === 'edit' && props.customer.messages.agreed;

  const [name, setName] = useState(initialName);
  const [phone, setPhone] = useState(initialPhone);
  const [removeName, setRemoveName] = useState(false);
  const [removePhone, setRemovePhone] = useState(false);
  const [nameError, setNameError] = useState<string>();
  const [phoneError, setPhoneError] = useState<string>();
  const [formError, setFormError] = useState<string>();
  const [busy, setBusy] = useState(false);

  // Kept steady across retries of the same form state so a flaky network writes once.
  const requestIdRef = useRef<string>(crypto.randomUUID());

  const editId = mode === 'edit' ? props.customer.id : 'add';
  const editName = mode === 'edit' ? (props.customer.name ?? '') : '';
  const editPhone = mode === 'edit' ? (props.revealedPhone ?? '') : '';

  useEffect(() => {
    if (!open) return;
    requestIdRef.current = crypto.randomUUID();
    setName(editName);
    setPhone(editPhone);
    setRemoveName(false);
    setRemovePhone(false);
    setNameError(undefined);
    setPhoneError(undefined);
    setFormError(undefined);
    setBusy(false);
  }, [open, editId, editName, editPhone]);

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
        props.onSaved(saved);
        return;
      }

      const change: { name?: string | null; phone?: string | null } = {};
      if (removeName) {
        if (props.customer.name !== null) change.name = null;
      } else if (checked.normalizedName !== undefined) {
        if (checked.normalizedName !== props.customer.name) change.name = checked.normalizedName;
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
        if (checked.normalizedPhone !== props.revealedPhone) {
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
      props.onSaved(saved, phoneChanged);
    } catch (error) {
      if (isConflictError(error)) {
        setPhoneError('Another customer already has this phone number.');
      } else {
        setFormError(customerErrorMessage(error, 'Could not save customer. Try again.'));
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet
      open={open}
      onClose={onClose}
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
          <label className="flex min-h-touch cursor-pointer items-center gap-3 rounded-md border border-outline-variant bg-surface-low px-3 py-2 text-body">
            <input
              type="checkbox"
              className="size-5 shrink-0 accent-primary"
              checked={removeName}
              disabled={busy}
              onChange={(e) => {
                resetRequestId();
                setRemoveName(e.target.checked);
                if (formError) setFormError(undefined);
              }}
            />
            Remove name
          </label>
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
          <label className="flex min-h-touch cursor-pointer items-center gap-3 rounded-md border border-outline-variant bg-surface-low px-3 py-2 text-body">
            <input
              type="checkbox"
              className="size-5 shrink-0 accent-primary"
              checked={removePhone}
              disabled={busy}
              onChange={(e) => {
                resetRequestId();
                setRemovePhone(e.target.checked);
                if (formError) setFormError(undefined);
              }}
            />
            Remove phone number
          </label>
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
