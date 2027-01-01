# Lessons

Check this before debugging. Add only. Format: **symptom or trap → what to do**.

L numbers come from an earlier AnatomLabs project; only entries that apply here were copied. New Flicker lessons get F numbers.

## Working method

- **L-010** Tests fail and the wrong thing gets blamed → read the failing test's own error. Launch, connection and version errors are the environment. Assertion errors are the code.
- **L-011** Retries burn the budget → after 3 failed full runs, stop and report. No automatic step up to a bigger model.
- **L-012** Fixing the tools instead of building the product → if tooling breaks twice, take the simpler path.
- **L-005** A protection blocks the person meant to do the work → every protection names who may write the files.
- **L-006, L-007** Agents' chat replies fail to parse, long prompts fail as arguments → pass work through files.
- **L-019** The stack changes after code is merged → search the repo for the old names first, then add small follow-up tasks. Keep each outside service behind one adapter.
- **L-034, L-038** A provider needs a credit card, or its free plan does not let you choose the region → check both at signup before writing tasks against it.
- **L-088** Test minutes run out → run checks once, on a finished pull request.
- **L-136** A guide looks complete → follow it word for word on an empty copy.
- **L-146** A cloud session cannot push a tag → merge there, and give the owner the tag command.

## Setup and tools

- **L-001** Browser tests: "Executable doesn't exist" → pin the exact Playwright version and install the matching browser.
- **L-002** Installs differ between machines → one root `package.json`, one lockfile, frozen installs.
- **L-003, L-025** Paths break depending on where a command runs → resolve from the file's own location, also in Tailwind and Vite config.
- **L-008** Model names go stale → never hard-code them.
- **L-009** Colour codes break output parsing → `CI=1 NO_COLOR=1` in scripts.
- **L-013** A service is started twice → scripts check before starting.
- **L-015** pnpm skips install scripts of packages such as esbuild → list them under `onlyBuiltDependencies` in the same pull request.
- **L-016** Check that typescript-eslint supports a new TypeScript version before upgrading.
- **L-017** Lint examples that are wrong on purpose fail the main lint run → keep them in their own ignored folder with their own test.
- **L-021** `node file.ts` cannot find extensionless imports → run TypeScript scripts with `tsx`.
- **L-036** A command that reads input inside a `while read` loop swallows the rest → add `< /dev/null`.
- **L-141** Compiled `.js` files get committed beside `.ts` → look at `git status` before `git add -A`.
- **L-153** Cloud sessions start on Node 22 → `/opt/node24/bin` is there; put it first on `PATH`.

## Database

- **L-042, L-107** Works as superuser, fails in production → migrate and test as a non-superuser with public rights removed.
- **L-024, L-083** "It was refused" passes for the wrong reason → isolation tests send a valid row and expect error 42501. Every refusal test has a matching success.
- **L-031** An update that marks a row done is refused → the read rule also applies to the new row. Test the change itself, not only reads.
- **L-032, L-030** The isolation test must find new tables by itself → every table with `tenant_id` has forced row rules, checked by one structural test.
- **L-103, L-098** Row rules run once per row → wrap session functions as `(SELECT ...)`, and `coalesce` values that can be null.
- **L-062** A background job's function can be called by any signed-in user → give the job its own narrow role and check the restaurant inside the function.
- **L-072** A numbering rule copied into routes gives two people the same number → one database rule, read back with `RETURNING`.
- **L-076** Five PIN tries become many when sent together → count first under a lock, then check.
- **L-079, L-130** `ON CONFLICT` surprises → a second unique key still raises an error, and BEFORE INSERT triggers still run.
- **L-067, L-070, L-097, L-117** Requests hang → never call storage, an outside service or a second connection inside a transaction.
- **L-073** Another request changes the row while a file is being saved → check again under the lock before saving.
- **L-029, L-084, L-099** Drizzle and lists or JSON → test by reading the stored value back. Store objects, never bare strings.
- **L-043** Drizzle changes the database client it is given → give it its own.
- **L-033, L-044** Drizzle wraps errors → test `err.cause.code`, and never pass its message on, because it holds the values.
- **L-045** "Drizzle schema mismatch" → two copies of drizzle-orm are installed. Keep one.
- **L-077, L-126** Search is slow under row rules → use a function that returns ids only, and compare ranges instead of `LIKE x || '%'`.
- **L-113** `DELETE` leaves bytes behind → decide how personal data is really erased.
- **L-119** Migrating and testing at the same time collide → run one after the other.

## Sign-in and privacy

