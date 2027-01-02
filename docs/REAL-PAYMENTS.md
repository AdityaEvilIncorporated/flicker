# Switch on real payments

How restaurants begin to pay us with real money. In this order, and nothing is charged before part B. Real names and addresses are in the vault, never here. Commands run on the owner's Mac.

**Checked on 1 January 2027** in the live Razorpay account: cards, UPI, card autopay and UPI Autopay are "Activated", and the site is approved. The account also serves another product, which takes real payments there:

- **Never press "Rotate" or "Revoke"** on a secret, and leave the webhook that is there as it is.
- A new secret works next to the old one, up to 10 in each mode: [Razorpay, API key secrets](https://razorpay.com/docs/payments/dashboard/account-settings/api-key-secrets).
- Each webhook gets the messages of both products. Flicker looks for the order among its own, finds none, answers 200 and stores nothing of it. The other product does the same with ours.

## A. Keys and webhook (owner)

1. Save the key and the secret. At Razorpay: Account & Settings, API keys. Copy the Public key, then press **Generate secret** and give it a name of its own.

   ```bash
   cd ~/Flicker/repo && flicker-unlock
   sh scripts/save-pay-key.sh live
   ```

   Expected: `Razorpay accepts it.`, then `All three values are in the vault.`

2. Give them to the server. Type "go live" when asked. `launch-env.sh` ends in a folder that may hold an old release, and a script from before v1.2.0 leaves the keys out without a word. So go to a folder with the newest release after it:

   ```bash
   source ~/Flicker/launch-env.sh && cd ~/Flicker/preview
   git describe --tags   # the release that is live
   bash scripts/release/server.sh setup
   bash scripts/release/server.sh settings
   ```

   Expected: "Ready", then "Settings saved" and "With the Razorpay keys." Do not go on before the admin site, Ways to pay, says "Connected, real charges are off".

3. Only now add the webhook. Before step 2 the server refuses every message, and Razorpay switches off a webhook that fails for 24 hours.

   ```bash
   cd ~/Flicker/preview && sh scripts/save-pay-key.sh webhook
   ```

   At Razorpay: Webhooks, Add New Webhook. URL `https://app.<bare name>/api/pay/messages`, the secret from the clipboard, and the events `payment.captured`, `payment.failed`, `order.paid` and all of `refund` and `token`.

4. Look at the webhook at Razorpay again. Expected: "Enabled".

Without the webhook payments still count: the server also asks Razorpay by itself, after 2, 5 and 15 minutes and then less often.

## B. Paying by hand

Needs the release with database step 0103, which switches autopay off.

1. Admin, Ways to pay: "Autopay by card" and "Autopay by UPI" are **off**, "Single payments" is on. Then the owner switches on "Take real money".
2. Take a made-up restaurant that pays nothing yet. Under Features and prices set one feature to Paid at Rs 10, and agree to it as its owner. Do not lower the price of one that owes more already: a month costs what the price was on the day it began, so the old amount stays due.
3. Sign in as its owner. Settings, Your plan: it says what is due. Press "Pay", and pay by UPI. Expected: "₹10 paid", and a receipt by email.
4. Admin, Ways to pay: "Last message from it" shows a time just now. If not, the webhook is wrong: look at it at Razorpay. The payment counts all the same.
5. Admin, the restaurant, Billing: press "Refund" and give a reason. Expected: "₹10 sent back" within minutes, an email to the owner, and the month is due again. The bank can take some working days.
6. Once more: open the form and close it. Expected: "Not paid" and "Try again".
7. Set the feature back to Free on the day of step 2. A day later that month stays due.

Now every restaurant can pay by hand. If anything is wrong, switch "Take real money" off: nobody can start a payment then.

## C. Autopay, a few days later

Razorpay must tell the payer before each monthly charge: 24 hours before for UPI, 36 hours and 5 minutes for cards. Test mode cannot do that, so one real charge has to prove it. With a made-up restaurant it takes two days instead of a month, and Rs 11: Rs 1 comes back by itself, and Rs 10 goes to our own Razorpay account, less its fee.

Start between 9 and 20 o'clock, so that the email of step 7 comes at once.

1. At Razorpay: Webhooks, the one that ends in `/api/pay/messages`, Edit, tick everything under `token`, save. Leave its secret alone. Without these events autopay works too, but a change at the bank shows later.
2. Admin, a made-up restaurant that owes nothing: set one feature to Paid at Rs 10. Its owner agrees to it.
3. Its Billing: "Record payment" for a whole month from today, Rs 10, reference "autopay-test".
4. Ways to pay: switch on "Autopay by card". **All restaurants are offered it from then on.** If a real one is on the server, switch it off again right after step 5. An approval that was given goes on.
5. Its owner: Your plan, "Turn on autopay", with a real card. Rs 1 confirms the card and goes back by itself. The payment can go through and the bank still refuses the card for monthly charges: the page then says "Not approved by your bank", and its Billing says why. Try another card. Ways to pay now shows a time under "Last message from it".
6. Admin, its Billing: "Correct" the payment of step 3, so that it ends **tomorrow**. Any later, and the email comes a day or more later.
7. Within minutes its owner gets an email with the day of the charge. **This is the step that failed in test mode.** If Billing shows a failed try instead, autopay stays off: note the reason it shows and ask Razorpay.
8. The day after tomorrow, from 10 o'clock, the charge goes out. Expected: a receipt by email, and "Paid online" in Billing.
9. Turn autopay off on the owner's page, and set the feature back to Free. Do not refund the Rs 10: the month would be due again.

If all of it worked, leave "Autopay by card" on. Then do the same with "Autopay by UPI" and another made-up restaurant. A UPI charge can take 24 to 36 hours to show as paid.

## Why not Razorpay Subscriptions

Our calls are the ones Razorpay documents for [charging a card](https://razorpay.com/docs/api/payments/recurring-payments/cards/create-subsequent-payments.md) and [charging by UPI](https://razorpay.com/docs/api/payments/recurring-payments/upi/create-subsequent-payments): an order with `notification`, then the recurring payment after that time. Subscriptions would send the announcement for us, but [a subscription by UPI cannot be changed](https://razorpay.com/docs/payments/subscriptions/faqs.md). Here each restaurant has its own price, features come and go, and a setup cost is paid once. So we stay with this.

Above Rs 15,000 a month the payer must approve each charge, so such a restaurant pays by hand. The server does not offer it autopay.
