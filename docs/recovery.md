# Backup, recovery and Diagnostics

## Keep a usable copy

1. In the saved personal planner, open **Settings → Backup and recovery → Download backup**. Verify that the downloaded JSON filename includes the local date, `complete` and `v2`. The file is unencrypted. Store it somewhere private and separate from your device. Anyone with access can read your household records and photos.
2. If the filename includes `partial`, expand **Missing photos**. The file lists the missing image IDs and retains the Board placements. Reconnect, open the affected photos and download again. Keep an older complete copy until the new one is verified. A missing original cannot be recreated from its thumbnail.
3. To check a copy, choose the file in the same panel. NORTHSTAR checks the file in temporary local storage before showing any proposed changes. Cancel the import to leave the planner untouched.

## Recover the planner

1. Save the current planner first. Finish pending sync or resolve conflicts when possible. Leave browser storage intact and close unnecessary tabs.
2. Choose a trusted v1 or v2 JSON backup. Inspect additions, unchanged and retained records, conflicting groups and photos. A newer or incompatible file stops the import. Free device space if the rollback copy cannot fit.
3. Keep device edits for ordinary conflicts. Unmodified starter slots may receive saved values. New posting and edit history is combined by identity. The separate option to prefer backup versions of editable conflicts is available on an unlinked planner with no pending work. Existing results, receipts, target and calendar history and immutable media remain protected. The import pauses if a purchase matches one already on the device under another ID, or if a bill is already paid. Compare those records with the source planner. A backup preference cannot reopen a reversed statement or change its original posting evidence. Invalid links and duplicate bookings stop the restore before it changes the ledger.
4. A file from another workspace requires a separate acknowledgement and **Confirm separate import**. This copies the data under this planner’s identity. Choose **Confirm restore** for a same-owner file. A new device should be treated as a new workspace unless you have already opened the same linked account.
5. Wait for **Restore verified**. A closed or interrupted restore is checked again when this planner reopens. If verification fails, the device reinstates the previous snapshot. If storage itself is inaccessible or the rollback copy fails verification, preserve the browser profile and its local files for recovery.
6. **Undo restore → Confirm rollback** is available until the next change. In a linked planner, review the restored records and the comparison with the last locally confirmed server versions before resuming sync. The comparison lists new rows, updates, removals, unchanged rows and rows already queued. Unavailable new uploads block approval. Newer remote changes can still require conflict resolution. Undo the restore before resuming if the comparison is unexpected.
7. Reopen Today, Budget, Goal and the Board month. Compare the expected dates, cash, paid results, crop and rotation. Save another dated copy before changing devices.

Sync can propagate mistakes. Keep periodic independent copies. A code rollback alone cannot reconstruct deleted browser storage. Avoid clearing site data, signing out of a profile with unsent work for the last time, or reverting to the memory-only client as a recovery strategy. Existing Pass 2 tabs hold session-only edits that cannot be recovered after closing.

## Data boundaries

The portable v2 format uses the original 32 content stores plus five typed planner extensions for household history, approved posting evidence, review plans, capacity and layouts. It includes owner identity, settings, counts, dates, history, tombstones, recurrence exceptions, Board geometry and available compressed images. Credential material, raw statement files and text, prompt bodies, sessions, retries, outbox, diagnostics, sample data, previews, device preferences and viewport zoom stay outside the file.

The original v1 schema and fixture verifier remain unchanged. A v1 reader verifies the predecessor fingerprint before staging a copy with the newer extension defaults and only absent baseline slots. The v2 content hash uses the same canonical algorithm. Exclude the top-level `contentSha256`, sort object keys recursively, preserve array order, encode compact JSON as UTF-8 and hash with SHA-256. The digest detects damage. It cannot establish who created a file.

The client limits a portable file to 96 MiB, 50,000 content records, fewer than 40 nesting levels, 65,536 characters per ordinary field and 16 MiB per image before base64 encoding. Larger planners need more than this single-file path currently supports. Preserve the source profile if an export exceeds a limit. A browser may require substantially more free space than the file size to hold a staged copy and rollback image.

The reader accepts a closed, checked-in schema vocabulary. A backup cannot supply its own schema, executable action or delivery queue. Domain checks include real planner dates and integer amounts, identifiers and unique indexes, owner and record links, event replay, monthly budget calculations, SHA-256 digests, image signatures, decoded dimensions and regenerated thumbnails. The reader checks image headers before allocating pixels and refuses embedded camera or location tags, animation and size mismatches. It checks the original 26 setup identities and validates the table, amount and operation behind each corresponding financial history entry. Re-keying maps starter identities to the recipient and uses a stable owner-pair namespace for imported IDs. It preserves source statement line references and free text. Repeating the same import compares against the same destination IDs.

A per-workspace Web Lock coordinates restore and interrupted verification. The IndexedDB workspace state and revision fence ordinary changes and the sender lease. A read-back verified, device-only before-image includes the outbox, receipts, cursor, sync metadata, drafts and media. A second digest binds the review to its source owner, proposed changes, photos and generated thumbnails. A cancelled or failed write that never committed releases its hold without bulk-writing unchanged records again. The transaction writes the reviewed records and a verification marker together. Reopening can finish verification or roll back before ordinary access. Reconciliation includes all portable rows, missing image inventory, stored image hashes, goal replay and monthly available cash. A restored workspace cannot reuse an expired sender lease. Device preferences remain device-specific.

## Diagnostics and test commands

Open **Settings → Diagnostics → Run checks**. Expand any result to see the expected and observed outcome, South African timestamp and next step. **Copy report** copies only synthetic check results. If clipboard access is blocked, select the report manually. Checks use disposable synthetic data and never submit account actions. Unsupported features, blocked permissions, failures and untested hosted privacy are distinguished. The current controlling worker must report a complete cached release for this build.

Temporary staging and diagnostic databases are deleted after use. On startup and before checks, cleanup removes matching abandoned databases when a peer holds no lock. Browsers without Web Locks use a one-hour grace period to avoid deleting another tab’s live workspace. Keep the app open until cleanup finishes when possible.

Run from the source root after dependency installation. The standalone Chromium check uses an intercepted synthetic origin, native IndexedDB, mocked storage limits and injected write faults. It simulates restarts at the committed verification stage, tests rollback with pending delivery data and checks cancellation when the photo decoder never responds. The browser suite uses a local production build and a clean synthetic browser profile.

```sh
node src/features/recovery/schema.mjs --check
node --import tsx --test unit/recovery.test.ts
node unit/recovery-browser.mjs
npm run build
npx playwright test e2e/recovery.spec.ts e2e/board-studio.spec.ts
```

Local checks cannot establish hosted account isolation, invitation delivery, actual Android storage retention or cloud media availability. Verify those separately in a protected deployment with authorised test accounts before releasing. Repeat the owner checks on the public production origin after publication.
