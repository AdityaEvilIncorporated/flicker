import { cleanNumber, isGstin } from '@flicker/station/legal/check';
import { Button, Field } from '@flicker/ui';
import { useState } from 'react';
import type { Buyer } from '../offline-bodies';
import { Header, Hint } from './common';

function gstinProblem(text: string): string | undefined {
  const gstin = cleanNumber(text);
  if (isGstin(gstin)) return undefined;
  return gstin.length === 15
    ? 'Check this GSTIN. A letter or number in it is not right.'
    : 'A GSTIN has 15 letters and numbers.';
}

/** For whose business the bill is. Without all three the guest cannot claim the tax back. */
export function BuyerPage({
  buyer,
  onDone,
  onBack,
}: {
  buyer: Buyer | null;
  onDone: (buyer: Buyer | null) => void;
  onBack: () => void;
}) {
  const [gstin, setGstin] = useState(buyer?.gstin ?? '');
  const [name, setName] = useState(buyer?.name ?? '');
  const [address, setAddress] = useState(buyer?.address ?? '');
  const [left, setLeft] = useState(false);
  const problem = gstinProblem(gstin);
  const typed = { gstin: cleanNumber(gstin), name: name.trim(), address: address.trim() };
  const ok = problem === undefined && typed.name !== '' && typed.address !== '';
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (ok) onDone(typed);
      }}
    >
      <Header back={onBack} title="Business guest" />
      <Hint>For a guest who needs their GSTIN on the bill.</Hint>
      <Field
        label="GSTIN"
        autoComplete="off"
        autoCapitalize="characters"
        spellCheck={false}
        maxLength={20}
        value={gstin}
        error={left && gstin.trim() !== '' ? problem : undefined}
        onChange={(e) => setGstin(e.target.value)}
        onBlur={() => setLeft(true)}
      />
      <Field
        label="Business name"
        autoComplete="off"
        maxLength={200}
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <Field
        label="Address"
        autoComplete="off"
        maxLength={400}
        value={address}
        onChange={(e) => setAddress(e.target.value)}
      />
      <Button type="submit" disabled={!ok}>
        Put on the bill
      </Button>
      {buyer !== null && (
        <Button look="secondary" onClick={() => onDone(null)}>
          Remove from the bill
        </Button>
      )}
    </form>
  );
}