- **L-039, L-046, L-066** Errors from JSON, Zod, Drizzle and Better Auth quote what the user typed → log a safe summary only, in every Hono app. A test sends a marker value and checks the logs.
- **L-047, L-140** Better Auth's authenticator step does not cover email-code sign-in by itself → add it, and make every sign-in page handle that answer.
- **L-068** A Better Auth plugin or upgrade adds addresses nobody guards → compare its list with ours each time.
- **L-069** A public form shows who is a customer → same reply for known and unknown phone numbers.
- **L-151** Names and numbers end up in logs → search with POST, never in the address.
- **L-108** Data loaded before sign-in stays empty after it → load it again. Test sign-in without a refresh.
- **L-132** Take a visitor's address from `cf-connecting-ip`, never `x-forwarded-for`.
- **L-134** A mark that protects real data must not be one click in the admin panel.

## Docks

- **L-095** Events are never delivered by themselves → build and test delivery before a dock relies on it.
- **L-094** A switch in the control database does not reach diner pages → send it as part of the change.
- **L-104** Reading old records when a dock is off needs both database access and a readable route.
- **L-082** One dock needs another → go through the base, and let a refusal not undo the caller's work.
- **L-052, L-060** Tests that list all docks break with each new one → test only the dock in question.
- **L-053** No `&`, `<` or `>` in a dock's name.
- **L-144** A new kind of record must join the owner's data download.

## Money

- **L-078** Day totals do not match the drawer → count money on the India day it moved, and take a refund off the method it was paid out by.
- **L-093** A new start date must not make old payments count again.

## Screens and browser tests

- **L-110** Green tests with a pretend server hide broken hand-overs → a flow between two people needs one browser test with two accounts on the real API.
- **L-143** Small samples hide search faults → test with lists of real size and near matches.
- **L-075, L-091, L-102** Speed limits fail at random → measure the built app, and set limits between two frame counts.
- **L-092, L-106** A mock of `**/api/**` also catches the dev server's own files → let other paths through.
- **L-059** Browser launch options go at the top of a test file, one file per set.
- **L-087** `hidden` does nothing beside a Tailwind display class → put it on a wrapper.
- **L-086** An absolutely placed control lands wrong → a transform on a parent moves its frame.
- **L-114** `getByText` also matches longer sentences → use `{ exact: true }`.
- **L-131** A new outside script, font or address is refused in production only → allow it in the site's `_headers` file.

## Server, backups and release

- **L-089** Live updates are missed after a restart → number events from the clock.
- **L-090, L-101, L-135** "Healthy" is not healthy → a new version must answer for some seconds, and checks must use more than `/health`.
- **L-037, L-111, L-125** A restore has the right row counts and is still broken → compare rights and settings too, and run an update on the copy.
- **L-026** A restore refuses to start → its connection limits must be at least the live server's.
- **L-056** Data left out of a backup must be listed, and checked to be empty after a restore.
- **L-127** A check that hides its error answers "no" when it could not ask → before deleting, accept only a clear answer.
- **L-081** Workers VPC fails although the tunnel looks healthy → run the tunnel on QUIC, not HTTP/2.
- **L-120** An outside company's webhook uses the site's address, not the server's.

## Flicker

