import { test } from "node:test";
import assert from "node:assert/strict";
import { contaPadraoDoCaixa, comDataDoSaldo, movimentosAntesDaAbertura, mensagemAntesDaAbertura } from "./financeiro.js";
import { montarFluxo } from "./financeiroFluxo.js";
// Módulo do navegador (sem DOM): o que a tela usa.
import { dicaDeAbertura, periodosComMovimento, seloDoPrimeCostEstimado } from "../public/js/financeiroRegras.js";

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

const contasA2 = [
  { id: "caixa", nome: "Caixa da casa", saldo_inicial_em: "2026-12-21" },
  { id: "itau", nome: "Itaú", saldo_inicial_em: "2026-12-01" },
];

test("A.2 2: pagamento antes da abertura da conta é apontado (cenário da revisão)", () => {
  const lista = movimentosAntesDaAbertura(contasA2, [{ conta_id: "caixa", dia: "2026-12-20" }]);
  assert.deepEqual(lista, [{ conta_id: "caixa", nome: "Caixa da casa", dia: "2026-12-20", abertura: "2026-12-21" }]);
  const msg = mensagemAntesDaAbertura(lista);
  assert.match(msg, /20\/12/);
  assert.match(msg, /Caixa da casa/);
  assert.match(msg, /começa em 21\/12/);
  assert.match(msg, /não entra no saldo/);
  assert.match(msg, /Corrija o dia do saldo inicial.*ou escolha outra conta/);
});

test("A.2 2: no dia da abertura ou depois, nada a avisar", () => {
  assert.deepEqual(movimentosAntesDaAbertura(contasA2, [{ conta_id: "caixa", dia: "2026-12-21" }, { conta_id: "itau", dia: "2026-12-20" }]), []);
});

test("A.2 2: transferência confere as duas pontas", () => {
  const lista = movimentosAntesDaAbertura(contasA2, [
    { conta_id: "itau", dia: "2026-12-20" },
    { conta_id: "caixa", dia: "2026-12-20" },
  ]);
  assert.deepEqual(lista.map((x) => x.conta_id), ["caixa"]);
});

test("A.2 2: conta desconhecida ou sem conta não é apontada aqui", () => {
  assert.deepEqual(movimentosAntesDaAbertura(contasA2, [{ conta_id: null, dia: "2026-12-01" }, { conta_id: "outra", dia: "2026-12-01" }]), []);
});

test("A.2 2: o fluxo continua ignorando o que veio antes da abertura (saldo histórico que já inclui o movimento)", () => {
  const f = montarFluxo({
    contas: [{ id: "itau", saldo_inicial: 5000, saldo_inicial_em: "2026-12-10" }],
    pagos: [{ tipo: "pagar", conta_id: "itau", pago_em: "2026-12-05", valor_pago: 350, valor: 350 }],
    abertos: [],
    transferencias: [],
    de: "2026-12-01",
    ate: "2026-12-20",
    hoje: "2026-12-20",
    agrupar: "dia",
  });
  assert.equal(f.saldo_realizado_hoje, 5000);
});


test("A.2 2: a tela avisa antes de gravar quando o dia é anterior ao início da conta", () => {
  const caixa = { nome: "Caixa da casa", saldo_inicial_em: "2026-12-21" };
  assert.match(dicaDeAbertura(caixa, "2026-12-20")!, /Caixa da casa começa em 21\/12.*20\/12 não entra no saldo/);
  assert.equal(dicaDeAbertura(caixa, "2026-12-21"), null);
  assert.equal(dicaDeAbertura(null, "2026-12-20"), null);
});

const fluxoMiguelzin = () =>
  montarFluxo({
    contas: [{ id: "caixa", saldo_inicial: 0, saldo_inicial_em: "2026-12-21" }],
    pagos: [{ tipo: "pagar", conta_id: "caixa", pago_em: "2026-12-20", valor_pago: 350, valor: 350 }],
    abertos: [],
    transferencias: [],
    de: "2026-12-13",
    ate: "2026-12-31",
    hoje: "2026-12-20",
    agrupar: "dia",
  });

test("A.2 3: conta com data futura e saldo ZERO também é avisada", () => {
  const f = fluxoMiguelzin();
  assert.equal(f.contas_com_saldo_futuro.length, 1);
  assert.equal(f.contas_com_saldo_futuro[0]!.valor, 0);
  assert.equal(f.contas_com_saldo_futuro[0]!.dia, "2026-12-21");
});

test("A.2 3: o aviso conta o que já foi lançado antes da abertura e ficou fora do saldo", () => {
  const f = fluxoMiguelzin();
  assert.deepEqual(f.contas_com_saldo_futuro[0]!.antes_da_abertura, { quantidade: 1, valor: -350 });
  // E o número continua sem mexer: nada é corrigido sozinho.
  assert.equal(f.saldo_realizado_hoje, 0);
});


test("A.2 4: PDF e tabela usam as mesmas linhas — dia só com ajuste aparece", () => {
  const f = montarFluxo({
    contas: [
      { id: "a", saldo_inicial: 2000, saldo_inicial_em: "2026-12-01" },
      { id: "b", saldo_inicial: 10_000, saldo_inicial_em: "2026-12-23" },
    ],
    pagos: [],
    abertos: [],
    transferencias: [{ de_conta_id: "a", para_conta_id: "b", valor: 500, dia: "2026-12-21" }],
    de: "2026-12-20",
    ate: "2026-12-31",
    hoje: "2026-12-20",
    agrupar: "dia",
  });
  const dias = periodosComMovimento(f).map((p: { inicio: string }) => p.inicio);
  assert.deepEqual(dias, ["2026-12-21", "2026-12-23"]);
});

test("A.2 4: agrupado mostra todos os períodos, como antes", () => {
  const x = { agrupar: "semana", periodos: [{ inicio: "a", entradas: 0, saidas: 0, entradas_previstas: 0, saidas_previstas: 0, ajustes: 0 }] };
  assert.equal(periodosComMovimento(x).length, 1);
});


test("A.2 5: selos do prime cost estimado falam em referência, não em saúde", () => {
  assert.deepEqual(seloDoPrimeCostEstimado(55), { texto: "Dentro da referência estimada", tom: "ok" });
  assert.deepEqual(seloDoPrimeCostEstimado(60), { texto: "Dentro da referência estimada", tom: "ok" });
  assert.deepEqual(seloDoPrimeCostEstimado(63), { texto: "Atenção", tom: "alerta" });
  assert.deepEqual(seloDoPrimeCostEstimado(70), { texto: "Acima da referência estimada", tom: "perigo" });
  assert.equal(seloDoPrimeCostEstimado(null), null);
});
