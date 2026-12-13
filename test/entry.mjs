/**
 * Entry-preservation guard for the DSH 0.3.0 MCP server entry.
 *
 * The manager resolves every `servers` entry through its schema, and two fields
 * joined it in 0.3.0: `oauth` (native authorization configuration) and
 * `toolLoading` (`eager` | `on-demand`). This page rebuilds an entry from the
 * fields it edits, so a save that forgot either would silently delete a native
 * authorization setup or reset an on-demand server to eager. The bundle keeps
 * `buildEntry` inside its factory closure, so this suite extracts the function
 * text and binds it to the two helpers it calls; that keeps the check honest
 * without exporting production internals.
 *
 * Run: node test/entry.mjs
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '..', 'client.js'), 'utf8')

/** Extract one top-level function declaration by brace matching. */
function extract(name) {
  const start = source.indexOf(`function ${name}(`)
  if (start < 0) throw new Error(`${name} not found in client.js`)
  let depth = 0
  for (let index = source.indexOf('{', start); index < source.length; index += 1) {
    if (source[index] === '{') depth += 1
    else if (source[index] === '}') {
      depth -= 1
      if (depth === 0) return source.slice(start, index + 1)
    }
  }
  throw new Error(`${name} is not balanced`)
}

/** The form's transport normalizer, mirrored: only the two known transports survive. */
const transportOf = (entry) => (entry?.transport === 'streamable-http' ? 'streamable-http' : 'stdio')

/** Header textarea parser: one `Name: Value` per line. */
function parsePairs(text) {
  const record = {}
  for (const line of String(text).split('\n')) {
    const index = line.indexOf(':')
    if (index > 0) record[line.slice(0, index).trim()] = line.slice(index + 1).trim()
  }
  return record
}

/** Build the entry exactly as the page does. */
const buildEntry = new Function(
  'transportOf',
  'parsePairs',
  'clone',
  `${extract('buildEntry')}; return buildEntry`,
)(transportOf, parsePairs, (value) => JSON.parse(JSON.stringify(value)))

/** The translation stub: every key renders as itself. */
const t = (key) => key

const results = []
function check(name, fn) {
  try {
    fn()
    results.push({ name, ok: true })
  } catch (error) {
    results.push({ name, ok: false, error: error instanceof Error ? error.message : String(error) })
  }
}
function assert(condition, message) {
  if (!condition) throw new Error(message)
}

/** A stored entry that carries both 0.3.0 fields. */
const stored = {
  transport: 'streamable-http',
  url: 'https://a.example/mcp',
  headers: {},
  enabled: true,
  startupTimeoutMs: 30000,
  toolLoading: 'on-demand',
  oauth: { credentialKey: 'mcp-client/alpha', scope: 'mcp' },
}

/** A draft that leaves every 0.3.0 field alone. */
function draftOf(overrides = {}) {
  return {
    name: 'alpha',
    transport: 'streamable-http',
    command: '',
    argsText: '',
    envText: '',
    cwd: '',
    url: 'https://b.example/mcp',
    headersText: '',
    startupTimeout: '',
    enabled: true,
    toolLoading: 'on-demand',
    oauthEnabled: true,
    oauthClientId: '',
    oauthScope: 'mcp',
    ...overrides,
  }
}

check('an ordinary save keeps toolLoading and the native OAuth configuration', () => {
  const entry = buildEntry(draftOf(), stored, t)
  assert(entry.url === 'https://b.example/mcp', 'the edited url landed')
  assert(entry.toolLoading === 'on-demand', 'toolLoading survived the rebuild')
  assert(entry.oauth?.credentialKey === 'mcp-client/alpha', 'credentialKey survived the rebuild')
  assert(entry.oauth?.scope === 'mcp', 'scope survived the rebuild')
})

check('enabling native OAuth on a new server mints its credential key', () => {
  const entry = buildEntry(draftOf({ name: 'beta', oauthClientId: 'cid', oauthScope: '' }), undefined, t)
  assert(entry.oauth?.credentialKey === 'mcp-client/beta', 'the key follows the server name')
  assert(entry.oauth?.clientId === 'cid', 'a pre-registered client id is written')
  assert(entry.oauth?.scope === undefined, 'an empty scope states nothing')
})

check('turning native OAuth off drops the field', () => {
  const entry = buildEntry(draftOf({ toolLoading: 'eager', oauthEnabled: false }), stored, t)
  assert(entry.oauth === undefined, 'the field is gone')
  assert(entry.toolLoading === 'eager', 'the new loading mode is written')
})

check('native OAuth beside an Authorization header is refused', () => {
  let refused = false
  try {
    buildEntry(draftOf({ headersText: 'Authorization: Bearer abc' }), undefined, t)
  } catch {
    refused = true
  }
  assert(refused, 'the manager refuses this shape, so the form must too')
})

check('a stdio entry never carries native OAuth', () => {
  const entry = buildEntry(draftOf({ transport: 'stdio', command: 'npx', argsText: '', envText: '', cwd: '' }), undefined, t)
  assert(entry.oauth === undefined, 'no OAuth on a stdio transport')
  assert(entry.toolLoading === 'on-demand', 'toolLoading still lands')
})

const failed = results.filter((result) => !result.ok)
for (const result of results) {
  console.log(`${result.ok ? 'PASS' : 'FAIL'}  ${result.name}`)
  if (!result.ok) console.log(`      ${result.error}`)
}
console.log(`\n${String(results.length - failed.length)}/${String(results.length)} passed`)
if (failed.length > 0) process.exitCode = 1
