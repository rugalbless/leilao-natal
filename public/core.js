// Regras do leilão. Roda no servidor (fonte da verdade) e no celular do narrador (modo sem internet),
// por isso não usa nada de DOM nem de Workers. `apply` nunca altera o estado recebido.

export const MODES = {
  celular: "Lance pelo celular",
  narrador: "Narrador marca",
  envelope: "Envelope fechado",
};
export const MAX_MONEY = 1_000_000_000;
const MAX_PEOPLE = 150;
const MAX_ITEMS = 150;

export class RuleError extends Error {}
const fail = (msg) => {
  throw new RuleError(msg);
};

const text = (v, max, what) => {
  const s = String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
  return s || fail(`Preencha ${what}.`);
};
const money = (v, min, what) => {
  const n = Number(v);
  if (v === "" || v == null || !Number.isInteger(n) || n < min || n > MAX_MONEY) fail(`${what}: use um número inteiro a partir de ${min}.`);
  return n;
};
const validId = (v) => (typeof v === "string" && /^[a-z0-9]{6,24}$/.test(v) ? v : fail("Pedido inválido."));
export const sameName = (a, b) => {
  const n = (s) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  return n(a) === n(b);
};

function readConfig(c) {
  if (!Object.hasOwn(MODES, c.mode)) fail("Escolha um modo.");
  return {
    title: text(c.title, 40, "o nome do leilão"),
    mode: c.mode,
    ownMoney: !!c.ownMoney,
    initial: money(c.initial, 0, "Valor inicial"),
    step: money(c.step, 1, "Aumento mínimo"),
  };
}

export const newState = (config) => ({ ...readConfig(config), people: [], items: [], cur: null });

export const spent = (s, pid) => s.items.reduce((t, i) => t + (i.winner === pid ? i.price : 0), 0);
export const left = (s, p) => p.total - spent(s, p.id);
export const high = (s) => s.cur?.hist.at(-1) ?? null;
export const minBid = (s) => {
  const item = s.items.find((i) => i.id === s.cur?.item);
  const h = s.mode === "envelope" ? null : high(s);
  return h ? h.amount + s.step : Math.max(1, item?.start ?? 1);
};

