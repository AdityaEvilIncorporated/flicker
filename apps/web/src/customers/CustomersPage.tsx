import { ErrorState } from '@flicker/ui';
import { useEffect, useState } from 'react';
import { CustomerDetails } from './CustomerDetails';
import { CustomerList } from './CustomerList';
import { parseCustomerRoute } from './format';

export interface CustomersPageProps {
  readonly hash: string;
  readonly permissions: readonly string[];
  readonly kind: 'staff' | 'owner';
}

function useBrowserOnline(): boolean {
  const [online, setOnline] = useState(() =>
    typeof navigator === 'undefined' ? true : navigator.onLine,
  );
  useEffect(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => {
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
    };
  }, []);
  return online;
}

export default function CustomersPage({ hash, permissions, kind }: CustomersPageProps) {
  const online = useBrowserOnline();
  const canUse = permissions.includes('customers.use');
  const canSeePhone = permissions.includes('customers.phone');
  const canDelete = permissions.includes('customers.delete');
  const route = parseCustomerRoute(hash) ?? { kind: 'list' as const };

  if (!canUse) {
    return (
      <div className="mx-auto w-full max-w-2xl">
        <ErrorState
          title="Access denied"
          action={
            <a
              href="#/"
              className="inline-flex min-h-touch w-full items-center justify-center rounded border border-outline bg-surface-bright px-4 py-2 text-label-lg text-on-surface"
            >
              Go home
            </a>
          }
        >
          Your role cannot open customer records.
        </ErrorState>
      </div>
    );
  }

  if (route.kind === 'details') {
    return (
      <CustomerDetails
        key={route.id}
        customerId={route.id}
        canSeePhone={canSeePhone}
        canDelete={canDelete}
        hasDeviceOutlet={kind === 'staff'}
        online={online}
      />
    );
  }

  return <CustomerList canSeePhone={canSeePhone} online={online} />;
}
