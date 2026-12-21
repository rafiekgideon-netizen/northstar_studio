# NORTHSTAR 27 Firestore Security Spec

## Data Invariants
1. Every document lives strictly under `/users/{userId}` where `userId == request.auth.uid`.
2. Users can only access their own records when authenticated with a verified email (`request.auth.token.email_verified == true`).
3. No unauthenticated or cross-user read, list, create, update, or delete is ever permitted.
4. `ownerUid` and `createdAt` are immutable after document creation.
5. `updatedAt` and `createdAt` must equal server `request.time`.
6. Document IDs are strictly validated against `^[a-zA-Z0-9_\-:.]+$` and capped at `128` characters.
7. Only allowlisted keys and bounded types are accepted on every create and update (no shadow fields).

## Dirty Dozen Adversarial Payloads
1. Unauthenticated read on `/users/{uid}` -> `PERMISSION_DENIED`
2. Cross-user read on `/users/{otherUid}/items/abc` -> `PERMISSION_DENIED`
3. Cross-user list on `/users/{otherUid}/items` -> `PERMISSION_DENIED`
4. Unverified email write on `/users/{uid}` (`email_verified: false`) -> `PERMISSION_DENIED`
5. Spoofed `ownerUid` in create payload (`/users/{uid}/items/x` with `ownerUid: otherUid`) -> `PERMISSION_DENIED`
6. Shadow/ghost field injection (`{ ..., isAdmin: true }`) on `/users/{uid}` -> `PERMISSION_DENIED`
7. Shadow/ghost field injection (`{ ..., extra: 1 }`) on `/users/{uid}/items/x` -> `PERMISSION_DENIED`
8. Changing immutable `ownerUid` on update -> `PERMISSION_DENIED`
9. Client-forged `updatedAt` timestamp (not equal to `request.time`) -> `PERMISSION_DENIED`
10. Oversized `displayName` (> 120 chars) or `timeZone` (> 64 chars) -> `PERMISSION_DENIED`
11. Invalid `collectionKey` outside enum allowlist on `/users/{uid}/items/x` -> `PERMISSION_DENIED`
12. Poisoned 1KB document ID path variable -> `PERMISSION_DENIED`