/** Aplica uma ação e devolve o novo estado. Lança RuleError se a regra não permitir. */
export function apply(state, a, by, random = Math.random) {
  const s = structuredClone(state);
  const narrator = by === "narrador";
  if (!narrator && a.type !== "bid") fail("Só o narrador pode fazer isso.");
  const person = (id) => s.people.find((p) => p.id === id) ?? fail("Participante não encontrado.");
  const item = (id) => s.items.find((i) => i.id === id) ?? fail("Prêmio não encontrado.");

  switch (a.type) {
    case "config": {
      const c = readConfig(a);
      if (s.cur && c.mode !== s.mode) fail("Termine o prêmio atual antes de trocar o modo.");
      Object.assign(s, c);
      break;
    }
    case "addPerson": {
      const id = validId(a.id);
      const name = text(a.name, 24, "o nome");
      if (s.people.some((p) => sameName(p.name, name) || p.id === id)) fail(`Já tem alguém com o nome ${name}.`);
      if (s.people.length >= MAX_PEOPLE) fail("O leilão está cheio.");
      s.people.push({ id, name, total: a.total == null ? s.initial : money(a.total, 0, "Valor") });
      break;
    }
    case "setTotal": {
      const p = person(a.p);
      const total = money(a.total, 0, "Valor");
      const committed = s.mode === "envelope" ? (s.cur?.sealed[p.id] ?? 0) : high(s)?.p === p.id ? high(s).amount : 0;
      const min = spent(s, p.id) + committed;
      if (total < min) fail(`${p.name} já comprometeu ${min}.`);
      p.total = total;
      break;
    }
    case "setAll": {
      const total = money(a.total, 0, "Valor");
      if (s.cur) fail("Termine o prêmio atual antes de mudar o valor de todos.");
      const over = s.people.find((p) => spent(s, p.id) > total);
      if (over) fail(`${over.name} já gastou mais que isso.`);
      for (const p of s.people) p.total = total;
      s.initial = total;
      break;
    }
    case "removePerson": {
      const p = person(a.p);
      if (s.items.some((i) => i.winner === p.id)) fail(`${p.name} já ganhou um prêmio. Desfaça a venda antes.`);
      if (s.cur?.hist.some((b) => b.p === p.id)) fail(`${p.name} deu lance neste prêmio.`);
      if (s.cur) delete s.cur.sealed[p.id];
      s.people = s.people.filter((x) => x !== p);
      break;
    }
    case "addItem": {
      const id = validId(a.id);
      if (s.items.some((i) => i.id === id)) fail("Esse prêmio já existe.");
      if (s.items.length >= MAX_ITEMS) fail("Limite de prêmios atingido.");
      s.items.push({ id, name: text(a.name, 60, "o nome do prêmio"), start: money(a.start, 1, "Lance inicial"), status: "espera", winner: null, price: 0 });
      break;
    }
    case "removeItem": {
      const i = item(a.item);
      if (i.status !== "espera") fail("Esse prêmio já foi a leilão.");
      s.items = s.items.filter((x) => x !== i);
      break;
    }
    case "open": {
      const i = item(a.item);
      if (s.cur) fail("Já tem um prêmio em leilão.");
      if (i.status === "vendido") fail("Esse prêmio já foi vendido.");
      i.status = "aberto";
      s.cur = { item: i.id, hist: [], call: 0, sealed: {}, revealed: false, tie: false };
      break;
    }
    case "bid": {
      const p = person(narrator ? a.p : by);
      if (!s.cur || s.cur.item !== a.item) fail("Esse prêmio já foi encerrado.");
      if (!narrator && s.mode === "narrador") fail("Neste modo é o narrador quem marca os lances.");
      const amount = money(a.amount, 1, "Lance");
      if (s.mode === "envelope") {
        if (s.cur.revealed) fail("Os envelopes já foram abertos.");
      } else if (high(s)?.p === p.id) fail(narrator ? `${p.name} já está ganhando.` : "Você já está ganhando.");
      const min = minBid(s);
      if (amount < min) {
        const h = s.mode === "envelope" ? null : high(s);
        const leader = h && s.people.find((x) => x.id === h.p);
        fail(leader ? `${leader.name} chegou antes. Agora o mínimo é ${min}.` : `O lance mínimo é ${min}.`);
      }
      if (amount > left(s, p)) fail(narrator ? `${p.name} só tem ${left(s, p)}.` : `Você só tem ${left(s, p)}.`);
      if (s.mode === "envelope") s.cur.sealed[p.id] = amount;
      else {
        s.cur.hist.push({ p: p.id, amount });
        s.cur.call = 0;
      }
      break;
    }
    case "undoBid":
      if (!s.cur?.hist.length || s.mode === "envelope") fail("Não há lance para desfazer.");
      s.cur.hist.pop();
      s.cur.call = 0;
      break;
    case "call":
      if (!high(s)) fail("Ainda não tem lance.");
      s.cur.call = a.n === 2 ? 2 : 1;
      break;
    case "reveal": {
      if (s.mode !== "envelope" || !s.cur || s.cur.revealed) fail("Não há envelopes para abrir.");
      const bids = Object.entries(s.cur.sealed).map(([p, amount]) => ({ p, amount }));
      if (!bids.length) fail("Ninguém mandou envelope ainda.");
      const top = Math.max(...bids.map((b) => b.amount));
      const tied = bids.filter((b) => b.amount === top);
      const winner = tied[Math.floor(random() * tied.length)];
      s.cur.hist = [...bids.filter((b) => b !== winner).sort((x, y) => x.amount - y.amount), winner];
      s.cur.tie = tied.length > 1;
      s.cur.revealed = true;
      break;
    }
    case "sell": {
      const h = high(s);
      if (!h || s.cur.item !== a.item) fail("Não há lance para vender.");
      // O narrador diz o que estava vendo: se um lance chegou nesse meio tempo, a venda não vale.
      if (h.p !== a.p || h.amount !== a.amount) fail("Chegou um lance novo antes do martelo. Confira e bata de novo.");
      Object.assign(item(s.cur.item), { status: "vendido", winner: h.p, price: h.amount });
      s.cur = null;
      break;
    }
    case "skip":
      if (!s.cur || s.cur.item !== a.item) fail("Nenhum prêmio em leilão.");
      item(s.cur.item).status = "espera";
      s.cur = null;
      break;
    case "undoSale": {
      const i = item(a.item);
      if (i.status !== "vendido") fail("Esse prêmio não foi vendido.");
      Object.assign(i, { status: "espera", winner: null, price: 0 });
      break;
    }
    default:
      fail("Ação desconhecida.");
  }
  return s;
}

/** O que cada um pode ver. Envelopes fechados e prêmios futuros não saem do servidor. */
export function view(s, who) {
  const cur = s.cur && {
    item: s.cur.item,
    hist: s.cur.revealed ? s.cur.hist : s.cur.hist.slice(-20),
    call: s.cur.call,
    revealed: s.cur.revealed,
    tie: s.cur.tie,
    sent: Object.keys(s.cur.sealed),
    sealed: s.cur.sealed[who] ? { [who]: s.cur.sealed[who] } : {},
  };
  if (who === "narrador") return { ...s, cur };
  return {
    ...s,
    cur,
    people: s.people.map((p) => (p.id === who ? p : { id: p.id, name: p.name })),
    items: s.items.filter((i) => i.status !== "espera"),
  };
}
