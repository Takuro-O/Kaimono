/* Kaimono 同期用リレー（Cloudflare Worker + Durable Object）
   - 中身はクライアント側で AES-GCM 暗号化済みの文字列。ここでは読めない・読まない。
   - 部屋（topic）ごとに Durable Object を1つ持ち、受け取った暗号文を連番つきで保存して全員に配る。
   - 後から参加した端末は「since=最後に受け取った連番」を送れば、抜けた分だけ受け取れる。
   - 接続できるのは ALLOWED_ORIGINS に書いたサイトのページだけ（他サイトからの悪用を防ぐ）。 */
import { DurableObject } from "cloudflare:workers";

const TOPIC_RE = /^kaimono-[0-9a-f]{40}$/;
const MAX_MSG = 16384;          // 1メッセージの最大文字数
const KEEP_MS = 30 * 864e5;     // 保存期間
const KEEP_MAX = 3000;          // 保存件数の上限
const RATE_N = 60, RATE_MS = 10000; // 10秒に60件まで

const CORS = { "access-control-allow-origin": "*" };

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const m = url.pathname.match(/^\/ws\/([^/]+)$/);
    if (!m) return new Response("kaimono relay", { headers: { "content-type": "text/plain", ...CORS } });
    if (!TOPIC_RE.test(m[1])) return new Response("bad topic", { status: 400 });
    if (req.headers.get("Upgrade") !== "websocket") return new Response("expected websocket", { status: 426 });
    const allowed = String(env.ALLOWED_ORIGINS || "").split(",").map(s => s.trim()).filter(Boolean);
    if (!allowed.includes(req.headers.get("Origin") || "")) return new Response("forbidden", { status: 403 });
    return env.ROOM.getByName(m[1]).fetch(req);
  },
};

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec("CREATE TABLE IF NOT EXISTS log(seq INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, data TEXT NOT NULL)");
    this.hits = [];
    this.n = 0;
    // 生存確認（ping→pong）は眠っているオブジェクトを起こさずに返す
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  async fetch() {
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  maxSeq() {
    const r = this.sql.exec("SELECT COALESCE(MAX(seq),0) AS s FROM log").one();
    return r.s;
  }

  async webSocketMessage(ws, raw) {
    if (typeof raw !== "string" || raw.length > MAX_MSG + 256) return;
    let p;
    try { p = JSON.parse(raw); } catch { return; }
    if (!p || typeof p !== "object") return;

    if (p.t === "sync") {
      const max = this.maxSeq();
      let since = Math.floor(+p.since) || 0;
      if (since < 0 || since > max) since = 0; // 保存先が作り直されていたら最初から
      const rows = this.sql.exec("SELECT seq,data FROM log WHERE seq>? ORDER BY seq", since).toArray();
      for (const r of rows) ws.send(JSON.stringify({ t: "m", seq: r.seq, data: r.data }));
      ws.send(JSON.stringify({ t: "ready", seq: max, full: since === 0 }));
      return;
    }

    if (p.t === "pub") {
      if (typeof p.data !== "string" || !p.data || p.data.length > MAX_MSG) {
        ws.send(JSON.stringify({ t: "nack", id: p.id, reason: "bad" }));
        return;
      }
      const now = Date.now();
      this.hits = this.hits.filter(x => now - x < RATE_MS);
      if (this.hits.length >= RATE_N) {
        ws.send(JSON.stringify({ t: "nack", id: p.id, reason: "rate" }));
        return;
      }
      this.hits.push(now);
      const seq = this.sql.exec("INSERT INTO log(ts,data) VALUES(?,?) RETURNING seq", now, p.data).one().seq;
      if (++this.n % 50 === 1) {
        this.sql.exec("DELETE FROM log WHERE ts<? OR seq<=?", now - KEEP_MS, seq - KEEP_MAX);
      }
      const msg = JSON.stringify({ t: "m", seq, data: p.data });
      for (const other of this.ctx.getWebSockets()) {
        if (other !== ws) { try { other.send(msg); } catch {} }
      }
      ws.send(JSON.stringify({ t: "ack", id: p.id, seq }));
    }
  }

  async webSocketClose(ws, code) {
    try { ws.close(code >= 1000 && code < 5000 && ![1004, 1005, 1006, 1015].includes(code) ? code : 1000); } catch {}
  }

  async webSocketError(ws) {
    try { ws.close(1011); } catch {}
  }
}
