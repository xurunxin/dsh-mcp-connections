/**
 * MCP connections: one agent tool over the shipped MCP server manager
 * (`ctx.mcpManager`) and the profile settings document (`ctx.settings`).
 *
 * The manager owns live connections and their status; the settings document
 * owns the durable `servers` map of the `@deepseek-ai/dsh-mcp-manager` entry.
 * Every mutation is one path-addressed settings write, so this plugin never
 * rewrites the profile patch itself and inherited servers keep their
 * inheritance. The Client half of this bundle is the matching Settings page.
 */

import { createOAuthManager } from './oauth.js'

/** Server key shape the manager accepts. */
const SERVER_NAME_PATTERN = /^[A-Za-z0-9_-]{1,32}$/

/** Reports stay bounded so one call cannot flood the context. */
const MAX_REPORTED_SERVERS = 50
const MAX_ERROR_CHARS = 240

export const name = 'mcp-connections'
export const inject = ['tools']

/**
 * Resolve the services a call needs.
 * @param {import('@deepseek-ai/cordis').Context} ctx - host plugin context.
 * @returns {{ settings: object, manager: object | undefined }} the settings service and, when composed, the MCP manager.
 */
function services(ctx) {
  const settings = ctx.get('settings')
  if (settings === undefined) {
    throw new Error('MCP connections are unavailable: this profile does not compose the settings service.')
  }
  return { settings, manager: ctx.get('mcpManager') }
}

/**
 * The MCP manager row exposes a `servers` map of transport-bearing entries.
 * Pick it from the live settings forms rather than hard-coding an entry id,
 * because the id follows the profile composition.
 * @param {object} settings - the settings service.
 * @returns {{ ns: string, revision: number, servers: Record<string, object> }} the owning form.
 */
function managerForm(settings) {
  const forms = settings.describe()
  const matching = forms.filter((form) => {
    const value = form.value
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
    const servers = value.servers
    if (servers === null || typeof servers !== 'object' || Array.isArray(servers)) return false
    return Object.values(servers).every((entry) => (
      entry !== null && typeof entry === 'object' && typeof entry.transport === 'string'
    ))
  })
  const form = matching.find((candidate) => /mcp/i.test(String(candidate.ns))) ?? matching[0]
  if (form === undefined) {
    throw new Error('MCP connections are unavailable: no composed plugin exposes a managed MCP server list.')
  }
  return { ns: String(form.ns), revision: form.revision, servers: form.value.servers }
}

/**
 * One status line for a managed server.
 * @param {object | undefined} status - manager status union member.
 * @returns {string} short status text.
 */
function statusText(status) {
  if (status === undefined) return 'status unknown'
  const error = typeof status.lastError === 'string' && status.lastError !== ''
    ? `: ${status.lastError.slice(0, MAX_ERROR_CHARS)}`
    : ''
  switch (status.state) {
    case 'connected': return `connected (${String(status.toolCount)} tools)`
    case 'connecting': return `connecting (attempt ${String(status.attempt)})`
    case 'reconnecting': return `reconnecting (attempt ${String(status.attempt)}/${String(status.maxAttempts)})${error}`
    case 'waiting-credentials': return `waiting for credentials${error}`
    case 'waiting-authorization': return `waiting for authorization (${String(status.reason)})${error}`
    case 'failed': return `failed (${String(status.reason)})${error}`
    case 'closed': return status.result?.closeConfirmed === false ? 'closed (transport closure unconfirmed)' : 'closed'
    case 'disabled': return 'disabled'
    default: return 'status unknown'
  }
}

/**
 * One server's endpoint text.
 * @param {object} entry - managed server entry.
 * @returns {string} command line or URL.
 */
function endpointText(entry) {
  if (entry.transport === 'stdio') {
    return [entry.command, ...(Array.isArray(entry.args) ? entry.args : [])].filter((part) => part !== '').join(' ')
  }
  return typeof entry.url === 'string' ? entry.url : ''
}

/**
 * Read a name argument.
 * @param {object} args - tool arguments.
 * @returns {string} the validated server name.
 */
