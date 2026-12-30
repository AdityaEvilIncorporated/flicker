import { Field, Select } from '@flicker/ui';
import { useState } from 'react';

const OTHER = 'Other';

/** A reason from a short list, or in their own words. Empty until those are typed. */
export function useWhy(label: string, reasons: readonly string[]) {
  const [picked, setPicked] = useState(reasons[0] ?? OTHER);
  const [other, setOther] = useState('');
  const why = picked === OTHER ? other.trim() : picked;
  const field = (
    <>
      <Select
        label={label}
        value={picked}
        options={[...reasons, OTHER].map((r) => ({ value: r, label: r }))}
        onChange={setPicked}
      />
      {picked === OTHER && (
        <Field
          label="In your words"
          maxLength={80}
          value={other}
          onChange={(e) => setOther(e.target.value)}
        />
      )}
    </>
  );
  return { why, field };
}
