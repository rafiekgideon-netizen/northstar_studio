# Statement reader and synthetic test kit

Use **Budget → Import statement** in the 5 May 2027 demo. Choose `digital.pdf` first. Check the three proposed lines against the source, then review and select only the movements you want to post. Importing a file does not post money. Use `password.pdf` with the test password `local-demo`. All supplied PDFs were generated from invented events. They contain no personal banking data.

The customer-facing tests live with the application's other browser tests. This directory records an additional end-to-end test of the reader in isolation. [RESULTS.md](RESULTS.md) has the measured counts, exact field matches, warnings and elapsed times. [expected.json](expected.json) is the independent ground truth. Each row contains the booked ISO date, displayed counterparty and signed integer cents. An empty date means the original is ambiguous and the reader must ask. A printed sign can be wrong. The `swapped` case deliberately preserves the evidence and requires a reconciliation error.

## Supported layouts and review decisions

| Evidence | Reader behaviour | Example files |
|---|---|---|
| English, single-account ZAR table with a booked date, narration, separate debit/credit columns and optional balance | Groups words by baseline and horizontal gaps. Uses heading positions, including across repeated headers. Preserves source page and line. | `digital`, `continuation`, `long` |
| Signed amount, bank reference, separate booked and value dates | Prefers booked date. Supports DR/CR, minus, plus, parentheses, decimal comma or point, grouping spaces and consistent grouped thousands. Unsigned values in a signed column need a direction. | `signed` |
| Wrapped descriptions, fees and reversals | Joins adjacent continuations in the narrative column. A reference or credit can support a hypothesis. Ownership and refund linkage still need a person. | `wrapped`, `fees` |
| Image-only, mixed text and scan, or rotated | Uses one representation of the entire page. Local English OCR replaces weak or image-heavy pages. All OCR results require visual review. Quarter-turn retries are bounded. | `scan`, `mixed`, `mixed-layer`, `rotated`, `rotated-scan`, `sideways` |
| Opening, closing, running balances, printed totals, date order | Compares all extracted movements in cents before any filtering. Detects discrepancies even when an intermediate running balance is the only conflict. Missing totals require individual review. The statement never changes the household opening value. | `printed`, `no-totals`, `signed`, `missing-line`, `swapped`, `mismatch` |
| Duplicate pages or overlapping purchases | Excludes repeated page text after ignoring the page number and shows a warning. Keeps repeated purchases within a page distinct. The review flow checks committed evidence and possible manual matches before any new posting. | `duplicate-page`, `overlap`, `twins` |
| Non-ZAR or missing currency, omitted year, unexpected booking dates | Never converts currency. Infers a missing year only from a matching, explicit statement month. Flags this inference. Ambiguous dates stay blank. The reviewer must exclude unsupported and future actuals. | `ambiguous`, `foreign`, `no-year`, `inferred`, `flag-dates` |
| Unfamiliar columns | Choose **Map columns** then set booked date to When, merchant to Where, debit to Outbound, credit to Inbound and balance to After. Leave signed amount and reference unmapped. Review again after applying. | `unfamiliar` |
| Password, restrictions, unreadable pages and errors | Password is used transiently for one attempt. A copy restriction is respected. Choose an authorised export or enter transactions manually. No automatic password recovery. | `password`, `restricted`, `blank`, `broken`, `wrong`, `too-many-pages` |
| Untrusted input | Reads text and visual content only. No annotation layer, document scripts, links, form submission or remote content. Text is data throughout the review. | `unsafe` |

These are synthetic layout tests. No bank-specific export has been certified. Sparse tables, unusual numeric grouping, handwritten, blurred or skewed pages, non-Latin fonts, hidden or corrupt text layers, multiple accounts and inline fee or foreign-currency columns may require a clearer single-account export or manual entry. Page matching is conservative text comparison. An identical layout can contain legitimate repeated rows. Check the original whenever a page is suppressed. If a real layout fails, reproduce its headings, approximate column positions and a few invented movements in a new synthetic case. Keep private PDFs out of this directory.

## Runtime limits and privacy

- Accepted files have a PDF signature, a compatible file type and a size of 1 byte to 12 MiB. The reader handles 1–24 pages per file and up to 2 000 captured transaction candidates. A page may have up to 12 000 retained text items, 100 000 digital text characters and 1 000 characters per digital text item. Source excerpts and mapping cells are each limited to 180 characters.
- Extraction is sequential. A raster fits within 3.2 megapixels and 4 096 px per edge, at up to 3× scale. The RGBA surface is at most 12.8 MB. PDF.js also caps embedded image decoding at 12 megapixels. The canvas limit is not a cap on total browser, PDF engine or WebAssembly memory. Extreme page dimensions and complex exports can fail.
- Two minutes per attempt. When no worker startup message arrives, the app stops waiting after 12 seconds for PDF.js or 20 seconds for OCR. Cancel, replacement and reset terminate the workers. The reader creates no object URLs. Raster canvases are cleared between pages.
- SHA-256 identifies the exact bytes for this session. The reader does not send the document, extracted rows, password or file name to any endpoint. Only same-origin static reader assets under `/reader/` are needed. The production shell can cache those assets. The initial app installation must finish before attempting an offline import.
- PDF.js 6.5.438 processes bytes in its matching worker. Tesseract.js 7.0.0 uses the local 6.1.2 scalar LSTM core and English integer model from `@tesseract.js-data/eng` 1.0.0. Its browser adapter omits the IndexedDB integration and uses `cacheMethod: 'none'`. The build copies licences into [docs/reader-licences](../../docs/reader-licences/).
- This pass keeps only the in-progress review in tab memory. On completion, the budget retains the approved transactions and limited matching evidence for the current session. Reset or reload clears the workspace. File selection is voluntary and cancellation never posts rows.

## Reproduce the tests

From the project root after `npm ci` and a Playwright Chromium install, run the following commands. Set `CHROMIUM_PATH` to a compatible local Chromium binary if necessary.

```sh
node scripts/prepare-reader.mjs
node --import tsx --test unit/reader.test.ts
node scripts/test-reader.mjs
```

The isolated browser harness serves only application scripts and static reader assets on a random loopback port. File selection goes through a browser file input. No PDF is served or uploaded. A successful run writes `LATEST.md` alongside the immutable measured report in `RESULTS.md`. Compare field counts and outcomes. Elapsed timings vary. Normal builds prepare these assets automatically. The fixture PDFs are included and usable without Python. To recreate the synthetic test cases and `expected.json`, run `python scripts/generate-statements.py` with Python 3 and PyMuPDF 1.26.6. PDF encryption can change the exact bytes between generations.
