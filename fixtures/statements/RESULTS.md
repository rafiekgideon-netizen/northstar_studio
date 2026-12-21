# Local PDF reader · measured synthetic fixture results

Run `node scripts/prepare-reader.mjs` then `node scripts/test-reader.mjs` from the project root. Optional `CHROMIUM_PATH` selects a browser. The included PDFs and `expected.json` were made with `python scripts/generate-statements.py` using PyMuPDF 1.26.6. Rebuilding fixtures is optional. Password case uses `local-demo`.

Headless Chromium 158.0.8127.0, 360 × 780 CSS px, 3× DevTools CPU throttling. These elapsed times measure the reader in this virtual browser, including module and worker startup. Worker threads and real mobile thermal constraints can differ. Matching uses exact field strings in printed order and integer signed cents. Unknown dates must stay empty. A correct empty date counts as safe abstention and still requires user correction. OCR rows always need confirmation.

| Synthetic PDF | Found / expected | Missed / extra | Date | Signed cents | Merchant | Reconciliation | Required check | ms |
|---|---:|---:|---:|---:|---:|---|---|---:|
| digital | 3 / 3 | 0 / 0 | 3/3 | 3/3 | 3/3 | balanced | Review | 234 |
| scan | 3 / 3 | 0 / 0 | 3/3 | 3/3 | 3/3 | balanced | Verify scan | 3108 |
| mixed | 3 / 3 | 0 / 0 | 3/3 | 3/3 | 3/3 | balanced | Verify scan | 3141 |
| mixed-layer | 3 / 3 | 0 / 0 | 3/3 | 3/3 | 3/3 | balanced | Verify scan | 2703 |
| rotated | 3 / 3 | 0 / 0 | 3/3 | 3/3 | 3/3 | balanced | Review | 242 |
| rotated-scan | 3 / 3 | 0 / 0 | 3/3 | 3/3 | 3/3 | balanced | Verify scan | 4216 |
| sideways | 3 / 3 | 0 / 0 | 3/3 | 3/3 | 3/3 | balanced | Verify scan | 8210 |
| wrapped | 3 / 3 | 0 / 0 | 3/3 | 3/3 | 3/3 | balanced | Review | 186 |
| signed | 3 / 3 | 0 / 0 | 3/3 | 3/3 | 3/3 | balanced | Review | 161 |
| password | 3 / 3 | 0 / 0 | 3/3 | 3/3 | 3/3 | balanced | Enter synthetic password | 290 |
| continuation | 3 / 3 | 0 / 0 | 3/3 | 3/3 | 3/3 | balanced | Review | 181 |
| duplicate-page | 3 / 3 | 0 / 0 | 3/3 | 3/3 | 3/3 | balanced | Repeated page excluded | 234 |
| overlap | 3 / 3 | 0 / 0 | 3/3 | 3/3 | 3/3 | balanced | Compare with prior import | 236 |
| twins | 2 / 2 | 0 / 0 | 2/2 | 2/2 | 2/2 | balanced | Verify both purchases | 206 |
| swapped | 3 / 3 | 0 / 0 | 3/3 | 3/3 | 3/3 | mismatch | Correct reversed columns | 191 |
| mismatch | 3 / 3 | 0 / 0 | 3/3 | 3/3 | 3/3 | mismatch | Resolve one cent | 201 |
| missing-line | 2 / 2 | 0 / 0 | 2/2 | 2/2 | 2/2 | mismatch | Missing movement | 182 |
| printed | 3 / 3 | 0 / 0 | 3/3 | 3/3 | 3/3 | balanced | Review | 200 |
| ambiguous | 3 / 3 | 0 / 0 | 3/3 | 3/3 | 3/3 | balanced | Supply dates and currency | 197 |
| no-year | 3 / 3 | 0 / 0 | 3/3 | 3/3 | 3/3 | balanced | Supply three dates | 310 |
| inferred | 3 / 3 | 0 / 0 | 3/3 | 3/3 | 3/3 | balanced | Confirm statement year | 289 |
| unfamiliar | 3 / 3 | 0 / 0 | 3/3 | 3/3 | 3/3 | balanced | Map the five columns first | 179 |
| fees | 2 / 2 | 0 / 0 | 2/2 | 2/2 | 2/2 | balanced | Review | 183 |
| foreign | 3 / 3 | 0 / 0 | 3/3 | 3/3 | 3/3 | balanced | Exclude USD | 240 |
| flag-dates | 2 / 2 | 0 / 0 | 2/2 | 2/2 | 2/2 | balanced | Outside period or future | 261 |
| no-totals | 3 / 3 | 0 / 0 | 3/3 | 3/3 | 3/3 | unavailable | Review individually | 151 |
| unsafe | 1 / 1 | 0 / 0 | 1/1 | 1/1 | 1/1 | balanced | Inert text and link | 142 |
| long | 360 / 360 | 0 / 0 | 360/360 | 360/360 | 360/360 | balanced | Review | 585 |
| restricted | — | — | — | — | — | Rejected | restricted | — |
| too-many-pages | — | — | — | — | — | Rejected | page-limit | — |
| blank | 0 / 0 | 0 / 0 | — | — | — | unavailable | Choose another export | 1643 |
| broken | — | — | — | — | — | Rejected | damaged | — |
| wrong | — | — | — | — | — | Rejected | signature | — |

Password rejection with missing and wrong passwords, OCR cancellation, unavailable PDF and OCR workers followed by a fresh file, local-only GET paths and empty browser storage were checked. The test page deliberately has no service worker. It isolates the reader from application shell caching.

The signed fixture uses a separate value date, booked date, bank reference, reverse chronology, DR/CR, grouping spaces, parentheses and decimal commas. The swapped case expects the signs printed in the wrong columns and a blocked mismatch. The unfamiliar result is measured after explicit column mapping. All scenarios are synthetic. No bank, handwriting, multilingual or arbitrary scan accuracy is implied.

