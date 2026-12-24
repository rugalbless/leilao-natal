import { DurableObject } from "cloudflare:workers";
import { renderSVG } from "uqr";
import { apply, newState, RuleError, sameName, view } from "../public/core.js";

const LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ";
const KEEP_MS = 14 * 24 * 60 * 60 * 1000;
const json = (data, status = 200) => Response.json(data, { status });
const isToken = (t) => typeof t === "string" && /^[a-z0-9]{20,64}$/.test(t);

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/salas" && request.method === "POST") {
      const body = await request.json().catch(() => null);
      if (!body || !isToken(body.token)) return json({ error: "Pedido inválido." }, 400);
      for (let i = 0; i < 8; i++) {
        const code = Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => LETTERS[b % LETTERS.length]).join("");
        const r = await env.SALA.get(env.SALA.idFromName(code)).create(body.config ?? {}, body.token);
        if (r.error) return json(r, 400);
        if (r.ok) return json({ code });
      }
      return json({ error: "Tente de novo." }, 503);
    }

    const [, kind, code] = url.pathname.match(/^\/api\/(ws|qr)\/([A-Z]{4})$/) ?? [];
    if (kind === "qr") {
      return new Response(renderSVG(`${url.origin}/${code}`, { border: 2 }), {
        headers: { "content-type": "image/svg+xml", "cache-control": "public, max-age=604800" },
      });
    }
    if (kind === "ws" && request.headers.get("upgrade") === "websocket") {
      return env.SALA.get(env.SALA.idFromName(code)).fetch(request);
    }
    return json({ error: "Não encontrado." }, 404);
  },
};

export class Sala extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    // O "ping" é respondido sem acordar o objeto, o que mantém tudo no plano gratuito.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    ctx.blockConcurrencyWhile(async () => {
      // { state, narrator: token, tokens: { token: idDaPessoa }, done: [ids de ações já aplicadas] }
      this.room = (await ctx.storage.get("room")) ?? null;
    });
  }

  async create(config, token) {
    if (this.room) return { ok: false };
    try {
      this.room = { state: newState(config), narrator: token, tokens: {}, done: [] };
    } catch (e) {
      if (e instanceof RuleError) return { error: e.message };
      throw e;
    }
    await this.save();
    return { ok: true };
  }

  async save() {
    await this.ctx.storage.put("room", this.room);
    const alarm = await this.ctx.storage.getAlarm();
    if (!alarm || alarm < Date.now() + KEEP_MS / 2) await this.ctx.storage.setAlarm(Date.now() + KEEP_MS);
  }

  async alarm() {
    for (const ws of this.ctx.getWebSockets()) ws.close(4004, "encerrado");
    await this.ctx.storage.deleteAll();
    this.room = null;
  }

  fetch() {
    if (this.ctx.getWebSockets().length >= 400) return json({ error: "Cheio." }, 503);
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  who(ws) {
    const token = ws.deserializeAttachment()?.token;
    if (!token) return null;
    if (token === this.room.narrator) return "narrador";
    return Object.hasOwn(this.room.tokens, token) ? this.room.tokens[token] : "visita";
  }

  sendState(ws, ack) {
    const who = this.who(ws);
    if (!who) return;
    const s = view(this.room.state, who);
    if (who === "narrador") {
      const linked = new Set(Object.values(this.room.tokens));
      s.people = s.people.map((p) => ({ ...p, linked: linked.has(p.id) }));
    }
    ws.send(JSON.stringify({ t: "s", s, who, ack }));
  }

  async webSocketMessage(ws, raw) {
    if (typeof raw !== "string" || raw.length > 2000) return;
    let m;
    try {
      m = JSON.parse(raw);
    } catch {
      return;
    }
    if (!m || typeof m !== "object") return;
    if (!this.room) {
      ws.send('{"t":"gone"}');
      return ws.close(4004, "não existe");
    }
    if (m.t === "hi" && isToken(m.token)) {
      ws.serializeAttachment({ token: m.token });
      return this.sendState(ws);
    }
    const who = this.who(ws);
    if (m.t !== "do" || !who || typeof m.id !== "string" || m.id.length > 30 || !m.a || typeof m.a !== "object") return;

    // A mesma ação pode chegar de novo depois de uma queda de internet: confirma sem repetir.
    const doneId = `${who === "narrador" ? "n" : ws.deserializeAttachment().token.slice(0, 8)}:${m.id}`;
    if (this.room.done.includes(doneId)) return this.sendState(ws, m.id);

    try {
      if (m.a.type === "join") this.join(ws, who, m.a);
      else if (m.a.type === "release" && who === "narrador") this.release(m.a.p);
      else {
        this.room.state = apply(this.room.state, m.a, who);
        if (m.a.type === "removePerson") this.release(m.a.p);
      }
    } catch (e) {
      if (!(e instanceof RuleError)) console.error(e);
      const msg = e instanceof RuleError ? e.message : "Algo deu errado. Tente de novo.";
      return ws.send(JSON.stringify({ t: "no", id: m.id, msg }));
    }
    this.room.done = [...this.room.done.slice(-499), doneId];
    await this.save();
    for (const other of this.ctx.getWebSockets()) {
      try {
        this.sendState(other, other === ws ? m.id : undefined);
      } catch {
        // Conexão morta: o celular reconecta e recebe o estado inteiro.
      }
    }
  }

  join(ws, who, a) {
    if (who === "narrador") throw new RuleError("Este aparelho já é o do narrador.");
    if (who !== "visita") return;
    const { token } = ws.deserializeAttachment();
    const s = this.room.state;
    const known = s.people.find((p) => sameName(p.name, String(a.name ?? "").replace(/\s+/g, " ").trim()));
    if (known) {
      // Nome cadastrado pelo narrador (ou liberado por ele) ainda sem celular: assume o lugar.
      if (Object.values(this.room.tokens).includes(known.id)) {
        throw new RuleError(`${known.name} já entrou. Se é você em outro celular, peça ao narrador para liberar.`);
      }
      this.room.tokens[token] = known.id;
      return;
    }
    const id = crypto.randomUUID().replaceAll("-", "").slice(0, 10);
    this.room.state = apply(s, { type: "addPerson", id, name: a.name, total: s.ownMoney ? (a.total ?? "") : undefined }, "narrador");
    this.room.tokens[token] = id;
  }

  release(pid) {
    for (const [t, id] of Object.entries(this.room.tokens)) if (id === pid) delete this.room.tokens[t];
  }

  webSocketClose(ws, code) {
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code);
    } catch {
      // Já fechada.
    }
  }
}
