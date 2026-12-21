import { execFileSync } from 'node:child_process'
import { writeFileSync, mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Pool } from 'pg'
import { A, B, space } from './helpers'
import { randomBytes, randomInt } from 'node:crypto'

// No external connection string, hosted credentials, linked CLI or network listener outside loopback.
export async function localPostgres() {
  const bin = process.env.NS27_PG_BIN
  if (!bin || !existsSync(join(bin, 'initdb')) || !existsSync(join(bin, 'pg_ctl')))
    throw Error('Set NS27_PG_BIN to your local PostgreSQL bin directory. See docs/server.md.')
  const socket = mkdtempSync(join(tmpdir(), 'ns27-'))
  const data = join(socket, 'db')
  const args = ['-D', data, '-l', join(socket, 'pg.log'), '-w']
  const cli = (tool: string, params: string[]) =>
    execFileSync(join(bin, tool), params, {
      env: { NODE_ENV: 'test', PATH: process.env.PATH, HOME: socket, LC_ALL: 'C' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  let running = false
  const password = randomBytes(32).toString('hex'),
    port = randomInt(20000, 50000)
  const authFile = join(socket, 'auth')
  writeFileSync(authFile, password + '\n', { mode: 0o600 })
  const credentials = {
    host: '127.0.0.1',
    port,
    user: 'postgres',
    password,
    database: 'postgres',
    ssl: false,
    max: 1,
  }
  const admin = new Pool(credentials)
  const migration = new Pool({ ...credentials, user: 'ns27_migration', database: 'ns27_synthetic', max: 1 })
  const app = new Pool({ ...credentials, user: 'ns27_app', database: 'ns27_synthetic', max: 4 })
  async function close() {
    await Promise.all([admin.end(), migration.end(), app.end()])
    // Let the pg driver finish its socket close before the server exits.
    let failedToDrain = false
    if (running) {
      try {
        cli('pg_ctl', [...args, '-t', '5', '-m', 'smart', 'stop'])
      } catch {
        cli('pg_ctl', [...args, '-m', 'fast', 'stop'])
        failedToDrain = true
      }
    }
    rmSync(socket, { recursive: true, force: true })
    if (failedToDrain) throw Error('Isolated database did not drain cleanly')
  }
  try {
    cli('initdb', [
      '-D',
      data,
      '--no-sync',
      '--locale=C',
      '--encoding=UTF8',
      '-U',
      'postgres',
      '-A',
      'scram-sha-256',
      '--pwfile',
      authFile,
    ])
    cli('pg_ctl', [
      ...args,
      '-o',
      "-c listen_addresses=127.0.0.1 -c unix_socket_directories='' -c log_statement=none -c shared_buffers=8MB -p " +
        port,
      'start',
    ])
    running = true
    const result = await admin.query(
      "SELECT inet_server_addr()=inet '127.0.0.1' as isolated,current_setting('server_version') as version",
    )
    if (!result.rows[0].isolated) throw Error('Unexpected database target')
    const setup = await admin.query(
      "SELECT format('CREATE ROLE ns27_migration LOGIN CREATEROLE NOINHERIT NOBYPASSRLS NOSUPERUSER PASSWORD %L',$1::text) AS cmd",
      [password],
    )
    await admin.query(setup.rows[0].cmd)
    await admin.query('CREATE DATABASE ns27_synthetic OWNER ns27_migration')
    // SQL doubles model only the narrow schema the permission gate uses.
    // They are not actual Supabase Auth, JWT validation or Storage services.
    await migration.query(`
      CREATE ROLE authenticated NOLOGIN;
      CREATE ROLE anon NOLOGIN;
      GRANT authenticated TO CURRENT_USER;
      CREATE SCHEMA auth;
      CREATE TABLE auth.users(id uuid PRIMARY KEY, email_confirmed_at timestamptz DEFAULT now(),
        deleted_at timestamptz, banned_until timestamptz, is_anonymous boolean DEFAULT false);
      CREATE TABLE auth.sessions(id uuid PRIMARY KEY, user_id uuid, not_after timestamptz);
      CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$
        SELECT nullif(current_setting('request.jwt.claims',true),'')::jsonb
      $$;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
        SELECT (auth.jwt()->>'sub')::uuid
      $$;
      CREATE SCHEMA storage;
      CREATE TABLE storage.objects(bucket_id text, name text);
      ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
      GRANT USAGE ON SCHEMA storage TO authenticated;
      GRANT SELECT,INSERT,UPDATE,DELETE ON storage.objects TO authenticated;
    `)
    const local = new URL('postgresql://127.0.0.1/ns27_synthetic')
    local.port = String(port)
    local.username = 'ns27_app'
    local.password = password
    const run = (name: string) =>
      migration.query(readFileSync(join('supabase/migrations', name + '.sql'), 'utf8'))
    return {
      app,
      admin,
      migration,
      connectionString: local.href,
      close,
      version: result.rows[0].version as string,
      migrate: async (name: string) => {
        await run(name)
        if (name !== '20261220000200_private_media') return
        await run('20261220000300_supabase_binding')
        const login = await admin.query("SELECT format('ALTER ROLE ns27_app LOGIN PASSWORD %L',$1::text) AS cmd", [password])
        await admin.query(login.rows[0].cmd)
        await migration.query('INSERT INTO ns27.deployment(space) VALUES($1)', [space])
        for (const id of [A, B]) {
          await migration.query('INSERT INTO auth.users(id) VALUES ($1)', [id])
          await migration.query('INSERT INTO auth.sessions(id,user_id) VALUES ($1,$1)', [id])
          await migration.query('INSERT INTO ns27.approved(space,owner_id) VALUES ($1,$2)', [space,id])
        }
      },
    }
  } catch (e) {
    if (!running && existsSync(join(socket, 'pg.log')))
      console.log(readFileSync(join(socket, 'pg.log'), 'utf8'))
    await close()
    throw e
  }
}
