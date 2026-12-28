# Board

Only the orchestrator edits this file. Each task is one branch and one pull request into `dev`.

**The owner approved all 16 stage 0 tasks on 2026-12-28 (D-007).** Screens are still shown to the owner before they are built.

## Stage 0: the base

A task may start as soon as everything it needs is merged. Tasks on one line run side by side, 3 at most, which leaves a thread for reviews.

1. T-002
2. T-003, T-004, T-008
3. T-005
4. T-006, T-009
5. T-007, T-010
6. T-011, T-013, T-014
7. T-012, T-015
8. T-016
9. T-017

T-018 was split off from T-009. It can run any time after T-007, and must be done before D01.
T-019 comes from the sign-in and staff reviews. It can run any time after T-007, and must be done before T-016.
T-020 was split off from T-016 and can start now.

**To avoid clashes:** each task uses only its own migration numbers, and adds one line where the server registers routes. If the lockfile clashes, take the one from `dev` and run `pnpm install` again.

| Task | Migration numbers |
|---|---|
| T-004 | 0001 to 0009 |
| T-006 | 0010 to 0019 |
| T-007 | 0020 to 0029 |
| T-009 | 0030 to 0039 |
| T-010 | 0040 to 0049 |
| T-011 | 0050 to 0059 |
| T-013 | 0060 to 0069 |
| T-014 | 0070 to 0079 |
| T-015 | 0080 to 0089 |

| Task | What | Needs | Model | State |
|---|---|---|---|---|
| [T-001](tasks/T-001.md) | First setup | | Strongest | Done |
| [T-002](tasks/T-002.md) | Repo skeleton and checks | T-001 | Mid | Done |
| [T-003](tasks/T-003.md) | Money, tax and receipts | T-002 | Strongest | Done |
| [T-004](tasks/T-004.md) | Databases and restaurant separation | T-002 | Strongest | Done |
| [T-005](tasks/T-005.md) | API base with safe errors | T-004 | Strongest | Done |
| [T-006](tasks/T-006.md) | Sign-in | T-005 | Strongest | Done |
| [T-007](tasks/T-007.md) | Staff, PINs, roles and devices | T-006 | Strongest | Done |
| [T-008](tasks/T-008.md) | Shared look and app shells | T-002 | Mid | Done |
| [T-009](tasks/T-009.md) | Dock kit and switches | T-005, T-008 | Strongest | Done |
| [T-010](tasks/T-010.md) | Messages between docks | T-009 | Strongest | In review (PR 10) |
| [T-011](tasks/T-011.md) | Offline storage and sync | T-007, T-010 | Strongest | Open |
| [T-012](tasks/T-012.md) | QR send and scan | T-011 | Strongest | Open |
| [T-013](tasks/T-013.md) | Live updates, settings and health | T-007, T-010 | Strongest | Open |
| [T-014](tasks/T-014.md) | Activity log, backup and export | T-007, T-010 | Strongest | Open |
| [T-015](tasks/T-015.md) | Admin essentials | T-013, T-014 | Strongest | Open |
| [T-016](tasks/T-016.md) | Public site, signup and setup | T-015 | Mid, with strongest review | Open |
| [T-017](tasks/T-017.md) | Stage 0 check | T-012, T-016 | Strongest | Open |
| [T-018](tasks/T-018.md) | Dock kit follow-ups | T-007, T-009 | Strongest | Open |
| [T-019](tasks/T-019.md) | Sign-in follow-ups | T-007 | Strongest | Open |
| [T-020](tasks/T-020.md) | Public site pages | T-008 | Mid | Open |
| T-021 | Get ready to go live, without deploying | | Strongest | Being written |

## Going live and features (D-009)

The site goes live as soon as stage 0 is complete (T-017). Features are built alongside it, in the order in `specs/release.md`, starting with D01 Menu. At most 4 build threads run at once, and a stage 0 task always goes first.

- Feature tasks are numbered from T-030.
- Base migrations use 0001 to 0099. A dock uses the hundred of its own number: D01 has 0100 to 0199, D02 has 0200 to 0299, and so on to D22.
- No dock starts before T-010 and T-018 are merged.
- D11 has no screens and D10 has only one, so those need designing first.
