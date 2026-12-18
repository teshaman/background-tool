/**
 * Claude Bridge — Foundry side.
 *
 * When enabled, the GM's browser opens a WebSocket to a Claude Bridge MCP server
 * running on the same machine (ws://localhost:<port>). The server forwards
 * requests from Claude Code; this module runs them in the GM client and replies.
 *
 * A GM client connects with the role "gm". Since 1.1.0 one named user (the
 * "Tester user" setting) may connect too, with the role "tester", so scripts can be
 * run in a second browser: with real player permissions for a player user, or with
 * GM permissions for a second GM account (1.1.1). Every other player never connects.
 * Disable the setting (or the module) to cut access.
 */

const MOD = "claude-bridge";
const LOG = "Claude Bridge |";

let socket = null;
let reconnectTimer = null;
let backoff = 2000;
let everConnected = false;
let stopping = false;
let authFailed = false;            // the server refused the token: no retry until a setting changes
const running = new Map();         // request id -> AbortController of a script still running

/* -------------------------------------------- */
/*  Settings                                    */
/* -------------------------------------------- */

Hooks.once("init", () => {
  game.settings.register(MOD, "enabled", {
    name: "Enable Claude Code bridge",
    hint: "Connect this GM browser to the Claude Bridge MCP server on localhost. Only the GM's client ever connects.",
    scope: "world",
    config: true,
    type: Boolean,
    default: false,
    onChange: () => restart()
  });
  game.settings.register(MOD, "port", {
    name: "Bridge port",
    hint: "Must match the port the MCP server listens on (default 30311).",
    scope: "world",
    config: true,
    type: Number,
    default: 30311,
    onChange: () => restart()
  });
  game.settings.register(MOD, "token", {
    name: "Shared token (optional)",
    hint: "If the MCP server was started with CLAUDE_BRIDGE_TOKEN set, enter the same value here. Stored in this browser only, so players cannot read it; enter it again in every browser that connects (GM and tester).",
    scope: "client",
    config: true,
    type: String,
    default: "",
    onChange: () => restart()
  });
  game.settings.register(MOD, "testerUser", {
    name: "Tester user (optional)",
    hint: "Name or id of ONE user that may also connect to the bridge (role \"tester\"), so the assistant can test things in a second browser. Use a player user to test with real player permissions; a second GM account works too, but then tests run with GM permissions. That user's browser must run on the same machine as the MCP server. Leave empty to keep the bridge GM-only.",
    scope: "world",
    config: true,
    type: String,
    default: "",
    onChange: () => restart()
  });
  game.settings.register(MOD, "notify", {
    name: "Show connection notifications",
    scope: "client",
    config: true,
    type: Boolean,
    default: true
  });
});

Hooks.once("ready", () => {
  const mod = game.modules.get(MOD);
  mod.api = { connect, disconnect, restart, status, isConnected, role };
  globalThis.claudeBridge = mod.api;
  if (role()) connect();
});

/* -------------------------------------------- */
/*  Connection                                  */
/* -------------------------------------------- */

function notify(message, level = "info") {
  console.log(LOG, message);
  if (game.settings.get(MOD, "notify")) ui.notifications[level](`Claude Bridge: ${message}`);
}

/** The role this client may connect with: "gm", "tester" or null (never connects). */
function role() {
  const user = game.user;
  if (!user) return null;
  // The tester setting wins over the GM check, so a second GM account (e.g. "Sub GM")
  // named there connects as "tester" instead of fighting the main GM for the gm slot.
  const tester = String(game.settings.get(MOD, "testerUser") ?? "").trim();
  if (tester && (user.id === tester || user.name.toLowerCase() === tester.toLowerCase())) return "tester";
  if (user.isGM) return "gm";
  return null;
}

function isConnected() {
  return socket?.readyState === WebSocket.OPEN;
}

function status() {
  return {
    enabled: game.settings.get(MOD, "enabled"),
    role: role(),
    port: game.settings.get(MOD, "port"),
    connected: isConnected(),
    readyState: socket?.readyState ?? null
  };
}

function connect() {
  const myRole = role();
  if (!myRole) return;
  if (!game.settings.get(MOD, "enabled")) return;
  if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) return;
  clearTimeout(reconnectTimer);
  stopping = false;

  const url = `ws://localhost:${game.settings.get(MOD, "port")}`;
  let ws;
  try {
    ws = socket = new WebSocket(url);
  } catch (err) {
    console.warn(LOG, "could not open socket", err);
    scheduleReconnect();
    return;
  }

  ws.addEventListener("open", () => {
    if (socket !== ws) return;
    backoff = 2000;
    everConnected = true;
    send({
      type: "hello",
      role: myRole,
      isGM: game.user.isGM,
      userId: game.user.id,
      token: game.settings.get(MOD, "token") || null,
      module: game.modules.get(MOD)?.version ?? "?",
      world: game.world.id,
      worldTitle: game.world.title,
      system: game.system.id,
      systemVersion: game.system.version,
      core: game.version,
      user: game.user.name
    });
    notify(`connected to ${url}`);
  });

  ws.addEventListener("message", (event) => { if (socket === ws) handleMessage(event.data); });

  ws.addEventListener("close", () => {
    // A socket that restart() already replaced must not wipe its successor.
    if (socket !== ws) return;
    const wasOpen = everConnected;
    socket = null;
    abortRunning();
    if (stopping) return;
    everConnected = false;
    if (authFailed) {
      notify("not retrying until the Shared token (or another bridge setting) changes", "warn");
      return;
    }
    if (wasOpen) notify("disconnected — will retry", "warn");
    scheduleReconnect();
  });

  ws.addEventListener("error", () => {
    /* the close event follows and handles reconnection */
  });
}

