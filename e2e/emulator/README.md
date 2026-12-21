# Test-Only Firebase Auth & Firestore Emulator Setup

This folder provides an **isolated, zero-credential** local emulator setup for testing `firestore.rules` and synthetic user records against the `demo-northstar-test` project.

**Production authentication (`src/lib/firebase.ts`) is intentionally untouched.**

## Contents
- `../../firebase.emulator.json` — Loopback-only Auth (`127.0.0.1:9099`) and Firestore (`127.0.0.1:8080`) emulator config referencing the existing `firestore.rules` file, with Emulator UI disabled.
- `synthetic-seed.json` — Non-personal synthetic reviewer profile (including long display name and `.invalid` email for Settings wrapping checks), sample `entries`, `expenses`, `boardItems`, and `layouts` documents.
- `verify-emulators.mjs` — Fail-closed verification runner that refuses to run unless both emulator hosts are loopback `host:port` values and `GCLOUD_PROJECT` starts with `demo-`.

## Run Locally or in CI (Requires Java + Firebase CLI)
```bash
firebase emulators:exec \
  --config firebase.emulator.json \
  --project demo-northstar-test \
  --only auth,firestore \
  "GCLOUD_PROJECT=demo-northstar-test node e2e/emulator/verify-emulators.mjs"
```

## Security & Scope Boundaries
- No production credentials, `.env` files, or real Firebase project IDs are used or required.
- All Workspace (Gmail/Calendar) and Gemini calls remain out of scope here; Playwright browser specs must block non-allowlisted outbound requests and return explicitly labeled mocked `/api/node` responses.
- **Note on Full Authenticated Browser E2E:** Driving the React app directly against these emulators requires a separately approved dev-only branch inside `src/lib/firebase.ts` (`import.meta.env.DEV && import.meta.env.VITE_USE_FIREBASE_EMULATORS === '1'`). That hook is **not** added here.
- Emulator runs never prove live Google OAuth interoperability.
