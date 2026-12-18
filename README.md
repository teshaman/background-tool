# Claude Bridge

A tiny Foundry VTT module plus a zero-dependency MCP server that lets Claude Code run
JavaScript in the GM's browser: read and write flags, call module APIs (Skill Tree,
Item Piles, DAE…), create script macros, and inspect anything Familiar cannot reach.

It follows the same design as the Quick Shop bridge: the module in the GM's browser
opens a WebSocket to `ws://localhost:30311`, where the MCP server on your PC listens.
Nothing is exposed to the network; the server binds to 127.0.0.1 only.

## Parts

| Path | What it is |
|---|---|
| `module.json`, `scripts/claude-bridge.mjs` | The Foundry module (upload this to Forge) |
| `mcp/server.mjs` | The MCP server Claude Code launches (stays on your PC) |

## Install on The Forge

1. Zip the module folder (`claude-bridge-v1.0.0.zip` next to this folder is ready to use).
2. On The Forge: **Setup → Modules → Import Wizard** (or "Install a module from a zip"), upload the zip.
3. In the world: **Manage Modules → enable Claude Bridge**.
4. **Configure Settings → Claude Bridge**: tick **Enable Claude Code bridge**. Port stays 30311.

## Register the MCP server with Claude Code (once)

```
claude mcp add -s user claude-bridge -- node "C:\Users\alexg\Documents\Foundry\Pillars of palor\Foundry Modules\claude-bridge\mcp\server.mjs"
```

Restart Claude Code. The `bridge_status` tool reports whether Foundry is connected.

## Using it from Codex (ChatGPT) as well

The MCP server is plain stdio, so the OpenAI Codex CLI can load it too. In `~/.codex/config.toml`:

```toml
[mcp_servers.claude-bridge]
enabled = true
command = "node"
args = ['C:\Users\alexg\Documents\Foundry\Pillars of palor\claude-bridge\mcp\server.mjs']
```

Only one assistant can hold the bridge at a time: the server binds port 30311 and the Foundry module connects to one port. If Claude Code and Codex are both open, the second server reports the port as busy and its tools explain that; close one of them or give it a different port (`CLAUDE_BRIDGE_PORT` plus the module's port setting). Since 1.0.2 the waiting server retries the port every few seconds and takes it over as soon as the other one exits, so a Claude Code restart no longer leaves the bridge dead for the session.

## Shared token (recommended)

Start the server with `CLAUDE_BRIDGE_TOKEN=<secret>` (add `-e CLAUDE_BRIDGE_TOKEN=<secret>` to the
`claude mcp add` command) and enter the same value in the module's **Shared token** setting. The
setting is stored per browser, so players cannot read it: enter it in the GM browser and, if used, in
the tester browser. Without a token the server prints a warning at start. After a refused token the
module stops retrying until a bridge setting changes.

## Which pages may connect

The server accepts a WebSocket only from a page whose origin is this machine (`localhost`,
`127.0.0.1`), a `https://*.forge-vtt.com` address, or an origin you list yourself, so another website
open in the same browser cannot take over the bridge. For a Foundry served from any other address,
list its origin (scheme, host and port, no path) in either place and restart the assistant:

- environment variable `CLAUDE_BRIDGE_ORIGINS`, comma separated;
- a JSON file `.claude-bridge.json` in your home folder (or the path in `CLAUDE_BRIDGE_CONFIG`):
  `{ "origins": ["http://my-host:30000"] }`.

A refused page is named in the server log and in the "not connected" error of the tools.

## Tools

- `bridge_status` — connection check and world summary
- `run_script` — run a JavaScript function body in the GM client; `return` a value (`as: "tester"` runs it in the player-tester browser)
- `get_document` / `update_document` / `create_document` / `delete_document` — any document by UUID, flags included
- `create_macro` / `update_macro` — script or chat macros

## Player tester (1.1.0)

Some problems only show up for players (missing permissions, buttons a player cannot press, prompts
that never reach them). To test with real player permissions:

1. Create a player user for this purpose (for example `Tester`), with no password, and give it
   ownership of a test character.
2. As GM, open Configure Settings → Claude Bridge and put that user's name (or id) in **Tester user**.
3. On the PC that runs the MCP server, open the world in a second browser or browser profile and
   join as that user.

That browser connects to the same port with the role `tester`. `bridge_status` then reports
`tester.connected: true`, and `run_script` with `as: "tester"` runs the code in that browser instead
of the GM's. Without `as` everything still runs in the GM client. Only the one named user can
connect; every other player's client never opens the socket. Clear the setting to end it: the
tester's browser disconnects at once.

Since 1.1.1 the tester may also be a second GM account (for example `Sub GM`): named in **Tester
user**, it connects as `tester` instead of taking over the GM slot. Tests then run with GM
permissions, so use a player user when the point is to check what players can do. Two GM accounts
with neither named as tester still compete for the single GM slot; keep only one logged in.

Both the module and the MCP server must be 1.1.0 (restart the assistant after updating so it loads
the new `mcp/server.mjs`). An older module keeps working with the new server as the GM client.

## Revoking access

Untick the bridge setting or disable the module. Claude can only reach Foundry while a GM browser
on this machine is connected and the setting is on.

## Compatibility

- Foundry VTT 13–14 (verified 14.365)
- Node 18+ for the MCP server (no npm install needed)
