# Customers

One record per customer and restaurant: a name, a phone number or both. The same person at two restaurants is two records that know nothing of each other.

## Who may do what

| Right | Who | What |
|---|---|---|
| `customers.use` | Owner, manager, cashier, waiter | Search, add, open, record a yes or no to messages |
| `customers.phone` | Owner, manager, cashier | See a number, correct a name or number |
| `customers.delete` | Owner, manager | Delete |

## Addresses

| Address | Answer |
|---|---|
| `POST /api/customers/search` `{ text?, after?, limit? }` | `{ customers, total, next }`, newest first. Send `next` back as `after` |
| `POST /api/customers` `{ id, name?, phone? }` | The customer. `existing: true` means that someone already had this number: they are returned unchanged, so go on with the id in the answer |
| `GET /api/customers/:id` | The customer |
| `POST /api/customers/:id/phone` | `{ phone }`. Each look is in the activity log |
| `PATCH /api/customers/:id` `{ name?, phone? }` | The customer. `409` if someone else has the number |
| `POST /api/customers/:id/consent` `{ agreed, outletId? }` | The customer. An owner signed in by email must name the outlet for a yes |
| `POST /api/customers/:id/delete` | `{ ok: true }` |

No answer but `/phone` holds a number; the others say only `hasPhone`. A search finds a name by any part of it, and a number only when it is whole, so that nobody can work one out digit by digit.

## From a dock

Keep the customer's id in your own table, with a link to `customers (tenant_id, id)`. Never copy the name or number: a copy would survive deletion. Work through these, inside your own transaction, and never on the table itself:

```ts
const { customer } = await addCustomer(tx, principal, { id, name, phone });
const people = await getCustomers(tx, tenantId, ids); // deleted ones have deleted: true and no name
const phone = await showCustomerPhone(tx, principal, id); // checks the right, and is logged
const people = await getCarriedCustomers(tx, principal, ids); // names and numbers, for the rider whose runs these are
await nameCustomer(tx, principal, id, name); // only if the record has no name yet
await holdCustomer(tx, tenantId, id); // before writing free text about them: not deleted meanwhile
await setMessageConsent(tx, principal, { id: recordId, customerId, agreed: true });
await stopMessagesFromGuest(tx, tenantId, { id: recordId, customerId }); // the guest, on a page of their own
await phoneForMessage(tx, tenantId, id); // only for what the server sends by itself; null without a yes
```

Each of these checks the person's right. `getCustomers` does not: it shows names, so check `customers.use` on your address.

Add at most one customer in a transaction. If you also use `confirmActor`, call it first. Two transactions that lock the same things in opposite order stop each other, and one of them fails.

Events carry the id only. Check `messages.agreed` at the moment of sending, not earlier.

## Messages

No is the default. Every yes and no is kept with its time and outlet, and the newest one counts. A new phone number stops messages, because the yes was given for the old one.

## Deleting

The name and number are emptied at once and the id stays, so bills are kept without them. It cannot be undone. If the person comes back, they are a new record.

- **On the server's disk:** Postgres clears the old copy of the row, and the number in the index, by itself, usually within minutes. No query can reach it before that. Its bytes stay in the file until something is written over them.
- **In backups:** a backup made before the deletion still holds the name and number, encrypted. The last of these is removed after about five weeks. A restore deletes them again before the server opens, from a list of ids kept outside the database: see `infra/backup/README.md`.
- **In downloads:** a file the owner downloaded earlier is theirs to delete.
