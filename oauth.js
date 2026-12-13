/**
 * OAuth 2.1 support for MCP servers (MCP authorization spec: RFC 9728
 * protected-resource metadata, RFC 8414 server metadata, RFC 7591 dynamic
 * client registration, RFC 7636 PKCE, RFC 8707 resource indicators).
 *
 * The shipped MCP manager has no OAuth flow, so this module obtains a bearer
 * token itself, stores the grant in the credentials service, and writes the
 * server's `Authorization` header as a `${credential:REF}` template. The
 * manager resolves that reference when it connects and rebuilds the instance
 * whenever the token changes, which is also how refresh reaches a live
 * connection.
 */

import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'

/** Credential-record prefix; records live under `<scope>/<id>`. */
const RECORD_PREFIX = 'mcp-connections/oauth-'
/** Credential-reference prefix used by the server's Authorization template. */
const REF_PREFIX = 'MCP_OAUTH_'
const CALLBACK_PATH = '/callback'
const CLIENT_NAME = 'DeepSeek Harness MCP connections'
const FLOW_TIMEOUT_MS = 10 * 60 * 1000
const REQUEST_TIMEOUT_MS = 20_000
const PROBE_TIMEOUT_MS = 8_000
const REFRESH_LEEWAY_MS = 60_000
const MAX_BODY_BYTES = 64 * 1024

/** One OAuth failure with a stable code and optional HTTP status. */
export class OAuthError extends Error {
  /**
   * @param {string} code - stable failure code.
   * @param {string} message - human-readable message.
   * @param {number} [status] - HTTP status when the failure came from a response.
   */
  constructor(code, message, status) {
    super(message)
    this.name = 'OAuthError'
    this.code = code
    this.status = status
  }
}

/**
 * Credential reference the manager resolves for one server's Authorization
 * header. The name is hashed so `a-b` and `a_b` cannot collide.
 * @param {string} name - MCP server name.
 * @returns {string} credential reference.
 */
export function oauthRefFor(name) {
  const sanitized = name.toUpperCase().replace(/[^A-Z0-9]/g, '_')
  const hash = createHash('sha1').update(name).digest('hex').slice(0, 4).toUpperCase()
  return `${REF_PREFIX}${sanitized}_${hash}`
}

/** @param {string} name - MCP server name. */
function recordKeyFor(name) {
  return `${RECORD_PREFIX}${name}`
}

/**
 * @param {unknown} error - caught value.
 * @returns {string} message text.
 */
function messageOf(error) {
  return error !== null && typeof error === 'object' && typeof error.message === 'string'
    ? error.message
    : String(error)
}

/**
 * @param {string} text - a WWW-Authenticate header value.
 * @param {string} key - parameter name.
 * @returns {string | undefined} parameter value.
 */
function authenticateParam(text, key) {
  if (typeof text !== 'string') return undefined
  for (const part of text.split(',')) {
    const eq = part.indexOf('=')
    if (eq === -1) continue
    const name = part.slice(0, eq).trim().replace(/^[A-Za-z][A-Za-z0-9_-]*\s+/, '')
    let value = part.slice(eq + 1).trim()
    if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1).replace(/\\"/g, '"')
    if (name.toLowerCase() === key.toLowerCase()) return value
  }
  return undefined
}

/**
 * fetch with a hard deadline.
 * @param {string} url - request URL.
 * @param {RequestInit} init - fetch options.
 * @param {number} [timeoutMs] - deadline.
 * @returns {Promise<Response>} response.
 */
async function fetchWithTimeout(url, init, timeoutMs = REQUEST_TIMEOUT_MS) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new OAuthError('timeout', `请求超时：${url}`)), timeoutMs)
  try {
    return await fetch(url, { ...init, signal: controller.signal })
  } finally {
    clearTimeout(timer)
  }
}

/**
 * GET one JSON document.
 * @param {string} url - request URL.
 * @param {number} [timeoutMs] - deadline.
 * @returns {Promise<Record<string, unknown>>} parsed body.
 */
async function fetchJson(url, timeoutMs = REQUEST_TIMEOUT_MS) {
  const response = await fetchWithTimeout(url, { method: 'GET', headers: { accept: 'application/json' } }, timeoutMs)
  const text = await response.text()
  if (!response.ok) {
    throw new OAuthError(`http_${String(response.status)}`, `${url} 返回 HTTP ${String(response.status)}${text === '' ? '' : `：${text.slice(0, 200)}`}`, response.status)
  }
  try {
    return JSON.parse(text)
  } catch {
    throw new OAuthError('invalid_json', `${url} 未返回 JSON`)
  }
}

/**
 * POST a JSON body and parse a JSON response.
 * @param {string} url - request URL.
 * @param {unknown} body - JSON value.
 * @returns {Promise<Record<string, unknown>>} parsed body.
 */
