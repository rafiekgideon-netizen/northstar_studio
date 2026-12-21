# NORTHSTAR 27 on this device

A personal save finishes when the browser has committed the local database transaction. A linked planner can show unsent changes after that point. Keep the same browser profile and leave the app open online to finish delivery. Use Retry now after a connection failure. Keep a dated, complete private backup before moving devices, clearing site data, removing a profile or attempting recovery. A partial backup lists pictures that still need their original bytes.

Anyone with access to the unlocked browser profile may be able to read IndexedDB, including cached pictures and unsent facts. IndexedDB provides no app-level encryption. A persistence request can be denied. Private browsing, storage pressure, clearing site data and device loss can remove the only local copy. A protected test site has its own login. On the public site, the planner account and device lock remain separate controls. Linked profiles require online verification on cold start. An already unlocked tab can retain local work through a connection loss. Access revocation is checked when the app can reach the service.

## Versions and ownership

The original `PlannerDatabase` and its five v1 schema files stay intact. `DurableDatabase` in `src/session/durable-data.ts` registers v2 before opening a planner. It retains 32 portable and 14 device stores and adds two stores, for 48 in total. An installed profile has one separate registry database with independent random local-owner and device IDs. Each workspace database name includes purpose, mode and owner. The workspace also has to match the device ID.

The upgrade transaction verifies the original seed, settings, target and category identities. It fills only absent baseline budget months, income plans and runway scenarios, preserves v1 income labels and haptic preference, and installs five extension rows. It computes a digest for a pending v1 request without changing its payload. A v1 head with a different local key is indexed by store and record ID. A failed upgrade leaves the previous version intact. A blocked upgrade waits for the older tab to close. Old connections close on version change. Finish any work in a session-only predecessor first. Expired in-memory edits cannot be recovered from IndexedDB.

The sample uses a disposable memory repository. Staging and Diagnostics use separate purpose keys. A linked account opens only after the application verifies an authorised principal. Neither a route parameter nor the device marker proves a cloud identity. Before copying, compare both sets of records, duplicate content, differences, pending work and revisions. Direct copy is limited to a freshly checked empty account. A complete portable copy is re-keyed, including related identities and photo paths, then written to the linked workspace in one transaction. The on-device source is kept. An occupied account requires a separate backup review.

## Field map

| Classification | Source and destination |
| --- | --- |
| Portable calendar | `Session.data` maps to entries, occurrences, entryHistory, commitments, dayProtections, focusSessions, reviews and plannerPrompts. Recurrence exceptions keep their original occurrence IDs. |
| Portable goals | clients, agreements, goalResults, monthlyTargets and targetRevisions use the v1 typed records. Replay derives active clients and MRR from signed and paid facts at the selected date. |
| Portable household ledger | budgetMonths, incomePlans, incomeReceipts, budgetCategories, allocations, billRules, bills, expenses, refunds, reserveSnapshots, reserveTransfers and runwayScenarios retain integer cents, unknown values and original event dates. |
| Portable Board and approvals | boardItems, boardMedia and approvals. Only a SHA-256 digest of a reviewed proposal and the approved receipt fields persist. Original compressed image bytes accompany portable JSON assets and use a separate private media transport. |
| Portable v1 records outside the live session | settings, seedReceipts, cashReversals and reallocations remain in their original stores. The frozen 2027 planner settings include the original income labels, capacity in minutes and legacy haptics field. |
| Portable `plannerExtensions.finance` | Income labels, extra cash events, budget edit history and label history. A split or internal movement remains one event. |
| Portable `plannerExtensions.imports` | Confirmed receipt IDs, fingerprints, masked account hints, dates, counts, skipped reasons, selected transaction evidence, corrections, impacts, reversal status and approved category choices. This supports duplicate checks and reviewed reversal. |
| Portable `plannerExtensions.layouts`, `reviewPlans`, `capacity` | Section order by date, confirmed review priorities by period and the optional daily audit count. The count is independent of the v1 minutes field. |
| Device only | `devicePreferences` holds the active theme and haptic preference. Workspaces, commits, Undo before-images, outbox, remote heads, leases, conflicts, recovery points, Board byte caches, thumbnails, transfers, previews and viewports remain local. The old drafts store is retained. Raw form input never goes there. |
| Derived or transient | `ownerId`, `opId` and `revision` are reconstructed from the active workspace. The selected date, today, current time, planner phase, sample mode, presentation state, draft inputs, open sheets and object URLs stay out of the portable planner. |
| Excluded | Passwords, credentials, callback links, raw bank PDFs, OCR images and text, unapproved extraction contents, unredacted proposals, clipboard contents and sample records never belong in planner rows, queues, logs or exports. Account sessions are handled separately by Identity. |

## The save boundary

