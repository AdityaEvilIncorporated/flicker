/** Choosing a category or a tax, and making a new one without leaving the page. */
import { Button, Checkbox, Field, Select, Sheet } from '@flicker/ui';
import { gstRatesOn } from '@flicker/money';
import { useState } from 'react';
import { useCanSave, useOnline, useSave } from './common';
import { todayInIndia, type Category, type Tax } from './model';

export function CategoryPicker({
  categories,
  value,
  onChange,
  reload,
  disabled,
}: {
  categories: Category[];
  value: string;
  onChange: (id: string) => void;
  reload: () => void;
  disabled?: boolean;
}) {
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const { save, busy } = useSave();
  const canSave = useCanSave();
  async function add() {
    const id = crypto.randomUUID();
    const record = { name: name.trim() };
    const done = await save(
      '/categories',
      { method: 'POST', body: { id, record } },
      { local: { kind: 'menu.category.add', body: { record } } },
    );
    if (!done) return;
    reload();
    onChange(id);
    setAdding(false);
    setName('');
  }
  return (
    <div className="flex items-end gap-2">
      <Select
        label="Category"
        className="grow"
        disabled={disabled ?? false}
        value={value}
        onChange={onChange}
        options={[
          { value: '', label: 'Choose a category' },
          ...categories.map((c) => ({ value: c.id, label: c.name })),
        ]}
      />
      {!disabled && (
        <Button look="secondary" disabled={!canSave} onClick={() => setAdding(true)}>
          New
        </Button>
      )}
      <Sheet
        open={adding}
        onClose={() => setAdding(false)}
        title="New category"
        actions={
          <Button busy={busy} disabled={name.trim() === ''} onClick={() => void add()}>
            Add category
          </Button>
        }
      >
        <Field
          label="Category name"
          value={name}
          maxLength={120}
          onChange={(e) => setName(e.target.value)}
        />
      </Sheet>
    </div>
  );
}

export function TaxPicker({
  taxes,
  value,
  onChange,
  reload,
  disabled,
}: {
  taxes: Tax[];
  value: string;
  onChange: (id: string) => void;
  reload: () => void;
  disabled?: boolean;
}) {
  const [adding, setAdding] = useState(false);
  const [rate, setRate] = useState('');
  const [inPrice, setInPrice] = useState(false);
  const { save, busy } = useSave();
  const online = useOnline();
  // Suggestions only: the restaurant picks its own rate.
  const rates = [
    { value: '', label: 'Choose a rate' },
    ...gstRatesOn(todayInIndia()).map((p) => ({ value: String(p), label: `${p}% GST` })),
    { value: 'exempt', label: 'No tax' },
  ];
  async function add() {
    const id = crypto.randomUUID();
    const taxClass =
      rate === 'exempt' ? 'exempt' : `gst_${rate}${inPrice && rate !== '0' ? '_incl' : ''}`;
    const name =
      rate === 'exempt' ? 'No tax' : `GST ${rate}%${inPrice && rate !== '0' ? ' in price' : ''}`;
    const done = await save('/taxes', { method: 'POST', body: { id, record: { name, taxClass } } });
    if (!done) return;
    reload();
    onChange(id);
    setAdding(false);
  }
  return (
    <div className="flex items-end gap-2">
      <Select
        label="Tax"
        className="grow"
        disabled={disabled ?? false}
        value={value}
        onChange={onChange}
        options={[
          { value: '', label: 'Choose a tax' },
          ...taxes.map((x) => ({ value: x.id, label: x.name })),
        ]}
      />
      {!disabled && (
        <Button
          look="secondary"
          aria-label="New tax"
          disabled={!online}
          onClick={() => setAdding(true)}
        >
          New
        </Button>
      )}
      <Sheet
        open={adding}
        onClose={() => setAdding(false)}
        title="New tax"
        actions={
          <Button busy={busy} disabled={rate === ''} onClick={() => void add()}>
            Add tax
          </Button>
        }
      >
        <Select label="Rate" value={rate} onChange={setRate} options={rates} />
        <Checkbox
          label="The tax is already inside the price"
          checked={inPrice}
          onChange={setInPrice}
        />
      </Sheet>
    </div>
  );
}
