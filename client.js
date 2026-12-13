/**
 * MCP connections — Settings page.
 *
 * One page lists every MCP server the shipped manager governs: configured
 * servers from the profile settings document and servers registered by
 * plugins. It streams live connection status from `ctx.remote.mcpManager`,
 * probes and restarts a connection, and writes the `servers` map through
 * `ctx.remote.settings.mutate` — the same path the shipped Settings forms use,
 * so revisions, inheritance and validation stay owned by the Host.
 */

window.__ModuleLoader__.load({
  id: 'dsh-mcp-connections',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useMemo, useRef, useState } = React

    const NS = 'mcpConnections'
    const SECTION_ID = 'mcp-connections'
    const SERVER_NAME = /^[A-Za-z0-9_-]{1,32}$/

    const zh = {
      sectionTitle: 'MCP 连接',
      pageDescription: '管理本机 MCP 服务器：查看连接状态、添加或编辑服务器、测试连接、重启与启停。修改会保存到当前 profile 并立即生效。',
      refresh: '刷新',
      add: '添加服务器',
      cancel: '取消',
      save: '保存',
      saving: '保存中…',
      edit: '编辑',
      remove: '删除',
      removeConfirm: '确认删除',
      test: '测试',
      testing: '测试中…',
      restart: '重启',
      restarting: '重启中…',
      retry: '重试',
      enabledLabel: '已启用',
      disabledLabel: '已停用',
      pluginProvided: '插件提供',
      statusUnknown: '状态未知',
      errStatusUnavailable: '实时状态不可用：{message}',
      emptyTitle: '还没有 MCP 服务器',
      emptyDescription: '添加一个 streamable-http 服务或本机 stdio 服务，连接成功后它的工具会出现在会话里。',
      formAddTitle: '添加 MCP 服务器',
      formEditTitle: '编辑 MCP 服务器',
      fieldName: '名称',
      fieldTransport: '传输方式',
      fieldCommand: '命令',
      fieldArgs: '参数',
      fieldEnv: '环境变量',
      fieldCwd: '工作目录',
      fieldUrl: '服务地址',
      fieldHeaders: '请求头',
      fieldTimeout: '启动超时（毫秒）',
      fieldEnabled: '启用此服务器',
      hintName: '1–32 个字母、数字、下划线或连字符，作为工具名前缀。',
      hintArgs: '每行一个参数，不经过 shell 解析。',
      hintEnv: '每行一个 KEY=VALUE；可用 ${credential:REF} 引用凭据。',
      hintHeaders: '每行一个 Name: Value；可用 ${credential:REF} 引用凭据。',
      hintCwd: '子进程工作目录，留空使用默认目录。',
      hintTimeout: '留空使用默认的 30 秒。',
      transportStdio: '本机 stdio',
      transportHttp: 'Streamable HTTP',
      errName: '名称需为 1–32 个字母、数字、下划线或连字符。',
      errCommand: 'stdio 服务器需要填写命令。',
      errUrl: 'streamable-http 服务器需要填写 http(s) 地址。',
      errEnv: '环境变量格式应为 KEY=VALUE。',
      errHeaders: '请求头格式应为 Name: Value。',
      errTimeout: '启动超时需为正整数毫秒。',
      errSave: '保存失败：{message}',
      errLoad: '读取配置失败：{message}',
      errUnavailable: '当前 profile 未启用 MCP 管理器，无法管理连接。',
      errReadOnly: '当前配置只读，无法修改。',
      errNoManager: 'MCP 管理器未运行，无法读取实时状态。',
      oauthLogin: 'OAuth 登录',
      oauthRelogin: '重新授权',
      oauthLogout: '退出登录',
      oauthLogoutConfirm: '确认退出',
      oauthStarting: '正在打开…',
      oauthPending: '等待浏览器授权…',
      oauthAuthorized: 'OAuth 已授权',
      oauthExpired: 'OAuth 授权已过期',
      oauthFailed: 'OAuth 需重新授权',
      oauthStarted: '已打开浏览器，请在那里完成授权。',
      oauthPopupBlocked: '浏览器拦截了弹窗，请允许弹窗后重试。',
      oauthStartFailed: '无法发起 OAuth：{message}',
      oauthUnavailable: 'OAuth 授权接口不可用（需要桌面或 Web 页面）。',
      oauthLogoutDone: '已退出「{name}」的 OAuth 授权。',
      oauthLogoutFailed: '退出登录失败：{message}',
      hintOauth: 'OAuth：保存后点击该服务器的「OAuth 登录」，在浏览器完成授权。',
      noticeAdded: '已添加服务器「{name}」。',
      noticeUpdated: '已保存服务器「{name}」。',
      noticeRemoved: '已删除服务器「{name}」。',
      noticeRemovedInherited: '已移除「{name}」的本地覆盖；下层配置仍提供该服务器。',
      noticeEnabled: '已启用「{name}」。',
      noticeDisabled: '已停用「{name}」。',
      noticeRestarted: '已重启「{name}」。',
      noticeTestPassed: '「{name}」连接正常，发现 {count} 个工具（{ms} 毫秒）。',
      noticeTestFailed: '「{name}」连接失败（{stage}）：{message}',
      statusConnected: '已连接 · {count} 个工具',
      statusConnecting: '连接中（第 {attempt} 次）',
      statusReconnecting: '重连中 {attempt}/{max}',
      statusWaiting: '等待凭据',
      statusWaitingAuth: '等待授权（{reason}）',
      statusFailed: '连接失败（{reason}）',
      statusClosed: '已关闭',
      statusDisabled: '已停用',
      statusErrorSuffix: ' · {error}',
      closeUnconfirmed: '（传输未确认关闭）',
      fieldToolLoading: '工具加载',
      hintToolLoading: 'eager 会把该服务器的工具直接列给每个 agent；on-demand 需由 agent 主动加载（DSH 0.3.0+）。',
      optionEager: '立即加载（eager）',
      optionOnDemand: '按需加载（on-demand）',
      fieldNativeOauth: '原生 OAuth',
      hintNativeOauth: '由 DSH 自己完成发现、注册、浏览器回调、刷新与退出。启用后不要再填 Authorization 请求头。',
      oauthClientId: 'OAuth Client ID（可选）',
      oauthScope: 'Scope（可选）',
      errOauthHeader: '启用原生 OAuth 时不能再配置 Authorization 请求头。',
      oauthOpenBrowser: '打开授权页面',
      oauthNativeUnavailable: '当前 DSH 版本不提供原生 MCP OAuth。',
      noticeOauthSignedOut: '已退出「{name}」的原生 OAuth 授权。',
      registeredNote: '这些服务器由插件注册，只能测试或重启。',
      loading: '加载中…',
      toolsLabel: '{count} 个工具',
      nameLocked: '名称创建后不可修改。',
    }

    const en = {
      sectionTitle: 'MCP connections',
      pageDescription: 'Manage the MCP servers of this profile: see connection status, add or edit servers, test a connection, restart, enable or disable it. Changes are saved to this profile and applied immediately.',
      refresh: 'Refresh',
      add: 'Add server',
      cancel: 'Cancel',
      save: 'Save',
      saving: 'Saving…',
      edit: 'Edit',
      remove: 'Remove',
      removeConfirm: 'Confirm remove',
      test: 'Test',
      testing: 'Testing…',
      restart: 'Restart',
      restarting: 'Restarting…',
      retry: 'Retry',
      enabledLabel: 'Enabled',
      disabledLabel: 'Disabled',
      pluginProvided: 'Plugin',
      statusUnknown: 'Status unknown',
      errStatusUnavailable: 'Live status unavailable: {message}',
      emptyTitle: 'No MCP servers yet',
      emptyDescription: 'Add a Streamable HTTP service or a local stdio service; its tools appear in sessions once it connects.',
      formAddTitle: 'Add MCP server',
      formEditTitle: 'Edit MCP server',
      fieldName: 'Name',
      fieldTransport: 'Transport',
      fieldCommand: 'Command',
      fieldArgs: 'Arguments',
      fieldEnv: 'Environment',
      fieldCwd: 'Working directory',
      fieldUrl: 'Server URL',
      fieldHeaders: 'Headers',
      fieldTimeout: 'Startup timeout (ms)',
      fieldEnabled: 'Enable this server',
      hintName: '1–32 letters, digits, underscores or hyphens; used as the tool-name prefix.',
      hintArgs: 'One argument per line; passed without shell interpolation.',
      hintEnv: 'One KEY=VALUE per line; ${credential:REF} templates are allowed.',
      hintHeaders: 'One Name: Value per line; ${credential:REF} templates are allowed.',
      hintCwd: 'Child working directory; empty uses the default.',
      hintTimeout: 'Empty uses the default 30 seconds.',
      transportStdio: 'Local stdio',
      transportHttp: 'Streamable HTTP',
      errName: 'Use 1–32 letters, digits, underscores or hyphens.',
      errCommand: 'A stdio server needs a command.',
      errUrl: 'A Streamable HTTP server needs an http(s) URL.',
      errEnv: 'Use one KEY=VALUE per line.',
      errHeaders: 'Use one Name: Value per line.',
      errTimeout: 'Startup timeout must be a positive whole number of milliseconds.',
      errSave: 'Save failed: {message}',
      errLoad: 'Could not read the configuration: {message}',
      errUnavailable: 'The MCP manager is not composed in this profile, so connections cannot be managed.',
      errReadOnly: 'This configuration is read-only.',
      errNoManager: 'The MCP manager is not running, so live status is unavailable.',
      oauthLogin: 'Sign in with OAuth',
      oauthRelogin: 'Re-authorize',
      oauthLogout: 'Sign out',
      oauthLogoutConfirm: 'Confirm sign-out',
      oauthStarting: 'Opening…',
      oauthPending: 'Waiting for the browser…',
      oauthAuthorized: 'OAuth authorized',
      oauthExpired: 'OAuth authorization expired',
      oauthFailed: 'OAuth needs re-authorization',
      oauthStarted: 'The browser opened; complete the authorization there.',
      oauthPopupBlocked: 'The browser blocked the popup; allow popups and retry.',
      oauthStartFailed: 'Could not start OAuth: {message}',
      oauthUnavailable: 'The OAuth endpoint is unavailable (it needs the desktop or web page).',
      oauthLogoutDone: 'Signed out of OAuth for "{name}".',
      oauthLogoutFailed: 'Sign-out failed: {message}',
      hintOauth: 'OAuth: after saving, click "Sign in with OAuth" on the server row and finish in the browser.',
      noticeAdded: 'Added server "{name}".',
      noticeUpdated: 'Saved server "{name}".',
      noticeRemoved: 'Removed server "{name}".',
      noticeRemovedInherited: 'Removed the local override for "{name}"; a lower configuration layer still supplies it.',
      noticeEnabled: 'Enabled "{name}".',
      noticeDisabled: 'Disabled "{name}".',
      noticeRestarted: 'Restarted "{name}".',
      noticeTestPassed: '"{name}" connected: {count} tools discovered in {ms} ms.',
      noticeTestFailed: '"{name}" failed at {stage}: {message}',
      statusConnected: 'Connected · {count} tools',
      statusConnecting: 'Connecting (attempt {attempt})',
      statusReconnecting: 'Reconnecting {attempt}/{max}',
      statusWaiting: 'Waiting for credentials',
      statusWaitingAuth: 'Waiting for authorization ({reason})',
      statusFailed: 'Connection failed ({reason})',
      statusClosed: 'Closed',
      statusDisabled: 'Disabled',
      statusErrorSuffix: ' · {error}',
      closeUnconfirmed: ' (transport closure unconfirmed)',
      fieldToolLoading: 'Tool loading',
      hintToolLoading: 'eager lists every tool of this server to each agent; on-demand keeps them hidden until an agent loads them (DSH 0.3.0+).',
      optionEager: 'Eager',
      optionOnDemand: 'On demand',
      fieldNativeOauth: 'Native OAuth',
      hintNativeOauth: 'DSH owns discovery, registration, the browser callback, refresh and sign-out. Do not also set an Authorization header.',
      oauthClientId: 'OAuth client id (optional)',
      oauthScope: 'Scope (optional)',
      errOauthHeader: 'An entry with native OAuth cannot also carry an Authorization header.',
      oauthOpenBrowser: 'Open authorization page',
      oauthNativeUnavailable: 'This DSH version does not provide native MCP OAuth.',
      noticeOauthSignedOut: 'Signed "{name}" out of its native OAuth authorization.',
      registeredNote: 'These servers are registered by plugins; only test and restart are available.',
      loading: 'Loading…',
      toolsLabel: '{count} tools',
      nameLocked: 'The name cannot change after creation.',
    }

    const CSS = `.mcpconn-root { display: flex; flex-direction: column; gap: 12px; min-width: 0; max-width: 720px; font-size: 13px; color: var(--dsw-alias-label-primary); }
.mcpconn-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
.mcpconn-head-text { min-width: 0; display: flex; flex-direction: column; gap: 6px; }
.mcpconn-title { margin: 0; font-size: 16px; font-weight: 500; line-height: 24px; }
.mcpconn-desc { margin: 0; font-size: 13px; line-height: 20px; color: var(--dsw-alias-label-tertiary); }
.mcpconn-actions { display: flex; flex: 0 0 auto; align-items: center; gap: 8px; }
.mcpconn-btn { display: inline-flex; align-items: center; justify-content: center; height: 30px; padding: 0 12px; border: 0.5px solid var(--dsw-alias-border-l4); border-radius: 8px; background: transparent; color: var(--dsw-alias-label-primary); font: inherit; font-size: 12px; line-height: 1; cursor: pointer; white-space: nowrap; }
@media (hover: hover) { .mcpconn-btn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); } }
.mcpconn-btn:disabled { opacity: 0.45; cursor: default; }
.mcpconn-btn.primary { background: var(--dsw-alias-button-primary-fill); border-color: transparent; color: var(--dsw-alias-label-primary-foreground); }
@media (hover: hover) { .mcpconn-btn.primary:hover:not(:disabled) { background: var(--dsw-alias-button-primary-hover); } }
.mcpconn-btn.danger { color: var(--dsw-alias-state-error-primary); }
.mcpconn-btn.danger.confirming { background: var(--dsw-alias-state-error-primary); border-color: transparent; color: var(--dsw-alias-label-primary-foreground); }
.mcpconn-btn:focus-visible, .mcpconn-switch:focus-visible, .mcpconn-input:focus-visible, .mcpconn-textarea:focus-visible, .mcpconn-segment button:focus-visible, .mcpconn-check input:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary); outline-offset: 1px; }
.mcpconn-note { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; padding: 10px 12px; border: 0.5px solid var(--dsw-alias-border-l1); border-radius: 8px; background: var(--dsw-alias-bg-module-platform); font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); }
.mcpconn-note.ok { color: var(--dsw-alias-state-success-primary); }
.mcpconn-note.error { color: var(--dsw-alias-state-error-primary); background: var(--dsw-alias-interactive-bg-hover-danger); border-color: transparent; }
.mcpconn-list { display: flex; flex-direction: column; gap: 8px; }
.mcpconn-row { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; padding: 12px 14px; min-width: 0; border: 0.5px solid var(--dsw-alias-border-l1); border-radius: 12px; background: var(--dsw-alias-bg-module-platform); }
@media (hover: hover) { .mcpconn-row:hover { border-color: var(--dsw-alias-border-l2); } }
.mcpconn-main { min-width: 0; display: flex; flex-direction: column; gap: 4px; flex: 1 1 auto; }
.mcpconn-line { display: flex; align-items: center; gap: 8px; min-width: 0; flex-wrap: wrap; }
.mcpconn-name { font-size: 14px; font-weight: 500; line-height: 22px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mcpconn-tag { flex: none; padding: 1px 6px; border-radius: 5px; background: var(--dsw-alias-bg-layer-2); font-size: 11px; line-height: 16px; color: var(--dsw-alias-label-secondary); }
.mcpconn-endpoint { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mcpconn-status { display: flex; align-items: center; gap: 6px; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); }
.mcpconn-oauth { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.mcpconn-oauth .mcpconn-btn { height: 26px; padding: 0 10px; font-size: 11px; }
.mcpconn-oauth-state { color: var(--dsw-alias-label-tertiary); }
.mcpconn-oauth-state.authorized { color: var(--dsw-alias-state-success-primary); }
.mcpconn-oauth-state.pending { color: var(--dsw-alias-state-warn-primary); }
.mcpconn-oauth-state.expired, .mcpconn-oauth-state.error { color: var(--dsw-alias-state-error-primary); }
.mcpconn-dot { flex: none; width: 7px; height: 7px; border-radius: 50%; background: var(--dsw-alias-label-tertiary); }
.mcpconn-dot.connected { background: var(--dsw-alias-state-success-primary); }
.mcpconn-dot.busy { background: var(--dsw-alias-state-warn-primary); }
.mcpconn-dot.failed { background: var(--dsw-alias-state-error-primary); }
.mcpconn-probe { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); }
.mcpconn-probe.ok { color: var(--dsw-alias-state-success-primary); }
.mcpconn-probe.bad { color: var(--dsw-alias-state-error-primary); }
.mcpconn-row-actions { display: flex; flex: 0 0 auto; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 6px; max-width: 320px; }
.mcpconn-switch { position: relative; flex: none; width: 34px; height: 20px; padding: 0; border: 1px solid var(--dsw-alias-border-l4); border-radius: 10px; background: transparent; cursor: pointer; }
.mcpconn-switch::after { content: ''; position: absolute; top: 3px; left: 3px; width: 12px; height: 12px; border-radius: 50%; background: var(--dsw-alias-label-tertiary); transition: transform 120ms ease; }
.mcpconn-switch[aria-checked='true'] { background: var(--dsw-alias-button-primary-fill); border-color: transparent; }
.mcpconn-switch[aria-checked='true']::after { background: var(--dsw-alias-label-primary-foreground); transform: translateX(14px); }
.mcpconn-switch:disabled { opacity: 0.45; cursor: default; }
.mcpconn-empty { display: flex; flex-direction: column; align-items: center; gap: 6px; padding: 32px 24px; border: 1px dashed var(--dsw-alias-border-l2); border-radius: 12px; text-align: center; }
.mcpconn-empty-title { margin: 0; font-size: 14px; font-weight: 500; line-height: 22px; }
.mcpconn-empty-desc { margin: 0; max-width: 420px; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); }
.mcpconn-form { display: flex; flex-direction: column; gap: 14px; padding: 16px; border: 0.5px solid var(--dsw-alias-border-l1); border-radius: 12px; background: var(--dsw-alias-bg-module-platform); }
.mcpconn-form-title { margin: 0; font-size: 14px; font-weight: 500; line-height: 22px; }
.mcpconn-grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 12px 16px; }
.mcpconn-field { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
.mcpconn-field.full { grid-column: 1 / -1; }
.mcpconn-label { font-size: 12px; font-weight: 500; line-height: 18px; color: var(--dsw-alias-label-primary); }
.mcpconn-hint { font-size: 11px; line-height: 16px; color: var(--dsw-alias-label-tertiary); }
.mcpconn-input, .mcpconn-textarea { width: 100%; box-sizing: border-box; border: 0.5px solid var(--dsw-alias-border-l4); border-radius: 8px; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font: inherit; font-size: 13px; }
.mcpconn-input { height: 32px; padding: 0 10px; }
.mcpconn-textarea { min-height: 58px; padding: 7px 10px; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; line-height: 18px; resize: vertical; }
.mcpconn-input::placeholder, .mcpconn-textarea::placeholder { color: var(--dsw-alias-label-tertiary); }
.mcpconn-input:disabled { opacity: 0.6; }
.mcpconn-segment { display: inline-flex; padding: 2px; border: 0.5px solid var(--dsw-alias-border-l4); border-radius: 8px; background: var(--dsw-alias-bg-base); }
.mcpconn-segment button { height: 26px; padding: 0 10px; border: none; border-radius: 6px; background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: 12px; cursor: pointer; }
.mcpconn-segment button[aria-pressed='true'] { background: var(--dsw-alias-interactive-bg-hover-solid); color: var(--dsw-alias-label-primary); font-weight: 500; }
.mcpconn-check { display: inline-flex; align-items: center; gap: 8px; font-size: 12px; line-height: 18px; cursor: pointer; }
.mcpconn-check input { width: 14px; height: 14px; margin: 0; accent-color: var(--dsw-alias-state-business-primary); }
.mcpconn-form-actions { display: flex; justify-content: flex-end; gap: 8px; }
.mcpconn-error { font-size: 12px; line-height: 18px; color: var(--dsw-alias-state-error-primary); }
.mcpconn-muted { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); }
@media (max-width: 640px) { .mcpconn-row { flex-direction: column; } .mcpconn-row-actions { max-width: none; justify-content: flex-start; } .mcpconn-grid { grid-template-columns: minmax(0, 1fr); } }
`

    /**
     * Re-render on locale changes so `t` reads the active language.
     * @param {object} ctx - client plugin context.
     */
    function useLocaleRevision(ctx) {
      const [, setRevision] = useState(0)
      useEffect(() => ctx.locale.subscribe(() => {
        setRevision((value) => value + 1)
      }), [ctx])
    }

    /**
     * Localized message for a caught value.
     * @param {unknown} error - caught value.
     * @returns {string} message text.
     */
    function messageOf(error) {
      if (error !== null && typeof error === 'object' && typeof error.message === 'string') return error.message
      return String(error)
    }

    /**
     * Whether one settings namespace describes the MCP manager's `servers` map.
     * @param {object} namespace - settings namespace view.
     * @returns {boolean} true for the manager entry.
     */
    function isManagerNamespace(namespace) {
      const value = namespace?.value
      if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
      const servers = value.servers
      if (servers === null || typeof servers !== 'object' || Array.isArray(servers)) return false
      return Object.values(servers).every((entry) => (
        entry !== null && typeof entry === 'object' && typeof entry.transport === 'string'
      ))
    }

    /**
     * Pick the manager namespace from a settings describe answer.
     * @param {Array<object>} namespaces - namespace views.
     * @returns {object | undefined} the manager namespace.
     */
    function pickManager(namespaces) {
      const candidates = (Array.isArray(namespaces) ? namespaces : []).filter(isManagerNamespace)
      return candidates.find((candidate) => /mcp/i.test(String(candidate.ns))) ?? candidates[0]
    }

    /**
     * Resolve one Host Remote namespace on this client.
     * @param {object} ctx - client plugin context.
     * @param {string} name - namespace name, e.g. `settings`.
     * @returns {object | undefined} the namespace service.
     */
    function remoteNamespace(ctx, name) {
      return ctx.get(`remote.${name}`) ?? ctx.remote?.[name]
    }

    function transportOf(entry) {
      return entry?.transport === 'streamable-http' ? 'streamable-http' : 'stdio'
    }

    function endpointOf(entry) {
      if (transportOf(entry) === 'stdio') {
        return [entry.command, ...(Array.isArray(entry.args) ? entry.args : [])].filter((part) => part !== '').join(' ')
      }
      return typeof entry?.url === 'string' ? entry.url : ''
    }

    /**
     * Credential reference this plugin wrote into the server's Authorization
     * header, when it is one of ours.
     * @param {object} entry - managed server entry.
     * @returns {string | undefined} the reference.
     */
    function authRefOf(entry) {
      const headers = entry?.headers
      if (headers === null || typeof headers !== 'object') return undefined
      for (const [key, value] of Object.entries(headers)) {
        if (key.toLowerCase() !== 'authorization') continue
        const match = /^\s*Bearer\s+\$\{credential:([A-Za-z0-9_]+)\}\s*$/i.exec(String(value))
        if (match !== null && match[1].startsWith('MCP_OAUTH_')) return match[1]
      }
      return undefined
    }

    /**
     * Whether an entry already carries any Authorization header.
     * @param {object} entry - managed server entry.
     * @returns {boolean} true when one is configured.
     */
    function hasAuthorizationHeader(entry) {
      const headers = entry?.headers
      if (headers === null || typeof headers !== 'object') return false
      return Object.keys(headers).some((key) => key.toLowerCase() === 'authorization')
    }

    /**
     * Call the Host OAuth endpoint of this plugin.
     * @param {string} method - status, start, or logout.
     * @param {object} [params] - method parameters.
     * @returns {Promise<object>} response body.
     */
    async function oauthApi(method, params) {
      const response = await fetch('/mcp-connections/api', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ method, params }),
        credentials: 'same-origin',
      })
      let data
      try {
        data = await response.json()
      } catch {
        data = undefined
      }
      if (!response.ok || data === null || data === undefined || data.ok !== true) {
        throw new Error(data?.message ?? `HTTP ${String(response.status)}`)
      }
      return data
    }

    function pairsText(record, separator) {
      if (record === null || typeof record !== 'object') return ''
      return Object.entries(record).map(([key, value]) => `${key}${separator}${String(value)}`).join('\n')
    }

    function parsePairs(text, separator, t, errorKey) {
      const record = {}
      for (const rawLine of String(text).split('\n')) {
        const line = rawLine.trim()
        if (line === '') continue
        const index = line.indexOf(separator)
        if (index <= 0) throw new Error(t(errorKey))
        const key = line.slice(0, index).trim()
        if (key === '') throw new Error(t(errorKey))
        record[key] = line.slice(index + separator.length).trim()
      }
      return record
    }

    function blankDraft() {
      return {
        name: '',
        transport: 'stdio',
        command: '',
        argsText: '',
        envText: '',
        cwd: '',
        url: '',
        headersText: '',
        startupTimeout: '',
        enabled: true,
        toolLoading: 'eager',
        oauthEnabled: false,
        oauthClientId: '',
        oauthScope: '',
      }
    }

    function draftFromEntry(name, entry) {
      const oauth = entry?.oauth !== null && typeof entry?.oauth === 'object' ? entry.oauth : undefined
      return {
        name,
        transport: transportOf(entry),
        command: typeof entry.command === 'string' ? entry.command : '',
        argsText: Array.isArray(entry.args) ? entry.args.join('\n') : '',
        envText: pairsText(entry.env, '='),
        cwd: typeof entry.cwd === 'string' ? entry.cwd : '',
        url: typeof entry.url === 'string' ? entry.url : '',
        headersText: pairsText(entry.headers, ': '),
        startupTimeout: typeof entry.startupTimeoutMs === 'number' ? String(entry.startupTimeoutMs) : '',
        enabled: entry.enabled !== false,
        toolLoading: entry.toolLoading === 'on-demand' ? 'on-demand' : 'eager',
        oauthEnabled: oauth !== undefined,
        oauthClientId: typeof oauth?.clientId === 'string' ? oauth.clientId : '',
        oauthScope: typeof oauth?.scope === 'string' ? oauth.scope : '',
      }
    }

    function buildEntry(draft, existing, t) {
      const transport = draft.transport === 'streamable-http' ? 'streamable-http' : 'stdio'
      const sameTransport = existing !== undefined && transportOf(existing) === transport
      const entry = { transport, enabled: draft.enabled !== false }
      if (transport === 'stdio') {
        entry.command = draft.command.trim()
        if (entry.command === '') throw new Error(t('errCommand'))
        entry.args = draft.argsText.split('\n').map((line) => line.trim()).filter((line) => line !== '')
        entry.env = parsePairs(draft.envText, '=', t, 'errEnv')
        entry.cwd = draft.cwd.trim()
      } else {
        entry.url = draft.url.trim()
        if (!/^https?:\/\//i.test(entry.url)) throw new Error(t('errUrl'))
        entry.headers = parsePairs(draft.headersText, ':', t, 'errHeaders')
      }
      const timeout = draft.startupTimeout.trim()
      if (timeout !== '') {
        const value = Number(timeout)
        if (!Number.isInteger(value) || value <= 0) throw new Error(t('errTimeout'))
        entry.startupTimeoutMs = value
      }
      // Preserve the fields this form does not edit. `oauth` and `toolLoading`
      // joined the entry in DSH 0.3.0; rebuilding the entry without them would
      // silently delete a native authorization configuration or reset an
      // on-demand server to eager on the first save.
      if (sameTransport) {
        for (const key of ['toolCallTimeoutMs', 'closeTimeoutMs', 'reconnect']) {
          if (existing[key] !== undefined) entry[key] = existing[key]
        }
      }
      entry.toolLoading = draft.toolLoading === 'on-demand' ? 'on-demand' : 'eager'
      if (transport === 'streamable-http' && draft.oauthEnabled === true) {
        const previous = sameTransport ? existing.oauth : undefined
        const hasAuthorization = Object.keys(entry.headers ?? {}).some((key) => key.toLowerCase() === 'authorization')
        if (hasAuthorization) throw new Error(t('errOauthHeader'))
        const oauth = { ...(previous !== null && typeof previous === 'object' ? previous : {}) }
        oauth.credentialKey = typeof previous?.credentialKey === 'string' && previous.credentialKey !== ''
          ? previous.credentialKey
          : `mcp-client/${draft.name.trim()}`
        if (draft.oauthClientId.trim() === '') delete oauth.clientId
        else oauth.clientId = draft.oauthClientId.trim()
        if (draft.oauthScope.trim() === '') delete oauth.scope
        else oauth.scope = draft.oauthScope.trim()
        entry.oauth = oauth
      }
      return entry
    }

    /**
     * Status text for one view.
     * @param {object | undefined} view - managed server view.
     * @param {function(string, object=): string} t - translate.
     * @returns {{ tone: string, text: string }} presentation.
     */
    function statusOf(view, t) {
      if (view === undefined) return { tone: '', text: t('statusUnknown') }
      const status = view.status ?? {}
      const error = typeof status.lastError === 'string' && status.lastError !== ''
        ? t('statusErrorSuffix', { error: status.lastError.slice(0, 180) })
        : ''
      switch (status.state) {
        case 'connected':
          return { tone: 'connected', text: t('statusConnected', { count: String(status.toolCount ?? 0) }) }
        case 'connecting':
          return { tone: 'busy', text: t('statusConnecting', { attempt: String(status.attempt ?? 1) }) + error }
        case 'reconnecting':
          return {
            tone: 'busy',
            text: t('statusReconnecting', { attempt: String(status.attempt ?? 1), max: String(status.maxAttempts ?? 1) }) + error,
          }
        case 'waiting-credentials':
          return { tone: 'busy', text: t('statusWaiting') + error }
        case 'waiting-authorization':
          return { tone: 'busy', text: t('statusWaitingAuth', { reason: String(status.reason ?? 'missing') }) + error }
        case 'failed':
          return {
            tone: 'failed',
            text: t('statusFailed', { reason: String(status.reason ?? 'unknown') }) + error
              + (status.result?.closeConfirmed === false ? t('closeUnconfirmed') : ''),
          }
        case 'closed':
          return { tone: '', text: t('statusClosed') + (status.result?.closeConfirmed === false ? t('closeUnconfirmed') : '') }
        case 'disabled':
          return { tone: '', text: t('statusDisabled') }
        default:
          return { tone: '', text: t('statusUnknown') }
      }
    }

    /**
     * Install the page plugin.
     * @param {object} ctx - client plugin context.
     */
    function apply(ctx) {
      const t = ctx.locale.bind(NS)
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'mcp-connections: dictionaries')

      function Button(props) {
        return h('button', {
          type: 'button',
          className: `mcpconn-btn${props.tone === undefined ? '' : ` ${props.tone}`}${props.confirming === true ? ' confirming' : ''}`,
          disabled: props.disabled === true,
          title: props.title,
          onClick: props.onClick,
        }, props.children)
      }

      function SectionIcon(props) {
        const size = typeof props.size === 'number' ? props.size : 16
        return h('svg', {
          width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
          stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
          'aria-hidden': 'true',
        },
        h('rect', { x: 2.5, y: 8, width: 7, height: 8, rx: 2 }),
        h('path', { d: 'M9.5 10h4.2M9.5 14h4.2' }),
        h('path', { d: 'M15.5 6.5h3.2a1.8 1.8 0 0 1 1.8 1.8v7.4a1.8 1.8 0 0 1-1.8 1.8h-3.2' }))
      }

      function Field(props) {
        return h('label', { className: `mcpconn-field${props.full === true ? ' full' : ''}` },
          h('span', { className: 'mcpconn-label' }, props.label),
          props.children,
          props.hint === undefined ? null : h('span', { className: 'mcpconn-hint' }, props.hint))
      }

      function ServerEditor(props) {
        const { editor, setEditor, onSave, busy } = props
        const draft = editor.draft
        const update = (patch) => setEditor((current) => ({ ...current, draft: { ...current.draft, ...patch }, error: undefined }))
        const stdio = draft.transport === 'stdio'
        return h('form', {
          className: 'mcpconn-form',
          onSubmit: (event) => { event.preventDefault(); onSave() },
        },
        h('h3', { className: 'mcpconn-form-title' }, editor.mode === 'edit' ? t('formEditTitle') : t('formAddTitle')),
        h('div', { className: 'mcpconn-grid' },
          h(Field, { label: t('fieldName'), hint: t('hintName') },
            h('input', {
              className: 'mcpconn-input', value: draft.name, disabled: editor.mode === 'edit',
              autoComplete: 'off', spellCheck: false,
              onChange: (event) => update({ name: event.target.value }),
            })),
          h(Field, { label: t('fieldTransport'), hint: editor.mode === 'edit' ? t('nameLocked') : undefined },
            h('div', { className: 'mcpconn-segment' },
              h('button', { type: 'button', 'aria-pressed': String(stdio), onClick: () => update({ transport: 'stdio' }) }, t('transportStdio')),
              h('button', { type: 'button', 'aria-pressed': String(!stdio), onClick: () => update({ transport: 'streamable-http' }) }, t('transportHttp')))),
          stdio
            ? [
              h(Field, { key: 'command', label: t('fieldCommand'), full: true },
                h('input', {
                  className: 'mcpconn-input', value: draft.command, spellCheck: false, autoComplete: 'off',
                  placeholder: 'npx', onChange: (event) => update({ command: event.target.value }),
                })),
              h(Field, { key: 'args', label: t('fieldArgs'), hint: t('hintArgs'), full: true },
                h('textarea', {
                  className: 'mcpconn-textarea', value: draft.argsText, spellCheck: false,
                  onChange: (event) => update({ argsText: event.target.value }),
                })),
              h(Field, { key: 'env', label: t('fieldEnv'), hint: t('hintEnv'), full: true },
                h('textarea', {
                  className: 'mcpconn-textarea', value: draft.envText, spellCheck: false,
                  onChange: (event) => update({ envText: event.target.value }),
                })),
              h(Field, { key: 'cwd', label: t('fieldCwd'), hint: t('hintCwd'), full: true },
                h('input', {
                  className: 'mcpconn-input', value: draft.cwd, spellCheck: false, autoComplete: 'off',
                  onChange: (event) => update({ cwd: event.target.value }),
                })),
            ]
            : [
              h(Field, { key: 'url', label: t('fieldUrl'), full: true },
                h('input', {
                  className: 'mcpconn-input', value: draft.url, spellCheck: false, autoComplete: 'off',
                  placeholder: 'https://mcp.example.com/mcp', onChange: (event) => update({ url: event.target.value }),
                })),
              h(Field, { key: 'headers', label: t('fieldHeaders'), hint: `${t('hintHeaders')} ${t('hintOauth')}`, full: true },
                h('textarea', {
                  className: 'mcpconn-textarea', value: draft.headersText, spellCheck: false,
                  onChange: (event) => update({ headersText: event.target.value }),
                })),
              h('label', { key: 'oauth', className: 'mcpconn-check' },
                h('input', {
                  type: 'checkbox', checked: draft.oauthEnabled === true,
                  disabled: props.nativeAvailable !== true,
                  onChange: (event) => update({ oauthEnabled: event.target.checked }),
                }),
                t('fieldNativeOauth'),
                props.nativeAvailable === true ? null : h('span', { className: 'mcpconn-hint' }, ` ${t('oauthNativeUnavailable')}`)),
              draft.oauthEnabled === true
                ? [
                  h(Field, { key: 'oauth-client', label: t('oauthClientId'), hint: t('hintNativeOauth'), full: true },
                    h('input', {
                      className: 'mcpconn-input', value: draft.oauthClientId, spellCheck: false, autoComplete: 'off',
                      onChange: (event) => update({ oauthClientId: event.target.value }),
                    })),
                  h(Field, { key: 'oauth-scope', label: t('oauthScope') },
                    h('input', {
                      className: 'mcpconn-input', value: draft.oauthScope, spellCheck: false, autoComplete: 'off',
                      onChange: (event) => update({ oauthScope: event.target.value }),
                    })),
                ]
                : null,
            ],
          h(Field, { label: t('fieldTimeout'), hint: t('hintTimeout') },
            h('input', {
              className: 'mcpconn-input', value: draft.startupTimeout, inputMode: 'numeric',
              onChange: (event) => update({ startupTimeout: event.target.value }),
            })),
          h(Field, { label: t('fieldToolLoading'), hint: t('hintToolLoading') },
            h('select', {
              className: 'mcpconn-input', value: draft.toolLoading,
              onChange: (event) => update({ toolLoading: event.target.value }),
            },
            h('option', { value: 'eager' }, t('optionEager')),
            h('option', { value: 'on-demand' }, t('optionOnDemand')))),
          h('label', { className: 'mcpconn-check' },
            h('input', {
              type: 'checkbox', checked: draft.enabled,
              onChange: (event) => update({ enabled: event.target.checked }),
            }),
            t('fieldEnabled'))),
        editor.error === undefined ? null : h('div', { className: 'mcpconn-error', role: 'alert' }, editor.error),
        h('div', { className: 'mcpconn-form-actions' },
          h(Button, { onClick: () => setEditor(null), disabled: busy }, t('cancel')),
          h(Button, { tone: 'primary', disabled: busy, onClick: onSave }, busy ? t('saving') : t('save'))))
      }

      function Page() {
        useLocaleRevision(ctx)
        const [state, setState] = useState({ status: 'loading', ns: undefined, servers: {}, revision: undefined, writable: false, error: undefined })
        const [views, setViews] = useState([])
        const [streamError, setStreamError] = useState(undefined)
        const [notice, setNotice] = useState(undefined)
        const [editor, setEditor] = useState(null)
        const [busy, setBusy] = useState(false)
        const [probing, setProbing] = useState({})
        const [restarting, setRestarting] = useState({})
        const [confirmRemove, setConfirmRemove] = useState(undefined)
        const [oauth, setOauth] = useState({})
        const [oauthAvailable, setOauthAvailable] = useState(true)
        const [nativeAvailable, setNativeAvailable] = useState(false)
        const [oauthBusy, setOauthBusy] = useState(undefined)
        const [oauthConfirm, setOauthConfirm] = useState(undefined)
        const confirmTimer = useRef(undefined)
        const editorRef = useRef(null)

        const load = useCallback(async () => {
          const settings = remoteNamespace(ctx, 'settings')
          if (settings === undefined) {
            setState({ status: 'unavailable', ns: undefined, servers: {}, revision: undefined, writable: false, error: undefined })
            return
          }
          let response
          try {
            response = await settings.describe()
          } catch (error) {
            setState((current) => ({ ...current, status: 'error', error: messageOf(error) }))
            return
          }
          if (!response.ok) {
            setState((current) => ({ ...current, status: 'error', error: response.error.message }))
            return
          }
          const manager = pickManager(response.value.namespaces)
          if (manager === undefined) {
            setState({ status: 'missing', ns: undefined, servers: {}, revision: undefined, writable: false, error: undefined })
            return
          }
          setState({
            status: 'ready',
            ns: manager.ns,
            servers: manager.value?.servers ?? {},
            revision: manager.revision,
            writable: response.value.writable !== false,
            error: undefined,
          })
        }, [])

        useEffect(() => { void load() }, [load])

        useEffect(() => {
          const remote = ctx.remote
          if (remote === undefined || typeof remote.$on !== 'function') return undefined
          let timer
          let off
          try {
            off = remote.$on('settings/document-updated', () => {
              clearTimeout(timer)
              timer = setTimeout(() => { void load() }, 200)
            })
          } catch {
            return undefined
          }
          return () => { clearTimeout(timer); off() }
        }, [load])

        useEffect(() => {
          const manager = remoteNamespace(ctx, 'mcpManager')
          if (manager === undefined) {
            setStreamError(t('errNoManager'))
            return undefined
          }
          let cancelled = false
          let retryTimer
          let controller = new AbortController()
          const open = async () => {
            if (cancelled) return
            controller = new AbortController()
            try {
              const handle = manager.watch(controller.signal)
              for await (const list of handle) {
                if (cancelled) return
                setViews(Array.isArray(list) ? list : [])
                setStreamError(undefined)
              }
            } catch (error) {
              if (cancelled) return
              setStreamError(messageOf(error))
              retryTimer = setTimeout(() => { void open() }, 4000)
            }
          }
          void open()
          return () => { cancelled = true; clearTimeout(retryTimer); controller.abort() }
        }, [])

        useEffect(() => () => clearTimeout(confirmTimer.current), [])

        const refreshOauth = useCallback(async () => {
          try {
            const data = await oauthApi('status')
            setOauth(data.sessions ?? {})
            setOauthAvailable(true)
          } catch {
            setOauthAvailable(false)
          }
          try {
            const native = await oauthApi('native')
            setNativeAvailable(native.available === true)
          } catch {
            setNativeAvailable(false)
          }
        }, [])

        useEffect(() => {
          void refreshOauth()
          const timer = setInterval(() => { void refreshOauth() }, 4000)
          return () => clearInterval(timer)
        }, [refreshOauth])

        useEffect(() => {
          if (editor !== null) editorRef.current?.scrollIntoView?.({ block: 'nearest' })
        }, [editor])

        useEffect(() => {
          if (notice === undefined) return undefined
          const timer = setTimeout(() => { setNotice(undefined) }, 6000)
          return () => clearTimeout(timer)
        }, [notice])

        const viewByName = useMemo(() => new Map(views.map((view) => [view.name, view])), [views])
        const configuredNames = Object.keys(state.servers)
        const registeredViews = views.filter((view) => view.configured === false && !Object.hasOwn(state.servers, view.name))
        const oauthCandidate = configuredNames.some((name) => (
          transportOf(state.servers[name]) === 'streamable-http' && !hasAuthorizationHeader(state.servers[name])
        ))

        const say = (tone, text) => setNotice({ tone, text })

        const mutate = async (ops) => {
          const settings = remoteNamespace(ctx, 'settings')
          if (settings === undefined || state.status !== 'ready') return undefined
          setBusy(true)
          try {
            const response = await settings.mutate(state.ns, ops, state.revision)
            if (!response.ok) {
              say('error', t('errSave', { message: response.error.message }))
              void load()
              return undefined
            }
            const manager = pickManager([response.value])
            const servers = manager?.value?.servers ?? state.servers
            setState((current) => ({
              ...current,
              servers,
              revision: response.value.revision,
            }))
            return { servers }
          } catch (error) {
            say('error', t('errSave', { message: messageOf(error) }))
            void load()
            return undefined
          } finally {
            setBusy(false)
          }
        }

        const saveServer = async () => {
          if (editor === null) return
          let name
          let entry
          try {
            name = editor.mode === 'edit' ? editor.name : editor.draft.name.trim()
            if (!SERVER_NAME.test(name)) throw new Error(t('errName'))
            entry = buildEntry(editor.draft, editor.mode === 'edit' ? editor.existing : undefined, t)
          } catch (error) {
            setEditor((current) => ({ ...current, error: messageOf(error) }))
            return
          }
          const result = await mutate([{ op: 'set', path: ['servers', name], value: entry }])
          if (result === undefined) return
          setEditor(null)
          say('ok', editor.mode === 'edit' ? t('noticeUpdated', { name }) : t('noticeAdded', { name }))
          void load()
        }

        const removeServer = async (name) => {
          if (confirmRemove !== name) {
            setConfirmRemove(name)
            clearTimeout(confirmTimer.current)
            confirmTimer.current = setTimeout(() => { setConfirmRemove(undefined) }, 4000)
            return
          }
          setConfirmRemove(undefined)
          const result = await mutate([{ op: 'unset', path: ['servers', name] }])
          if (result === undefined) return
          say('ok', Object.hasOwn(result.servers, name) ? t('noticeRemovedInherited', { name }) : t('noticeRemoved', { name }))
          void load()
        }

        const toggleServer = async (name, entry, next) => {
          const result = await mutate([{ op: 'set', path: ['servers', name], value: { ...entry, enabled: next } }])
          if (result === undefined) return
          say('ok', next ? t('noticeEnabled', { name }) : t('noticeDisabled', { name }))
        }

        const probeServer = async (name) => {
          const manager = remoteNamespace(ctx, 'mcpManager')
          if (manager === undefined) { say('error', t('errNoManager')); return }
          setProbing((current) => ({ ...current, [name]: { pending: true } }))
          try {
            const response = await manager.probe(name)
            if (!response.ok) {
              setProbing((current) => ({ ...current, [name]: { ok: false, text: response.error.message } }))
              return
            }
            const result = response.value
            const text = result.ok
              ? t('noticeTestPassed', { name, count: String(result.toolNames.length), ms: String(result.durationMs) })
              : t('noticeTestFailed', { name, stage: String(result.stage), message: String(result.message) })
            setProbing((current) => ({ ...current, [name]: { ok: result.ok === true, text } }))
          } catch (error) {
            setProbing((current) => ({ ...current, [name]: { ok: false, text: messageOf(error) } }))
          }
        }

        const restartServer = async (name) => {
          const manager = remoteNamespace(ctx, 'mcpManager')
          if (manager === undefined) { say('error', t('errNoManager')); return }
          setRestarting((current) => ({ ...current, [name]: true }))
          try {
            const response = await manager.restart(name)
            if (!response.ok) { say('error', response.error.message); return }
            say('ok', t('noticeRestarted', { name }))
          } catch (error) {
            say('error', messageOf(error))
          } finally {
            setRestarting((current) => ({ ...current, [name]: false }))
          }
        }

        const startOAuth = async (name) => {
          if (oauthBusy !== undefined) return
          setOauthBusy(name)
          // Open the tab synchronously from the click so the browser does not
          // treat the later navigation as a popup.
          const popup = window.open('', '_blank')
          try {
            const data = await oauthApi('start', { name })
            if (popup === null || popup === undefined) say('error', t('oauthPopupBlocked'))
            else popup.location.href = data.url
            say('ok', t('oauthStarted'))
            await refreshOauth()
          } catch (error) {
            try {
              popup?.close()
            } catch {
              // Closing a window the browser already took over can fail.
            }
            say('error', t('oauthStartFailed', { message: messageOf(error) }))
          } finally {
            setOauthBusy(undefined)
          }
        }

        const logoutOAuth = async (name) => {
          if (oauthConfirm !== name) {
            setOauthConfirm(name)
            clearTimeout(confirmTimer.current)
            confirmTimer.current = setTimeout(() => { setOauthConfirm(undefined) }, 4000)
            return
          }
          setOauthConfirm(undefined)
          try {
            await oauthApi('logout', { name })
            say('ok', t('oauthLogoutDone', { name }))
            await refreshOauth()
            void load()
          } catch (error) {
            say('error', t('oauthLogoutFailed', { message: messageOf(error) }))
          }
        }

        /**
         * Start the shipped manager's own authorization (DSH 0.3.0+). The Host
         * owns the browser callback, so `start` answers an attempt whose
         * `authorizationUrl` is present while it waits for the browser.
         * @param {string} name - server name.
         */
        const startNativeOAuth = async (name) => {
          if (oauthBusy !== undefined) return
          setOauthBusy(name)
          try {
            const data = await oauthApi('authorize', { name })
            const url = data.attempt?.authorizationUrl
            if (typeof url === 'string' && url !== '') window.open(url, '_blank')
            else say('ok', t('oauthPending'))
            void load()
          } catch (error) {
            say('error', t('oauthStartFailed', { message: messageOf(error) }))
          } finally {
            setOauthBusy(undefined)
          }
        }

        /** Cancel one in-flight native authorization attempt. */
        const cancelNativeOAuth = async (name, id) => {
          try {
            await oauthApi('cancel', { name, id })
            void load()
          } catch (error) {
            say('error', messageOf(error))
          }
        }

        /** Sign out of a native authorization, with the same two-step confirm as the own flow. */
        const signOutNativeOAuth = async (name) => {
          if (oauthConfirm !== name) {
            setOauthConfirm(name)
            clearTimeout(confirmTimer.current)
            confirmTimer.current = setTimeout(() => { setOauthConfirm(undefined) }, 4000)
            return
          }
          setOauthConfirm(undefined)
          try {
            await oauthApi('signout', { name })
            say('ok', t('noticeOauthSignedOut', { name }))
            void load()
          } catch (error) {
            say('error', messageOf(error))
          }
        }

        const oauthLabel = (state) => state === 'pending'
          ? t('oauthPending')
          : state === 'authorized'
            ? t('oauthAuthorized')
            : state === 'expired'
              ? t('oauthExpired')
              : state === 'error'
                ? t('oauthFailed')
                : undefined

        const row = (name, entry, registered) => {
          const view = viewByName.get(name)
          const status = statusOf(view, t)
          const probe = probing[name]
          const oauthRef = registered ? undefined : authRefOf(entry)
          const oauthState = oauthRef === undefined ? undefined : oauth[name]
          const oauthFailure = view?.status?.state === 'failed'
            && /401|unauthor|forbidden|auth/i.test(String(view.status.lastError ?? ''))
          // A server whose entry carries `oauth` is authorized by the shipped
          // manager (DSH 0.3.0+); everything below it here is that flow's own
          // progress view, not this plugin's. An entry without `oauth` keeps
          // this plugin's flow, which works on every supported runtime.
          const nativeAttempt = entry?.oauth !== undefined ? view?.authorization : undefined
          const busyPhase = nativeAttempt !== undefined
            && ['starting', 'exchanging', 'committing'].includes(nativeAttempt.phase)
          const oauthControls = !registered && transportOf(entry) === 'streamable-http'
            ? entry?.oauth !== undefined
              ? h('div', { className: 'mcpconn-oauth' },
                nativeAttempt?.phase === 'waiting-browser' && typeof nativeAttempt.authorizationUrl === 'string'
                  ? h(Button, {
                    tone: 'primary',
                    onClick: () => { window.open(nativeAttempt.authorizationUrl, '_blank') },
                  }, t('oauthOpenBrowser'))
                  : null,
                nativeAttempt?.phase === 'waiting-browser'
                  ? h(Button, { onClick: () => { void cancelNativeOAuth(name, nativeAttempt.id) } }, t('cancel'))
                  : null,
                nativeAttempt?.phase === 'authorized'
                  ? h(Button, {
                    tone: 'danger',
                    confirming: oauthConfirm === name,
                    onClick: () => { void signOutNativeOAuth(name) },
                  }, oauthConfirm === name ? t('oauthLogoutConfirm') : t('oauthLogout'))
                  : h(Button, {
                    tone: oauthFailure ? 'primary' : undefined,
                    onClick: () => { void startNativeOAuth(name) },
                    disabled: oauthBusy === name || busyPhase,
                  }, oauthBusy === name ? t('oauthStarting') : nativeAttempt?.phase === 'failed' ? t('oauthRelogin') : t('oauthLogin')),
                typeof nativeAttempt?.lastError === 'string'
                  ? h('span', { className: 'mcpconn-hint' }, nativeAttempt.lastError)
                  : null)
              : h('div', { className: 'mcpconn-oauth' },
                oauthRef === undefined && !hasAuthorizationHeader(entry) && oauthAvailable
                  ? h(Button, {
                    tone: oauthFailure ? 'primary' : undefined,
                    onClick: () => { void startOAuth(name) },
                    disabled: oauthBusy === name,
                    title: t('hintOauth'),
                  }, oauthBusy === name ? t('oauthStarting') : t('oauthLogin'))
                  : null,
                oauthRef !== undefined
                  ? h(Button, {
                    onClick: () => { void startOAuth(name) },
                    disabled: oauthBusy === name,
                  }, oauthBusy === name ? t('oauthStarting') : t('oauthRelogin'))
                  : null,
                oauthRef !== undefined
                  ? h(Button, {
                    tone: 'danger',
                    confirming: oauthConfirm === name,
                    onClick: () => { void logoutOAuth(name) },
                  }, oauthConfirm === name ? t('oauthLogoutConfirm') : t('oauthLogout'))
                  : null,
                oauthState !== undefined && typeof oauthState.error === 'string'
                  ? h('span', { className: 'mcpconn-hint' }, oauthState.error)
                  : null)
            : null
          return h('div', { className: 'mcpconn-row', key: name },
            h('div', { className: 'mcpconn-main' },
              h('div', { className: 'mcpconn-line' },
                h('span', { className: `mcpconn-dot${status.tone === '' ? '' : ` ${status.tone}`}`, 'aria-hidden': 'true' }),
                h('span', { className: 'mcpconn-name' }, name),
                h('span', { className: 'mcpconn-tag' }, registered ? t('pluginProvided') : transportOf(entry) === 'stdio' ? t('transportStdio') : t('transportHttp')),
                registered ? null : h('span', { className: 'mcpconn-tag' }, entry.enabled === false ? t('disabledLabel') : t('enabledLabel'))),
              h('div', { className: 'mcpconn-endpoint', title: endpointOf(entry) }, endpointOf(entry) || '—'),
              h('div', { className: 'mcpconn-status' }, status.text,
                oauthState === undefined
                  ? null
                  : h('span', { className: `mcpconn-oauth-state ${oauthState.state}` }, ` · ${oauthLabel(oauthState.state) ?? t('oauthLogin')}`)),
              probe === undefined ? null : h('div', { className: `mcpconn-probe${probe.pending === true ? '' : probe.ok ? ' ok' : ' bad'}` }, probe.pending === true ? t('testing') : probe.text),
              oauthControls),
            h('div', { className: 'mcpconn-row-actions' },
              registered ? null : h('button', {
                type: 'button', className: 'mcpconn-switch', role: 'switch',
                'aria-checked': String(entry.enabled !== false),
                'aria-label': `${name}: ${entry.enabled === false ? t('disabledLabel') : t('enabledLabel')}`,
                disabled: busy || !state.writable,
                onClick: () => { void toggleServer(name, entry, entry.enabled === false) },
              }),
              h(Button, { onClick: () => { void probeServer(name) }, disabled: probing[name]?.pending === true }, probing[name]?.pending === true ? t('testing') : t('test')),
              h(Button, { onClick: () => { void restartServer(name) }, disabled: restarting[name] === true }, restarting[name] === true ? t('restarting') : t('restart')),
              registered ? null : h(Button, {
                onClick: () => setEditor({ mode: 'edit', name, existing: entry, draft: draftFromEntry(name, entry), error: undefined }),
                disabled: busy || !state.writable,
              }, t('edit')),
              registered ? null : h(Button, {
                tone: 'danger', confirming: confirmRemove === name,
                onClick: () => { void removeServer(name) }, disabled: busy || !state.writable,
              }, confirmRemove === name ? t('removeConfirm') : t('remove'))))
        }

        let body
        if (state.status === 'loading') {
          body = h('div', { className: 'mcpconn-muted' }, t('loading'))
        } else if (state.status === 'unavailable') {
          body = h('div', { className: 'mcpconn-note error' }, t('errUnavailable'))
        } else if (state.status === 'missing') {
          body = h('div', { className: 'mcpconn-note error' }, t('errUnavailable'))
        } else if (state.status === 'error') {
          body = h('div', { className: 'mcpconn-note error' }, t('errLoad', { message: String(state.error ?? '') }), ' ',
            h(Button, { onClick: () => { void load() } }, t('retry')))
        } else if (configuredNames.length === 0 && registeredViews.length === 0) {
          body = editor === null
            ? h('div', { className: 'mcpconn-empty' },
              h('p', { className: 'mcpconn-empty-title' }, t('emptyTitle')),
              h('p', { className: 'mcpconn-empty-desc' }, t('emptyDescription')),
              h(Button, {
                tone: 'primary', disabled: !state.writable,
                onClick: () => setEditor({ mode: 'add', draft: blankDraft(), error: undefined }),
              }, t('add')))
            : null
        } else {
          body = h('div', { className: 'mcpconn-list' },
            configuredNames.map((name) => row(name, state.servers[name], false)),
            registeredViews.map((view) => row(view.name, {}, true)))
        }

        return h('div', { className: 'mcpconn-root' },
          h('style', null, CSS),
          h('div', { className: 'mcpconn-head' },
            h('div', { className: 'mcpconn-head-text' },
              h('h2', { className: 'mcpconn-title' }, t('sectionTitle')),
              h('p', { className: 'mcpconn-desc' }, t('pageDescription'))),
            h('div', { className: 'mcpconn-actions' },
              h(Button, { onClick: () => { void load() }, disabled: busy }, t('refresh')),
              h(Button, {
                tone: 'primary',
                disabled: busy || !state.writable || state.status !== 'ready',
                onClick: () => setEditor({ mode: 'add', draft: blankDraft(), error: undefined }),
              }, t('add')))),
          notice === undefined ? null : h('div', { className: `mcpconn-note${notice.tone === 'error' ? ' error' : ''}`, role: 'status' }, notice.text),
          streamError === undefined ? null : h('div', { className: 'mcpconn-note error' }, t('errStatusUnavailable', { message: streamError })),
          state.writable === false && state.status === 'ready' ? h('div', { className: 'mcpconn-note' }, t('errReadOnly')) : null,
          oauthAvailable === false && oauthCandidate ? h('div', { className: 'mcpconn-note' }, t('oauthUnavailable')) : null,
          editor === null ? null : h('div', { ref: editorRef }, h(ServerEditor, { editor, setEditor, onSave: () => { void saveServer() }, busy, nativeAvailable })),
          body,
          registeredViews.length > 0 ? h('div', { className: 'mcpconn-muted' }, t('registeredNote')) : null)
      }

      ctx.effect(() => ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section',
        id: SECTION_ID,
        order: 18,
        label: () => t('sectionTitle'),
        locale: NS,
      }, Page)), 'mcp-connections: settings page')

      ctx.effect(() => ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
        name: 'settings.section.icon',
        id: SECTION_ID,
        locale: NS,
      }, SectionIcon)), 'mcp-connections: settings nav icon')
    }

    return { inject: ['slots', 'locale', 'remote'], apply }
  },
})