async function postJson(url, body) {
  const response = await fetchWithTimeout(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body),
  })
  const text = await response.text()
  let parsed
  try {
    parsed = text === '' ? {} : JSON.parse(text)
  } catch {
    parsed = undefined
  }
  if (!response.ok) {
    const detail = parsed !== null && typeof parsed === 'object'
      ? String(parsed.error_description ?? parsed.message ?? parsed.error ?? '')
      : text.slice(0, 200)
    throw new OAuthError(`http_${String(response.status)}`, `${url} 返回 HTTP ${String(response.status)}${detail === '' ? '' : `：${detail}`}`, response.status)
  }
  if (parsed === undefined) throw new OAuthError('invalid_json', `${url} 未返回 JSON`)
  return parsed
}

/**
 * POST an application/x-www-form-urlencoded body.
 * @param {string} url - request URL.
 * @param {Record<string, string>} params - form fields.
 * @param {Record<string, string>} [headers] - extra headers.
 * @returns {Promise<Record<string, unknown>>} parsed body.
 */
async function postForm(url, params, headers = {}) {
  const response = await fetchWithTimeout(url, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json', ...headers },
    body: new URLSearchParams(params).toString(),
  })
  const text = await response.text()
  let parsed
  try {
    parsed = text === '' ? {} : JSON.parse(text)
  } catch {
    parsed = undefined
  }
  if (!response.ok) {
    const detail = parsed !== null && typeof parsed === 'object'
      ? String(parsed.error_description ?? parsed.error ?? '')
      : text.slice(0, 200)
    throw new OAuthError(`http_${String(response.status)}`, `${url} 返回 HTTP ${String(response.status)}${detail === '' ? '' : `：${detail}`}`, response.status)
  }
  if (parsed === undefined) throw new OAuthError('invalid_json', `${url} 未返回 JSON`)
  return parsed
}

/**
 * Build the protected-resource metadata candidates for one MCP endpoint.
 * @param {string} serverUrl - MCP endpoint.
 * @returns {string[]} URL candidates, most specific first.
 */
function resourceMetadataUrls(serverUrl) {
  const url = new URL(serverUrl)
  const path = url.pathname === '/' ? '' : url.pathname.replace(/\/+$/, '')
  return [
    ...(path === '' ? [] : [`${url.origin}/.well-known/oauth-protected-resource${path}`]),
    `${url.origin}/.well-known/oauth-protected-resource`,
  ]
}

/**
 * Ask the MCP endpoint for its WWW-Authenticate challenge.
 * @param {string} serverUrl - MCP endpoint.
 * @returns {Promise<string | undefined>} the resource_metadata URL.
 */
async function challengeMetadataUrl(serverUrl) {
  try {
    const response = await fetchWithTimeout(serverUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'dsh-mcp-connections', version: '1.0.0' },
        },
      }),
    }, PROBE_TIMEOUT_MS)
    return authenticateParam(response.headers.get('www-authenticate') ?? '', 'resource_metadata')
  } catch {
    return undefined
  }
}

/**
 * Discover protected-resource metadata, falling back to the MCP origin as the
 * authorization server when the deployment publishes no metadata document.
 * @param {string} serverUrl - MCP endpoint.
 * @returns {Promise<{ resource: string, authorizationServers: string[], scopes: string[] }>} metadata.
 */
async function discoverProtectedResource(serverUrl) {
  const candidates = [await challengeMetadataUrl(serverUrl), ...resourceMetadataUrls(serverUrl)].filter(Boolean)
  let last
  for (const url of candidates) {
    try {
      const body = await fetchJson(url)
      const servers = Array.isArray(body.authorization_servers) ? body.authorization_servers.filter((item) => typeof item === 'string') : []
      if (servers.length === 0) throw new OAuthError('invalid_metadata', `${url} 未声明 authorization_servers`)
      return {
        resource: typeof body.resource === 'string' && body.resource !== '' ? body.resource : serverUrl,
        authorizationServers: servers,
        scopes: Array.isArray(body.scopes_supported) ? body.scopes_supported.filter((item) => typeof item === 'string') : [],
      }
    } catch (error) {
      last = error
      if (error instanceof OAuthError && (error.status === 404 || error.status === 405)) continue
      if (error instanceof OAuthError && error.code === 'invalid_metadata') continue
    }
  }
  // No metadata document: many self-hosted servers run the authorization
  // server on the same origin and publish only RFC 8414 metadata.
  return { resource: serverUrl, authorizationServers: [new URL(serverUrl).origin], scopes: [] }
}

/**
 * Build RFC 8414 / OIDC metadata candidates for one issuer.
 * @param {string} issuer - authorization server issuer.
 * @returns {string[]} candidate URLs.
 */
function serverMetadataUrls(issuer) {
  const url = new URL(issuer)
  if (url.search !== '' || url.hash !== '' || url.username !== '' || url.password !== '') {
    throw new OAuthError('invalid_metadata', 'OAuth issuer 不能包含查询参数、片段或凭据')
  }
  const path = url.pathname.replace(/\/+$/, '')
  const urls = [
    ...(path === '' ? [] : [`${url.origin}/.well-known/oauth-authorization-server${path}`]),
    `${url.origin}/.well-known/oauth-authorization-server`,
    ...(path === '' ? [] : [`${url.origin}${path}/.well-known/oauth-authorization-server`]),
    ...(path === '' ? [] : [`${url.origin}/.well-known/openid-configuration${path}`]),
    `${url.origin}${path}/.well-known/openid-configuration`,
    `${url.origin}/.well-known/openid-configuration`,
  ]
  return [...new Set(urls)]
}

