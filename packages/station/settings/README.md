# Settings

A dock lists its settings with a label, type and default in its manifest. The database keeps only what a restaurant changed, so a new default reaches everyone who never chose.

```ts
const { payFirst } = await readSettings(tx, session, ordersManifest);
```

Read them in the transaction that uses them. A stored value of the wrong type gives the default.

- `GET /api/settings`: every approved dock with settings, for owners and managers.
- `PATCH /api/settings/:dockId`: `{ "payFirst": false }` changes only what it names; `null` goes back to the default. At most 25 at once. Open pages hear of it, and it is in the activity log, without texts and numbers.

There is no smallest or largest number in a manifest, so a dock checks that itself. Never make a secret a setting: this list goes to browsers.