function requireName(args) {
  const name = typeof args.name === 'string' ? args.name.trim() : ''
  if (name === '') throw new Error('"name" is required for this action.')
  if (!SERVER_NAME_PATTERN.test(name)) {
    throw new Error(`"${name}" is not a valid server name: use 1-32 letters, digits, underscores or hyphens.`)
  }
  return name
}

/**
 * Convert `{ name, value }` pairs to a string record.
 * @param {Array<{ name: string, value: string }> | undefined} pairs - argument pairs.
 * @param {string} field - argument name, for messages.
 * @returns {Record<string, string> | undefined} the record, or undefined when the argument was absent.
 */
function pairsToRecord(pairs, field) {
  if (pairs === undefined) return undefined
  const record = {}
  for (const pair of pairs) {
    const key = String(pair.name ?? '').trim()
    if (key === '') throw new Error(`"${field}" entries need a non-empty name.`)
    if (Object.hasOwn(record, key)) throw new Error(`"${field}" lists "${key}" more than once.`)
    record[key] = String(pair.value ?? '')
  }
  return record
}

/**
 * Build the complete entry to store for one server.
 * @param {object} args - tool arguments.
 * @param {object | undefined} existing - the current entry when updating.
 * @returns {object} a schema-valid entry with only the chosen transport's fields.
 */
function resolveEntry(args, existing) {
  const transport = args.transport ?? existing?.transport ?? 'stdio'
  if (transport !== 'stdio' && transport !== 'streamable-http') {
    throw new Error('"transport" must be "stdio" or "streamable-http".')
  }
  const sameTransport = existing !== undefined && existing.transport === transport
  const entry = { transport, enabled: args.enabled ?? (existing === undefined ? true : existing.enabled !== false) }
  if (transport === 'stdio') {
    entry.command = args.command ?? (sameTransport ? existing.command : '')
    entry.args = args.args ?? (sameTransport ? existing.args : [])
    entry.env = pairsToRecord(args.env, 'env') ?? (sameTransport ? existing.env : {})
    entry.cwd = args.cwd ?? (sameTransport ? existing.cwd : '')
  } else {
    entry.url = args.url ?? (sameTransport ? existing.url : '')
    entry.headers = pairsToRecord(args.headers, 'headers') ?? (sameTransport ? existing.headers : {})
  }
  const startupTimeoutMs = args.startupTimeoutMs ?? (sameTransport ? existing.startupTimeoutMs : undefined)
  if (startupTimeoutMs !== undefined) entry.startupTimeoutMs = startupTimeoutMs
  if (sameTransport) {
    for (const key of ['oauth', 'toolCallTimeoutMs', 'closeTimeoutMs', 'reconnect', 'toolLoading']) {
      if (existing[key] !== undefined) entry[key] = existing[key]
    }
  }
  if (args.toolLoading !== undefined) entry.toolLoading = args.toolLoading
  if (args.oauth !== undefined) entry.oauth = args.oauth
  if (transport === 'stdio' && String(entry.command).trim() === '') {
    throw new Error('A stdio server needs "command".')
  }
  if (transport === 'streamable-http' && !/^https?:\/\//i.test(String(entry.url))) {
    throw new Error('A streamable-http server needs an http(s) "url".')
  }
  return entry
}

/**
 * Apply one settings mutation, retrying once when another editor moved the revision.
 * @param {object} settings - the settings service.
 * @param {Array<object>} ops - path operations.
 * @returns {{ ns: string, revision: number, servers: Record<string, object> }} the form after the write.
 */
async function writeServers(settings, ops) {
  const before = managerForm(settings)
  try {
    await settings.mutate(before.ns, ops, before.revision)
  } catch (error) {
    if (error !== null && typeof error === 'object' && error.code === 'SETTINGS_CONFLICT') {
      const fresh = managerForm(settings)
      await settings.mutate(fresh.ns, ops, fresh.revision)
    } else {
      throw error
    }
  }
  return managerForm(settings)
}

/**
 * Report every configured and plugin-registered server.
 * @param {import('@deepseek-ai/cordis').Context} ctx - host plugin context.
 * @param {object} oauth - OAuth manager.
 * @returns {Promise<string>} bounded report.
 */
