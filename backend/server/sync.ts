import { hash, canonical, check, uuid, type Locked } from './core'
import {
  type Batch,
  type Saved,
  type Ack,
  type Group,
  key,
  edges,
  immutable,
  preserveEvidence,
  validateGraph,
  checkAck,
  checkPage,
} from './validation'

export async function push(tx: Locked, batch: Batch, time: string) {
  const { client, owner, space, tail } = tx
  check(batch.ownerId === owner, 403, 'denied')
  const digest = hash(canonical(batch))
  const { opId, changes } = batch
  const saved = await client.query(
    'SELECT digest,ack FROM ns27.planner_operations WHERE space=$1 AND owner_id=$2 AND op_id=$3',
    [space, owner, opId],
  )
  if (saved.rowCount) {
    check(saved.rows[0].digest === digest, 409, 'digest')
    return saved.rows[0].ack as Ack
  }
  const previous = await client.query(
    'SELECT store_name,payload,server_revision FROM ns27.planner_records WHERE space=$1 AND owner_id=$2',
    [space, owner],
  )
  const rows = new Map<string, Saved>()
  const versions = new Map<string, number>()
  for (const { store_name, payload, server_revision } of previous.rows) {
    const id = key(store_name, payload.id)
    rows.set(id, { store: store_name, row: payload })
    versions.set(id, Number(server_revision))
  }
  const before = rows.size ? new Map(rows) : undefined
  const media = new Set(batch.requiredMediaIds)
  const changesForAck: Ack['revisions'] = []
  const records: Group['changes'] = []
  for (const { store, row, base } of changes) {
    const id = key(store, row.id)
    const old = rows.get(id)?.row
    check(base.serverRevision === (versions.get(id) ?? 0), 409, 'stale')
    check(!old || !immutable.has(store), 409, 'immutable')
    if (old && store === 'plannerExtensions') preserveEvidence(old, row)
    check(!old || (row.createdAt === old.createdAt && row.revision > old.revision), 409, 'revision')
    if (!batch.snapshot) check(row.revision === (old?.revision ?? 0) + 1, 409, 'revision')
    if (store === 'boardMedia' && !row.deletedAt) media.add(row.id)
    if (store === 'boardItems' && !row.deletedAt && row.kind === 'photo') media.add(String(row.mediaId))
    const serverRevision = base.serverRevision + 1
    check(Number.isSafeInteger(serverRevision))
    const record = { store, row }
    rows.set(id, record)
    records.push({ record, serverRevision })
    changesForAck.push({ store, id: row.id, serverRevision })
  }
  if (media.size) {
    const uploaded = await client.query(
      `SELECT * FROM ns27.planner_media WHERE space=$1 AND owner_id=$2
      AND state='verified' AND media_id=ANY($3::text[])`,
      [space, owner, [...media]],
    )
    check(uploaded.rowCount === media.size, 409, 'media')
    for (const file of uploaded.rows) {
      const m = rows.get(key('boardMedia', file.media_id))?.row
      check(
        m &&
          !m.deletedAt &&
          m.sha256 === file.sha256 &&
          m.widthPx === file.width_px &&
          m.heightPx === file.height_px &&
          file.byte_length === m.byteLength &&
          file.mime === m.mime,
        409,
        'media',
      )
    }
  }
  validateGraph(rows, batch, time, before)
  const acknowledgement: Ack = { ownerId: owner, opId, serverTime: time, revisions: changesForAck }
  checkAck(acknowledgement)
  await client.query(
    `INSERT INTO ns27.planner_operations(space,owner_id,op_id,device_id,digest,ack)
    VALUES ($1,$2,$3,$4,$5,$6)`,
    [space, owner, opId, batch.deviceId, digest, JSON.stringify(acknowledgement)],
  )
  // Two bulk statements preserve the entire dependency group, including circular historical references.
  await client.query(
    `INSERT INTO ns27.planner_records(space,owner_id,op_id,protocol,store_name,record_id,payload,server_revision,tombstone)
    SELECT $1,$2,$3,$4, record->>'store',record->'row'->>'id',record->'row',"serverRevision", (record->'row'->>'deletedAt') IS NOT NULL
    FROM json_to_recordset($5::json) AS delta(record json, "serverRevision" bigint)
    ON CONFLICT(space,owner_id,store_name,record_id) DO UPDATE SET
      protocol=excluded.protocol,payload=excluded.payload,tombstone=excluded.tombstone,op_id=excluded.op_id,
      server_revision=excluded.server_revision`,
    [space, owner, opId, batch.protocol, JSON.stringify(records)],
  )
  await client.query(
    `DELETE FROM ns27.planner_links l USING ns27.planner_records r WHERE
    r.space=$1 AND r.owner_id=$2 AND r.op_id=$3 AND r.space=l.space AND r.owner_id=l.owner_id
    AND r.store_name=l.source_store AND r.record_id=l.source_id`,
    [space, owner, opId],
  )
  const links = changes.flatMap((c) => edges(c).map((e) => [c.store, c.row.id, e.store, e.id]))
  if (links.length)
    await client.query(
      `INSERT INTO ns27.planner_links
    SELECT $1,$2,x->>0,x->>1,x->>2,x->>3 FROM json_array_elements($3::json) AS t(x) ON CONFLICT DO NOTHING`,
      [space, owner, JSON.stringify(links)],
    )
  const next = tail + 1
  await client.query('UPDATE ns27.planner_workspaces SET tail=$3 WHERE space=$1 AND owner_id=$2', [
    space,
    owner,
    next,
  ])
  await client.query(
    `INSERT INTO ns27.planner_changes(space,owner_id,seq,op_id,changes)
    VALUES ($1,$2,$3,$4,$5)`,
    [space, owner, next, opId, JSON.stringify(records)],
  )
  return acknowledgement
}

export async function pull(tx: Locked, after: unknown) {
  const { owner, space, client, tail, start } = tx
  check(after === null || (typeof after === 'string' && uuid.test(after)), 410, 'cursor')
  let pos = 0
  if (after && after !== start) {
    const cursor = await client.query(
      'SELECT seq FROM ns27.planner_changes WHERE space=$1 AND owner_id=$2 AND cursor_id=$3',
      [space, owner, after],
    )
    check(cursor.rowCount === 1, 410, 'cursor')
    pos = Number(cursor.rows[0].seq)
  }
  // Each group is indivisible. Read at most 32 groups and stop at the transport ceiling.
  const page = await client.query(
    `WITH candidates AS (
    SELECT seq,octet_length(changes::text)+512 AS bytes FROM ns27.planner_changes
    WHERE space=$1 AND owner_id=$2 AND seq>$3 ORDER BY seq LIMIT 32
  ), allowed AS (SELECT seq,sum(bytes) OVER (ORDER BY seq) AS total FROM candidates)
    SELECT op_id,cursor_id,changes FROM ns27.planner_changes JOIN allowed USING(seq)
    WHERE space=$1 AND owner_id=$2 AND total<=3900000 ORDER BY seq`,
    [space, owner, pos],
  )
  const batches: Group[] = page.rows.map(({ op_id, changes }) => ({ opId: op_id, changes }))
  const next = page.rows.at(-1)?.cursor_id ?? after ?? start
  const result = { ownerId: owner, after, next, batches, hasMore: pos + batches.length < tail }
  check(!result.hasMore || batches.length, 413, 'group')
  checkPage(result)
  return result
}
