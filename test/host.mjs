/**
 * Host-tool guard for the DSH 0.3.0 MCP server entry.
 *
 * `mcp_connections` writes one whole entry per mutation. The manager gained
 * `oauth` and `toolLoading` in 0.3.0, so an `update` that reconstructed the
 * entry from a fixed whitelist would delete them; and the manager's status
 * union gained `waiting-authorization`, which the report must name instead of
 * calling it unknown. Both are asserted here against a stub settings document.
 *
 * Run: node test/host.mjs
 */
import { apply } from '../index.js'

/**
 * Mount the host half on a stub context.
 * @param servers - the `servers` map the stub settings document holds.
 * @param views - what the stub manager reports from `list()`.
 * @returns the registered tool definition.
 */
function mount(servers, views = []) {
  let tool
  apply({
    get: (key) => {
      if (key === 'settings') {
        return {
          describe: () => [{ ns: 'mcp-manager', revision: 7, value: { servers } }],
          mutate: async (_ns, ops) => {
            for (const op of ops) {
              if (op.op === 'set') servers[op.path[1]] = op.value
              else if (op.op === 'unset') delete servers[op.path[1]]
            }
          },
        }
      }
      if (key === 'mcpManager') {
        return { list: () => views, probe: async () => ({ ok: true }), restart: async () => {} }
      }
      return undefined
    },
    effect: (fn) => {
      const off = fn()
      return typeof off === 'function' ? off : () => {}
    },
    tools: {
      register: (definition) => {
        tool = definition
        return () => {}
      },
    },
    inject: (_dependencies, callback) => callback({ effect: (fn) => fn(), webServer: { register: () => () => {} } }),
  })
  return tool
}

const results = []
function assert(condition, message) {
  if (!condition) throw new Error(message)
}

/** A streamable-http entry carrying both 0.3.0 fields. */
function entryWithNativeAuth() {
  return {
    transport: 'streamable-http',
    url: 'https://a.example/mcp',
    headers: {},
    enabled: true,
    startupTimeoutMs: 30000,
    toolLoading: 'on-demand',
    oauth: { credentialKey: 'mcp-client/alpha', clientId: 'cid' },
  }
}

const cases = [
  ['update keeps toolLoading and oauth', async () => {
    const servers = { alpha: entryWithNativeAuth() }
    const tool = mount(servers)
    await tool.execute({ action: 'update', name: 'alpha', transport: 'streamable-http', url: 'https://b.example/mcp' }, {})
    assert(servers.alpha.url === 'https://b.example/mcp', 'the url was updated')
    assert(servers.alpha.toolLoading === 'on-demand', 'toolLoading was preserved')
    assert(servers.alpha.oauth?.credentialKey === 'mcp-client/alpha', 'oauth was preserved')
  }],
  ['update writes toolLoading and oauth when asked', async () => {
    const servers = { alpha: { transport: 'streamable-http', url: 'https://a.example/mcp', headers: {}, enabled: true } }
    const tool = mount(servers)
    await tool.execute({
      action: 'update',
      name: 'alpha',
      transport: 'streamable-http',
      url: 'https://a.example/mcp',
      toolLoading: 'on-demand',
      oauth: { credentialKey: 'mcp-client/alpha' },
    }, {})
    assert(servers.alpha.toolLoading === 'on-demand', 'toolLoading was written')
    assert(servers.alpha.oauth?.credentialKey === 'mcp-client/alpha', 'oauth was written')
  }],
  ['add accepts the new fields', async () => {
    const servers = {}
    const tool = mount(servers)
    await tool.execute({
      action: 'add',
      name: 'beta',
      transport: 'streamable-http',
      url: 'https://beta.example/mcp',
      toolLoading: 'on-demand',
      oauth: { credentialKey: 'mcp-client/beta', scope: 'files' },
    }, {})
    assert(servers.beta.toolLoading === 'on-demand', 'toolLoading was written')
    assert(servers.beta.oauth?.scope === 'files', 'oauth was written')
  }],
  ['an entry without the new fields is still writable', async () => {
    const servers = { alpha: { transport: 'stdio', command: 'npx', args: [], env: {}, cwd: '', enabled: true } }
    const tool = mount(servers)
    await tool.execute({ action: 'update', name: 'alpha', transport: 'stdio', command: 'node' }, {})
    assert(servers.alpha.command === 'node', 'the edit landed')
    assert(servers.alpha.oauth === undefined, 'no oauth invented')
    // The manager defaults `toolLoading` to `eager`, so the tool leaves the
    // field absent on an entry that never declared it instead of materializing
    // a default into the user layer.
    assert(servers.alpha.toolLoading === undefined, 'no loading mode invented')
  }],
  ['the report names waiting-authorization and the authorization view', async () => {
    const servers = { alpha: { transport: 'stdio', command: 'npx', args: [], env: {}, cwd: '', enabled: true } }
    const tool = mount(servers, [{
      name: 'alpha',
      configured: true,
      status: { state: 'waiting-authorization', reason: 'missing', lastError: 'no grant' },
      authorization: { id: 'attempt-1', phase: 'waiting-browser', authorizationUrl: 'https://as.example/auth' },
    }])
    const text = await tool.execute({ action: 'list' }, {})
    assert(text.includes('waiting for authorization (missing)'), `status text: ${text}`)
    assert(text.includes('authorization waiting-browser'), `authorization view: ${text}`)
  }],
  ['auth_status reports a native attempt beside the bundled sessions', async () => {
    const servers = { alpha: { transport: 'streamable-http', url: 'https://a.example/mcp', headers: {}, enabled: true } }
    const tool = mount(servers, [{
      name: 'alpha',
      configured: true,
      status: { state: 'waiting-authorization', reason: 'missing', lastError: 'no grant' },
      authorization: { id: 'attempt-1', phase: 'waiting-browser' },
    }])
    const text = await tool.execute({ action: 'auth_status' }, {})
    assert(text.includes('alpha | native waiting-browser'), `auth status: ${text}`)
  }],
]

for (const [name, run] of cases) {
  try {
    await run()
    results.push({ name, ok: true })
  } catch (error) {
    results.push({ name, ok: false, error: error instanceof Error ? error.message : String(error) })
  }
}

const failed = results.filter((result) => !result.ok)
for (const result of results) {
  console.log(`${result.ok ? 'PASS' : 'FAIL'}  ${result.name}`)
  if (!result.ok) console.log(`      ${result.error}`)
}
console.log(`\n${String(results.length - failed.length)}/${String(results.length)} passed`)
if (failed.length > 0) process.exitCode = 1
