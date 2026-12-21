import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import test from 'node:test'

test('Owner emails use one fragment-only link on the configured site', () => {
  for (const type of ['invite', 'recovery']) {
    const html = readFileSync(new URL(`../supabase/templates/${type}.html`, import.meta.url), 'utf8')
    const links = Array.from(html.matchAll(/href="([^"]+)"/g), (match) => match[1])
    assert.deepEqual(links, [`{{ .SiteURL }}/auth/callback#token_hash={{ .TokenHash }}&amp;type=${type}`])
    assert.equal(html.split('{{ .TokenHash }}').length, 2)
    assert.match(html, /trusted device/i)
    assert.doesNotMatch(html, /Vercel|site sign-in|private site/i)
  }
})