/**
 * Discover authorization-server metadata.
 * @param {string} issuer - issuer from the protected-resource metadata.
 * @returns {Promise<Record<string, unknown>>} metadata document.
 */
async function discoverServerMetadata(issuer) {
  const normalizedIssuer = issuer.replace(/\/+$/, '')
  const documents = []
  let last
  for (const url of serverMetadataUrls(issuer)) {
    try {
      const body = await fetchJson(url)
      if (typeof body.issuer === 'string' && body.issuer.replace(/\/+$/, '') !== normalizedIssuer) {
        throw new OAuthError('invalid_metadata', `授权服务器元数据的 issuer 与请求不一致：${String(body.issuer)}`)
      }
      documents.push(body)
      // RFC 8414 metadata is preferred; OIDC metadata fills only missing
      // endpoint fields when it published more than the OAuth document.
      if (typeof body.registration_endpoint === 'string' && typeof body.authorization_endpoint === 'string' && typeof body.token_endpoint === 'string') break
    } catch (error) {
      last = error
      if (error instanceof OAuthError && (error.status === 404 || error.status === 405)) continue
      if (error instanceof OAuthError && error.code === 'invalid_metadata') continue
      throw error
    }
  }
  const body = documents.reduce((merged, document) => ({ ...document, ...merged }), {})
  if (documents.length === 0) {
    throw last instanceof Error ? last : new OAuthError('invalid_metadata', '无法发现授权服务器元数据')
  }
  for (const field of ['authorization_endpoint', 'token_endpoint']) {
    if (typeof body[field] !== 'string' || body[field] === '') {
      throw new OAuthError('invalid_metadata', `授权服务器元数据缺少 ${field}`)
    }
  }
  if (typeof body.registration_endpoint !== 'string' || body.registration_endpoint === '') {
    throw new OAuthError('registration_unsupported', '该授权服务器不支持动态客户端注册（DCR），无法自动完成 OAuth')
  }
  return body
}

/**
 * Register a public client through RFC 7591 dynamic client registration.
 * @param {string} registrationEndpoint - DCR endpoint.
 * @param {string} redirectUri - loopback redirect URI.
 * @param {string} scope - requested scope, possibly empty.
 * @returns {Promise<{ clientId: string, clientSecret?: string, tokenEndpointAuthMethod: string }>} registration.
 */
async function registerClient(registrationEndpoint, redirectUri, scope) {
  const body = await postJson(registrationEndpoint, {
    client_name: CLIENT_NAME,
    redirect_uris: [redirectUri],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
    ...(scope === '' ? {} : { scope }),
  })
  if (typeof body.client_id !== 'string' || body.client_id === '') {
    throw new OAuthError('invalid_client_metadata', '动态客户端注册未返回 client_id')
  }
  const method = typeof body.token_endpoint_auth_method === 'string' ? body.token_endpoint_auth_method : 'none'
  if (!['none', 'client_secret_post', 'client_secret_basic'].includes(method)) {
    throw new OAuthError('invalid_client_metadata', `不支持的 token_endpoint_auth_method：${method}`)
  }
  const clientSecret = typeof body.client_secret === 'string' && body.client_secret !== '' ? body.client_secret : undefined
  if (method !== 'none' && clientSecret === undefined) {
    throw new OAuthError('invalid_client_metadata', `${method} 客户端缺少 client_secret`)
  }
  return { clientId: body.client_id, ...(clientSecret === undefined ? {} : { clientSecret }), tokenEndpointAuthMethod: method }
}

/**
 * @param {string} tokenEndpointAuthMethod - client authentication method.
 * @param {string} clientId - client id.
 * @param {string | undefined} clientSecret - client secret.
 * @returns {{ params: Record<string, string>, headers: Record<string, string> }} request additions.
 */
function clientAuthentication(tokenEndpointAuthMethod, clientId, clientSecret) {
  if (tokenEndpointAuthMethod === 'none') return { params: { client_id: clientId }, headers: {} }
  if (clientSecret === undefined) throw new OAuthError('invalid_client', `${tokenEndpointAuthMethod} 客户端缺少 client_secret`)
  if (tokenEndpointAuthMethod === 'client_secret_post') {
    return { params: { client_id: clientId, client_secret: clientSecret }, headers: {} }
  }
  if (tokenEndpointAuthMethod === 'client_secret_basic') {
    const encoded = Buffer.from(`${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecret)}`).toString('base64')
    return { params: {}, headers: { authorization: `Basic ${encoded}` } }
  }
  throw new OAuthError('invalid_client', `不支持的 token_endpoint_auth_method：${tokenEndpointAuthMethod}`)
}

