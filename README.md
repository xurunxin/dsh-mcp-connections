# MCP connections

MCP connection manager for DeepSeek Harness. It puts every MCP server the
shipped `@deepseek-ai/dsh-mcp-manager` governs on one page and exposes the same
operations to the agent.

## Where it lives

- **Settings → MCP connections**: the page lists configured servers and servers
  registered by other plugins, with live connection status and discovered tool
  count. Each configured row can be tested, restarted, enabled or disabled,
  edited, or removed; the page adds a Streamable HTTP or local stdio server.
- **`mcp_connections` tool**: `list`, `add`, `update`, `remove`, `enable`,
  `disable`, `test`, `restart`, `authenticate`, `auth_status`.

Both callers use the same profile state. The page writes the manager's
`servers` map through the Settings service, which keeps revision checks and
configuration inheritance; the tool writes through the same service. Neither
one edits the profile patch directly.

## OAuth

There are two flows, and the entry decides which one a server uses.

### Native (DSH 0.3.0+, recommended)

DSH 0.3.0 gives the shipped manager its own authorization flow: discovery,
dynamic registration, PKCE, the browser callback, refresh, cancel and sign-out.
An entry opts in by carrying `oauth`:

```yaml
servers:
  my-server:
    transport: streamable-http
    url: https://mcp.example.com/mcp
    oauth:
      credentialKey: mcp-client/my-server   # required, unique per server
      clientId: ...                          # optional: skip dynamic registration
      scope: ...                             # optional: defaults to the server challenge
```

The page turns this on with the **原生 OAuth** checkbox in the server editor (or
`mcp_connections` with `action: update` and an `oauth` object). The row then
shows **OAuth 登录** / **打开授权页面** / **取消** / **退出登录** from the
manager's own attempt view. `startAuthorization`, `cancelAuthorization` and
`signOut` are Host-only in DSH, so the page reaches them through this plugin's
authenticated route rather than the Remote.

An entry with `oauth` must not also carry an `Authorization` header — the
manager refuses that combination, and both this page and the tool refuse it
before writing.

### Bundled (DSH 0.2.x, and any entry without `oauth`)

Streamable HTTP servers that predate native support use this plugin's own flow:

1. Save the server, then click **OAuth 登录** on its row (or call
   `mcp_connections` with `action: authenticate` and open the returned URL).
2. The Host discovers the protected-resource and authorization-server
   metadata, registers a public client through dynamic client registration
   (RFC 7591), and opens the authorization-code flow with PKCE (S256) and the
   RFC 8707 `resource` indicator in the browser. If the authorization server
   advertises `offline_access`, it is requested as well so the grant can be
   refreshed without another interactive sign-in.
3. The loopback redirect completes the exchange. The access token is stored in
   the credentials service and the server's `Authorization` header becomes
   `Bearer ${credential:REF}`; the manager reconnects with it.
4. Tokens refresh automatically before expiry. **重新授权** starts a new flow;
   **退出登录** deletes the grant and removes the header.

Requirements and limits of the bundled flow:

- The authorization server must support dynamic client registration (DCR).
  Servers that require a pre-registered client id/secret cannot be connected
  this way — use native OAuth with a `clientId`, or a static `Authorization`
  header.
- The redirect URI is an ephemeral loopback address
  (`http://127.0.0.1:<port>/callback`), as allowed for native clients.
- Sign-out deletes the local grant and header; it does not call the
  authorization server's revocation endpoint.
- The OAuth endpoints are served by this plugin's Host route
  (`/mcp-connections/api`) and are only reachable from the local DSH page.
- The OAuth page flow needs a browser; in a headless profile use
  `authenticate` and open the URL manually.
- The flow refuses an entry that already carries `oauth`; remove the native
  configuration first if you want to go back.

## Requirements

- The profile must compose `@deepseek-ai/dsh-mcp-manager` (the shipped Web and
  Desktop profiles do). Without it the page and the tool report that MCP
  connections are unavailable.
- Writes require a writable profile settings document.
- OAuth additionally needs the `credentials` service (shipped) and the Web or
  Desktop HTTP server that serves the Settings page. Native OAuth additionally
  needs the `authorization` and `webServer` services, which the shipped Web and
  Desktop profiles compose.
- Verified against DSH `0.2.2-rc.5` and `0.3.0-rc.1`; `engines.dsh` is the
  open-ended floor `>=0.2.1`.

## DSH 0.3.0 entry fields

`servers` entries gained two fields in 0.3.0, and both the page and the tool
preserve them instead of rebuilding the entry without them:

| Field | Meaning |
| --- | --- |
| `oauth` | Native authorization configuration (see above). |
| `toolLoading` | `eager` (default) lists the server's tools to every agent; `on-demand` keeps them hidden until an agent loads them. |

An entry written by this plugin never materializes a value nobody chose: an
absent `toolLoading` stays absent and the manager's schema defaults it. The
connection status union also gained `waiting-authorization`, which both surfaces
now name (with the manager's reason) instead of reporting it as unknown.

## Behavior and limits

- A saved change is applied immediately: the manager mounts, rebuilds, or
  unmounts the affected server. Tools from a rebuilt server disappear until its
  next tool sync finishes.
- Servers that other plugins register are listed read-only; test and restart
  still work, and their names are reserved.
- `env` and `headers` values may use `${credential:REF}` templates; resolved
  secrets stay in the credentials provider and are redacted from diagnostics.
- Adding a stdio server runs the entered command on this machine. Only add
  servers and commands you trust.
- A connection test opens a one-shot connection without touching the live
  instance; it reports discovered tool names, the failure stage on error, and
  whether the transport confirmed closure.

## Configuration

The bundle has no configuration of its own; manage servers on the page or with
the tool.

## License

MIT — see [LICENSE](LICENSE).
