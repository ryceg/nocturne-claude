// The realtime helper: a small Node program the mod starts with
// `node -e <REALTIME_HELPER>`. It holds a Socket.IO connection to Nocturne's
// bridge and prints one JSON line per thing the mod cares about. It speaks
// the Engine.IO v4 / Socket.IO v5 wire format by hand over Node's built-in
// WebSocket, so nothing needs installing.
//
// Input (stdin, JSON): { "host": "https://you.example", "token": "<access token>" }
// Output (stdout, one JSON object a line):
//   { "type": "ready", "collections": [...] }   subscribed
//   { "type": "change", "event": "create", "col": "entries" }   data changed
//   { "type": "error", "reason": "..." }        then the helper exits
//
// It uses the Nightscout v3 `/storage` namespace, as AAPS and xDrip+ do:
// connect, then `subscribe` with the OAuth access token and the collections
// wanted. The bridge checks the token against each collection's own read
// endpoint and joins only the rooms it may read; nothing arrives before that.

export const REALTIME_HELPER = String.raw`
const out = o => process.stdout.write(JSON.stringify(o) + "\n");
const fail = reason => { out({ type: "error", reason }); process.exit(2); };
if (typeof WebSocket !== "function") fail("node too old for WebSocket (needs 22+)");
let raw = "";
process.stdin.on("data", d => { raw += d; });
process.stdin.on("end", () => {
  let cfg;
  try { cfg = JSON.parse(raw); } catch { fail("bad input"); }
  const url = new URL("/socket.io/?EIO=4&transport=websocket", cfg.host);
  url.protocol = url.protocol === "http:" ? "ws:" : "wss:";
  const ws = new WebSocket(url);
  const NS = "/storage,";
  const send = s => ws.send(s);
  let ready = false;
  const giveUp = setTimeout(() => { if (!ready) fail("no answer from the bridge"); }, 20000);
  ws.addEventListener("message", ev => {
    const m = String(ev.data);
    if (m === "2") return send("3");
    if (m[0] === "0") return send("40" + NS);
    if (m.startsWith("40" + NS)) {
      return send("42" + NS + "1" + JSON.stringify(["subscribe", { accessToken: cfg.token, collections: ["entries", "devicestatus", "treatments"] }]));
    }
    if (m.startsWith("44" + NS)) return fail("bridge refused the connection: " + m.slice(4 + NS.length - 2, 200));
    if (m.startsWith("43" + NS + "1")) {
      let ack; try { ack = JSON.parse(m.slice(3 + NS.length))[0]; } catch {}
      if (!ack || ack.success === false) return fail("bridge did not accept the token: " + ((ack && ack.message) || "no reason"));
      ready = true; clearTimeout(giveUp);
      return out({ type: "ready", collections: Array.isArray(ack.collections) ? ack.collections : null });
    }
    if (m.startsWith("42" + NS)) {
      let msg; try { msg = JSON.parse(m.slice(2 + NS.length)); } catch { return; }
      if (!Array.isArray(msg) || !["create", "update", "delete"].includes(msg[0])) return;
      const data = msg[1] || {};
      return out({ type: "change", event: msg[0], col: typeof data.colName === "string" ? data.colName : null });
    }
    if (m === "41" + NS) return fail("bridge closed the subscription");
  });
  ws.addEventListener("close", ev => fail("socket closed (" + ev.code + ")"));
  ws.addEventListener("error", () => fail("socket error"));
});
`