/**
 * Parse one token response.
 * @param {Record<string, unknown>} body - token endpoint body.
 * @param {string} fallbackScope - scope requested by the flow.
 * @returns {{ accessToken: string, tokenType: string, expiresIn?: number, refreshToken?: string, scope?: string }} tokens.
 */
function parseTokenResponse(body, fallbackScope) {
  if (typeof body.access_token !== 'string' || body.access_token === '') {
    throw new OAuthError('invalid_token_response', 'token 响应缺少 access_token')
  }
  const expiresIn = Number(body.expires_in)
  return {
    accessToken: body.access_token,
    tokenType: typeof body.token_type === 'string' ? body.token_type : 'Bearer',
    ...(Number.isFinite(expiresIn) && expiresIn > 0 ? { expiresIn } : {}),
    ...(typeof body.refresh_token === 'string' && body.refresh_token !== '' ? { refreshToken: body.refresh_token } : {}),
    ...(typeof body.scope === 'string' && body.scope !== '' ? { scope: body.scope } : fallbackScope === '' ? {} : { scope: fallbackScope }),
  }
}

/**
 * Exchange one authorization code.
 * @param {object} flow - running flow.
 * @param {string} code - authorization code.
 * @returns {Promise<object>} parsed tokens.
 */
async function exchangeCode(flow, code) {
  const auth = clientAuthentication(flow.client.tokenEndpointAuthMethod, flow.client.clientId, flow.client.clientSecret)
  const params = {
    grant_type: 'authorization_code',
    code,
    redirect_uri: flow.redirectUri,
    code_verifier: flow.verifier,
    ...auth.params,
  }
  if (flow.resource !== '') params.resource = flow.resource
  if (flow.scope !== '') params.scope = flow.scope
  const body = await postForm(flow.metadata.token_endpoint, params, auth.headers)
  return parseTokenResponse(body, flow.scope)
}

/**
 * Refresh one access token.
 * @param {object} payload - stored grant payload.
 * @returns {Promise<object>} parsed tokens.
 */
async function refreshTokens(payload) {
  const auth = clientAuthentication(payload.tokenEndpointAuthMethod ?? 'none', payload.clientId, payload.clientSecret)
  const params = { grant_type: 'refresh_token', refresh_token: payload.refreshToken, ...auth.params }
  if (typeof payload.resource === 'string' && payload.resource !== '') params.resource = payload.resource
  if (typeof payload.scope === 'string' && payload.scope !== '') params.scope = payload.scope
  const body = await postForm(payload.tokenEndpoint, params, auth.headers)
  return parseTokenResponse(body, payload.scope ?? '')
}

/**
 * Render the page the browser lands on after the authorization redirect.
 * @param {string} title - heading.
 * @param {string} detail - body text.
 * @returns {string} complete HTML document.
 */
function callbackHtml(title, detail) {
  const escape = (text) => text.replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character])
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)}</title><style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f5f6f7;color:#0f1115;font:14px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif}.card{max-width:420px;padding:28px 32px;border-radius:14px;background:#fff;box-shadow:0 12px 40px rgba(15,17,21,.12)}h1{margin:0 0 8px;font-size:18px;font-weight:600}p{margin:0;color:#61666b}</style></head><body><main class="card"><h1>${escape(title)}</h1><p>${escape(detail)}</p></main></body></html>`
}

/**
 * Create the OAuth manager for one Host plugin instance.
 * @param {import('@deepseek-ai/cordis').Context} ctx - host plugin context.
 * @returns {object} manager with start/logout/snapshot/handleApi/restore/dispose.
 */
