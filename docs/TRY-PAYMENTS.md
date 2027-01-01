# Try Flicker's payments with Razorpay test keys

On the Mac, user adi. Nothing live is touched and no real money moves. No key is ever shown.

## 1. Save the test secret

The key id is saved already. Razorpay shows a secret once, so make a new one: in **test mode**, under Websites & API keys, press **Generate secret** and give it a name of its own. Never press **Rotate secret**.

```
cd ~/Flicker/repo && flicker-unlock
git fetch origin dev && git worktree add --detach ../try-pay origin/dev
cd ../try-pay
sh scripts/save-pay-key.sh
```

It waits for you to copy the secret, asks Razorpay whether it is right, and only then saves it. Expected: `saved: flicker/razorpay-test-secret-2`, then `Razorpay accepts it.`

No webhook and no webhook secret are needed: Razorpay cannot reach the Mac, so the test server asks Razorpay instead. Do not add a webhook, and do not rotate any key at Razorpay.

## 2. Start the test copy

In the same window:

```
corepack enable && pnpm install --frozen-lockfile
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

## What the tries of 31 December 2026 showed

With Razorpay's real form and test keys, twice, with the server's own code. No real money moved.

| Step | Result |
| --- | --- |
| Close the form, a failing payment, a good payment by net banking, the receipt | Worked |
| Refund by the team | Worked, but late: the test server's clock was behind the real time. Repaired after the second try, and not tried since |
| Card autopay: approve, and turn off | Worked |
| Announce the monthly charge (`POST /v1/orders` with `notification`) | **Refused**: HTTP 400, `BAD_REQUEST_ERROR`, `input_validation_failed`, "The id provided does not exist". The same with two cards in the first try and a third in the second, with and without `customer_id` |
| The same charge without announcing it, sent by hand | Worked: the recurring payment was captured within 7 minutes |
| UPI, once or as autopay | Not offered by the form. UPI seems to be off for this account |

So the approval is good, and only the announcement fails. Razorpay's page on testing card autopay says that test mode sends no announcement and does not register approvals with the banks. That probably explains it, but it is a guess.

### What to try next

1. The owner asks Razorpay's support: does `notification.token_id` work for cards in test mode? Are recurring card payments, UPI and UPI Autopay switched on for the live account?
2. Keep autopay off for restaurants until they answer. Paying once is ready to go on.
3. **Do not drop the announcement for real charges** to get round this: the customer must be told a day before.
4. If support says that test mode cannot do it, leave `notification` out for test keys only (`createOrder` in `apps/api/src/pay/razorpay.ts`), and try the whole month again.
5. Run the refund once more, to see it go out by itself.
