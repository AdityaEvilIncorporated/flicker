import type { Database, Tx } from '@flicker/db';
import {
  customerChange,
  customerConsent,
  customerInput,
  customerSearch,
  recordId,
} from '@flicker/schemas';
import type { Context, Hono } from 'hono';
import type { StationEnv } from '../src/app';
import { AppError } from '../src/errors';
import { readJson } from '../src/record-id';
import { getPrincipal, type Principal } from '../staff/access';
import type { StaffService } from '../staff/service';
import {
  addCustomer,
  changeCustomer,
  deleteCustomer,
  getCustomer,
  searchCustomers,
  setMessageConsent,
  showCustomerPhone,
} from './service';

export interface CustomersOptions {
  readonly dataDb: Database;
  readonly staff: Pick<StaffService, 'requireStaff'>;
}

type Ctx = Context<StationEnv>;

function whoAsks(c: Ctx): Principal {
  const principal = getPrincipal(c);
  if (principal === undefined) throw new AppError('UNAUTHORIZED');
  return principal;
}
const customerId = (c: Ctx) => recordId.parse(c.req.param('id')).toLowerCase();
function requestRecordId(c: Ctx): string {
  const id = c.get('recordId');
  if (id === undefined) throw new AppError('RECORD_ID_REQUIRED');
  return id;
}

/** `/api/customers`. Names and numbers travel in bodies only, never in an address (L-151). */
export function mountCustomers(app: Hono<StationEnv>, { dataDb, staff }: CustomersOptions): void {
  const inTenant = <T>(actor: Principal, work: (tx: Tx) => Promise<T>) =>
    dataDb.withTenant({ tenantId: actor.tenantId }, work);

  app.post('/api/customers/search', staff.requireStaff('customers.use'), async (c) => {
    const actor = whoAsks(c);
    const query = await readJson(c, customerSearch);
    return c.json(await inTenant(actor, (tx) => searchCustomers(tx, actor.tenantId, query)));
  });

  app.post('/api/customers', staff.requireStaff('customers.use'), async (c) => {
    const actor = whoAsks(c);
    const body = await readJson(c, customerInput);
    const { customer, added, existing } = await inTenant(actor, (tx) =>
      addCustomer(tx, actor, body),
    );
    if (!added && !existing) c.header('X-Idempotent-Replay', 'true');
    return c.json({ ...customer, existing }, added ? 201 : 200);
  });

  app.get('/api/customers/:id', staff.requireStaff('customers.use'), async (c) => {
    const actor = whoAsks(c);
    const id = customerId(c);
    return c.json(await inTenant(actor, (tx) => getCustomer(tx, actor.tenantId, id)));
  });

  // A POST because each look is written down.
  app.post('/api/customers/:id/phone', staff.requireStaff('customers.phone'), async (c) => {
    const actor = whoAsks(c);
    const id = customerId(c);
    return c.json({ phone: await inTenant(actor, (tx) => showCustomerPhone(tx, actor, id)) });
  });

  app.patch('/api/customers/:id', staff.requireStaff('customers.phone'), async (c) => {
    const actor = whoAsks(c);
    const id = customerId(c);
    const change = await readJson(c, customerChange);
    const changeId = requestRecordId(c);
    return c.json(await inTenant(actor, (tx) => changeCustomer(tx, actor, id, change, changeId)));
  });

  app.post('/api/customers/:id/consent', staff.requireStaff('customers.use'), async (c) => {
    const actor = whoAsks(c);
    const answer = {
      ...(await readJson(c, customerConsent)),
      id: requestRecordId(c),
      customerId: customerId(c),
    };
    return c.json(await inTenant(actor, (tx) => setMessageConsent(tx, actor, answer)));
  });

  app.post('/api/customers/:id/delete', staff.requireStaff('customers.delete'), async (c) => {
    const actor = whoAsks(c);
    const id = customerId(c);
    await inTenant(actor, (tx) => deleteCustomer(tx, actor, id));
    return c.json({ ok: true });
  });
}
