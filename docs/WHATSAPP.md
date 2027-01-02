# WhatsApp messages without staff

One number of ours writes for every restaurant. A restaurant only switches it on. Guests start the chat themselves,
from a button on the menu, their order or their punch card. Each message names the restaurant.

Steps for the owner, on the Mac (user adi). Nothing goes out before step 6.

## 1. Start with Meta's free test number

1. https://developers.facebook.com/apps, **Create App**, use case "Connect with customers through WhatsApp". Choose
   the business portfolio. This makes a test account with a **test number**
2. In the app: WhatsApp, **API Setup**. Note the **Phone number ID** and the **WhatsApp Business Account ID** of the
   test number
3. Under "To", add your own phone and type the code that comes on WhatsApp. The test number writes only to numbers
   added here, at most five by what other guides say. Meta's own page names no limit
4. App settings, Basic: the **App secret**

## 2. Make a token that does not end

The token on the API Setup page ends within a day. Use one of a system user:

1. https://business.facebook.com/settings, Users, **System users**, Add
2. **Assign assets**: the app (Manage app) and the WhatsApp account (Manage)
3. **Generate token** for the app, never expiring, with `whatsapp_business_messaging` and
   `whatsapp_business_management`

## 3. Save the six values

Copy a value, then run its line. Nothing is shown. The last two are made by the script.

```
cd ~/Flicker/repo && flicker-unlock
pbpaste | sh scripts/secret.sh put flicker/whatsapp-business-id
pbpaste | sh scripts/secret.sh put flicker/whatsapp-number-id
pbpaste | sh scripts/secret.sh put flicker/whatsapp-app-secret
pbpaste | sh scripts/secret.sh put flicker/whatsapp-token
sh scripts/secret.sh new flicker/whatsapp-verify
sh scripts/secret.sh new flicker/whatsapp-guest-key
pbcopy </dev/null
```

Expected after each: `saved: flicker/whatsapp-…`. `flicker/whatsapp-guest-key` is never changed: without it the server no longer
knows which guest opened which chat.

Once the release with this is live, send them to the server:

```
bash scripts/release/server.sh setup
bash scripts/release/server.sh settings
```

Expected: "Settings saved", and at the end "With the WhatsApp values." If one of the six is missing, nothing is sent and it says which. A minute later the server
asks Meta about the number and sends in its seven texts. **Do not make templates by hand**, their names would clash.

## 4. Tell Meta where to send replies

In the app: WhatsApp, **Configuration**, Webhook.

- Callback URL: the address of the order site, then `/api/whatsapp/messages`
- Verify token: `sh scripts/secret.sh get flicker/whatsapp-verify | pbcopy`, then paste
- Subscribe to: `messages`, `user_preferences`, `message_template_status_update`, `template_category_update`,
  `account_update`, `account_review_update`, `phone_number_name_update`

"Verify and save" must go through. It fails while the server does not run this release with the values.

## 5. Try it

1. Admin, the test restaurant, WhatsApp messages: a limit of 20
2. As its manager: Messages to guests, switch on "Thank you" with 0 hours, and "Send by itself"
3. On your own phone: open the menu from its code, tap "Get messages on WhatsApp", press Send
4. The answer comes at once. The thank-you comes within a minute or two after Meta approved the text, which can take
   a day, and between 9 am and 9 pm
5. Tap "Stop messages". You get one last answer, and nothing more

## 6. The real number

1. A **number that is on no WhatsApp**, and gets SMS or calls. Not your own: it shows to every guest
2. https://business.facebook.com/settings, Security Center: **verify the business**. Meta asks for papers with the
   legal name and address
3. WhatsApp Manager, Phone numbers, **Add**. The display name is ours, and Meta checks it. The name shows to guests
   only once it is approved
4. WhatsApp Manager, Overview: **add a payment card**. Without it nothing but free answers goes out
5. Give the system user this WhatsApp account too, if it is another one than the test account
6. Change `flicker/whatsapp-number-id`, and `flicker/whatsapp-business-id` if the account is another one, in the vault
   itself (the script refuses to overwrite). Then `server.sh settings`

Set a limit per restaurant in the admin. It is 0 for all until you do.

## Another number later

The number is one setting. Do point 6 of the last step again. Buttons and printed codes lead to an address of ours, which opens the
number of that day. Who agreed, who stopped and what was written stay.

**Add the new number to the same WhatsApp account.** Then the texts stay approved, and replies and STOP to the old
number still arrive and are answered from it while it is there. The server listens to one account only, so that it
never answers another product's people. In a new account Meta checks the texts again, and what guests write to the old
number is not heard, STOP neither. So only go from the test account to the real one before real guests use it.

Guests see a new chat from a number they do not know, so tell them beforehand from the old one if you can.

## What it costs

Checked in January 2027, for India, without GST. Meta changes its prices.

| | |
|---|---|
| A thank-you, birthday, "we miss you" or offer | Rs 0.86 each, when it is delivered |
| An answer within 24 hours after the guest wrote, a chatbot's too | The first 1,000 a month free for the number, then Rs 0.115 |

The limit of a restaurant counts every message, the first answer to each guest and what staff answer, so 300 a month costs at most about Rs 260.

Pages: [pricing](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing),
[opt-in](https://developers.facebook.com/documentation/business-messaging/whatsapp/getting-opt-in),
[policy](https://business.whatsapp.com/policy).

## The risks that are left

- **No rule of Meta's that we found plainly allows or forbids one number for many restaurants.** It forbids to
  speak for a business without its permission and to mislead about who writes. So the name is ours, each message and
  the button name the restaurant, and the restaurant switches it on itself. Meta can still object
- **All restaurants share one number.** If guests of one block it often, Meta slows or closes it for all. That is what
  the limits, the hours and the guest's own start are for. Set a limit to 0 to stop one restaurant at once
- Meta's AI rules bar general assistants, not one that answers for a business. A chatbot has to stay with the
  restaurant's menu, hours and bookings, and must always offer a way to a person
- The privacy text should name Meta. That is for the lawyer, with the consent rules of the DPDP Act

## Not tried yet

Everything was tested with a stand-in, from Meta's documentation. Never with the real service: the setup, the seven
texts, the prices, and how the messages look on a phone.
