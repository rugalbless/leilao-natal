import assert from "node:assert/strict";
import test from "node:test";
import { apply, high, left, newState, view } from "../public/core.js";

const N = "narrador";
const cfg = { title: "Natal", mode: "celular", initial: 100, step: 10 };
function setup(over = {}) {
  let s = newState({ ...cfg, ...over });
  for (const [id, name] of [["anaaaa", "Ana"], ["biaaaa", "Bia"]]) s = apply(s, { type: "addPerson", id, name }, N);
  s = apply(s, { type: "addItem", id: "caneca", name: "Caneca", start: 5 }, N);
  s = apply(s, { type: "addItem", id: "vinhoo", name: "Vinho", start: 1 }, N);
  return apply(s, { type: "open", item: "caneca" }, N);
}
const bid = (s, by, amount, item = "caneca") => apply(s, { type: "bid", item, amount }, by);

test("lances respeitam mínimo, aumento e saldo", () => {
  let s = setup();
  assert.throws(() => bid(s, "anaaaa", 4), /mínimo é 5/);
  s = bid(s, "anaaaa", 5);
  assert.throws(() => bid(s, "anaaaa", 50), /já está ganhando/);
  assert.throws(() => bid(s, "biaaaa", 14), /mínimo é 15/);
  assert.throws(() => bid(s, "biaaaa", 101), /só tem 100/);
  assert.throws(() => bid(s, "biaaaa", 20.5), /inteiro/);
  s = bid(s, "biaaaa", 15);
  assert.equal(high(s).p, "biaaaa");
});

test("venda desconta e desfazer devolve", () => {
  let s = bid(setup(), "anaaaa", 60);
  s = apply(s, { type: "sell", item: "caneca", p: "anaaaa", amount: 60 }, N);
  assert.equal(left(s, s.people[0]), 40);
  s = apply(s, { type: "open", item: "vinhoo" }, N);
  assert.throws(() => bid(s, "anaaaa", 41, "vinhoo"), /só tem 40/);
  s = apply(s, { type: "undoSale", item: "caneca" }, N);
  assert.equal(left(s, s.people[0]), 100);
});

test("martelo não vale se chegou lance novo", () => {
  let s = bid(setup(), "anaaaa", 5);
  s = bid(s, "biaaaa", 15);
  assert.throws(() => apply(s, { type: "sell", item: "caneca", p: "anaaaa", amount: 5 }, N), /lance novo/);
});

test("lance atrasado de um prêmio encerrado é recusado", () => {
  const s = apply(setup(), { type: "skip", item: "caneca" }, N);
  assert.throws(() => bid(s, "anaaaa", 5), /encerrado/);
});

test("participante não faz ação de narrador nem dá lance por outro", () => {
  const s = setup();
  assert.throws(() => apply(s, { type: "setTotal", p: "anaaaa", total: 999 }, "anaaaa"), /Só o narrador/);
  const t = apply(s, { type: "bid", item: "caneca", amount: 5, p: "biaaaa" }, "anaaaa");
  assert.equal(high(t).p, "anaaaa");
});

test("no modo narrador só ele marca", () => {
  const s = setup({ mode: "narrador" });
  assert.throws(() => bid(s, "anaaaa", 5), /narrador quem marca/);
  assert.equal(high(apply(s, { type: "bid", item: "caneca", p: "anaaaa", amount: 5 }, N)).amount, 5);
});

test("envelope fica secreto até abrir e empate vai a sorteio", () => {
  let s = setup({ mode: "envelope" });
  s = bid(s, "anaaaa", 30);
  s = bid(s, "biaaaa", 20);
  s = bid(s, "biaaaa", 30);
  assert.deepEqual(view(s, N).cur.sealed, {});
  assert.deepEqual(view(s, "anaaaa").cur.sealed, { anaaaa: 30 });
  const r = apply(s, { type: "reveal" }, N, () => 0.9);
  assert.equal(r.cur.tie, true);
  assert.equal(high(r).p, "biaaaa");
  assert.throws(() => bid(r, "anaaaa", 50), /já foram abertos/);
});

test("participante não vê saldo dos outros nem prêmios futuros", () => {
  const v = view(setup(), "anaaaa");
  assert.equal(v.people[0].total, 100);
  assert.equal(v.people[1].total, undefined);
  assert.deepEqual(v.items.map((i) => i.id), ["caneca"]);
});
