# NORTHSTAR 27 · private refinement v2

Starting tree `613dc7ff6c29eb3559b1c895fc2800e96c9653b0` on `fb72916965ed190cb0ed0974c3b2dc5c769354b8`. The application version and dependencies are unchanged.

The 40 entries below cover 39 UI source paths and one new browser test file. The last column is the first 12 digits of each new SHA-256. The complete digests are in `SHA256SUMS`. The digest of the changed records alone in path order, using two spaces before the path and LF after each entry, is `25fbb0c72896d3ecf107c626a50cd0d2dfaacd942ef07dfb180c0ce6f0eab1f7`.

| Source path | Action | SHA-256 prefix |
| --- | --- | --- |
| `app/globals.css` | Update | `242b4d4dae2d` |
| `app/layout.tsx` | Update | `7af06221245b` |
| `e2e/v2-reference.spec.ts` | Add | `f0d6bb2a687b` |
| `src/features/board/Board.tsx` | Update | `f002e02b447a` |
| `src/features/board/Editor.tsx` | Update | `0fc08d788033` |
| `src/features/board/board.css` | Update | `fd260e73c286` |
| `src/features/budget/Budget.tsx` | Update | `35624b97778a` |
| `src/features/budget/budget.css` | Update | `b3f1c9d82341` |
| `src/features/budget/statements/Import.tsx` | Update | `1004dc559078` |
| `src/features/budget/statements/ReviewList.tsx` | Update | `7a3e54c8170d` |
| `src/features/budget/statements/import.css` | Update | `1e6de5322f49` |
| `src/features/copilot/CommandBar.tsx` | Update | `a56e209b49cd` |
| `src/features/copilot/Recall.tsx` | Update | `44a68af244fe` |
| `src/features/copilot/ReviewChanges.tsx` | Update | `60534c7d4343` |
| `src/features/copilot/pilot.css` | Update | `831cd986d270` |
| `src/features/copilot/recall.css` | Update | `2a08c28e7fe0` |
| `src/features/goal/Goal.tsx` | Update | `6210c3cd79c9` |
| `src/features/goal/goal.css` | Update | `c9eeb594ac3a` |
| `src/features/goal/results.css` | Update | `74d8a117eb4d` |
| `src/features/plan/Calendar.tsx` | Update | `850f18586aa9` |
| `src/features/plan/Matrix.tsx` | Update | `cb40c265c2d4` |
| `src/features/plan/Plan.tsx` | Update | `2be90fafa72c` |
| `src/features/plan/plan.css` | Update | `419e838fdcd8` |
| `src/features/recovery/RecoveryTools.tsx` | Update | `f1a4a00b6fd3` |
| `src/features/recovery/recovery.css` | Update | `9d6c9d951e12` |
| `src/features/today/Daily.tsx` | Update | `728bbf5f4f67` |
| `src/features/today/Review.tsx` | Update | `60fb35ef43d2` |
| `src/features/today/Today.tsx` | Update | `882b8f86f7f1` |
| `src/features/today/daily.css` | Update | `9285a54cff01` |
| `src/features/today/editor.css` | Update | `9138f0ac05f3` |
| `src/features/today/review.css` | Update | `780eb24a0513` |
| `src/features/today/today.css` | Update | `0673d0133fac` |
| `src/session/Access.tsx` | Update | `a27ccd7a683b` |
| `src/session/InspectChanges.tsx` | Update | `459c5bbebc1a` |
| `src/session/Provider.tsx` | Update | `bc91d39bf469` |
| `src/session/access.css` | Add | `cc9cea45e814` |
| `src/shell/Experience.tsx` | Update | `32f37a797f9f` |
| `src/shell/Worker.tsx` | Update | `1c0a691202d5` |
| `src/shell/shell.css` | Update | `9a1db296ccbc` |
| `src/ui/Rack.tsx` | Update | `4bc965742382` |

The package also adds this guide and the standalone implementation handoff, and rebuilds the outer source manifest. No protected fingerprint was refreshed. The two new browser tests cover one simultaneous expense and calendar operation, and a narrow-screen validation and focus failure. No existing test was relaxed.

See [the handoff](NORTHSTAR_27_UI_UX_v2_Handoff.md) for run instructions, decisions and rollback. The matching visual review is a separate private archive.