- **F-001** (2026-12-28) A Cloudflare Tunnel does not work for an address whose domain is in another Cloudflare account → see D-005.
- **F-002** (2026-12-28) The plan described the old code from memory and got the database library wrong → check the code before writing a task that depends on it.
- **F-003** (2026-12-28) Better Auth refuses the right email code for a person whose `email_verified` is false, because it reserves a row whose id is not a uuid → make sign-ins with `email_verified` true. Only a code sent to the address signs in, so nothing is lost.
- **F-004** (2026-12-28) A role may fill only some columns, and Drizzle's `insert` names all of them → 42501. Write that insert by hand.
- **F-005** (2026-12-30) Approving and merging a pull request that also holds your own unreviewed commit is refused, and rightly → each last commit gets a yes from an agent that did not write it, written on the pull request, and pull requests go in one at a time in their order.
- **F-006** (2026-12-30) Telling others "it is merged" in the same step as the merge → the merge failed and the message was wrong. Send it after you have seen the answer.
- **F-007** (2026-12-30) Two branches pass alone and fail together: tests of one did not know a new rule of the other, and the first load went 0.2 kB over its limit → build and test them joined before the last merge.
- **F-008** (2026-12-30) A new gate, such as "agree first", breaks the tests of every branch still open → give the tests one helper for it (`sayYes` in `preparing.test.ts`) and tell the open branches.
- **F-009** (2026-12-30) Waiting ten minutes for a suite that failed at once → look at the first lines of its log after 30 seconds.
- **F-010** (2026-12-30) What saved usage: one lead who reads the difference and not the files, threads that send one message with commit, what ran and what did not, stacking a branch on one that is about to go in, and running only the suites a change touches until the last full run.
- **F-011** (2026-12-30) Conflicts came from the same few files: `Staff.tsx`, `Home.tsx`, `apps/api/e2e/admin-server.ts` and the migration numbers → do not build two tasks that need them at the same time, and take the numbers from the board.
- **F-012** (2026-12-30) One index file that also exports a big library puts it in every first load → `sideEffects` in the package's `package.json`, and lazy parts that only the owner needs.
- **F-013** (2026-12-30) `apps/api/src/roles.test.ts` fails for every new address until it is listed → decide who needs it, do not just add it.
- **F-014** (2026-12-30) When a role loses a right, browser tests of other features fail, because they used that role → search the tests for the role first. `FIRST_LOAD=1` with the web build prints the first load's size.
- **F-015** (2026-12-30) One payment account can serve several products, and its messages may reach all of them. After 24 hours of failed answers they are switched off → act only on ids we made, answer 200 to the rest, mark our orders, and never make a secret anew at once.
- **F-016** (2026-12-30) A server without payments answers 404 on `/api/pay`, which the browser logs as an error → expect it in browser tests.
- **F-017** (2026-12-30) A browser run cut off by a timeout leaves its servers on ports 4173, 4174 and 3000 → stop them before the next run.
- **F-018** (2026-12-30) After T-106 a page's name and arrow belong in the app header (`PageHeader`, `usePageHead`) → a heading with the same name shows it twice.
- **F-019** (2026-12-31) The docks, admin and offline browser tests all use port 3000, so they cannot run side by side → one after the other, or each in a network namespace of its own. Such a namespace needs a second interface besides loopback, otherwise Chrome says it is offline and tests fail for no reason.
- **F-020** (2026-12-31) A file name given to Playwright is a pattern: `orders.spec.ts` also runs `preorders` and `offline-orders` → write `/orders.spec.ts`.
- **F-021** (2026-12-31) A message shown right after `replaceSteps` was lost with the old page → on the T-103 branch it waits, so `await` it before a toast.
- **F-022** (2026-12-31) Better Auth turns trouble with the database into "wrong code" or "signed out" → an error of 500 or more is never the person's fault; answer "busy".
- **F-023** (2026-12-31) Trying again by itself used up a person's PIN tries → never repeat a request that counts tries, and always clear the browser at sign-out, even when the server is busy.
- **F-024** (2026-12-31) `git add -A` after a merge committed conflict markers → run `git diff --check` before the commit.
- **F-025** (2026-12-31) Two threads took the same task number → the lead gives out task and migration numbers before a thread starts.
- **F-026** (2026-12-31) After merging `dev`, tests cannot load a file and types fail → a merged branch brought new packages; run `pnpm install --frozen-lockfile` first.
- **F-027** (2027-01-01) GitHub stops the check after two minutes with "shutdown signal", or a test times out that takes a second alone → the machine is overloaded. Limit how many type checks run at once (`pnpm -r --parallel` starts one per package), and run the tests alone.
- **F-028** (2027-01-01) An offline test failed now and then, because changes reached the server too early → Playwright's `setOffline` ends some milliseconds before a closing browser does, and the app sends at once. Close it with `closeOffline` (`apps/web/e2e/close-offline.ts`). The app was right: the same records came again and were saved once.
- **F-029** (2027-01-01) A secret ended up in a local log while checking that it can be read → in zsh, `cmd 2>&1 >/dev/null | head` still prints the output. To check a vault item, count its characters and nothing else: `secret.sh get NAME 2>/dev/null | wc -c`.
- **F-030** (2027-01-01) A browser test failed every evening and passed by day → the test server moved its clock to noon of the next day, and the browser kept the real one. A made-up clock stays on the real day, or the browser gets the same one (`byDay` in `apps/api/e2e/dock-world.ts`).
- **F-031** (2027-01-01) A browser test failed once in many runs → it looked for a price, `6000`, in text with random ids, and one id held those digits. Take ids out before looking for digits.
- **F-032** (2027-01-02) Two tests failed only on one night → one had a real date written in as "another day", and that day came; the other ran a browser on UTC against a server on India's day. Count days from today, and give test browsers the time zone of a restaurant.
