import { callServer, useOnline, useServer, type ScreenProps } from '@flicker/dock-sdk/ui';
import { gstRatesOn, readTaxClass } from '@flicker/money';
import { Button, Field, Select, Toggle, useToast } from '@flicker/ui';
import { useState } from 'react';
import type { Business, ServiceCode, TaxRules } from '../offline-bodies';
import {
  CARD,
  Hint,
  OfflineNote,
  Pair,
  Problem,
  problemText,
  refusalOf,
  useWork,
  Waiting,
} from './common';
import { forgetMine } from './data';
import { BILLING_PATH, today } from './model';

interface Answer {
  rules: TaxRules | null;
  business: Omit<Business, 'id'> | null;
}

export default function TaxScreen({ canChange }: ScreenProps) {
  const { data, error, reload } = useServer<Answer>(`${BILLING_PATH}/tax`);
  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-3">
      <OfflineNote>No internet. Changing these needs a connection.</OfflineNote>
      {data ? (
        <Settings key={data.rules?.id} {...data} canChange={canChange} reload={reload} />
      ) : (
        <Waiting error={error} reload={reload} what="the settings" />
      )}
    </div>
  );
}

const REGIMES = [
  { value: 'regular', label: 'Regular' },
  { value: 'composition', label: 'Composition' },
] as const;

const CODES = [
  { value: '9963', label: 'Up to ₹5 crore (9963)' },
  { value: '996331', label: 'Above ₹5 crore (996331)' },
] as const;

const wholePercent = (text: string, least: number, most: number): number | undefined => {
  const n = /^\d{1,3}$/.test(text.trim()) ? Number(text) : -1;
  return n >= least && n <= most ? n : undefined;
};

function Settings({
  rules,
  business,
  canChange,
  reload,
}: Answer & { canChange: boolean; reload: () => void }) {
  const online = useOnline();
  const toast = useToast();
  const { run, busy } = useWork();
  const hasGstin = business !== null && business.gstin !== null;
  const [regime, setRegime] = useState<'regular' | 'composition'>(
    rules?.regime === 'composition' ? 'composition' : 'regular',
  );
  const [typedTax, setTypedTax] = useState(rules?.typedTaxClass ?? 'gst_5');
  const [code, setCode] = useState<ServiceCode>(rules?.serviceCode ?? '9963');
  const [limit, setLimit] = useState(String(rules?.discountLimitPercent ?? 10));
  const [round, setRound] = useState(rules?.roundToRupee ?? true);
  // Off until the owner turns it on, and even then staff ask the guest each time.
  const [offers, setOffers] = useState(rules !== null && rules.serviceCharge !== null);
  const [percent, setPercent] = useState(String(rules?.serviceCharge?.percent ?? ''));
  const [chargeTax, setChargeTax] = useState(rules?.serviceCharge?.taxClass ?? 'gst_5');
  const [problem, setProblem] = useState<string>();
  const [saveId, setSaveId] = useState(() => crypto.randomUUID());

  if (business === null) {
    return (
      <Hint>
        Bills need the legal details of the restaurant. The owner can give them on Home, and then
        set the tax here.
      </Hint>
    );
  }

  const rates = gstRatesOn(today());
  /** Always with the one that is set, also if it is not offered any more. */
  const options = (codes: readonly string[], now: string) =>
    [...new Set([...codes, now])].map((value) => {
      const tax = readTaxClass(value);
      const name = !tax || tax.kind === 'exempt' ? 'No tax' : `GST ${tax.rateBp / 100}%`;
      const how = !tax || tax.rateBp === 0 ? '' : tax.inclusive ? ', in the price' : ', added';
      return { value, label: `${name}${how}` };
    });
  const taxed = rates.filter((r) => r > 0);
  const added = rates.map((r) => `gst_${r}`);
  const inPrice = taxed.map((r) => `gst_${r}_incl`);

  const limitPercent = wholePercent(limit, 0, 100);
  const chargePercent = wholePercent(percent, 1, 20);
  const ok = limitPercent !== undefined && (!offers || chargePercent !== undefined);

  const change =
    <T,>(set: (value: T) => void) =>
    (value: T) => {
      set(value);
      // Other settings are another change.
      setSaveId(crypto.randomUUID());
    };

  const save = () =>
    run(
      async () => {
        setProblem(undefined);
        await callServer(`${BILLING_PATH}/tax`, {
          method: 'POST',
          recordId: saveId,
          body: {
            regime: hasGstin ? regime : 'unregistered',
            typedTaxClass: typedTax,
            roundToRupee: round,
            discountLimitPercent: limitPercent,
            serviceCharge: offers ? { percent: chargePercent, taxClass: chargeTax } : null,
            serviceCode: code,
          },
        });
        forgetMine();
        toast('Saved. It counts for new bills.');
        setSaveId(crypto.randomUUID());
        reload();
      },
      (error) => {
        setProblem(problemText(error));
        if (refusalOf(error)) setSaveId(crypto.randomUUID());
      },
    );

  const off = !canChange || !online || busy;
  return (
    <>
      <div className={`${CARD} *:p-3`}>
        <Pair name="GSTIN" value={<strong>{business.gstin ?? 'Not registered'}</strong>} />
      </div>
      {hasGstin && (
        <Select
          label="GST type"
          value={regime}
          options={REGIMES}
          disabled={off}
          onChange={change(setRegime)}
        />
      )}
      {hasGstin && regime === 'regular' ? (
        <>
          <Select
            label="Tax on items you type in"
            value={typedTax}
            options={options([...added, ...inPrice], typedTax)}
            disabled={off}
            onChange={change(setTypedTax)}
          />
          <Select
            label="Sales in a year, for the service code (SAC)"
            value={code}
            options={CODES}
            disabled={off}
            onChange={change(setCode)}
          />
        </>
      ) : (
        <Hint>
          {hasGstin ? 'A composition bill shows no GST.' : 'Without a GSTIN, bills show no GST.'}
        </Hint>
      )}
      <Field
        label="Discount a cashier can give alone"
        prefix="%"
        inputMode="numeric"
        autoComplete="off"
        maxLength={3}
        value={limit}
        disabled={off}
        hint="Above this a manager enters their PIN."
        error={limitPercent === undefined ? 'Type a whole number from 0 to 100.' : undefined}
        onChange={(e) => change(setLimit)(e.target.value)}
      />
      <div className={`${CARD} *:px-3`}>
        <Toggle
          label="Round to the nearest rupee"
          checked={round}
          disabled={off}
          onChange={change(setRound)}
        />
        <Toggle
          label="Offer a service charge"
          hint="Never added by itself. Staff ask the guest each time."
          checked={offers}
          disabled={off}
          onChange={change(setOffers)}
        />
      </div>
      {offers && (
        <>
          <Field
            label="Service charge"
            prefix="%"
            inputMode="numeric"
            autoComplete="off"
            maxLength={2}
            value={percent}
            disabled={off}
            error={
              percent !== '' && chargePercent === undefined
                ? 'Type a whole number from 1 to 20.'
                : undefined
            }
            onChange={(e) => change(setPercent)(e.target.value)}
          />
          {hasGstin && regime === 'regular' && (
            <Select
              label="Tax on the service charge"
              value={chargeTax}
              options={options(added, chargeTax)}
              disabled={off}
              onChange={change(setChargeTax)}
            />
          )}
        </>
      )}
      <Problem text={problem} />
      {canChange && (
        <Button busy={busy} disabled={off || !ok} onClick={() => void save()}>
          Save
        </Button>
      )}
      <Hint>Changes count for new bills only.</Hint>
    </>
  );
}
