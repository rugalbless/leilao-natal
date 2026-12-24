import { apply, high, left, minBid, MODES, RuleError, spent } from "./core.js";
import { art } from "./art.js";

const app = document.getElementById("app");
const toastEl = document.getElementById("toast");
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const R = (n) => `N$ ${Number(n).toLocaleString("pt-BR")}`;
const newId = (bytes = 8) => Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, "0")).join("");
const int = (v) => (String(v ?? "").trim() === "" ? "" : Number(String(v).replace(/\./g, "")));

const store = {
  get(k) {
    try {
      return JSON.parse(localStorage.getItem(k));
    } catch {
      return null;
    }
  },
  set(k, v) {
    try {
      localStorage.setItem(k, JSON.stringify(v));
    } catch {
      // Sem espaço ou navegação privada: segue só na memória.
    }
  },
};

let toastTimer;
function toast(msg) {
  toastEl.textContent = msg;
  toastEl.className = "show";
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toastEl.className = ""), 5000);
}

/* ---------- Tela: atualiza só o que mudou, sem apagar o que a pessoa está digitando ---------- */

function morph(from, to) {
  if (from.nodeType !== to.nodeType || from.nodeName !== to.nodeName || from.id !== to.id) return from.replaceWith(to);
  if (from.nodeType !== 1) {
    if (from.data !== to.data) from.data = to.data;
    return;
  }
  for (const { name } of [...from.attributes]) {
    if (!to.hasAttribute(name) && !(from.nodeName === "DETAILS" && name === "open")) from.removeAttribute(name);
  }
  for (const { name, value } of [...to.attributes]) {
    if (from.getAttribute(name) === value) continue;
    from.setAttribute(name, value);
    if (name === "value" && from !== document.activeElement) from.value = value;
  }
  morphChildren(from, to);
}
function morphChildren(from, to) {
  const olds = [...from.childNodes];
  const news = [...to.childNodes];
  news.forEach((n, i) => (olds[i] ? morph(olds[i], n) : from.append(n)));
  olds.slice(news.length).forEach((n) => n.remove());
}
function show(html) {
  const t = document.createElement("template");
  t.innerHTML = html;
  morphChildren(app, t.content);
}

/* ---------- Sala: conexão, fila de ações e estado ---------- */

const code = location.pathname.match(/^\/([a-z]{4})\/?$/i)?.[1].toUpperCase() ?? null;
let device = store.get("aparelho");
if (!device) store.set("aparelho", (device = newId(16)));

const key = `sala:${code}`;
const saved = store.get(key) ?? {};
const room = {
  token: saved.token ?? device,
  base: saved.base ?? null, // último estado confirmado pelo servidor
  who: saved.who ?? null,
  queue: saved.queue ?? [], // ações ainda não confirmadas
  online: false,
  gone: false,
};
const ui = { tab: "leilao", bid: null, qr: false, mode: "celular", ownMoney: false };