async function listServers(ctx, oauth) {
  const { settings, manager } = services(ctx)
  const { sessions } = await oauth.snapshot()
  const form = managerForm(settings)
  const views = manager === undefined ? [] : manager.list()
  const statusByName = new Map(views.map((view) => [view.name, view.status]))
  const authorizationByName = new Map(views.map((view) => [view.name, view.authorization]))
  const configuredNames = Object.keys(form.servers)
  const registered = views.filter((view) => view.configured === false && !Object.hasOwn(form.servers, view.name))
  const lines = [`${String(configuredNames.length)} configured MCP server(s) in settings entry "${form.ns}":`]
  if (configuredNames.length === 0) lines.push('- none')
  for (const name of configuredNames.slice(0, MAX_REPORTED_SERVERS)) {
    const entry = form.servers[name]
    const oauthState = sessions[name] === undefined ? '' : ` | oauth ${String(sessions[name].state)}`
    const authorization = authorizationByName.get(name)
    const nativeAuth = authorization === undefined ? '' : ` | authorization ${String(authorization.phase)}`
    lines.push(`- ${name} | ${String(entry.transport)} | ${endpointText(entry) || '(no endpoint)'} | ${entry.enabled === false ? 'disabled' : 'enabled'} | ${statusText(statusByName.get(name))}${oauthState}${nativeAuth}`)
  }
  if (configuredNames.length > MAX_REPORTED_SERVERS) {
    lines.push(`(${String(configuredNames.length - MAX_REPORTED_SERVERS)} more configured servers not shown)`)
  }
  if (registered.length > 0) {
    lines.push('', 'Registered by plugins (read-only through this tool):')
    for (const view of registered.slice(0, MAX_REPORTED_SERVERS)) {
      lines.push(`- ${view.name} | ${statusText(view.status)}`)
    }
  }
  return lines.join('\n')
}

/**
 * Add one server.
 * @param {import('@deepseek-ai/cordis').Context} ctx - host plugin context.
 * @param {object} args - tool arguments.
 * @returns {Promise<string>} result text.
 */
async function addServer(ctx, args) {
  const name = requireName(args)
  const { settings, manager } = services(ctx)
  const form = managerForm(settings)
  if (Object.hasOwn(form.servers, name)) {
    throw new Error(`An MCP server named "${name}" already exists; use action "update" to change it.`)
  }
  if (manager !== undefined && manager.list().some((view) => view.name === name)) {
    throw new Error(`"${name}" is already registered by a plugin; choose another name.`)
  }
  const entry = resolveEntry(args, undefined)
  await writeServers(settings, [{ op: 'set', path: ['servers', name], value: entry }])
  return `Added MCP server "${name}" (${entry.transport}). It is ${entry.enabled ? 'enabled and connecting' : 'disabled'}. Run action "test" to verify the connection, then action "list" for its status.`
}

/**
 * Change one existing server.
 * @param {import('@deepseek-ai/cordis').Context} ctx - host plugin context.
 * @param {object} args - tool arguments.
 * @returns {Promise<string>} result text.
 */
async function updateServer(ctx, args) {
  const name = requireName(args)
  const { settings } = services(ctx)
  const form = managerForm(settings)
  const existing = form.servers[name]
  if (existing === undefined) throw new Error(`No configured MCP server named "${name}" exists.`)
  const entry = resolveEntry(args, existing)
  await writeServers(settings, [{ op: 'set', path: ['servers', name], value: entry }])
  return `Updated MCP server "${name}" (${entry.transport}, ${entry.enabled ? 'enabled' : 'disabled'}). The manager rebuilds its connection with the new entry.`
}

/**
 * Remove one server.
 * @param {import('@deepseek-ai/cordis').Context} ctx - host plugin context.
 * @param {object} args - tool arguments.
 * @param {object} oauth - OAuth manager.
 * @returns {Promise<string>} result text.
 */
