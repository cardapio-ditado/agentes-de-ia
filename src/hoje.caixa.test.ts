import { test } from "node:test";
import assert from "node:assert/strict";
import { pendenciaDoCaixa } from "./hoje.js";
import { avisoDoCaixa, montarFluxo } from "./financeiroFluxo.js";

const cenario = (abertos: Parameters<typeof montarFluxo>[0]["abertos"], saldo = 2000) =>
  montarFluxo({ contas: [{ id: "banco", saldo_inicial: saldo, saldo_inicial_em: "2026-12-01" }], pagos: [], abertos, transferencias: [], de: "2026-12-20", ate: "2027-01-19", hoje: "2026-12-20", agrupar: "dia" });

test("Hoje: alerta do caixa com título, valor, data e urgência", () => {
  const f = cenario([
    { tipo: "receber", conta_id: "banco", vencimento: "2026-12-10", valor: 5000 },
    { tipo: "pagar", conta_id: "banco", vencimento: "2026-12-21", valor: 4000 },
  ]);
  const p = pendenciaDoCaixa(avisoDoCaixa(f), "2026-12-20");
  assert.equal(p.titulo, "O caixa pode ficar negativo");
  assert.equal(p.detalhe, "Amanhã podem faltar R$ 2.000. Há R$ 5.000 em atraso para cobrar.");
  assert.equal(p.quantidade, 1);
  assert.equal(p.urgente, true);
  assert.equal(p.destino, "fin-fluxo");
});

test("Hoje: déficit longe (mais de 7 dias) aparece, mas não é urgente", () => {
  const f = cenario([{ tipo: "pagar", conta_id: "banco", vencimento: "2027-01-10", valor: 4000 }]);
  const p = pendenciaDoCaixa(avisoDoCaixa(f), "2026-12-20");
  assert.equal(p.detalhe, "Em 10/01 podem faltar R$ 2.000.");
  assert.equal(p.urgente, false);
});

test("Hoje: caixa já negativo é urgente e dito como fato", () => {
  const p = pendenciaDoCaixa(avisoDoCaixa(cenario([], -150)), "2026-12-20");
  assert.equal(p.titulo, "O caixa está negativo");
  assert.match(p.detalhe, /já está negativo: −R\$ 150/);
  assert.equal(p.urgente, true);
});

test("Hoje: sem déficit, nada a mostrar", () => {
  const p = pendenciaDoCaixa(avisoDoCaixa(cenario([])), "2026-12-20");
  assert.equal(p.quantidade, 0);
  assert.equal(p.urgente, false);
});
