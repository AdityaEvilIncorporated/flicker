# Public site

Static pages, written to HTML at build time. No JavaScript is sent to the visitor.

`pnpm --filter @flicker/site dev` serves it on port 5176. `build` writes `dist/`.

## Build settings

Set in the build environment or in `apps/site/.env.local` (not committed).

| Setting | Used for | When empty |
|---|---|---|
| `SITE_NAME` | Product name on every page | `Flicker` |
| `SITE_URL` | Canonical links and `sitemap.xml` | Left out |
| `SITE_APP_URL` | "Log in" link | No link |
| `SITE_EMAIL` | Contact address | "Not published yet" |
| `SITE_PHONE` | Support number | "Not published yet" |

## Rules

- Call something ready only when it exists. Until then it says "Coming soon".
- No prices, customer counts or dates that the owner has not set.
- Forms stay switched off until T-016 connects them.
- Design screens are layout examples. Never take wording, legal or otherwise, from them.
- Privacy, terms and refund stay unwritten and marked draft until the owner gives the words.