async function removeServer(ctx, args, oauth) {
  const name = requireName(args)
  const { settings } = services(ctx)
  const form = managerForm(settings)
  if (!Object.hasOwn(form.servers, name)) {
    throw new Error(`No configured MCP server named "${name}" exists. Plugin-registered servers cannot be removed here.`)
  }
  const after = await writeServers(settings, [{ op: 'unset', path: ['servers', name] }])
  if (Object.hasOwn(after.servers, name)) {
    return `Removed the profile override for "${name}"; a lower configuration layer still supplies it, so it remains listed.`
  }
  await oauth.logout(name).catch(() => {})
  return `Removed MCP server "${name}". Its connection and tools disappear once the manager unmounts the instance.`
}

/**
 * Enable or disable one server.
 * @param {import('@deepseek-ai/cordis').Context} ctx - host plugin context.
 * @param {object} args - tool arguments.
 * @param {boolean} enabled - durable intent.
 * @returns {Promise<string>} result text.
 */
async function setEnabled(ctx, args, enabled) {
  const name = requireName(args)
  const { settings } = services(ctx)
  const form = managerForm(settings)
  const existing = form.servers[name]
  if (existing === undefined) throw new Error(`No configured MCP server named "${name}" exists.`)
  await writeServers(settings, [{ op: 'set', path: ['servers', name], value: { ...existing, enabled } }])
  return `${enabled ? 'Enabled' : 'Disabled'} MCP server "${name}".`
}

/**
 * Probe one server without touching its live instance.
 * @param {import('@deepseek-ai/cordis').Context} ctx - host plugin context.
 * @param {object} args - tool arguments.
 * @param {{ signal?: AbortSignal }} exec - execution context.
 * @returns {Promise<string>} result text.
 */
async function testServer(ctx, args, exec) {
  const name = requireName(args)
  const { manager } = services(ctx)
  if (manager === undefined) throw new Error('MCP connections are unavailable: this profile does not compose the MCP manager.')
  const result = await manager.probe(name, { ...(exec?.signal === undefined ? {} : { signal: exec.signal }) })
  if (result.ok) {
    const server = result.serverInfo === undefined ? '' : ` Server: ${result.serverInfo.name} ${result.serverInfo.version}.`
    const cleanup = result.closeConfirmed === false ? ' Warning: the probe transport did not confirm closure.' : ''
    return `Connection test passed for "${name}" in ${String(result.durationMs)} ms: ${String(result.toolNames.length)} tool(s) discovered${result.truncated ? ' (listing truncated)' : ''}.${server}${cleanup}`
  }
  const cleanup = result.closeConfirmed === false ? ' The probe transport also did not confirm closure.' : ''
  return `Connection test failed for "${name}" at stage ${String(result.stage)} after ${String(result.durationMs)} ms: ${String(result.message)}${cleanup}`
}

/**
 * Restart one server.
 * @param {import('@deepseek-ai/cordis').Context} ctx - host plugin context.
 * @param {object} args - tool arguments.
 * @returns {Promise<string>} result text.
 */
async function restartServer(ctx, args) {
  const name = requireName(args)
  const { manager } = services(ctx)
  if (manager === undefined) throw new Error('MCP connections are unavailable: this profile does not compose the MCP manager.')
  await manager.restart(name)
  return `Restarted MCP server "${name}". Its reconnect budget is reset; run action "list" to observe the new status.`
}

/**
 * Start an authorization flow for one Streamable HTTP server.
 *
 * An entry carrying `oauth` is authorized by the shipped manager's own flow
 * (DSH 0.3.0+); every other entry uses this plugin's bundled flow, which is the
 * only one an older runtime has.
 * @param {import('@deepseek-ai/cordis').Context} ctx - host plugin context.
 * @param {object} oauth - OAuth manager.
 * @param {object} args - tool arguments.
 * @returns {Promise<string>} result text with the authorization URL.
 */
async function authenticateServer(ctx, oauth, args) {
  const name = requireName(args)
  const { settings } = services(ctx)
  const entry = managerForm(settings).servers[name]
  const manager = ctx.get('mcpManager')
  if (entry !== undefined && entry.oauth !== undefined) {
    if (manager === undefined || typeof manager.startAuthorization !== 'function') {
      throw new Error('该服务器配置了原生 OAuth，但当前 DSH 版本不提供原生授权。')
    }
    const attempt = await manager.startAuthorization(name)
    return typeof attempt.authorizationUrl === 'string' && attempt.authorizationUrl !== ''
      ? `Open this URL in a browser to authorize MCP server "${name}", then run action "auth_status":\n${attempt.authorizationUrl}`
      : `Native authorization for "${name}" is ${String(attempt.phase)}; run action "auth_status" to follow it.`
  }
  const { url } = await oauth.start(name)
  return `Open this URL in a browser to authorize MCP server "${name}", then run action "auth_status":\n${url}`
}

