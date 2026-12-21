import { test } from "node:test";
import assert from "node:assert/strict";
import { contaPadraoDoCaixa, comDataDoSaldo } from "./financeiro.js";

// ============================================================
// Lote A.2 — data operacional e saldo inicial
// ============================================================

// O caso do Miguelzin: o "Caixa da casa" foi criado às 01:25 UTC de 21/12,
// que em Cuiabá ainda eram 21:25 de 20/12. O banco roda em UTC e a coluna
// usa current_date: a conta nasceu "amanhã".
const CRIACAO_MIGUELZIN = new Date("2026-12-21T01:25:17.494Z");

test("A.2 1: o caixa criado sozinho leva a data da casa, não a do UTC", () => {
  const linha = contaPadraoDoCaixa("America/Cuiaba", CRIACAO_MIGUELZIN);
  assert.equal(linha.saldo_inicial_em, "2026-12-20");
  assert.equal(linha.nome, "Caixa da casa");
  assert.equal(linha.tipo, "caixa");
  // Em São Paulo (UTC−3) já eram 22:25 de 20/12; em Lisboa, 21/12.
  assert.equal(contaPadraoDoCaixa("America/Sao_Paulo", CRIACAO_MIGUELZIN).saldo_inicial_em, "2026-12-20");
  assert.equal(contaPadraoDoCaixa("Europe/Lisbon", CRIACAO_MIGUELZIN).saldo_inicial_em, "2026-12-21");
});

test("A.2 1: conta nova sem dia do saldo recebe o dia da casa; com dia, fica o informado", () => {
  assert.equal(comDataDoSaldo({ nome: "Itaú" }, "2026-12-20").saldo_inicial_em, "2026-12-20");
  assert.equal(comDataDoSaldo({ nome: "Itaú", saldo_inicial_em: "2026-12-01" }, "2026-12-20").saldo_inicial_em, "2026-12-01");
});

