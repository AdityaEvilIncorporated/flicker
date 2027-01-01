# Public site

Static pages, written to HTML at build time. No JavaScript is sent to the visitor.

`pnpm --filter @flicker/site dev` serves it on port 5176. `build` writes `dist/`.

## Build settings

Set in the build environment or in `apps/site/.env.local` (not committed).

| Setting        | Used for                          | When empty                          |
| -------------- | --------------------------------- | ----------------------------------- |
| `SITE_NAME`    | Product name on every page        | `Flicker`                           |
| `SITE_URL`     | Canonical links and `sitemap.xml` | Left out                            |
| `SITE_APP_URL` | "Log in" and "Sign up" links      | No links, and nothing about sign-up |
| `SITE_EMAIL`   | Contact address                   | Left out                            |
| `SITE_PHONE`   | Support number                    | Left out                            |

## Rules

- Call something ready only when it exists. Until then it says "Being built".
- No prices, customer counts or dates that the owner has not set.
- Forms are plain HTML and go to `/api/enquiries` (`apps/api/src/enquiries`), which shows them in the admin panel. The answer is always a page: `message-sent` or `message-not-sent`.
- The mark and the drawn table are in `src/drawing.tsx`. No inline styles: the site's security header blocks them.
- Design screens are layout examples. Never take wording, legal or otherwise, from them.
- Privacy, terms and refund stay unwritten and marked draft until the owner gives the words.