/**
 * Report OAuth authorization state for every managed server: this plugin's
 * stored sessions, plus the shipped manager's authorization attempts when it
 * provides them.
 * @param {import('@deepseek-ai/cordis').Context} ctx - host plugin context.
 * @param {object} oauth - OAuth manager.
 * @returns {Promise<string>} result text.
 */
async function authStatus(ctx, oauth) {
  const { sessions } = await oauth.snapshot()
  const names = Object.keys(sessions)
  const manager = ctx.get('mcpManager')
  const attempts = manager === undefined || typeof manager.list !== 'function'
    ? []
    : manager.list().filter((view) => view.authorization !== undefined)
  const lines = names.map((name) => {
    const session = sessions[name]
    const expiry = typeof session.expiresAt === 'number' ? ` (expires ${new Date(session.expiresAt).toISOString()})` : ''
    const error = typeof session.error === 'string' ? `: ${session.error}` : ''
    return `- ${name} | ${String(session.state)}${expiry}${error}`
  })
  for (const view of attempts) {
    const attempt = view.authorization
    const error = typeof attempt.lastError === 'string' ? `: ${attempt.lastError}` : ''
    lines.push(`- ${view.name} | native ${String(attempt.phase)}${error}`)
  }
  if (lines.length === 0) {
    return 'No OAuth authorization is stored. Start one with action "authenticate" on a Streamable HTTP server.'
  }
  return lines.join('\n')
}

/**
 * Dispatch one tool call.
 * @param {import('@deepseek-ai/cordis').Context} ctx - host plugin context.
 * @param {object} args - validated tool arguments.
 * @param {{ signal?: AbortSignal }} exec - execution context.
 * @returns {Promise<string>} result text.
 */
async function run(ctx, args, exec, oauth) {
  switch (args.action) {
    case 'list': return listServers(ctx, oauth)
    case 'add': return addServer(ctx, args)
    case 'update': return updateServer(ctx, args)
    case 'remove': return removeServer(ctx, args, oauth)
    case 'enable': return setEnabled(ctx, args, true)
    case 'disable': return setEnabled(ctx, args, false)
    case 'test': return testServer(ctx, args, exec)
    case 'restart': return restartServer(ctx, args)
    case 'authenticate': return authenticateServer(ctx, oauth, args)
    case 'auth_status': return authStatus(ctx, oauth)
    default: throw new Error(`Unknown action "${String(args.action)}".`)
  }
}

/**
 * The `mcp_connections` tool definition.
 * @param {import('@deepseek-ai/cordis').Context} ctx - host plugin context.
 * @returns {object} registry-ready tool definition.
 */