export function createOAuthManager(ctx) {
  /** Running authorization flows by OAuth state. */
  const flows = new Map()
  /** Running flow per server name. */
  const flowByName = new Map()
  /** Last non-persistent observation per server (pending/error). */
  const notes = new Map()
  /** Refresh timers per server. */
  const timers = new Map()
  /** Refresh retry counters. */
  const attempts = new Map()
  let disposed = false

  /**
   * @returns {{ settings: object, credentials: object }} services.
   */
  function services() {
    const settings = ctx.get('settings')
    const credentials = ctx.get('credentials')
    if (settings === undefined) throw new Error('OAuth 不可用：当前 profile 未启用 settings 服务')
    if (credentials === undefined) throw new Error('OAuth 不可用：当前 profile 未启用 credentials 服务')
    return { settings, credentials }
  }

  /**
   * The manager row exposes a `servers` map of transport-bearing entries.
   * @param {object} settings - settings service.
   * @returns {{ ns: string, revision: number, servers: Record<string, object> }} owning form.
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
    if (form === undefined) throw new Error('OAuth 不可用：找不到 MCP 管理器配置')
    return { ns: String(form.ns), revision: form.revision, servers: form.value.servers }
  }

  /**
   * Read one configured server entry.
   * @param {string} name - server name.
   * @returns {{ entry: object, form: object }} the entry and its form.
   */
  function serverEntry(name) {
    const { settings } = services()
    const form = managerForm(settings)
    const entry = form.servers[name]
    if (entry === undefined) throw new Error(`未找到 MCP 服务器「${name}」`)
    return { entry, form }
  }

  /**
   * Write the Authorization header for one server.
   * @param {string} name - server name.
   * @param {string} ref - credential reference.
   */
  async function applyAuthHeader(name, ref) {
    const { settings } = services()
    const write = async () => {
      const form = managerForm(settings)
      const entry = form.servers[name]
      if (entry === undefined) throw new Error(`MCP 服务器「${name}」已被删除`)
      if (entry.transport !== 'streamable-http') throw new Error(`「${name}」不是 Streamable HTTP 服务器`)
      if (entry.oauth !== undefined) {
        throw new Error(`「${name}」已配置原生 OAuth，不能同时写入 Authorization 头`)
      }
      const headers = {}
      for (const [key, value] of Object.entries(entry.headers ?? {})) {
        if (key.toLowerCase() !== 'authorization') headers[key] = value
      }
      headers.Authorization = `Bearer \${credential:${ref}}`
      await settings.mutate(form.ns, [{ op: 'set', path: ['servers', name], value: { ...entry, headers } }], form.revision)
    }
    try {
      await write()
    } catch (error) {
      if (error !== null && typeof error === 'object' && error.code === 'SETTINGS_CONFLICT') await write()
      else throw error
    }
  }

  /**
   * Remove our Authorization header when it still points at `ref`.
   * @param {string} name - server name.
   * @param {string} ref - credential reference.
   */
  async function clearAuthHeader(name, ref) {
    const { settings } = services()
    const form = managerForm(settings)
    const entry = form.servers[name]
    if (entry === undefined) return
    const headers = {}
    let changed = false
    for (const [key, value] of Object.entries(entry.headers ?? {})) {
      if (key.toLowerCase() === 'authorization' && String(value).includes(ref)) changed = true
      else headers[key] = value
    }
    if (!changed) return
    await settings.mutate(form.ns, [{ op: 'set', path: ['servers', name], value: { ...entry, headers } }], form.revision)
  }

  /**
   * Store one completed grant and point the server at it.
   * @param {object} flow - completed flow.
   * @param {object} tokens - token response.
   * @param {object} [previous] - previous grant payload, for refresh-token retention.
   */
  async function storeSession(flow, tokens) {
    const { credentials } = services()
    const previousRecord = await credentials.readRecord(recordKeyFor(flow.name))
    const previous = previousRecord?.payload
    const ref = oauthRefFor(flow.name)
    const now = Date.now()
    const refreshToken = tokens.refreshToken ?? previous?.refreshToken
    const payload = {
      version: 1,
      server: flow.name,
      ref,
      issuer: String(flow.metadata.issuer ?? flow.issuer),
      resource: flow.resource,
      authorizationEndpoint: flow.metadata.authorization_endpoint,
      tokenEndpoint: flow.metadata.token_endpoint,
      registrationEndpoint: flow.metadata.registration_endpoint,
      clientId: flow.client.clientId,
      ...(flow.client.clientSecret === undefined ? {} : { clientSecret: flow.client.clientSecret }),
      tokenEndpointAuthMethod: flow.client.tokenEndpointAuthMethod,
      scope: tokens.scope ?? flow.scope,
      tokenType: tokens.tokenType,
      accessToken: tokens.accessToken,
      ...(typeof refreshToken === 'string' && refreshToken !== '' ? { refreshToken } : {}),
      ...(tokens.expiresIn === undefined ? {} : { expiresAt: now + tokens.expiresIn * 1000 }),
      updatedAt: now,
    }
    await credentials.modifyRecord(recordKeyFor(flow.name), async () => ({ kind: 'grant', payload }))
    await credentials.set(ref, tokens.accessToken)
    await applyAuthHeader(flow.name, ref)
    notes.delete(flow.name)
    attempts.delete(flow.name)
    scheduleRefresh(flow.name, payload)
  }

  /**
   * Close one running flow and release its callback listener.
   * @param {object} flow - running flow.
   */
  function closeFlow(flow) {
    if (flow.timer !== undefined) clearTimeout(flow.timer)
    try {
      flow.server.close()
    } catch {
      // The listener may already be closed after a callback.
    }
    flows.delete(flow.state)
    if (flowByName.get(flow.name) === flow.state) flowByName.delete(flow.name)
  }

  /**
   * Fail one running flow.
   * @param {object} flow - running flow.
   * @param {string} message - failure text.
   */
  function failFlow(flow, message) {
    notes.set(flow.name, { state: 'error', error: message })
    closeFlow(flow)
  }

  /**
   * Schedule a token refresh before expiry.
   * @param {string} name - server name.
   * @param {object} payload - stored grant.
   */
  function scheduleRefresh(name, payload) {
    const existing = timers.get(name)
    if (existing !== undefined) clearTimeout(existing)
    timers.delete(name)
    if (typeof payload.refreshToken !== 'string' || payload.refreshToken === '') return
    if (typeof payload.expiresAt !== 'number') return
    const delay = Math.max(5_000, payload.expiresAt - Date.now() - REFRESH_LEEWAY_MS)
    timers.set(name, setTimeout(() => { void refresh(name) }, delay))
  }

  /**
   * Refresh one grant in place.
   * @param {string} name - server name.
   */
  async function refresh(name) {
    if (disposed) return
    timers.delete(name)
    let payload
    try {
      const { credentials } = services()
      const record = await credentials.readRecord(recordKeyFor(name))
      payload = record?.payload
      if (payload === null || typeof payload !== 'object' || typeof payload.refreshToken !== 'string') return
      const tokens = await refreshTokens(payload)
      // Logout may have deleted the grant while the refresh was in flight.
      const latest = await credentials.readRecord(recordKeyFor(name))
      if (latest === undefined) return
      const next = {
        ...payload,
        accessToken: tokens.accessToken,
        tokenType: tokens.tokenType,
        refreshToken: tokens.refreshToken ?? payload.refreshToken,
        ...(tokens.expiresIn === undefined ? {} : { expiresAt: Date.now() + tokens.expiresIn * 1000 }),
        updatedAt: Date.now(),
      }
      await credentials.modifyRecord(recordKeyFor(name), async () => ({ kind: 'grant', payload: next }))
      await credentials.set(next.ref ?? oauthRefFor(name), next.accessToken)
      notes.delete(name)
      attempts.delete(name)
      scheduleRefresh(name, next)
    } catch (error) {
      const message = messageOf(error)
      notes.set(name, { state: 'error', error: message })
      const transient = !(error instanceof OAuthError) || error.status === undefined || error.status >= 500
      const count = (attempts.get(name) ?? 0) + 1
      attempts.set(name, count)
      if (transient && count <= 3 && !disposed) {
        timers.set(name, setTimeout(() => { void refresh(name) }, 60_000 * count))
      }
    }
  }

  /**
   * Start an authorization flow for one server.
   * @param {string} name - server name.
   * @returns {Promise<{ url: string }>} authorization URL to open.
   */
  async function start(name) {
    if (disposed) throw new Error('OAuth 管理器已卸载')
    const running = flowByName.get(name)
    if (running !== undefined) {
      const flow = flows.get(running)
      if (flow !== undefined) return { url: flow.url }
    }
    const { entry } = serverEntry(name)
    if (entry.transport !== 'streamable-http') throw new Error('OAuth 仅适用于 Streamable HTTP 服务器')
    if (entry.oauth !== undefined) {
      throw new Error('该服务器已配置原生 OAuth，请使用原生的授权入口，或先移除 oauth 配置')
    }
    const serverUrl = String(entry.url ?? '')
    if (!/^https?:\/\//i.test(serverUrl)) throw new Error('服务器地址必须是 http(s) URL')

    const resource = await discoverProtectedResource(serverUrl)
    const metadata = await discoverServerMetadata(resource.authorizationServers[0])
    const metadataScopes = Array.isArray(metadata.scopes_supported)
      ? metadata.scopes_supported.filter((item) => typeof item === 'string')
      : []
    const scopes = resource.scopes.length > 0
      ? [...resource.scopes]
      : metadataScopes.filter((item) => /mcp/i.test(item))
    if (metadataScopes.includes('offline_access') && !scopes.includes('offline_access')) {
      scopes.push('offline_access')
    }
    const scope = [...new Set(scopes)].join(' ')

    const state = randomBytes(16).toString('base64url')
    const verifier = randomBytes(48).toString('base64url')
    const challenge = createHash('sha256').update(verifier).digest('base64url')

    let flow
    const server = createServer((request, response) => { void handleCallback(request, response) })
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => { resolve() })
    })
    const address = server.address()
    if (address === null || typeof address === 'string') {
      server.close()
      throw new Error('无法启动 OAuth 回调服务')
    }
    const redirectUri = `http://127.0.0.1:${String(address.port)}${CALLBACK_PATH}`

    try {
      const client = await registerClient(metadata.registration_endpoint, redirectUri, scope)
      const authorizeUrl = new URL(metadata.authorization_endpoint)
      authorizeUrl.searchParams.set('response_type', 'code')
      authorizeUrl.searchParams.set('client_id', client.clientId)
      authorizeUrl.searchParams.set('redirect_uri', redirectUri)
      authorizeUrl.searchParams.set('state', state)
      authorizeUrl.searchParams.set('code_challenge', challenge)
      authorizeUrl.searchParams.set('code_challenge_method', 'S256')
      if (scope !== '') authorizeUrl.searchParams.set('scope', scope)
      if (resource.resource !== '') authorizeUrl.searchParams.set('resource', resource.resource)
      flow = {
        state,
        name,
        verifier,
        redirectUri,
        resource: resource.resource,
        scope,
        issuer: resource.authorizationServers[0],
        metadata,
        client,
        server,
        url: authorizeUrl.toString(),
        timer: setTimeout(() => { failFlow(flow, 'OAuth 授权超时，请重试') }, FLOW_TIMEOUT_MS),
      }
      flows.set(state, flow)
      flowByName.set(name, state)
      notes.set(name, { state: 'pending' })
      return { url: flow.url }
    } catch (error) {
      server.close()
      throw error
    }
  }

  /**
   * Handle the loopback redirect from the authorization server.
   * @param {import('node:http').IncomingMessage} request - callback request.
   * @param {import('node:http').ServerResponse} response - callback response.
   */
  async function handleCallback(request, response) {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    if (url.pathname !== CALLBACK_PATH) {
      response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      response.end('not found')
      return
    }
    const state = url.searchParams.get('state') ?? ''
    const flow = flows.get(state)
    if (flow === undefined) {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
      response.end(callbackHtml('授权请求已失效', '请回到 DeepSeek Harness 重新发起授权。'))
      return
    }
    const error = url.searchParams.get('error')
    if (error !== null) {
      const message = url.searchParams.get('error_description') ?? error
      failFlow(flow, message)
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
      response.end(callbackHtml('授权未完成', message))
      return
    }
    const code = url.searchParams.get('code')
    if (code === null || code === '') {
      failFlow(flow, '授权回调缺少 code')
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
      response.end(callbackHtml('授权失败', '授权回调缺少 code。'))
      return
    }
    try {
      const tokens = await exchangeCode(flow, code)
      await storeSession(flow, tokens)
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
      response.end(callbackHtml('授权完成', '可以关闭此窗口，返回 DeepSeek Harness。'))
    } catch (failure) {
      const message = messageOf(failure)
      notes.set(flow.name, { state: 'error', error: message })
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
      response.end(callbackHtml('授权失败', message))
    } finally {
      closeFlow(flow)
    }
  }

  /**
   * Remove one server's grant and Authorization header.
   * @param {string} name - server name.
   */
  async function logout(name) {
    const { credentials } = services()
    const timer = timers.get(name)
    if (timer !== undefined) clearTimeout(timer)
    timers.delete(name)
    attempts.delete(name)
    const record = await credentials.readRecord(recordKeyFor(name))
    const ref = record?.payload?.ref ?? oauthRefFor(name)
    await clearAuthHeader(name, ref)
    await credentials.unset(ref)
    await credentials.deleteRecord(recordKeyFor(name))
    notes.delete(name)
    const running = flowByName.get(name)
    if (running !== undefined) {
      const flow = flows.get(running)
      if (flow !== undefined) closeFlow(flow)
    }
  }

  /**
   * Describe every stored grant plus running flows.
   * @returns {Promise<{ sessions: Record<string, object> }>} session states.
   */
  async function snapshot() {
    const sessions = {}
    try {
      const { credentials } = services()
      const entries = await credentials.listRecords()
      for (const item of entries) {
        const key = String(item.key)
        if (!key.startsWith(RECORD_PREFIX)) continue
        const record = await credentials.readRecord(item.key)
        const payload = record?.payload
        if (payload === null || typeof payload !== 'object') continue
        const name = typeof payload.server === 'string' ? payload.server : key.slice(RECORD_PREFIX.length)
        const note = notes.get(name)
        const expired = typeof payload.expiresAt === 'number' && payload.expiresAt <= Date.now()
          && typeof payload.refreshToken !== 'string'
        sessions[name] = {
          state: note?.state === 'error' ? 'error' : expired ? 'expired' : 'authorized',
          ...(typeof payload.expiresAt === 'number' ? { expiresAt: payload.expiresAt } : {}),
          ...(note?.error === undefined ? {} : { error: note.error }),
        }
      }
    } catch {
      // Credentials unavailable: report running flows only.
    }
    for (const flow of flows.values()) {
      sessions[flow.name] = { state: 'pending' }
    }
    return { sessions }
  }

  /**
   * Restore refresh timers for grants stored before this Host start.
   */
  async function restore() {
    try {
      const { credentials } = services()
      const entries = await credentials.listRecords()
      for (const item of entries) {
        const key = String(item.key)
        if (!key.startsWith(RECORD_PREFIX)) continue
        const record = await credentials.readRecord(item.key)
        const payload = record?.payload
        if (payload === null || typeof payload !== 'object') continue
        const name = typeof payload.server === 'string' ? payload.server : key.slice(RECORD_PREFIX.length)
        if (typeof payload.expiresAt === 'number' && payload.expiresAt <= Date.now() && typeof payload.refreshToken === 'string') {
          void refresh(name)
        } else {
          scheduleRefresh(name, payload)
        }
      }
    } catch (error) {
      ctx.logger?.warn?.('mcp-connections: OAuth restore failed: %s', messageOf(error))
    }
  }

  /**
   * Whether a browser request may use this loopback API.
   * @param {import('node:http').IncomingMessage} request - the request.
   * @returns {boolean} true for a same-origin page on this Host.
   */
  function trusted(request) {
    const web = ctx.get('webServer')
    let origin
    try {
      origin = web?.getOrigin?.()
    } catch {
      origin = undefined
    }
    const host = request.headers.host
    if (typeof origin === 'string' && origin !== '') {
      let expectedHost
      try {
        expectedHost = new URL(origin).host
      } catch {
        expectedHost = undefined
      }
      if (typeof host === 'string' && expectedHost !== undefined && host !== expectedHost) return false
      const requestOrigin = request.headers.origin
      if (typeof requestOrigin === 'string' && requestOrigin !== '' && requestOrigin !== 'null' && requestOrigin !== origin) return false
    } else if (typeof host === 'string' && !/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(host)) {
      return false
    }
    const site = request.headers['sec-fetch-site']
    if (typeof site === 'string' && site !== 'same-origin' && site !== 'none') return false
    return true
  }

  /**
   * @param {import('node:http').IncomingMessage} request - request.
   * @returns {Promise<object | undefined>} parsed JSON body.
   */
  async function readJsonBody(request) {
    const chunks = []
    let size = 0
    for await (const chunk of request) {
      size += chunk.length
      if (size > MAX_BODY_BYTES) throw new Error('请求体过大')
      chunks.push(chunk)
    }
    const text = Buffer.concat(chunks).toString('utf8')
    if (text.trim() === '') return undefined
    try {
      const value = JSON.parse(text)
      return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : undefined
    } catch {
      throw new Error('请求体不是合法 JSON')
    }
  }

  /**
   * @param {import('node:http').ServerResponse} response - response.
   * @param {number} status - HTTP status.
   * @param {object} value - JSON value.
   */
  function sendJson(response, status, value) {
    if (response.headersSent) return
    const body = JSON.stringify(value)
    response.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'content-length': Buffer.byteLength(body),
    })
    response.end(body)
  }

  /**
   * HTTP entry point for the Settings page.
   *
   * Besides this module's own flow (`status`/`start`/`logout`), the same route
   * carries the shipped manager's native authorization (DSH 0.3.0+), which is
   * Host-only: `native`/`authorize`/`cancel`/`signout` are proxied to the
   * manager so a browser never names a server to authorize. `native` is absent
   * on an older manager, and every native method then reports unavailable.
   * @param {import('node:http').IncomingMessage} request - request.
   * @param {import('node:http').ServerResponse} response - response.
   * @param {{ available(): boolean, start(name: string): Promise<object>, cancel(name: string, id: string): Promise<void>, signOut(name: string): Promise<void> }} [native] - manager bridge.
   */
  async function handleApi(request, response, native) {
    try {
      if (!trusted(request)) {
        sendJson(response, 403, { ok: false, message: 'forbidden' })
        return
      }
      if (request.method !== 'POST') {
        response.writeHead(405, { allow: 'POST' })
        response.end()
        return
      }
      const body = await readJsonBody(request)
      const method = typeof body?.method === 'string' ? body.method : ''
      const params = body?.params !== null && typeof body?.params === 'object' ? body.params : {}
      switch (method) {
        case 'native':
          sendJson(response, 200, { ok: true, available: native?.available?.() === true })
          return
        case 'authorize': {
          const name = typeof params.name === 'string' ? params.name.trim() : ''
          if (name === '') throw new Error('缺少服务器名称')
          if (native === undefined) throw new Error('当前 DSH 版本不提供原生 MCP OAuth')
          sendJson(response, 200, { ok: true, attempt: await native.start(name) })
          return
        }
        case 'cancel': {
          const name = typeof params.name === 'string' ? params.name.trim() : ''
          const id = typeof params.id === 'string' ? params.id : ''
          if (name === '' || id === '') throw new Error('缺少服务器名称或授权尝试 id')
          if (native === undefined) throw new Error('当前 DSH 版本不提供原生 MCP OAuth')
          await native.cancel(name, id)
          sendJson(response, 200, { ok: true })
          return
        }
        case 'signout': {
          const name = typeof params.name === 'string' ? params.name.trim() : ''
          if (name === '') throw new Error('缺少服务器名称')
          if (native === undefined) throw new Error('当前 DSH 版本不提供原生 MCP OAuth')
          await native.signOut(name)
          sendJson(response, 200, { ok: true })
          return
        }
        case 'status':
          sendJson(response, 200, { ok: true, ...(await snapshot()) })
          return
        case 'start': {
          const name = typeof params.name === 'string' ? params.name.trim() : ''
          if (name === '') throw new Error('缺少服务器名称')
          const result = await start(name)
          sendJson(response, 200, { ok: true, url: result.url })
          return
        }
        case 'logout': {
          const name = typeof params.name === 'string' ? params.name.trim() : ''
          if (name === '') throw new Error('缺少服务器名称')
          await logout(name)
          sendJson(response, 200, { ok: true })
          return
        }
        default:
          sendJson(response, 400, { ok: false, message: `未知方法：${method}` })
      }
    } catch (error) {
      sendJson(response, 400, { ok: false, message: messageOf(error) })
    }
  }

  /** Release every timer and callback listener. */
  function dispose() {
    disposed = true
    for (const timer of timers.values()) clearTimeout(timer)
    timers.clear()
    for (const flow of [...flows.values()]) closeFlow(flow)
  }

  return { start, logout, snapshot, restore, handleApi, dispose }
}
