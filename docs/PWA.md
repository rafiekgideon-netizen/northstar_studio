# Installing NORTHSTAR 27

Open the approved address in your trusted browser profile while connected. A protected test build requires Vercel access. The public domain opens directly. A local planner and a connected account have separate records. If you use a connected account, open Settings, choose **Connect account** and follow the comparison screen before copying anything. Wait for **Ready offline** under Settings → Offline app.

On Android, choose **Install NORTHSTAR 27** if offered, or open Chrome’s menu and choose **Install app** or **Add to Home screen**. On Windows, look for the install icon in the browser address bar. The browser controls installation. Test a cold launch before relying on flight mode. A cold linked launch needs online verification. Use local mode for a cold offline start.

Saved personal records and locally available photos live in this browser profile. **Try sample day** is temporary. Reloading or leaving the sample returns to the saved workspace. Downloads for private media, pending sync and offline app availability have separate status. A ready shell does not guarantee that every linked photo has finished downloading.

## If setup stalls

Reconnect and resolve any site access or cookie prompt. Open Settings and choose **Retry offline setup** to recheck and replace damaged generic assets. If the tab and worker versions differ, finish the current draft first, activate the suggested update, then reopen the site online. Keep the browser profile intact. Clearing site data can remove unsent changes, media and the local planner. Export a backup before changing devices, browser profiles or storage settings.

**Use update on next launch** activates a verified replacement. The app never reloads any tab in response to installation, activation or reconnect. A dirty draft prompts before leaving. **Later** leaves the update waiting, subject to the browser activating it after all old tabs close.

## Local verification

Run these commands from a clean source extraction with Node 24. The production build is required. The development server leaves service workers disabled. Keep the test origin separate from development and real accounts.

```sh
export NEXT_TELEMETRY_DISABLED=1
npm ci --include=dev
npm run build
node scripts/check-worker.mjs
npx playwright test e2e/install.spec.ts e2e/reader.spec.ts e2e/refinement.spec.ts --workers=1
```

Playwright uses port 3200. Set CHROMIUM_PATH to an installed compatible Chromium executable or install Playwright Chromium first. To test a real transition from the supplied previous hosting archive, extract that archive separately. Point NORTHSTAR_LEGACY_ROOT to the folder containing its original sw.js, shell-release.js and index.html. The test uses a new loopback port, synthetic edits and a temporary browser profile. It never contacts the live site.

```sh
NORTHSTAR_LEGACY_ROOT=/absolute/path/to/extracted/previous-host npx playwright test e2e/install.spec.ts -g "failed private downloads" --workers=1
```

For a manual desktop check run `npm start -- -H 127.0.0.1` and open `http://127.0.0.1:3000`. Use an approved private HTTPS origin or a USB-forwarded localhost origin for a real phone. Desktop Chromium automation cannot certify Android WebAPK installation, physical camera access, operating-system storage eviction or Windows launcher behaviour.

## What the build produces

| Source | Responsibility |
| --- | --- |
| `src/shell/manifest.ts` and `app/manifest.webmanifest/route.ts` | Static manifest at the original URL. The layout requests it with same-origin credentials. Shortcuts open Log MRR, Expense, Quick Capture, Today and Board. The Android launcher decides how many are visible. Launch actions do not submit data. |
| `app/layout.tsx` | Adds a public build marker, noindex metadata and an early correction for trailing slashes on planner routes. The later sheet guard also blocks queued input during dismissal. |
| `scripts/prepare-shell.mjs` | Reads the seven prerendered frames for Today, Plan, Month, Year, Goal, Budget and Board. Generates hashed HTML, byte counts and SHA-256 values from build outputs. Encodes generic frames and the fallback page in the release script, so a hosting toolbar or login cannot alter cached HTML. |
| `public/sw.js` | Verifies same-origin asset paths, response status, type, decoded bytes and digest before storing sanitised responses. Installation uses a versioned cache and retains the last active release on a failed update. The worker checks cache integrity before activation, on status checks and when serving a file. |
| `src/shell/Worker.tsx` | Mounted after successful workspace opening. Reports readiness only for a controlling worker with a matching document build and a complete cache. Handles explicit repair, optional installation and user-requested activation. |
| `e2e/install.spec.ts` | Checks metadata, shortcuts, offline relaunches, temporary data isolation, unavailable storage, disabled optional features, damaged cache, recovery, a failed protected download and live updates in a disposable profile. |

The worker stores only generic frames, approved marks, launcher images, three local fonts, static Next.js chunks and styles, the manifest and bundled local PDF/OCR dependencies. Online requests use the protection configured for the current deployment. Responses to navigations are never added to the cache. Only exact listed offline routes or the three recognised launch queries can receive a generic fallback. Auth callbacks, API calls, private media, authorisation headers, range requests, route payloads and other queries are outside that cache. No secret, statement input, prompt or owner record belongs in the app shell.

A background sync event sends a wake-up to controlled windows. The worker itself never opens a planner, reads account state or sends a change. The unlocked foreground client handles any work after checking access. Without background sync, reopen the app while connected and check pending groups. A closed browser cannot be assumed to have delivered them.

A device user with access to this browser profile can inspect its local records and cache. Site protection cannot erase previously downloaded data. Site access, application sign-in and locking the local profile are separate operations.
