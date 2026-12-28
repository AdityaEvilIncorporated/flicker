import { Empty, Field, Select, Table } from '@flicker/ui';
import { useState } from 'react';
import { useLoad } from '../api';
import { Ready, StatusChip } from '../parts';
import type { RestaurantRow } from '../types';
import { rupees } from '../words';

type Show = 'all' | 'active' | 'trial' | 'suspended';
const SHOWS: { value: Show; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'active', label: 'Active' },
  { value: 'trial', label: 'On trial' },
  { value: 'suspended', label: 'Suspended' },
];

export function Restaurants() {
  const page = useLoad<{ restaurants: RestaurantRow[]; more: boolean }>('restaurants');
  const [typed, setTyped] = useState('');
  const [show, setShow] = useState<Show>('all');
  return (
    <Ready from={page}>
      {({ restaurants, more }) => {
        if (restaurants.length === 0) {
          return <Empty title="No restaurants yet">Approve a request, and it appears here.</Empty>;
        }
        const words = typed.trim().toLowerCase();
        const found = restaurants.filter(
          (r) =>
            `${r.name} ${r.city ?? ''}`.toLowerCase().includes(words) &&
            (show === 'all' || (show === 'trial' ? r.onTrial : r.status === show)),
        );
        return (
          <div className="flex flex-col gap-4">
            <div className="flex flex-wrap gap-3">
              <Field
                label="Search"
                type="search"
                className="min-w-48 grow"
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
              />
              <Select
                label="Show"
                className="w-40"
                value={show}
                options={SHOWS}
                onChange={setShow}
              />
            </div>
            {found.length === 0 ? (
              <p role="status">No restaurant matches.</p>
            ) : (
              <Table
                caption="Restaurants"
                rows={found}
                rowKey={(r) => r.id}
                columns={[
                  {
                    head: 'Restaurant',
                    cell: (r) => (
                      <a
                        href={`#/restaurants/${r.id}`}
                        className="flex min-h-touch items-center text-label-lg text-primary"
                      >
                        {r.name}
                      </a>
                    ),
                  },
                  { head: 'City', cell: (r) => r.city ?? '' },
                  { head: 'A month', numeric: true, cell: (r) => rupees(r.nowPaise) },
                  { head: 'Status', cell: (r) => <StatusChip {...r} /> },
                ]}
              />
            )}
            {more && <p>Only the first 1,000 are shown.</p>}
          </div>
        );
      }}
    </Ready>
  );
}
