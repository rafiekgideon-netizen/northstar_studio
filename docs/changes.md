# Cumulative source changes

The source starts with the common Pass 2 NODE archive, SHA-256 `372903a4d9328de7417550cb96121abd61158d5cc3eee171387285578ffbb7b5`. The separate premium checkpoint preserves the four-way, session-only application. This pass adds the reserved Board destination. All six pillars, approved brand files, local fonts, manual approvals, budget rules and paid-result semantics are retained.

| Area | Implementation | Verification |
| --- | --- | --- |
| Daily hierarchy, amounts, selected dates and motion | globals, shell, Today, Plan, Goal, Budget and Co-Pilot styles | v4 review and browser reflow checks |
| Dismissal | Sheet captures late activation, disabled proposals and transaction cancellation share a lifetime | discard.spec, unit/discard and unit/copilot-durable |
| Layout | stationary layout entry, live release-point geometry, keyboard and touch controls | layout.spec and reorder.spec cases |
| Account | Access handles callbacks before mounting a planner, login, comparison, lock and reauthentication | account.spec with synthetic responses and server auth tests |
| Persistence | session/durable, durable-data and sync extend the locked storage design, Provider waits for receipts | unit adapter tests and native IndexedDB harness |
| Board | board components, Plan, navigation, manifest and route | board-studio.spec plus geometry tests |
| Backup | reviewed v1/v2 mapping, staging, transactional restore and before-image | recovery.spec and unit/recovery |
| Server | SQL in supabase/migrations, API, media and transaction code in backend/server | isolated PostgreSQL, simulated Auth and storage |
| Delivery | scripts/prepare-shell, worker bridge, CSP and precompiled proposal validator | install.spec, verify:release and CLI offline checks |


This combined candidate preserves Premium v4 and the cumulative Pass 3 application. Vercel serves the Next.js project. The same-origin routes call Supabase Auth, PostgreSQL and private Storage. Dexie v2 adds two stores to the 46-store contract. The v1 contracts and 39 brand files remain pinned. Configuration, provider tests and production approval are independent steps.

## Pass 3 · 3.0.0-rc.2

The direct parent is the combined Vercel candidate with SHA-256 `d83777b285387b577ef8562d9e4ed688be0bcf09cea77a83a384f4e8b0d8006f`. The lock retains the same dependency resolutions. There is no new migration in this revision.

| Change | Check from this project |
| --- | --- |
| Restore owner checks on every Dexie table after v2 registers its tables. Freeze the workspace identity and compare owner values strictly. | unit/ownership-v2.test.ts and npm run test:storage |
| Keep a pending logout locked across reconnects, handle account recovery and sanitise callback handling. | e2e/account.spec.ts and backend/tests/session.test.ts |
| Reject excess database privileges and role memberships. Check object part numbers and removal behaviour. | backend/tests/release-db.test.ts and npm run test:server |
| Reuse the existing Expense form from the installed shortcut, including a warm offline shell. | e2e/install.spec.ts and the generated web manifest |
| Require Node 24.x, keep the callback and both APIs dynamic, and inspect the offline inventory. | node scripts/preflight.mjs and npm run verify:release |

The separate evidence archive contains the changed paths and hashes, test results and limitations. The design assets, NODE sources, original contract and reviewed SQL remain protected. A local pass cannot certify hosted permissions or delivery of a recovery email.