1. Prepare a private candidate with the shared domain commands. Validate owner, operation, expected revision, day, row history, money, relationships, selection and Board constraints. A changed digest under a reused operation ID fails. An identical retry returns a neutral duplicate.
2. Within one Dexie transaction, compare the current workspace revision, last operation and prior rows. Save the changes, approved evidence, receipt, applicable Undo frame, verified media and any linked outbox entry together. The portable schemas reject extra fields on changed records, queued snapshots and incoming records. An approval must describe exactly the records being changed. A cancellation, stale tab, failed dependency, quota error or lock aborts the transaction.
3. Publish the new immutable snapshot and notify other windows after the transaction completes. Only a fresh local receipt is eligible for confirmation. Retry, replay, remote application and recovery do not award a win. Ask the browser for persistence after meaningful use.
4. On lock, abort the active command and requests, broadcast the lock, invalidate the sender epoch, preserve queued work and close the database. An interrupted restore must finish verification or roll back before writes resume. A linked restore stays on hold until review.

## Delivery and conflict handling

After a restart, the editor reconstructs each paid result’s correction history by following the explicit predecessor links. Random row IDs and device timestamps cannot choose the next correction.

The linked sender uses wire protocol 2 for new writes. A first snapshot sends the baseline and extensions. Later snapshots omit unchanged, already acknowledged or queued rows. Protocol 1 payloads from a migration keep their original format. Each operation keeps its sequence, immutable ID, content digest, known base or predecessor, dependent operation IDs and required media. Resolve a predecessor only before the first send. Once attempted, the request is frozen. Separate commands for related records also wait for their prerequisites. For example, a renewal must wait for the original agreement and earlier unsent results on that agreement. An unrelated capacity change can proceed while a payment awaits retry.

A foreground sender acquires a 30-second per-owner lease and renews it every 10 seconds. Epoch, holder, owner, access, unexpired lease, operation, payload and full acknowledgement revisions fence each successful delivery. An expired claim can be recovered. Acknowledging an older mutation preserves newer tails. Image bytes are uploaded and checked against the queued metadata before the group can be accepted. A later removal is a separate delivery. The earlier acknowledgement cannot complete a newer transfer. The worker can request a foreground retry and cannot independently unlock a workspace.

The browser sends same-origin, no-store requests. A 401 permits one same-origin Supabase refresh attempt over HTTPS. The planner route must then confirm the same immutable owner before another attempt. An unresolved 401 or a 403 locks the workspace. A network failure uses the v1 exponential retry schedule with 50–100% jitter, starting at a two-second ceiling and capped at five minutes. The foreground retries due work on the next wake. A manual retry bypasses the delay.

Pull applies complete groups, heads and cursor in one transaction. Expired cursors rescan once. Existing heads and saved disputes suppress repeated echoes. Stale, invalid or overlapping operations enter review. Overlap preserves both versions of the affected group and prevents direct edits to a disputed record. Independent, valid groups can proceed. The browser also checks pending business keys against incoming groups. For example, two offline agreements could share the same reference even with different record IDs or punctuation. Both versions are retained, a dependent churn is held, and unrelated groups can still move forward. No clock-based winner is selected. An unresolved dispute requires reconciliation before delivery can continue for that record. The current review shows groups and keeps the evidence. There is no automatic conflict resolver.

## Reproduce locally

Use the pinned dependency tree with Node 24. Start from the repository root. The first command uses simulated IndexedDB and synthetic accounts. The second uses Chromium's native IndexedDB in two windows on an intercepted test origin. Set `CHROMIUM_PATH` to an existing compatible Chromium executable if Playwright has no installed browser. The final command requires a local PostgreSQL binary directory as described in [the server guide](server.md).

```sh
node --import tsx --test --test-concurrency=1 unit/durable.test.ts unit/sync.test.ts
node unit/durable-browser.mjs
NS27_PG_BIN=/absolute/path/to/postgresql/bin node --import tsx --test backend/tests/end-to-end.test.ts
```

The integrated test exercises the production repository and Next.js handler against real isolated PostgreSQL. It simulates Auth, transport, browser storage and private Storage. The native browser test uses synthetic account responses. Neither test verifies a hosted Auth session, Vercel protection, cloud database, private bucket or real device installation. Those gates require a separately authorised protected environment.

## Recovery and release rollback

Keep the last verified backup, unsent profile and linked account intact. If a release misbehaves, disable the cloud service in the affected context and retain a compatible local client. Do not clear IndexedDB or overwrite an older database to force a retry. Inspect recovery state, export an intact copy and test the fix against a disposable profile. Use a forward migration for a database that has reached v2. Reverting the application alone cannot downgrade browser storage. A linked restore may be rolled back before subsequent edits or sync approval while its verified checkpoint is current.

## Returning to an account

Replacing or removing the active marker in a different tab closes the old account view. A return from browser history rechecks this marker. A read-only account check can run even while another tab holds the sender lease. An outstanding manual retry is serviced after the current attempt. An interrupted Supabase logout stores a pending flag only and offers a retry on the lock screen. This flag has no power to open a planner. Offline access to linked data is limited to already open and unlocked workspaces and cannot guarantee immediate detection of a remote revocation.