function disconnect() {
  stopping = true;
  clearTimeout(reconnectTimer);
  if (socket) {
    try { socket.close(); } catch (_) { /* ignore */ }
  }
  socket = null;
  everConnected = false;
  abortRunning();
}

function abortRunning() {
  for (const controller of running.values()) controller.abort();
  running.clear();
}

function restart() {
  // Always drop the socket first: a player who was just removed as tester must disconnect.
  disconnect();
  authFailed = false;
  if (role() && game.settings.get(MOD, "enabled")) setTimeout(connect, 250);
}

function scheduleReconnect() {
  if (stopping || authFailed || !role() || !game.settings.get(MOD, "enabled")) return;
  clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(connect, backoff);
  backoff = Math.min(backoff * 2, 30000);
}

function send(payload) {
  if (!isConnected()) return false;
  socket.send(JSON.stringify(payload));
  return true;
}

/* -------------------------------------------- */
/*  Request handling                            */
/* -------------------------------------------- */

const ops = {
  async ping() {
    return {
      pong: true,
      world: game.world.id,
      user: game.user.name,
      role: role(),
      isGM: game.user.isGM,
      scene: canvas?.scene?.name ?? null,
      paused: game.paused,
      time: Date.now()
    };
  },

  /**
   * Run arbitrary JavaScript in this client (GM or tester). `args` is passed through as a plain object;
   * `signal` is an AbortSignal that fires when the server gave up waiting (timeout) or the bridge closed.
   */
  async eval({ code, args } = {}, signal) {
    if (typeof code !== "string" || !code.trim()) throw new Error("eval: 'code' must be a non-empty string");
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
    const fn = new AsyncFunction("game", "canvas", "ui", "foundry", "CONFIG", "CONST", "args", "signal", code);
    return fn(game, canvas, ui, foundry, CONFIG, CONST, args ?? {}, signal);
  }
};

async function handleMessage(raw) {
  let msg;
  try {
    msg = JSON.parse(raw);
  } catch (_) {
    console.warn(LOG, "ignoring non-JSON message");
    return;
  }

  if (msg.type === "welcome") {
    console.log(LOG, "server accepted connection", msg);
    return;
  }
  if (msg.type === "error") {
    // A refused token stays refused: stop reconnecting (and toasting) until restart() runs on a setting change.
    if (msg.code === "auth" || /token/i.test(String(msg.message ?? ""))) authFailed = true;
    notify(msg.message ?? "server error", "error");
    return;
  }
  if (msg.type === "cancel") {
    running.get(msg.id)?.abort();
    running.delete(msg.id);
    return;
  }
  if (msg.id === undefined || !msg.op) return;

  const started = Date.now();
  const controller = new AbortController();
  running.set(msg.id, controller);
  try {
    const op = ops[msg.op];
    if (!op) throw new Error(`Unknown op '${msg.op}'`);
    const result = await op(msg.params ?? {}, controller.signal);
    if (controller.signal.aborted) return;   // the server stopped waiting; do not ship the result
    const plain = toPlain(result);
    // The server only shows `maxChars` characters: cut an oversized result here, not after sending all of it.
    const limit = Number(msg.maxChars);
    if (Number.isFinite(limit) && limit > 0) {
      const text = JSON.stringify(plain) ?? "null";
      if (text.length > limit) {
        send({ id: msg.id, ok: true, truncated: true, text: text.slice(0, limit), fullLength: text.length, ms: Date.now() - started });
        return;
      }
    }
    send({ id: msg.id, ok: true, result: plain, ms: Date.now() - started });
  } catch (err) {
    if (controller.signal.aborted) return;
    console.error(LOG, `op ${msg.op} failed`, err);
    send({
      id: msg.id,
      ok: false,
      error: `${err?.name ?? "Error"}: ${err?.message ?? String(err)}`,
      stack: String(err?.stack ?? "").slice(0, 4000),
      ms: Date.now() - started
    });
  } finally {
    running.delete(msg.id);
  }
}

/* -------------------------------------------- */
/*  Serialisation                               */
/* -------------------------------------------- */

/**
 * Convert an arbitrary value into JSON-safe data.
 * Documents become their source data (flags included); collections become arrays.
 */
function toPlain(value, depth = 0, seen = new WeakSet()) {
  if (value === null || value === undefined) return value ?? null;
  const t = typeof value;
  if (t === "string" || t === "boolean") return value;
  if (t === "number") return Number.isFinite(value) ? value : String(value);
  if (t === "bigint") return value.toString();
  if (t === "function" || t === "symbol") return undefined;
  if (depth > 16) return "[max depth]";
  if (seen.has(value)) return "[circular]";

  if (value instanceof Date) return value.toISOString();
  if (typeof value.toObject === "function" && (value.documentName || value.schema)) {
    try { return toPlain(value.toObject(), depth + 1, seen); } catch (_) { /* fall through */ }
  }
  if (typeof value.toJSON === "function" && !Array.isArray(value)) {
    try { return toPlain(value.toJSON(), depth + 1, seen); } catch (_) { /* fall through */ }
  }
  if (value instanceof Map) {
    seen.add(value);
    return Array.from(value.values()).map((v) => toPlain(v, depth + 1, seen));
  }
  if (value instanceof Set) {
    seen.add(value);
    return Array.from(value).map((v) => toPlain(v, depth + 1, seen));
  }
  if (Array.isArray(value)) {
    seen.add(value);
    return value.map((v) => toPlain(v, depth + 1, seen));
  }
  if (t === "object") {
    seen.add(value);
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      const p = toPlain(v, depth + 1, seen);
      if (p !== undefined) out[k] = p;
    }
    return out;
  }
  return String(value);
}
