import type { LegalDetails } from '@flicker/station/legal/check';
import type { Deal } from './data';

/** Who agrees, and what holds for this restaurant only. The same before and after the yes. */
export function Parties({ legal, deal }: { legal: LegalDetails; deal: Deal | null }) {
  const rows: [name: string, value: string][] = [
    ['Legal name', legal.legalName],
    ['Address', legal.address],
    ['GSTIN', legal.gstin ?? 'None'],
    ['FSSAI number', legal.fssai ?? 'Not given'],
    ...(deal ? ([['Agreed for the restaurant by', deal.signatory]] as [string, string][]) : []),
    ...(deal?.notes ? ([['For your restaurant only', deal.notes]] as [string, string][]) : []),
  ];
  return (
    <dl className="flex flex-col gap-3 rounded-md border border-outline-variant bg-surface-bright p-4 wrap-anywhere">
      {rows.map(([name, value]) => (
        <div key={name}>
          <dt className="text-caption text-on-surface-variant">{name}</dt>
          <dd className="whitespace-pre-line text-label-lg">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