const linkToken = location.hash.match(/^#n=([a-z0-9]{20,64})$/)?.[1];
if (code && linkToken) {
  if (linkToken !== room.token) Object.assign(room, { token: linkToken, base: null, who: null, queue: [] });
  history.replaceState(null, "", `/${code}`);
}
const save = () => store.set(key, { token: room.token, base: room.base, who: room.who, queue: room.queue });

// No modo "Narrador marca" só ele mexe no leilão, então tudo vale na hora, mesmo sem internet.
// Nos outros modos a venda e a abertura dos envelopes esperam o servidor, porque pode ter lance a caminho.
const waits = (s, a) => a.type === "release" || a.type === "join" || (s.mode !== "narrador" && (a.type === "sell" || a.type === "reveal"));

function current() {
  let s = room.base;
  if (!s || room.who !== "narrador") return s;
  for (const { a } of room.queue) {
    if (waits(s, a)) continue;
    try {
      s = apply(s, a, "narrador");
      // O servidor manda só quem já enviou envelope; aqui soma os que o narrador acabou de marcar.
      if (s.cur) s.cur.sent = [...new Set([...(s.cur.sent ?? []), ...Object.keys(s.cur.sealed)])];
    } catch {
      // Já aplicada ou recusada: vale o que o servidor disser.
    }
  }
  return s;
}

function act(a) {
  if (room.who === "narrador") {
    const s = current();
    if (!waits(s, a)) {
      try {
        apply(s, a, "narrador");
      } catch (e) {
        toast(e instanceof RuleError ? e.message : "Algo deu errado.");
        return false;
      }
    }
  }
  const entry = { id: newId(), a };
  room.queue.push(entry);
  save();
  if (room.online) send(entry);
  render();
  return true;
}

let ws;
let tries = 0;
let retry;
let lastSeen = 0;
const send = ({ id, a }) => ws.send(JSON.stringify({ t: "do", id, a }));

function connect() {
  clearTimeout(retry);
  if (room.gone) return;
  const sock = (ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/ws/${code}`));
  // Em rede ruim a conexão pode ficar pendurada: desiste e tenta outra.
  const giveUp = setTimeout(() => drop(sock), 12000);
  sock.onopen = () => sock.send(JSON.stringify({ t: "hi", token: room.token }));
  sock.onmessage = (e) => {
    if (sock !== ws) return;
    lastSeen = Date.now();
    if (e.data === "pong") return;
    clearTimeout(giveUp);
    const m = JSON.parse(e.data);
    if (m.t === "gone") {
      room.gone = true;
      return render();
    }
    if (m.t === "no") {
      room.queue = room.queue.filter((q) => q.id !== m.id);
      toast(m.msg);
    } else if (m.t === "s") {
      room.base = m.s;
      if (m.s.cur) ui.lastItem = m.s.cur.item;
      room.who = m.who;
      if (m.ack) room.queue = room.queue.filter((q) => q.id !== m.ack);
      if (!room.online) {
        room.online = true;
        tries = 0;
        room.queue.forEach(send);
      }
    }
    save();
    render();
  };
  sock.onclose = () => {
    clearTimeout(giveUp);
    drop(sock);
  };
}
function drop(sock) {
  if (sock !== ws) return;
  ws = null;
  room.online = false;
  sock.close();
  if (room.gone) return;
  retry = setTimeout(connect, Math.min(8000, 500 * 2 ** tries++) * (0.7 + Math.random() * 0.6));
  render();
}
function wake() {
  if (!code || room.gone) return;
  if (ws?.readyState === 1) check();
  else if (!ws) {
    tries = 0;
    connect();
  }
}
// Confere se a conexão está viva de verdade; se não responder em 6 s, reconecta.
function check() {
  const sock = ws;
  if (sock?.readyState !== 1) return;
  const asked = Date.now();
  sock.send("ping");
  setTimeout(() => lastSeen < asked && drop(sock), 6000);
}

/* ---------- Telas ---------- */

const modeHelp = {
  celular: "Cada um dá o lance no próprio celular.",
  narrador: "O pessoal fala o lance e você marca. Funciona até se a internet cair.",
  envelope: "Cada um manda um valor secreto. Você abre todos e o maior leva. Ninguém perde por ter internet lenta.",
};

const modeFields = (mode, ownMoney) => `
  <fieldset><legend>Como vão ser os lances</legend>
    ${Object.entries(MODES).map(([k, name]) => `<label class="option"><input type="radio" name="mode" value="${k}" ${k === mode ? "checked" : ""}><span>${name}<small>${modeHelp[k]}</small></span></label>`).join("")}
  </fieldset>
  <fieldset><legend>Quanto cada um tem</legend>
    <label class="option"><input type="radio" name="own" value="" ${ownMoney ? "" : "checked"}><span>Todos começam com o mesmo valor<small>Você ainda pode mudar o de cada pessoa.</small></span></label>
    <label class="option"><input type="radio" name="own" value="1" ${ownMoney ? "checked" : ""}><span>Cada um diz quanto tem ao entrar<small>Você vê e pode corrigir.</small></span></label>
  </fieldset>`;

const configFields = (c) => `
  <label>Nome do leilão<input name="title" maxlength="40" required value="${esc(c.title)}"></label>
  ${modeFields(c.mode, c.ownMoney)}
  <label>Valor inicial<small>Em natalinos (N$), o dinheiro de mentirinha do leilão.</small><input name="initial" inputmode="numeric" required value="${c.initial}"></label>
  <label>Aumento mínimo<small>Quanto um lance precisa passar do anterior.</small><input name="step" inputmode="numeric" required value="${c.step}"></label>`;

const readConfig = (f) => ({ title: f.get("title"), mode: f.get("mode"), ownMoney: !!f.get("own"), initial: int(f.get("initial")), step: int(f.get("step")) });

function homeView() {
  const mine = store.get("meus") ?? [];
  return `${art.lights}${art.scene}<header><h1>Leilão de Natal</h1></header>
  <form data-do="enter">
    <label>Código do leilão<input name="code" maxlength="4" autocomplete="off" autocapitalize="characters" placeholder="ABCD" required></label>
    <button class="main wide">Entrar</button>
  </form>
  ${mine.length ? `<h2>Leilões que você narra</h2><ul>${mine.map((m) => `<li><span class="grow">${esc(m.title)}<small>${m.code}</small></span><button data-do="goto" data-code="${m.code}">Abrir</button></li>`).join("")}</ul>` : ""}
  <h2>Sou o narrador</h2>
  <details><summary>Criar um leilão</summary>
    <form data-do="create">${configFields({ title: "Leilão de Natal", mode: "celular", initial: 1000, step: 10 })}
    <button class="main wide">Criar leilão</button></form>
  </details>`;
}

const header = (s) => {
  const n = room.queue.length;
  const label = room.online ? (n ? "Enviando…" : "Conectado") : "Sem conexão";
  return `${art.lights}<header><h1>${esc(s.title)}</h1><span class="net ${room.online ? "" : "off"}">${label}</span></header>`;
};
const nameOf = (s, id) => esc(s.people.find((p) => p.id === id)?.name ?? "Alguém");
const calls = ["", "Dou-lhe uma…", "Dou-lhe duas…"];

function nowCard(s) {
  const it = s.items.find((i) => i.id === s.cur.item);
  const h = high(s);
  const sealed = s.mode === "envelope" && !s.cur.revealed;
  let body;
  if (sealed) body = `<p class="amount">${s.cur.sent.length}</p><p class="leader">${s.cur.sent.length === 1 ? "envelope recebido" : "envelopes recebidos"}</p><p class="muted">Lance mínimo ${R(it.start)}</p>`;
  else if (h) body = `<p class="amount">${R(h.amount)}</p><p class="leader">${nameOf(s, h.p)}</p>${s.cur.tie ? `<p class="muted">Deu empate e o sorteio decidiu.</p>` : ""}`;
  else body = `<p class="amount">${R(it.start)}</p><p class="muted">Lance inicial. Ninguém deu lance ainda.</p>`;
  return `<section class="now" aria-live="polite"><h1>${esc(it.name)}</h1>${body}${s.cur.call ? `<p class="call">${calls[s.cur.call]}</p>` : ""}</section>`;
}

const envelopes = (s) => `<h2>Envelopes</h2><ul>${[...s.cur.hist].reverse().map((b) => `<li><span class="grow">${nameOf(s, b.p)}</span><span class="num">${R(b.amount)}</span></li>`).join("")}</ul>`;

function soldList(s, narrator) {
  const sold = s.items.filter((i) => i.status === "vendido");
  if (!sold.length) return "";
  return `<h2>Já arrematados</h2><ul>${sold.map((i) => `<li><span class="grow">${esc(i.name)}<small>${nameOf(s, i.winner)}</small></span><span class="num">${R(i.price)}</span>${narrator ? `<button class="link red" data-do="undoSale" data-item="${i.id}">Desfazer</button>` : ""}</li>`).join("")}</ul>`;
}

/* Participante */

function guestView(s) {
  const me = s.people.find((p) => p.id === room.who);
  if (!me) {
    const joining = room.queue.some((q) => q.a.type === "join");
    return `${header(s)}${s.cur ? "" : art.scene}
    <form data-do="join">
      <label>Seu nome<input name="name" maxlength="24" autocomplete="given-name" required></label>
      ${s.ownMoney ? `<label>Quanto você vai ter para gastar?<input name="total" inputmode="numeric" required></label>` : `<p class="muted">Você começa com ${R(s.initial)}.</p>`}
      <button class="main wide big" ${joining ? "disabled" : ""}>${joining ? "Entrando…" : "Participar"}</button>
      ${joining && !room.online ? `<p class="center">Sem conexão. Você entra sozinho assim que ela voltar.</p>` : ""}
    </form>${s.cur ? `<h2>Em leilão agora</h2>${nowCard(s)}` : ""}${soldList(s)}`;
  }
  const money = left(s, me);
  const mine = s.items.filter((i) => i.winner === me.id);
  const last = s.items.find((i) => i.id === ui.lastItem);
  const justWon = last?.winner === me.id;
  return `${header(s)}
  <div class="row"><span class="grow">${esc(me.name)}</span><span>Você tem <b class="num">${R(money)}</b></span></div>
  <div style="height:16px"></div>
  ${s.cur ? nowCard(s) + bidBox(s, me, money) : `<section class="now">${justWon ? art.snowman : art.gift}${justWon ? `<p class="leader">Você arrematou ${esc(last.name)}!</p>` : "<h1>Aguarde o narrador</h1>"}<p class="muted">O próximo prêmio aparece aqui quando o narrador abrir.</p></section>`}
  ${s.cur?.revealed ? envelopes(s) : ""}
  ${mine.length ? `<h2>Você ganhou</h2><ul>${mine.map((i) => `<li><span class="grow">${esc(i.name)}</span><span class="num">${R(i.price)}</span></li>`).join("")}</ul>` : ""}
  ${soldList(s)}`;
}

function bidBox(s, me, money) {
  if (s.mode === "narrador") return `<p class="center">Fale o seu lance em voz alta. O narrador marca.</p>`;
  if (s.cur.revealed) return high(s).p === me.id ? `<p class="center leader">O maior envelope é o seu!</p>` : "";
  const sending = room.queue.find((q) => q.a.type === "bid" && q.a.item === s.cur.item);
  if (sending) return `<button class="main wide big" disabled>Enviando ${R(sending.a.amount)}…</button><p class="center">${room.online ? "Esperando a confirmação." : "Sem conexão. Seu lance vai sozinho quando ela voltar, mas só vale se chegar a tempo."}</p>`;
  const min = minBid(s);
  const secret = s.mode === "envelope";
  const mine = s.cur.sealed[me.id];
  if (!secret && high(s)?.p === me.id) return `<p class="center leader">Você está ganhando!</p>`;
  if (min > money) return `<p class="center">Seu saldo não alcança o lance mínimo de ${R(min)}.</p>`;
  const custom = `<form data-do="bid"><label>${secret ? "Seu lance secreto" : "Ou escolha o valor"}<small>De ${R(min)} até ${R(money)}</small><input name="amount" inputmode="numeric" autocomplete="off" required></label>
    <button class="wide ${secret ? "main big" : ""}">${secret ? (mine ? "Trocar meu envelope" : "Mandar envelope") : "Dar esse lance"}</button></form>`;
  return secret
    ? `${mine ? `<p class="center leader">Seu envelope: ${R(mine)}</p>` : ""}${custom}`
    : `<button class="main wide big" data-do="quickBid" data-amount="${min}">Dar lance de ${R(min)}</button>${custom}`;
}

/* Narrador */

const tabs = { leilao: "Leilão", premios: "Prêmios", pessoas: "Pessoas", ajustes: "Ajustes" };

function narratorView(s) {
  const n = room.queue.length;
  const off = room.online ? "" : `<p class="notice">${s.mode === "narrador" ? "Sem internet. Pode continuar, eu guardo tudo e envio depois." : "Sem internet. Os lances dos celulares só chegam quando ela voltar."}${n ? ` ${n} ${n === 1 ? "ação guardada" : "ações guardadas"}.` : ""}</p>`;
  const body = { leilao: auctionTab, premios: itemsTab, pessoas: peopleTab, ajustes: settingsTab }[ui.tab](s);
  return `${header(s)}${off}<nav>${Object.entries(tabs).map(([k, t]) => `<button data-do="tab" data-tab="${k}" ${ui.tab === k ? 'aria-current="page"' : ""}>${t}</button>`).join("")}</nav><main id="tab-${ui.tab}">${body}</main>`;
}

function auctionTab(s) {
  if (!s.cur) {
    const wait = s.items.filter((i) => i.status === "espera");
    return `${s.people.length ? "" : `<p>Ninguém entrou ainda. Passe o código <b>${code}</b> ou adicione em Pessoas.</p>`}
    ${wait.length ? `<h2>Qual prêmio vai agora?</h2><ul>${wait.map((i) => `<li><span class="grow">${esc(i.name)}<small>A partir de ${R(i.start)}</small></span><button class="main" data-do="open" data-item="${i.id}">Abrir</button></li>`).join("")}</ul>` : `<p>Nenhum prêmio na fila.</p><button data-do="tab" data-tab="premios">Adicionar prêmios</button>`}
    ${soldList(s, true)}${art.trees}`;
  }
  const h = high(s);
  const waiting = room.queue.some((q) => waits(s, q.a));
  const sell = `<button class="main wide big" data-do="sell" ${h && !waiting ? "" : "disabled"}>${waiting ? "Confirmando…" : h ? `Vendido para ${nameOf(s, h.p)}` : "Vendido"}</button>`;
  const skip = `<button class="link red" data-do="skip">Fechar sem vender</button>`;
  if (s.mode === "envelope") {
    if (s.cur.revealed) return nowCard(s) + sell + envelopes(s) + skip;
    const missing = s.people.filter((p) => !s.cur.sent.includes(p.id)).map((p) => esc(p.name));
    return `${nowCard(s)}<button class="main wide big" data-do="reveal" ${s.cur.sent.length && !waiting ? "" : "disabled"}>${waiting ? "Abrindo…" : "Abrir envelopes"}</button>
    ${missing.length ? `<p class="muted">Faltam: ${missing.join(", ")}</p>` : `<p>Todo mundo já mandou.</p>`}
    <details><summary>Mandar envelope por alguém</summary>${marker(s)}</details>${skip}`;
  }
  const control = `<div class="three"><button data-do="call" data-n="1" ${h ? "" : "disabled"}>Dou-lhe uma</button><button data-do="call" data-n="2" ${h ? "" : "disabled"}>Dou-lhe duas</button><button data-do="undoBid" ${h ? "" : "disabled"}>Desfazer lance</button></div>${sell}`;
  return `${nowCard(s)}${s.mode === "narrador" ? marker(s) + control : `${control}<details><summary>Marcar lance por alguém sem internet</summary>${marker(s)}</details>`}${skip}`;
}

const nextBid = (s) => Math.max(ui.bid ?? 0, minBid(s));
function marker(s) {
  const v = nextBid(s);
  const h = high(s);
  return `<h2>Próximo lance</h2>
  <div class="stepper"><button data-do="less" aria-label="Diminuir ${s.step}" ${v <= minBid(s) ? "disabled" : ""}>−</button><input id="next" inputmode="numeric" aria-label="Valor do próximo lance" value="${v}"><button data-do="more" aria-label="Aumentar ${s.step}">+</button></div>
  <p class="muted small">Ajuste o valor e toque em quem deu o lance.</p>
  <div class="people">${s.people.map((p) => {
    const on = s.mode === "envelope" ? s.cur.sent.includes(p.id) : h?.p === p.id;
    const block = left(s, p) < v || (on && s.mode !== "envelope");
    return `<button data-do="mark" data-p="${p.id}" class="${on ? "on" : ""}" ${block ? "disabled" : ""}>${esc(p.name)}<small>${on ? (s.mode === "envelope" ? "já mandou" : "ganhando") : `tem ${R(left(s, p))}`}</small></button>`;
  }).join("")}</div>${s.people.length ? "" : `<p>Adicione gente na aba Pessoas.</p>`}`;
}

function itemsTab(s) {
  const wait = s.items.filter((i) => i.status === "espera");
  return `<form data-do="addItem">
    <label>Prêmio<input name="name" maxlength="60" autocomplete="off" required></label>
    <label>Lance inicial<input name="start" inputmode="numeric" value="${s.step}" required></label>
    <button class="main wide">Adicionar prêmio</button></form>
  <h2>Na fila (${wait.length})</h2><p class="muted small">Os participantes só veem o prêmio quando você abre.</p>
  <ul>${wait.map((i) => `<li><span class="grow">${esc(i.name)}<small>A partir de ${R(i.start)}</small></span><button class="link red" data-do="removeItem" data-item="${i.id}">Remover</button></li>`).join("")}</ul>${soldList(s, true)}`;
}

function peopleTab(s) {
  return `<section class="now"><p class="muted">Entrem em ${esc(location.host)} com o código</p><p class="code">${code}</p>
    ${ui.qr ? `<img class="qr" src="/api/qr/${code}" alt="QR Code para entrar no leilão">` : `<button data-do="qr">Mostrar QR Code</button>`}
    <button class="link" data-do="copy" data-text="${esc(`${location.origin}/${code}`)}">Copiar link</button></section>
  <form data-do="addPerson"><label>Adicionar sem celular<input name="name" maxlength="24" autocomplete="off" placeholder="Nome" required></label><button class="wide">Adicionar pessoa</button></form>
  <h2>Participantes (${s.people.length})</h2>
  <ul>${s.people.map((p) => `<li id="p-${p.id}"><details class="grow"><summary>${esc(p.name)}: tem ${R(left(s, p))}</summary>
    <form data-do="setTotal" data-p="${p.id}"><label>Valor total<small>Já gastou ${R(spent(s, p.id))}</small><input name="total" inputmode="numeric" value="${p.total}" required></label><button>Salvar valor</button></form>
    ${p.linked ? `<button class="link" data-do="release" data-p="${p.id}">Liberar para outro celular</button>` : ""}<button class="link red" data-do="removePerson" data-p="${p.id}">Remover</button></details></li>`).join("")}</ul>
  ${s.people.length ? `<form data-do="setAll"><label>Mesmo valor para todos<input name="total" inputmode="numeric" value="${s.initial}" required></label><button class="wide">Dar este valor a todos</button></form>` : ""}`;
}

function settingsTab(s) {
  return `<form data-do="config">${configFields(s)}<button class="main wide">Salvar ajustes</button></form>
  <p class="muted small">O valor inicial vale para quem entrar daqui em diante. Para mudar o de quem já entrou, use a aba Pessoas.</p>
  <h2>Link do narrador</h2><p>Guarde este link para narrar de outro aparelho. Quem tiver ele controla o leilão.</p>
  <button data-do="copy" data-text="${esc(`${location.origin}/${code}#n=${room.token}`)}">Copiar link do narrador</button>`;
}

function render() {
  if (!code) return show(homeView());
  if (room.gone) return show(`${art.lights}${art.trees}<header><h1>Leilão não encontrado</h1></header><p>Confira o código <b>${code}</b> com o narrador.</p><button data-do="home">Voltar</button>`);
  const s = current();
  if (!s) return show(`${art.lights}${art.trees}<header><h1>Leilão ${code}</h1></header><p class="muted">${tries > 1 ? "A internet está fraca. Continuo tentando…" : "Conectando…"}</p>`);
  document.title = s.title;
  show(room.who === "narrador" ? narratorView(s) : guestView(s));
}

/* ---------- Toques e formulários ---------- */

const clicks = {
  home: () => location.assign("/"),
  goto: (d) => location.assign(`/${d.code}`),
  tab: (d) => {
    ui.tab = d.tab;
    render();
    scrollTo(0, 0);
  },
  qr: () => {
    ui.qr = true;
    render();
  },
  async copy(d) {
    try {
      await navigator.clipboard.writeText(d.text);
      toast("Link copiado.");
    } catch {
      prompt("Copie o link:", d.text);
    }
  },
  open: (d) => {
    ui.bid = null;
    act({ type: "open", item: d.item });
  },
  quickBid: (d) => act({ type: "bid", item: room.base.cur.item, amount: Number(d.amount) }),
  less: () => stepBid(-1),
  more: () => stepBid(1),
  mark: (d) => {
    const s = current();
    if (act({ type: "bid", item: s.cur.item, p: d.p, amount: nextBid(s) })) ui.bid = null;
    render();
  },
  call: (d) => act({ type: "call", n: Number(d.n) }),
  undoBid: () => act({ type: "undoBid" }),
  reveal: () => act({ type: "reveal" }),
  sell: () => {
    const s = current();
    const h = high(s);
    if (h) act({ type: "sell", item: s.cur.item, p: h.p, amount: h.amount });
  },
  skip: () => confirm("Fechar este prêmio sem vender? Ele volta para a fila.") && act({ type: "skip", item: current().cur.item }),
  undoSale: (d) => confirm("Desfazer esta venda? O dinheiro volta e o prêmio vai para a fila.") && act({ type: "undoSale", item: d.item }),
  removeItem: (d) => act({ type: "removeItem", item: d.item }),
  removePerson: (d) => confirm("Remover esta pessoa do leilão?") && act({ type: "removePerson", p: d.p }),
  release: (d) => act({ type: "release", p: d.p }) && toast("Pronto. Agora é só entrar com o mesmo nome no outro celular."),
};
function stepBid(dir) {
  const s = current();
  ui.bid = nextBid(s) + dir * s.step;
  render();
}

const forms = {
  enter: (f) => {
    const c = f.get("code").trim().toUpperCase();
    if (/^[A-Z]{4}$/.test(c)) location.assign(`/${c}`);
    else toast("O código tem 4 letras.");
  },
  async create(f, form) {
    const button = form.querySelector("button");
    button.disabled = true;
    const config = readConfig(f);
    const token = newId(16);
    try {
      const res = await fetch("/api/salas", { method: "POST", body: JSON.stringify({ config, token }), signal: AbortSignal.timeout(20000) });
      const r = await res.json();
      if (!r.code) return toast(r.error);
      store.set(`sala:${r.code}`, { token });
      store.set("meus", [{ code: r.code, title: config.title }, ...(store.get("meus") ?? [])].slice(0, 5));
      location.assign(`/${r.code}`);
    } catch {
      toast("Não consegui criar. Confira a internet e tente de novo.");
    } finally {
      button.disabled = false;
    }
  },
  join: (f) => act({ type: "join", name: f.get("name"), total: f.has("total") ? int(f.get("total")) : undefined }),
  bid: (f, form) => {
    const s = room.base;
    const amount = int(f.get("amount"));
    const money = left(s, s.people.find((p) => p.id === room.who));
    if (!Number.isInteger(amount) || amount < minBid(s) || amount > money) return toast(`Escolha um valor inteiro de ${R(minBid(s))} até ${R(money)}.`);
    form.reset();
    act({ type: "bid", item: s.cur.item, amount });
  },
  addItem: (f, form) => {
    if (!act({ type: "addItem", id: newId(5), name: f.get("name"), start: int(f.get("start")) })) return;
    form.elements.name.value = "";
    form.elements.name.focus();
  },
  addPerson: (f, form) => {
    if (!act({ type: "addPerson", id: newId(5), name: f.get("name") })) return;
    form.reset();
    form.elements.name.focus();
  },
  setTotal: (f, form) => act({ type: "setTotal", p: form.dataset.p, total: int(f.get("total")) }) && toast("Valor salvo."),
  setAll: (f) => act({ type: "setAll", total: int(f.get("total")) }) && toast("Valor salvo para todos."),
  config: (f) => act({ type: "config", ...readConfig(f) }) && toast("Ajustes salvos."),
};

addEventListener("click", (e) => {
  const b = e.target.closest?.("button[data-do]");
  if (b && !b.disabled) clicks[b.dataset.do]?.(b.dataset);
});
addEventListener("submit", (e) => {
  e.preventDefault();
  forms[e.target.dataset.do]?.(new FormData(e.target), e.target);
});
addEventListener("change", (e) => {
  if (e.target.id !== "next") return;
  const v = int(e.target.value);
  ui.bid = Number.isInteger(v) ? v : null;
  render();
  e.target.value = nextBid(current());
});

/* ---------- Início ---------- */

render();
if (code) {
  save();
  connect();
  setInterval(check, 15000);
  addEventListener("online", wake);
  addEventListener("pageshow", wake);
  document.addEventListener("visibilitychange", () => !document.hidden && wake());
}
navigator.serviceWorker?.register("/sw.js").catch(() => {});
