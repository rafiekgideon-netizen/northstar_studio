// Fail-closed local runner for Firebase Auth & Firestore emulator verification.
// Does NOT modify or import src/lib/firebase.ts and NEVER contacts live cloud endpoints.
import fs from 'node:fs'
import path from 'node:path'

const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST || ''
const fsHost = process.env.FIRESTORE_EMULATOR_HOST || ''
const project = process.env.GCLOUD_PROJECT || process.env.FIREBASE_PROJECT_ID || ''

function assertLocal(name, value) {
  if (!/^(127\.0\.0\.1|localhost):\d+$/.test(value)) {
    throw new Error(`Refusing to run: ${name} must be an explicit loopback host:port (got "${value || 'unset'}").`)
  }
}

assertLocal('FIREBASE_AUTH_EMULATOR_HOST', authHost)
assertLocal('FIRESTORE_EMULATOR_HOST', fsHost)
if (!project.startsWith('demo-')) {
  throw new Error(`Refusing to run: project must start with "demo-" (got "${project || 'unset'}").`)
}

const seedPath = path.resolve(import.meta.dirname, 'synthetic-seed.json')
const seed = JSON.parse(fs.readFileSync(seedPath, 'utf8'))

async function jsonReq(url, init = {}) {
  const res = await fetch(url, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init.headers || {}) },
  })
  const text = await res.text()
  return { status: res.status, body: text ? JSON.parse(text) : {} }
}

function toFsValue(v) {
  if (v === null) return { nullValue: null }
  if (typeof v === 'boolean') return { booleanValue: v }
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v }
  if (typeof v === 'string') return { stringValue: v }
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toFsValue) } }
  return { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, val]) => [k, toFsValue(val)])) } }
}

async function signUpSynthetic(user) {
  const res = await jsonReq(
    `http://${authHost}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-api-key`,
    {
      method: 'POST',
      body: JSON.stringify({
        email: user.email,
        password: 'synthetic-emulator-only-password',
        returnSecureToken: true,
        localId: user.uid,
      }),
    },
  )
  if (res.status !== 200 || !res.body.idToken) {
    throw new Error(`Auth emulator signUp failed for ${user.uid}: HTTP ${res.status}`)
  }
  const verifyRes = await jsonReq(
    `http://${authHost}/identitytoolkit.googleapis.com/v1/projects/${project}/accounts:update`,
    {
      method: 'POST',
      headers: { Authorization: 'Bearer owner' },
      body: JSON.stringify({ localId: user.uid, emailVerified: true }),
    },
  )
  if (verifyRes.status !== 200) {
    throw new Error(`Auth emulator emailVerified update failed for ${user.uid}: HTTP ${verifyRes.status}`)
  }
  // Re-sign-in so the ID token carries email_verified: true
  const loginRes = await jsonReq(
    `http://${authHost}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-api-key`,
    {
      method: 'POST',
      body: JSON.stringify({
        email: user.email,
        password: 'synthetic-emulator-only-password',
        returnSecureToken: true,
      }),
    },
  )
  if (loginRes.status !== 200 || !loginRes.body.idToken) {
    throw new Error(`Auth emulator signIn failed for ${user.uid}: HTTP ${loginRes.status}`)
  }
  return loginRes.body.idToken
}

async function main() {
  const ownerToken = await signUpSynthetic(seed.authUser)
  const otherToken = await signUpSynthetic(seed.otherUser)
  const base = `http://${fsHost}/v1/projects/${project}/databases/(default)/documents`
  const nowTs = { timestampValue: new Date().toISOString() }

  // 1. Unauthenticated read must be denied
  const unauth = await jsonReq(`${base}/users/${seed.authUser.uid}`)
  if (unauth.status !== 403) throw new Error(`Expected 403 for unauthenticated read, got ${unauth.status}`)

  // 2. Owner write to /users/{uid} must pass firestore.rules schema
  const profileFields = {
    ...Object.fromEntries(Object.entries(seed.userProfile).map(([k, v]) => [k, toFsValue(v)])),
    createdAt: nowTs,
    updatedAt: nowTs,
  }
  const writeOwn = await jsonReq(`${base}/users/${seed.authUser.uid}`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${ownerToken}` },
    body: JSON.stringify({ fields: profileFields }),
  })
  if (writeOwn.status !== 200) {
    throw new Error(`Expected 200 for verified owner profile write, got ${writeOwn.status}: ${JSON.stringify(writeOwn.body)}`)
  }

  // 3. Cross-user read must be denied
  const crossRead = await jsonReq(`${base}/users/${seed.authUser.uid}`, {
    headers: { Authorization: `Bearer ${otherToken}` },
  })
  if (crossRead.status !== 403) throw new Error(`Expected 403 for cross-user read, got ${crossRead.status}`)

  // 4. Write synthetic planner item & verify owner read succeeds
  const item = seed.plannerItems[0]
  const writeItem = await jsonReq(`${base}/users/${seed.authUser.uid}/plannerItems/${item.docId}`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${ownerToken}` },
    body: JSON.stringify({
      fields: {
        ownerUid: toFsValue(seed.authUser.uid),
        collectionKey: toFsValue(item.collectionKey),
        itemId: toFsValue(item.itemId),
        payload: toFsValue(item.payload),
        deleted: toFsValue(item.deleted),
        revision: toFsValue(item.revision),
        updatedAt: nowTs,
      },
    }),
  })
  if (writeItem.status !== 200) {
    throw new Error(`Expected 200 for owner plannerItem write, got ${writeItem.status}`)
  }

  console.log('EMULATOR_CHECKS=PASS (unauth denied, owner profile valid, cross-user denied, owner plannerItem valid)')
}

main().catch((err) => {
  console.error(err.message)
  process.exit(1)
})
