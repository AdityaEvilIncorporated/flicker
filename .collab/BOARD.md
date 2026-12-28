# Board

Only the orchestrator edits this file. Each task is one branch and one pull request into `dev`.

**No feature work starts until the owner approves this plan.**

## Stage 0: the base

Built one at a time, in this order. T-003 and T-008 share no files with the others and may run alongside.

| Task | What | Needs | Model | State |
|---|---|---|---|---|
| [T-001](tasks/T-001.md) | First setup | | Strongest | Done |
| [T-002](tasks/T-002.md) | Repo skeleton and checks | T-001 | Mid | Waiting for approval |
| [T-003](tasks/T-003.md) | Money, tax and receipts | T-002 | Strongest | Waiting for approval |
| [T-004](tasks/T-004.md) | Databases and restaurant separation | T-002 | Strongest | Waiting for approval |
| [T-005](tasks/T-005.md) | API base with safe errors | T-004 | Strongest | Waiting for approval |
| [T-006](tasks/T-006.md) | Sign-in | T-005 | Strongest | Waiting for approval |
| [T-007](tasks/T-007.md) | Staff, PINs, roles and devices | T-006 | Strongest | Waiting for approval |
| [T-008](tasks/T-008.md) | Shared look and app shells | T-002 | Mid | Waiting for approval |
| [T-009](tasks/T-009.md) | Dock kit and switches | T-007, T-008 | Strongest | Waiting for approval |
| [T-010](tasks/T-010.md) | Messages between docks | T-009 | Strongest | Waiting for approval |
| [T-011](tasks/T-011.md) | Offline storage and sync | T-010 | Strongest | Waiting for approval |
| [T-012](tasks/T-012.md) | QR send and scan | T-011 | Strongest | Waiting for approval |
| [T-013](tasks/T-013.md) | Live updates, settings and health | T-010 | Strongest | Waiting for approval |
| [T-014](tasks/T-014.md) | Activity log, backup and export | T-009 | Strongest | Waiting for approval |
| [T-015](tasks/T-015.md) | Admin essentials | T-013, T-014 | Strongest | Waiting for approval |
| [T-016](tasks/T-016.md) | Public site, signup and setup | T-015 | Mid, with strongest review | Waiting for approval |
| [T-017](tasks/T-017.md) | Stage 0 check | T-012, T-016 | Strongest | Waiting for approval |

## After stage 0

Docks in the order in `specs/release.md`, starting with D01 Menu. Their tasks are written when stage 0 is nearly done. D11, D12 and D13 have no screens yet, so those need designing first.
