# NORTHSTAR 27 with NODE · UI/UX v2 handoff

**Review status** — Ready for private review when paired with the matching successful clean extraction record in `RUN_AND_TESTS.md`. No deployment is authorised.

**Source** — The protected Vercel alias [northstar2027-two.vercel.app](https://northstar2027-two.vercel.app) and [GitHub main](https://github.com/rafiekgideon-netizen/northstar_agent/tree/fb72916965ed190cb0ed0974c3b2dc5c769354b8) matched `fb72916965ed190cb0ed0974c3b2dc5c769354b8` at intake on 20 December 2026. Version 3.0.0-rc.2, Stage 3 Pass 3. The reconstructed Git tree matched the deployment source. Draft recovery PR #3 is separate. The final read-only comparison is in the review archive.

**Output** — `UI_CHANGES.md` lists the 39 UI files and the new two-case regression file. The digest of those 40 changed records is `25fbb0c72896d3ecf107c626a50cd0d2dfaacd942ef07dfb180c0ce6f0eab1f7`. The outer ZIP digest lives in the review archive. The standalone copy of this handoff matches the packaged copy.

## Owner-visible changes

Open the extracted review’s `index.html` and start with the phone comparison for S03. Select Light and desktop to see how the same decision reads on a wider screen. S18 and S19 use anonymous test evidence to protect statement contents.

| Task | What to check |
| --- | --- |
| Choose the next job · S02–S06a | The 17:00 audit now carries a Next label. Check, edit and focus targets are separate. Save stays available in the shared sheet footer while the form scrolls. Starting a timer still requires an explicit completion decision. |
| Compare money · S03, S10–S19 | Paid MRR, ten revenue bays and ten client studs remain together. The week shows the portion of the plan left. Income receipts differ from plans. The import confirmation states the selected count, with a linked explanation of discarded rows. |
| Plan and adjust · S07–S09a, S25–S26 | The agenda gives titles more room. Month figures align with their targets. On a phone, Layers takes focus to the layer list. View zoom, image crop, tilt and applied changes remain separate. |
| Review before saving · S20–S22a, S31 | The selected count and consequences appear above the proposals. The original command remains available. The first Wednesday match is in view on the reference phone. Invalid pasted data keeps the correction action in view, even when text is enlarged. NODE artwork and behaviour are unchanged. |
| Choose where work lives · S01, S23–S24, S27–S32 | Entry explains what survives reload. Recovery and Diagnostics separate completed, blocked and untested checks. Dismissing a focused receipt returns to the previous control when it is still available. Offline files, account delivery and photo transfer are distinct. |

## Run and reproduce

Extract the source ZIP in a new directory. Use Node 24.x and npm. This run used Node 24.24.0 and npm 11.21.3. Keep real environment files, hosting links and personal profiles out of this directory. The app starts locally with cloud services unconfigured. Run from the folder containing `package.json`.

```sh
export NEXT_TELEMETRY_DISABLED=1
sha256sum -c SHA256SUMS
node scripts/preflight.mjs
npm ci --include=dev --no-audit --no-fund
npm run build
npm run verify:release
npm run start -- -H 127.0.0.1 -p 3200
```

Open [the local app](http://127.0.0.1:3200) in a new disposable browser profile. Choose **Try sample day**. Use the 17:00 play control, open the weekly funds and return, then try Co-Pilot. Reload to discard the sample. To check persistence, choose **Use on this device** in a separate disposable profile, make one synthetic change and reload. Never clear or reset a real planner for a test.

For the complete check, stop that server first. Use a POSIX shell, installed Playwright Chromium or a compatible executable identified by `CHROMIUM_PATH`, and local PostgreSQL binaries identified by `NS27_PG_BIN` or `pg_config`. Run as an unprivileged user. No hosted database is needed.

```sh
sh scripts/verify-all.sh
```

The harness launches the test server. The test clock for the comparison is `2027-05-05T14:55:00Z`, Wednesday at 16:55 SAST. To repeat just the two added cases after a successful build, stop any manual server and run `./node_modules/.bin/playwright test e2e/v2-reference.spec.ts`. The sample's initial opening cash is unknown and insurance is R1 300. The combined test enters the other reference amounts through the UI before checking R11 820 cash, R11 170 after posting and R590 weekly funds. It preserves Wednesday’s occurrence identity when moving it to Thursday.

## What must remain true

- Keep Today, Plan, Goal, Budget and Board in order. Maintain the V2.1 six-pillar mapping, Split vane, approved fonts, two theme sets and single NODE entry. Keep rail, dock, safe-area padding, modal focus and a keyboard alternative to drag.
- Only successful signed-and-paid increases can earn the 520 ms sweep. The 100 ms check, 150 ms tab, 180 ms plate, 190 ms reorder and spring sheet remain separate. Reduced motion removes travel. Physical feedback remains optional.
- Preserve integer cents, event replay, SAST dates, selection, approval dependencies, Undo, ownership, private media and receipts. A sample is disposable. A saved device transaction can still await synchronisation. A linked cold start needs verification.
- Keep raw statements, passwords and unapproved proposals transient. Retain the current Local and Copy / Paste boundaries. Keep the original service worker, backend, SQL, contract, authentication and lockfile. Do not put the review archive in a public directory.

## Verification and remaining work

The untouched build passed 34 contract, 153 unit, 104 browser and 29 server tests. The revised browser suite contains 106 cases. The release check requires all 322 counted tests to pass with zero failures or skips, plus the separate reader, storage, integrity and release checks. The final verified counts, source ZIP digest and any recovered failures are recorded in the companion review’s `RUN_AND_TESTS.md`. It covers 32 screen groups and 16 additional views. Browser runs used headless Chromium on Linux with synthetic profiles. The account provider was simulated. PostgreSQL ran locally.

| Priority | Reproduce and impact | Remaining action |
| --- | --- | --- |
| Release blocker for hosted use | No live owner, email, recovery, storage policy or linked delivery flow was exercised. Production access protection remains in place. | Review the separate recovery branch and verify protected staging access with the owner before any release decision. |
| High before daily reliance | Try a real Android keyboard, Back, TalkBack, installation and offline relaunch with a disposable profile. A simulated viewport cannot establish input clearance, eviction behaviour or screen reader order on that device. | Check Android Chrome, Samsung Internet and Windows Chrome and Edge. Compare the keyboard and focus paths with S04–S05a and S20a. |
| Device performance | Headless frame intervals vary with machine load. Physical pulses and the 60 Hz target are unverified. | On representative hardware take three 10-second traces per interaction, check the proportion within 16.7 ms, and repeat with haptics and reduced motion switched independently. |

## Return to the previous code

Open a separate copy of the base commit above, or verify the original source ZIP against `a36f9784d2e17489b1d0956a1f781c883100003e2d99458e0badeb42898272c7`. The lockfile SHA-256 is `170c62a0aad81c70dea8988994c1a9f891348c5ef0488cda336bcf2735ae5580`. Compare the listed files and reverse only this UI diff in a private branch, preserving subsequent work. Remove only v2 additions where no later work depends on them. Restore the matching outer source manifest for a pristine base, or regenerate it for reviewed changes. Rebuild and repeat the local checks.

No data migration or schema rollback accompanies this change. Keep device profiles, synced records, owner-scoped images and private backups intact. A change of hosted code cannot recover deleted records or images.

## Release boundary

No push, pull request, deployment, access change, account action or production write was made. A connected branch may trigger hosting automatically. Keep both ZIPs private and wait for explicit deployment approval.
