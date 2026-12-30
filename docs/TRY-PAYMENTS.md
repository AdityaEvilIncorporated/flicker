# Try Flicker's payments with Razorpay test keys

On the Mac, user adi. Nothing live is touched and no real money moves. No key is ever shown.

## 1. Save the test secret

The key id is saved already. Razorpay shows a secret once, so make a new one: in **test mode**, under Websites & API keys, press **Generate secret** and give it a name of its own. Never press **Rotate secret**.

```
cd ~/Flicker/repo && flicker-unlock
sh scripts/save-pay-key.sh
```

It waits for you to copy the secret, asks Razorpay whether it is right, and only then saves it. Expected: `saved: flicker/razorpay-test-secret-2`, then `Razorpay accepts it.`

No webhook and no webhook secret are needed: Razorpay cannot reach the Mac, so the test server asks Razorpay instead. Do not add a webhook, and do not rotate any key at Razorpay.

## 2. Start the test copy

```
git fetch origin task/T-100-try-keys && git worktree add ../try-pay origin/task/T-100-try-keys
cd ../try-pay && corepack enable && pnpm install --frozen-lockfile
sh scripts/try-pay.sh
```

Expected after about a minute: two addresses, two sign-in addresses, and "Ready". It refuses to start with a key that is not a test key, or that Razorpay does not accept. Ctrl+C stops it and deletes its data.

## 3. What to try

1. Owner site, Settings, Your plan: pay once, close the form once, pay with a failing test payment, then pay with a good one.
2. Team site, the restaurant's Billing: send the payment back.
3. Owner site: autopay by card, then turn it off. Autopay by UPI if the account has it.
4. At Razorpay (test mode), look only: the orders carry the note `app: flicker`.

Only Razorpay's own test cards and test UPI addresses, never a real card.

## 4. Clean up

```
cd ~/Flicker/repo && git worktree remove ../try-pay
```

## Good to know

- One Razorpay account can serve several products. It has one API key per account ID, and messages may go to every address set up on it. So Flicker acts only on orders, payments and approvals it made itself, answers 200 to any other message, and marks its orders with the note `app: flicker`.
- Never rotate a key secret "immediately" while another product uses that key: its payments stop at once.
- The real server refuses to start with test keys. `FLICKER_PAY_TEST_KEYS` is never set there.