function definition(ctx, oauth) {
  const pair = {
    type: 'array',
    items: {
      type: 'object',
      properties: { name: { type: 'string' }, value: { type: 'string' } },
      required: ['name', 'value'],
      additionalProperties: false,
    },
  }
  return {
    name: 'mcp_connections',
    description: 'Manage the MCP servers of this DSH profile: list configured servers with status and tool counts, add, update, enable, disable or remove a server, test a connection, restart a live one, or start and inspect OAuth authorization for a Streamable HTTP server. On DSH 0.3.0+ an entry may also carry the native `oauth` configuration and the `toolLoading` mode (`eager` or `on-demand`); an entry with `oauth` is authorized by the shipped manager.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'add', 'update', 'remove', 'enable', 'disable', 'test', 'restart', 'authenticate', 'auth_status'],
          description: 'Operation to perform.',
        },
        name: {
          type: 'string',
          description: 'Server name: 1-32 letters, digits, underscores or hyphens. Required for every action except list.',
        },
        transport: {
          type: 'string',
          enum: ['stdio', 'streamable-http'],
          description: 'Connection transport. Defaults to the existing transport, or stdio when adding.',
        },
        command: { type: 'string', description: 'stdio: executable to start.' },
        args: { type: 'array', items: { type: 'string' }, description: 'stdio: arguments passed without shell interpolation.' },
        env: { ...pair, description: 'stdio: extra child environment variables.' },
        cwd: { type: 'string', description: 'stdio: working directory for the child process.' },
        url: { type: 'string', description: 'streamable-http: MCP endpoint URL.' },
        headers: { ...pair, description: 'streamable-http: extra request headers.' },
        enabled: { type: 'boolean', description: 'Durable intent: false keeps the entry without connecting it.' },
        startupTimeoutMs: { type: 'number', description: 'Per-attempt startup budget in milliseconds.' },
        toolLoading: {
          type: 'string',
          enum: ['eager', 'on-demand'],
          description: 'Whether the server\'s tools are listed to every agent (eager, the default) or stay hidden until an agent loads them (on-demand, DSH 0.3.0+).',
        },
        oauth: {
          type: 'object',
          description: 'Native MCP OAuth for a Streamable HTTP server (DSH 0.3.0+): the shipped manager owns discovery, registration, the browser callback, refresh and sign-out. Do not also set an Authorization header.',
          properties: {
            credentialKey: { type: 'string', description: 'Stable credential record address under the `mcp-client/` scope, unique per server.' },
            clientId: { type: 'string', description: 'Pre-registered OAuth client; omit to use dynamic client registration.' },
            scope: { type: 'string', description: 'Requested scope; omit to use the server challenge.' },
            requestTimeoutMs: { type: 'number', description: 'Deadline for each authorization-server request.' },
            authorizationTimeoutMs: { type: 'number', description: 'Deadline through the browser callback and token exchange.' },
          },
          required: ['credentialKey'],
          additionalProperties: false,
        },
      },
      required: ['action'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'string' },
      render(_args, value) {
        return [{ type: 'text', text: String(value) }]
      },
    },
    async execute(args, exec) {
      return run(ctx, args, exec, oauth)
    },
  }
}

/**
 * Bridge the shipped manager's own authorization flow (DSH 0.3.0+) to the
 * Settings page. `startAuthorization`, `cancelAuthorization` and `signOut` are
 * Host-only by design — the manager's README states a browser never names a
 * server to authorize — so the page reaches them through this plugin's
 * authenticated route instead of the Remote.
 * @param ctx - host plugin context.
 * @returns the bridge; `available()` reports false on a manager that predates it.
 */
function nativeOAuthBridge(ctx) {
  const managerOf = () => {
    const manager = ctx.get('mcpManager')
    return manager !== undefined && typeof manager.startAuthorization === 'function' ? manager : undefined
  }
  const requireManager = () => {
    const manager = managerOf()
    if (manager === undefined) {
      throw new Error('当前 DSH 版本不提供原生 MCP OAuth；请使用本插件自带的 OAuth 登录。')
    }
    return manager
  }
  return {
    available: () => managerOf() !== undefined,
    start: (name) => requireManager().startAuthorization(name),
    cancel: (name, id) => requireManager().cancelAuthorization(name, id),
    signOut: (name) => requireManager().signOut(name),
  }
}

/**
 * Register the management tool for the lifetime of this plugin.
 * @param {import('@deepseek-ai/cordis').Context} ctx - host plugin context.
 */
export function apply(ctx) {
  const oauth = createOAuthManager(ctx)
  const native = nativeOAuthBridge(ctx)
  ctx.effect(() => ctx.tools.register(definition(ctx, oauth)), 'mcp-connections: mcp_connections tool')
  ctx.effect(() => {
    void oauth.restore()
    return () => { oauth.dispose() }
  }, 'mcp-connections: oauth lifetime')
  ctx.inject(['webServer'], (webCtx) => {
    webCtx.effect(() => webCtx.webServer.register({
      kind: 'prefix',
      path: '/mcp-connections/api',
      handler: (request, response) => oauth.handleApi(request, response, native),
    }), 'mcp-connections: oauth api')
  })
}
