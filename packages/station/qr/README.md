# Passing records by QR code

Two devices of one restaurant without internet: one shows codes, the other scans, looks, and accepts. The record is then on both, and whichever has internet first sends it. The server knows a record by its id, so it counts once.

## In a dock

Describe each kind of record that may be passed on. The rules must be the same as in `defineSyncKind` (see `../offline/README.md`), so keep the schema and the approval rule in one file that both use.

```ts
export const orderQr = defineQrKind({
  kind: 'orders.order.add',
  body: orderInput,
  view: (body) => ({ title: 'Order for Table T4', lines, totalPaise }),
  approval: (body) =>
    body.pricePaise ? { action: 'prices.override', text: 'Filter coffee ₹45 to ₹40' } : undefined,
});
```

`approval` also gets the docks that are on, for a rule that depends on them.

A diner's phone has no key, so its code is only a wish. Say what record it becomes:

```ts
export const dinerOrderQr = defineQrRequest({
  kind: 'qr.order.request',
  body: dinerInput, // what they chose, and the table's printed code; no prices
  toRecord: async (body) => ({ kind: 'orders.order.add', body: await priceAgain(body) }),
});
```

`toRecord` works out names, prices and what is sold out from this device's own menu, and checks that the code is for this restaurant. It fails if the result would need a manager. Its second argument has `read(path)`: what the server answers there, or what the device kept from it with `useKeepReady`. It may also return a `view` for the person who looks now, such as today's prices, which the record itself does not hold. If the order cannot be taken, throw `new QrError('NOT_POSSIBLE', 'Tea is sold out. …')`: staff read that text. The diner's page makes its codes with `requestCodes({ id, kind, body })`, where `id` is made once for each order and kept. A changed order needs a new `id`. Anyone can read these codes, so put no names or phone numbers in them.

## In a screen

```ts
const qr = createQr({ offline, kinds, requests, read });
```

| Need | Use |
|---|---|
| Show records | `await qr.send(ids)`, then one `QrDisplay` for each text |
| Camera | `openCamera({ video, onText, onLost, signal })`; `setTorch` is there only if the phone can |
| Put codes together | `createCollector()`, one for each time the camera opens; it says `part`, `done`, `other` or `broken` |
| What is in it | `await qr.read(scanned)`; saves nothing |
| Manager's PIN | if `preview.needsManager`: `await qr.approve(preview, { staffId, pin })` |
| Accept | `await qr.accept(preview, approvals)`; `added` is empty if it was all here already |

- Several codes: show them in turn, about 0.6 seconds each, with a way to stop on one. The order does not matter.
- `item.clash`: this device has something else under that id. Show it. Accepting leaves it out and saves the others.
- `preview.source === 'diner'`: say on the screen that nobody has checked it.
- Errors have a `code`: `QrError`, `CameraError`, or `OfflineError` as for saving. `NOT_THIS_RESTAURANT` can also mean that this device needs internet once. `CODE_TOO_OLD` means older than 12 hours, or a wrong clock on one of the two.

## What it protects

- Staff codes are sealed with the restaurant's key, which only its devices hold. A photo of a code shows nothing, and other restaurants, diners and changed codes are refused.
- The sender's pass never leaves the device. The code carries a proof that is good for one record with exactly this content. The server checks it, and the person's and the device's rights as they are then.
- Changes of a price, cancelling and cash need a manager on the device that accepts, also if one approved it on the first device: this device cannot check that. A manager who accepts needs no second PIN.
- If the copy without the PIN reaches the server first, it is held, and the copy with the PIN settles it. The same goes for a record that arrived before the one it belongs to.
- Two people who accept one diner's code on two devices make one record. If theirs differ, such as in the price, the first one counts, and the other stays on its device as not sent, with the reason `accepted_differently`, so that staff see it.

## Limits

- The sender does not learn whether the other person accepted. They are standing next to each other.
- A code from staff proves that a device of the restaurant made it, not which one. The server finds that out on arrival.
- A removed device can still make codes until it has internet once. What it made is held on arrival.
- 50 records or 40 codes at a time. One code holds 300 bytes, a usual order takes two or three.

## Trying it on phones

Open `#gallery/qr` in the staff app on two phones, over https. No sign-in is needed and the data is made up. One phone shows, the other scans and says how long it took and whether the browser or our own code read it.

| Phone | Browser | Small | Medium | Large | Light |
|---|---|---|---|---|---|
| Not tried yet | | | | | |
