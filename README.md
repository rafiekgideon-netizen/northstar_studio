# NORTHSTAR 27 with NODE
## Stage 3 Pass 3 · Full-stack release · 3.0.0-rc.2

**Private source · public website candidate · personal use**

This is the northstar_agent repository root. The Next.js app preserves the Premium UI/UX v4 design and NODE. Visitors can use their own on-device planner. Supabase Auth gates one private cloud workspace. The default local build makes no live cloud connection. For the reviewed GitHub to Vercel release sequence, see [deployment](docs/deployment.md).

### Check locally

Use Node 24 and npm. Run from the folder containing this file on a computer or in a coding environment.

```sh
node scripts/preflight.mjs
npm ci --include=dev --no-audit --no-fund
npm run build
npm run verify:release
npm run start -- -H 127.0.0.1 -p 3200
```

Open [the local site](http://localhost:3200). Choose the on-device planner or try a sample day. The address points to the device running the server. For private testing on a separate Android phone use a verified private HTTPS deployment. Never expose the local server to an untrusted network.

### Where work lives

| Area | Implementation |
| --- | --- |
| Today, Plan, Goal, Budget and Board | Seven main routes including Month and Year, both themes, six pillars and NODE |
| Device | Dexie 4.4.7 and IndexedDB. 48 stores across schema versions 1 and 2. Sample edits are temporary. |
| Linked planner | Explicit consent, one verified UUID and email, transactional PostgreSQL sync, private image chunks and local recovery |
| Server | Next.js App Router with Node route handlers. Cloud features fail closed with missing or inconsistent settings. |
| Evidence | See NORTHSTAR_27_Stage_3_Pass_3_Evidence.zip and PASS_3_VERCEL_SUPABASE_HANDOFF.md separately. Keep them outside Vercel. |

Local data is accessible to a person with your unlocked browser profile. Save complete private backups before switching origin, account or device. A cold linked launch needs internet access. Live AI, automatic account creation and automatic migrations are excluded.

### Guides

- [Deployment and privacy](docs/deployment.md) covers Vercel, Android and approval boundaries.
- [Server and Auth](docs/server.md) describes the exact variables and account flow.
- [Supabase setup](supabase/README.md) covers the three migrations, role, binding and private bucket.
- [Persistence](docs/persistence.md), [Vision Board](docs/board.md), [backup and recovery](docs/recovery.md) and [offline use](docs/PWA.md) explain the device experience.
- [Source changes](docs/changes.md) and [dependency notices](docs/dependency-notices.csv) document the source.

For the full local suite use a clean extraction, Playwright Chromium and disposable PostgreSQL binaries on a supported non-root account. The helper `sh scripts/verify-all.sh` installs dependencies and Chromium if needed. Set `CHROMIUM_PATH` and `NS27_PG_BIN` to existing installations if desired. No service account is required. Local SQL tests use a real isolated cluster with synthetic Auth and Storage tables. They cannot certify Supabase or Vercel.

Never commit credentials, personal data, exports or evidence. Generate deployment output from a verified checkout. Changes to a connected production branch can publish automatically.
