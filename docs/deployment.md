# NORTHSTAR 27 release procedure

The owner publishes the app on one production origin. A public visitor can load the shell and use an isolated on-device planner. Only the approved Supabase identity can use the cloud workspace. Keep this repository private. A build alone does not establish hosted readiness.

## Before accepting a push

1. Use the existing project and repository. Confirm membership, effective costs, Git triggers and branch rules before making changes. For personal use only. Review changes against the approved SHA, including dependencies and client payloads. Do not grant other branches or forks access to production credentials.
2. From a clean checkout on Node 24 run the commands in the [README](../README.md). Check the branch head, tests, licences, generated assets and release inventory. Regenerate the SHA256SUMS inventory when reviewing an intentional source change. Exclude the inventory itself and all generated and untracked artefacts. Preserve the independent brand and contract hashes.
3. Review deployment protection, project training preferences and variables in each environment. Keep Vercel Authentication on All Deployments during acceptance. Use no share links or bypasses. Remove broad provider secrets from build scopes using the approved resource connection settings. Check integration scopes again after changes. Never import a duplicate project or pull the live environment to a development machine.
4. Treat a first deployment and any Git connection as potential Production triggers. Use the existing project's Next.js preset and repository root, Node 24.x, defaults for output and the committed vercel.json. Do not migrate or create users during a build. Previews must not connect to the production backend.

## Protected acceptance

- Start with NEXT_TELEMETRY_DISABLED=1, NORTHSTAR_CLOUD_ENABLED=false and NEXT_PUBLIC_NORTHSTAR_DEVICE_ONLY=true. Verify a signed-out browser cannot open the protected candidate. Sign in to the protected site and test the on-device planner, offline shell, reader and exports with synthetic data. Record the SHA and deployment ID privately.
- Follow the [Supabase instructions](../supabase/README.md) in isolation before provisioning a dedicated production database with explicit approval. Back up affected database content and private object bytes separately. Test recovery on a separate profile and isolated service. Use the [server configuration](server.md) for the verified stable production origin. Do not deploy partial credentials. Keep all owner and provider details server-side.
- Rebuild in the protected production scope after setting the device-only flag to false and enabling cloud access. Check Auth delivery, password reset, revocation, account isolation, two-device sync, duplicate prevention, private media integrity, offline queues and recovery. Verify provider quotas and rate controls separately. Record the exact revision. A health response cannot prove owner access.
- On Android Chrome, follow [offline setup](PWA.md). Record the actual device, browser, installation, lock and recovery results. Never equate a browser emulator with a physical test.

## Publication and rollback

With separate owner approval for the precise candidate, domains and ongoing Git policy, use Standard Protection for the public production domains. Keep previews and generated deployment URLs protected. Verify a fresh browser reaches the application without Vercel credentials. Test that anonymous requests cannot access the owner account or media. Repeat the owner checks on the canonical origin. Keep noindex and no-store policies. Review usage, errors and any unintended aliases.

Before merging any later change to the production branch, establish whether it will deploy automatically. Require review and a clean test run. Never assume a manual promotion gate is active. Check the deployed SHA after every release.

For an incident, restore All Deployments protection under the approved containment plan and verify denial externally. Halt cloud writes and preserve unsent work. If required, restore a previously verified protected build. For a fresh project with no prior build, keep access closed. Confirm effective flags after any rebuild. Recover database content and private objects together in isolation. A code rollback cannot restore planner data. See [recovery](recovery.md).

[First deployment](https://vercel.com/docs/deployments/environments#first-deployment) · [Protection](https://vercel.com/docs/deployment-protection) · [Storage scope](https://vercel.com/docs/marketplace-storage#change-or-disconnect-the-scope)
