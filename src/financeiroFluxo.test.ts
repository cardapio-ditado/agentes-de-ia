import { test } from "node:test";
import assert from "node:assert/strict";
import { aVencer, avisoDoCaixa, inicioDaSemana, montarFluxo, montarResultado, type CategoriaDoResultado } from "./financeiroFluxo.js";

const contas = [
  { id: "banco", saldo_inicial: 1000, saldo_inicial_em: "2026-10-01" },
  { id: "caixa", saldo_inicial: 200, saldo_inicial_em: "2026-10-01" },
];

test("semana começa na segunda", () => {
  assert.equal(inicioDaSemana("2026-10-26"), "2026-10-26"); // segunda
  assert.equal(inicioDaSemana("2026-11-01"), "2026-10-26"); // domingo
  assert.equal(inicioDaSemana("2026-10-28"), "2026-10-26");
});

test("fluxo: saldo inicial, realizado, previsto e o atrasado caindo hoje", () => {
  const f = montarFluxo({
    contas,
    pagos: [
      { tipo: "receber", conta_id: "banco", pago_em: "2026-10-10", valor_pago: 500, valor: 500 }, // antes do período
      { tipo: "pagar", conta_id: "banco", pago_em: "2026-10-25", valor_pago: 100, valor: 100 },
      { tipo: "pagar", conta_id: "banco", pago_em: "2026-09-20", valor_pago: 999, valor: 999 }, // antes do saldo inicial
    ],
    abertos: [
      { tipo: "pagar", conta_id: null, vencimento: "2026-10-20", valor: 300 }, // atrasado → hoje
      { tipo: "pagar", conta_id: "banco", vencimento: "2026-10-28", valor: 2000 },
      { tipo: "receber", conta_id: "banco", vencimento: "2026-10-30", valor: 1000 },
    ],
    transferencias: [{ de_conta_id: "caixa", para_conta_id: "banco", valor: 150, dia: "2026-10-26" }],
    de: "2026-10-24",
    ate: "2026-10-31",
    hoje: "2026-10-26",
    agrupar: "dia",
  });
  // 1000 + 200 + 500 = 1700 no dia 24.
  assert.equal(f.saldo_inicial, 1700);
  assert.equal(f.atrasado_pagar, 300);
  const dia = (d: string) => f.periodos.find((p) => p.inicio === d)!;
  assert.equal(dia("2026-10-25").saidas, 100);
  assert.equal(dia("2026-10-26").saidas_previstas, 300);
  // Transferência não mexe no total da casa.
  assert.equal(dia("2026-10-26").entradas, 0);
  // 1700 − 100 − 300 − 2000 = −700 no dia 28: é o primeiro negativo.
  assert.deepEqual(f.primeiro_negativo, { dia: "2026-10-28", saldo: -700 });
  assert.deepEqual(f.menor_saldo, { dia: "2026-10-28", saldo: -700 });
  assert.equal(f.saldo_final, 300);
});

test("fluxo de uma conta só: a transferência entra", () => {
  const f = montarFluxo({
    contas,
    pagos: [],
    abertos: [{ tipo: "pagar", conta_id: "caixa", vencimento: "2026-10-27", valor: 50 }],
    transferencias: [{ de_conta_id: "caixa", para_conta_id: "banco", valor: 150, dia: "2026-10-26" }],
    de: "2026-10-26",
    ate: "2026-10-27",
    hoje: "2026-10-26",
    agrupar: "dia",
    contaId: "banco",
  });
  assert.equal(f.saldo_inicial, 1000);
  assert.equal(f.periodos[0]!.entradas, 150);
  // A conta do caixa não entra no fluxo do banco.
  assert.equal(f.periodos[1]!.saidas_previstas, 0);
  assert.equal(f.saldo_final, 1150);
});

test("fluxo agrupado por semana", () => {
  const f = montarFluxo({
    contas,
    pagos: [],
    abertos: [
      { tipo: "pagar", conta_id: "banco", vencimento: "2026-10-27", valor: 100 },
      { tipo: "pagar", conta_id: "banco", vencimento: "2026-11-03", valor: 50 },
    ],
    transferencias: [],
    de: "2026-10-26",
    ate: "2026-11-08",
    hoje: "2026-10-26",
    agrupar: "semana",
  });
  assert.equal(f.periodos.length, 2);
  assert.equal(f.periodos[0]!.saidas_previstas, 100);
  assert.equal(f.periodos[0]!.saldo, 1100);
  assert.equal(f.periodos[1]!.saldo, 1050);
});

const cats: CategoriaDoResultado[] = [
  { id: "vendas", nome: "Vendas", pai_id: null, grupo: "receita", tipo: "receita" },
  { id: "salao", nome: "Salão", pai_id: "vendas", grupo: "receita", tipo: "receita" },
  { id: "merc", nome: "Mercadoria", pai_id: null, grupo: "cmv", tipo: "despesa" },
  { id: "bebidas", nome: "Bebidas", pai_id: "merc", grupo: "cmv", tipo: "despesa" },
  { id: "pessoal", nome: "Pessoal", pai_id: null, grupo: "pessoal", tipo: "despesa" },
  { id: "ocup", nome: "Ocupação", pai_id: null, grupo: "ocupacao", tipo: "despesa" },
  { id: "imp", nome: "Impostos", pai_id: null, grupo: "deducao", tipo: "despesa" },
  { id: "socios", nome: "Retirada", pai_id: null, grupo: "retirada", tipo: "despesa" },
];
const L = (tipo: "pagar" | "receber", categoria_id: string | null, valor: number) => ({ tipo, categoria_id, valor, competencia: "2026-10-01" });

test("resultado do mês, prime cost e ponto de equilíbrio", () => {
  const x = montarResultado(
    [
      L("receber", "salao", 100_000),
      L("pagar", "imp", 6_000),
      L("pagar", "bebidas", 30_000),
      L("pagar", "pessoal", 25_000),
      L("pagar", "ocup", 12_000),
      L("pagar", null, 1_000),
      L("pagar", "socios", 5_000),
    ],
    cats,
  );
  assert.equal(x.receita, 100_000);
  assert.equal(x.receita_liquida, 94_000);
  assert.equal(x.margem_bruta, 64_000);
  assert.equal(x.resultado_operacional, 27_000);
  // − 1.000 sem categoria (outros) − 5.000 de retirada
  assert.equal(x.resultado_final, 21_000);
  assert.equal(x.pct.cmv, 30);
  assert.equal(x.pct.prime_cost, 55);
  assert.deepEqual(x.sem_categoria, { valor: 1000, quantidade: 1 });
  // Fixos 37.000 / margem de contribuição 64% = 57.812,50
  assert.equal(x.margem_de_contribuicao, 64);
  assert.equal(x.ponto_de_equilibrio, 57_812.5);
  assert.equal(x.categorias[0]!.nome, "Vendas");
});

// Antes: sem receita no Financeiro, os percentuais usavam as vendas da Zig e
// o resultado saía com prejuízo do tamanho das despesas. Pela correção A3
// isso é "incompleto": nada de lucro, prejuízo ou percentual conclusivo.
test("sem receita lançada e com vendas de fora, o resultado é incompleto (A3)", () => {
  const x = montarResultado([L("pagar", "bebidas", 3_000), L("pagar", "pessoal", 2_000)], cats, 10_000);
  assert.equal(x.situacao, "incompleto");
  assert.equal(x.base_dos_percentuais, null);
  assert.equal(x.pct.prime_cost, null);
  assert.equal(x.resultado_final, null);
  assert.equal(montarResultado([L("pagar", "bebidas", 3_000)], cats).base_dos_percentuais, null);
});

// ============================================================
// A3 — a tabela do documento de correções
// ============================================================
const catsA3: CategoriaDoResultado[] = [
  ...cats,
  { id: "outras", nome: "Outras receitas", pai_id: null, grupo: "receita", tipo: "receita" },
  { id: "patrocinio", nome: "Patrocínio", pai_id: "outras", grupo: "receita", tipo: "receita" },
];
const comDados = (total: number) => ({ estado: "com_dados" as const, total, origens: ["pdv"] });

test("A3: R$ 100.000 de vendas de fora, Financeiro zerado — incompleto, sem prejuízo de R$ 35.000", () => {
  const x = montarResultado([L("pagar", "bebidas", 35_000)], catsA3, comDados(100_000));
  assert.equal(x.situacao, "incompleto");
  assert.equal(x.conclusivo, false);
  assert.equal(x.resultado_final, null);
  assert.equal(x.resultado_operacional, null);
  assert.equal(x.margem_bruta, null);
  assert.equal(x.ponto_de_equilibrio, null);
  assert.equal(x.pct.compras_sobre_vendas, null);
  assert.equal(x.despesas, 35_000);
  assert.equal(x.vendas_externas.total, 100_000);
  assert.match(x.aviso!, /R\$ 100\.000 em vendas registradas/);
});

test("A3: R$ 100.000 de fora e R$ 500 de patrocínio sem vínculo — divergência, sem 7.000%", () => {
  const x = montarResultado([L("receber", "patrocinio", 500), L("pagar", "bebidas", 35_000)], catsA3, comDados(100_000));
  assert.equal(x.situacao, "a_conferir");
  assert.equal(x.pct.cmv, null);
  assert.equal(x.pct.compras_sobre_vendas, null);
  assert.ok(x.linhas.every((l) => l.pct === null));
  assert.equal(x.resultado_final, null);
  assert.equal(x.receita_de_vendas, 0);
  assert.equal(x.outras_receitas, 500);
  assert.equal(x.aviso, "Há R$ 100.000 em vendas registradas e R$ 500 em receitas no Financeiro (nenhuma como venda). Confira a diferença antes de avaliar o resultado.");
});

test("A3: R$ 100.000 no Financeiro vindos das mesmas vendas — base de R$ 100.000 uma vez, compras 35%", () => {
  const vendaVinculada = { ...L("receber", "salao", 100_000), origem: "pdv" };
  const x = montarResultado([vendaVinculada, L("pagar", "bebidas", 35_000)], catsA3, comDados(100_000));
  assert.equal(x.situacao, "completo");
  assert.equal(x.receita, 100_000);
  assert.equal(x.pct.compras_sobre_vendas, 35);
  assert.equal(x.resultado_final, 65_000);
});

test("A3: totais iguais sem vínculo não provam que são as mesmas vendas", () => {
  const x = montarResultado([L("receber", "salao", 100_000), L("pagar", "bebidas", 35_000)], catsA3, comDados(100_000));
  assert.equal(x.situacao, "a_conferir");
  assert.equal(x.resultado_final, null);
});

test("A3: casa sem integração — fluxo manual, compras 35%", () => {
  const x = montarResultado([L("receber", "salao", 100_000), L("pagar", "bebidas", 35_000)], catsA3, { estado: "sem_dados", total: 0 });
  assert.equal(x.situacao, "completo");
  assert.equal(x.pct.compras_sobre_vendas, 35);
  assert.equal(x.resultado_final, 65_000);
});

test("A3: patrocínio não entra na base dos percentuais", () => {
  const x = montarResultado([L("receber", "salao", 100_000), L("receber", "patrocinio", 20_000), L("pagar", "bebidas", 35_000)], catsA3, { estado: "sem_dados", total: 0 });
  assert.equal(x.base_dos_percentuais, "vendas");
  assert.equal(x.pct.compras_sobre_vendas, 35);
  assert.equal(x.receita, 120_000);
});

test("A3: consulta das vendas falhou — indisponível, nunca zero", () => {
  const x = montarResultado([L("receber", "salao", 100_000), L("pagar", "bebidas", 35_000)], catsA3, { estado: "falhou", total: 0 });
  assert.equal(x.situacao, "indisponivel");
  assert.equal(x.resultado_final, null);
  assert.equal(x.pct.compras_sobre_vendas, null);
  assert.match(x.aviso!, /Não consegui consultar/);
});

test("a vencer: atrasado, hoje, 7 e 30 dias", () => {
  const v = aVencer(
    [
      { tipo: "pagar", conta_id: null, vencimento: "2026-10-20", valor: 10 },
      { tipo: "pagar", conta_id: null, vencimento: "2026-10-26", valor: 20 },
      { tipo: "pagar", conta_id: null, vencimento: "2026-10-30", valor: 30 },
      { tipo: "pagar", conta_id: null, vencimento: "2026-11-20", valor: 40 },
      { tipo: "receber", conta_id: null, vencimento: "2026-10-27", valor: 5 },
    ],
    "2026-10-26",
  );
  assert.deepEqual(v.pagar, { atrasado: 10, hoje: 20, proximos_7: 30, proximos_30: 70 });
  assert.equal(v.receber.proximos_7, 5);
});

// ============================================================
// A2 — previsão conservadora (cenário do documento de correções)
// Hoje 20/12/2026; R$ 2.000 em 01/12; R$ 5.000 a receber vencidos em 10/12;
// R$ 4.000 a pagar em 21/12.
// ============================================================
const contaA2 = [{ id: "banco", saldo_inicial: 2000, saldo_inicial_em: "2026-12-01" }];
const receberVencido = { tipo: "receber" as const, conta_id: "banco", vencimento: "2026-12-10", valor: 5000 };
const pagarAmanha = { tipo: "pagar" as const, conta_id: "banco", vencimento: "2026-12-21", valor: 4000 };
const fluxoA2 = (extra: Partial<Parameters<typeof montarFluxo>[0]> = {}) =>
  montarFluxo({ contas: contaA2, pagos: [], abertos: [receberVencido, pagarAmanha], transferencias: [], de: "2026-12-20", ate: "2026-12-31", hoje: "2026-12-20", agrupar: "dia", ...extra });

test("A2: recebimento vencido fica fora da previsão e vai para 'a cobrar'", () => {
  const f = fluxoA2();
  assert.equal(f.saldo_realizado_hoje, 2000);
  assert.equal(f.a_cobrar, 5000);
  assert.equal(f.atrasado_receber, 5000);
  assert.deepEqual(f.primeiro_negativo, { dia: "2026-12-21", saldo: -2000 });
  const dia = (d: string) => f.periodos.find((p) => p.inicio === d)!;
  assert.equal(dia("2026-12-20").entradas_previstas, 0);
  assert.equal(dia("2026-12-21").saldo, -2000);
  assert.equal(f.ja_negativo, false);
});

test("A2: a mensagem diz o que pode faltar e o que há para cobrar", () => {
  const aviso = avisoDoCaixa(fluxoA2())!;
  assert.equal(aviso.tipo, "previsao");
  assert.equal(aviso.titulo, "Amanhã podem faltar R$ 2.000. Há R$ 5.000 em atraso para cobrar.");
});

test("A2: período futuro leva a previsão até a véspera na abertura, uma vez", () => {
  const f = fluxoA2({ de: "2026-12-22", ate: "2026-12-24" });
  assert.equal(f.saldo_inicial, -2000);
  assert.equal(f.abertura_prevista, true);
  assert.equal(f.previsto_na_abertura, -4000);
  assert.equal(f.saldo_final, -2000);
  assert.equal(f.periodos.reduce((t, p) => t + p.saidas_previstas, 0), 0);
});

test("A2: depois da baixa dos R$ 5.000 hoje, nada é contado duas vezes", () => {
  const f = montarFluxo({
    contas: contaA2,
    pagos: [{ tipo: "receber", conta_id: "banco", pago_em: "2026-12-20", valor_pago: 5000, valor: 5000 }],
    abertos: [pagarAmanha],
    transferencias: [],
    de: "2026-12-20",
    ate: "2026-12-31",
    hoje: "2026-12-20",
    agrupar: "dia",
  });
  assert.equal(f.saldo_realizado_hoje, 7000);
  assert.equal(f.a_cobrar, 0);
  assert.equal(f.periodos.find((p) => p.inicio === "2026-12-21")!.saldo, 3000);
  assert.equal(f.primeiro_negativo, null);
  assert.equal(avisoDoCaixa(f), null);
});

test("A2: dívida atrasada de R$ 300 sai hoje na previsão", () => {
  const f = fluxoA2({ abertos: [receberVencido, pagarAmanha, { tipo: "pagar", conta_id: "banco", vencimento: "2026-12-15", valor: 300 }] });
  assert.equal(f.periodos.find((p) => p.inicio === "2026-12-20")!.saldo, 1700);
  assert.equal(f.periodos.find((p) => p.inicio === "2026-12-21")!.saldo, -2300);
  assert.equal(f.saldo_realizado_hoje, 2000);
  assert.equal(f.atrasado_pagar, 300);
});

test("A2: período encerrado mostra só o realizado", () => {
  const f = montarFluxo({
    contas: contaA2,
    pagos: [{ tipo: "pagar", conta_id: "banco", pago_em: "2026-12-05", valor_pago: 500, valor: 500 }],
    abertos: [receberVencido, { tipo: "pagar", conta_id: "banco", vencimento: "2026-12-08", valor: 999 }],
    transferencias: [],
    de: "2026-12-01",
    ate: "2026-12-10",
    hoje: "2026-12-20",
    agrupar: "dia",
  });
  assert.equal(f.saldo_final, 1500);
  assert.equal(f.periodos.reduce((t, p) => t + p.entradas_previstas + p.saidas_previstas, 0), 0);
  assert.equal(f.abertura_prevista, false);
});

test("A2: agrupado por semana, o pior dia e o primeiro déficit continuam visíveis", () => {
  const f = montarFluxo({
    contas: contaA2,
    pagos: [],
    abertos: [pagarAmanha, { tipo: "receber", conta_id: "banco", vencimento: "2026-12-26", valor: 6000 }],
    transferencias: [],
    de: "2026-12-21",
    ate: "2026-12-27",
    hoje: "2026-12-20",
    agrupar: "semana",
  });
  // A semana termina positiva (4.000), mas na segunda 21/12 faltaram 2.000.
  assert.equal(f.periodos.length, 1);
  assert.equal(f.periodos[0]!.saldo, 4000);
  assert.equal(f.periodos[0]!.menor_saldo, -2000);
  assert.equal(f.periodos[0]!.menor_saldo_dia, "2026-12-21");
  assert.equal(f.periodos[0]!.primeiro_negativo, "2026-12-21");
  assert.deepEqual(f.primeiro_negativo, { dia: "2026-12-21", saldo: -2000 });
});

test("A2: conta já negativa de fato é dito como fato, não como previsão", () => {
  const f = montarFluxo({ contas: [{ id: "banco", saldo_inicial: -150, saldo_inicial_em: "2026-12-01" }], pagos: [], abertos: [], transferencias: [], de: "2026-12-20", ate: "2026-12-25", hoje: "2026-12-20", agrupar: "dia" });
  const aviso = avisoDoCaixa(f)!;
  assert.equal(aviso.tipo, "ja_negativo");
  assert.match(aviso.titulo, /já está negativo: −R\$ 150/);
});

test("A2: banco escolhido — transferência entra e a conta dos outros não", () => {
  const f = montarFluxo({
    contas: [...contaA2, { id: "caixa", saldo_inicial: 100, saldo_inicial_em: "2026-12-01" }],
    pagos: [],
    abertos: [pagarAmanha, { tipo: "receber", conta_id: "caixa", vencimento: "2026-12-10", valor: 70 }],
    transferencias: [{ de_conta_id: "caixa", para_conta_id: "banco", valor: 50, dia: "2026-12-19" }],
    de: "2026-12-22",
    ate: "2026-12-24",
    hoje: "2026-12-20",
    agrupar: "dia",
    contaId: "banco",
  });
  assert.equal(f.saldo_inicial, 2000 + 50 - 4000);
  assert.equal(f.a_cobrar, 0);
  assert.equal(f.saldo_realizado_hoje, 2050);
});

// ============================================================
// A.1 — cenários da revisão independente (reproduzidos antes da correção)
// ============================================================

test("A.1 C1: sem vendas identificadas, patrocínio não vira base (nada de 7.000%)", () => {
  const x = montarResultado([L("receber", "patrocinio", 500), L("pagar", "bebidas", 35_000)], catsA3, { estado: "sem_dados", total: 0 });
  // Os valores absolutos continuam: o resultado financeiro existe.
  assert.equal(x.receita, 500);
  assert.equal(x.resultado_final, -34_500);
  // Os indicadores que dependem de vendas ficam indisponíveis.
  assert.equal(x.pct.compras_sobre_vendas, null);
  assert.equal(x.pct.prime_cost, null);
  assert.equal(x.ponto_de_equilibrio, null);
  assert.equal(x.margem_de_contribuicao, null);
  assert.ok(x.linhas.every((l) => l.pct === null));
  assert.equal(x.base_dos_percentuais, null);
});

test("A.1 C2: PDV igual às vendas de fora + vendas manuais a mais — a conferir, sem somar", () => {
  const pdv = { ...L("receber", "salao", 100_000), origem: "pdv" };
  const x = montarResultado([pdv, L("receber", "salao", 100_000), L("pagar", "bebidas", 35_000)], catsA3, comDados(100_000));
  assert.equal(x.situacao, "a_conferir");
  assert.equal(x.resultado_final, null);
  assert.equal(x.pct.compras_sobre_vendas, null);
  // Nada é apagado nem escondido: a receita lançada continua aparecendo.
  assert.equal(x.receita, 200_000);
  assert.match(x.aviso!, /mais R\$ 100\.000 em vendas lançadas à mão/);
});

test("A.1 C2: canal diferente (delivery manual) com PDV conciliado — pendente, não dá para saber", () => {
  const catsCanal: CategoriaDoResultado[] = [...catsA3, { id: "delivery", nome: "Delivery", pai_id: "vendas", grupo: "receita", tipo: "receita" }];
  const pdv = { ...L("receber", "salao", 100_000), origem: "pdv" };
  const x = montarResultado([pdv, L("receber", "delivery", 30_000), L("pagar", "bebidas", 35_000)], catsCanal, comDados(100_000));
  assert.equal(x.situacao, "a_conferir");
});

test("A.1 C2: PDV conciliado e patrocínio — completo, patrocínio fora da base", () => {
  const pdv = { ...L("receber", "salao", 100_000), origem: "pdv" };
  const x = montarResultado([pdv, L("receber", "patrocinio", 20_000), L("pagar", "bebidas", 35_000)], catsA3, comDados(100_000));
  assert.equal(x.situacao, "completo");
  assert.equal(x.pct.compras_sobre_vendas, 35);
  assert.equal(x.resultado_final, 85_000);
});

test("A.1 C2: PDV vinculado diferente das vendas de fora — a conferir, com os dois totais", () => {
  const pdv = { ...L("receber", "salao", 80_000), origem: "pdv" };
  const x = montarResultado([pdv, L("pagar", "bebidas", 35_000)], catsA3, comDados(100_000));
  assert.equal(x.situacao, "a_conferir");
  assert.match(x.aviso!, /R\$ 80\.000\) não batem com as vendas registradas \(R\$ 100\.000\)/);
});

test("A.1 C3: saldo inicial com data futura não entra no saldo de hoje", () => {
  const f = montarFluxo({
    contas: [
      { id: "a", saldo_inicial: 2000, saldo_inicial_em: "2026-12-01" },
      { id: "b", saldo_inicial: 10_000, saldo_inicial_em: "2026-12-23" },
    ],
    pagos: [],
    abertos: [{ tipo: "pagar", conta_id: "a", vencimento: "2026-12-21", valor: 4000 }],
    transferencias: [],
    de: "2026-12-20",
    ate: "2026-12-31",
    hoje: "2026-12-20",
    agrupar: "dia",
  });
  assert.equal(f.saldo_realizado_hoje, 2000);
  assert.deepEqual(f.primeiro_negativo, { dia: "2026-12-21", saldo: -2000 });
});


const contasC3 = [
  { id: "a", saldo_inicial: 2000, saldo_inicial_em: "2026-12-01" },
  { id: "b", saldo_inicial: 10_000, saldo_inicial_em: "2026-12-23" },
];
const fluxoC3 = (extra: Partial<Parameters<typeof montarFluxo>[0]> = {}) =>
  montarFluxo({ contas: contasC3, pagos: [], abertos: [{ tipo: "pagar", conta_id: "a", vencimento: "2026-12-21", valor: 4000 }], transferencias: [], de: "2026-12-20", ate: "2026-12-31", hoje: "2026-12-20", agrupar: "dia", ...extra });

test("A.1 C3: o saldo futuro entra no seu dia, como ajuste (não é receita), e é avisado", () => {
  const f = fluxoC3();
  const dia = (d: string) => f.periodos.find((p) => p.inicio === d)!;
  assert.equal(dia("2026-12-23").ajustes, 10_000);
  assert.equal(dia("2026-12-23").entradas, 0);
  assert.equal(dia("2026-12-23").entradas_previstas, 0);
  assert.equal(dia("2026-12-23").saldo, 8000);
  assert.deepEqual(f.contas_com_saldo_futuro, [{ conta_id: "b", dia: "2026-12-23", valor: 10_000, antes_da_abertura: { quantidade: 0, valor: 0 } }]);
});

test("A.1 C3: período histórico, anterior à abertura da conta B, não tem o saldo dela", () => {
  const f = fluxoC3({ de: "2026-12-05", ate: "2026-12-10", abertos: [] });
  assert.equal(f.saldo_inicial, 2000);
  assert.equal(f.saldo_final, 2000);
});

test("A.1 C3: período futuro que passa da abertura da conta B leva o saldo dela uma vez", () => {
  const f = fluxoC3({ de: "2026-12-24", ate: "2026-12-26" });
  assert.equal(f.saldo_inicial, 2000 - 4000 + 10_000);
  assert.equal(f.saldo_final, 8000);
});

test("A.1 C3: visão de uma conta só respeita a data dela", () => {
  assert.equal(fluxoC3({ contaId: "b" }).saldo_realizado_hoje, 0);
  assert.equal(fluxoC3({ contaId: "a" }).saldo_realizado_hoje, 2000);
});

test("A.1 C3: transferência entre contas com aberturas diferentes", () => {
  // Em 21/12 a conta A manda R$ 500 para B, que só começa em 23/12 (a
  // entrada em B já está dentro do saldo inicial dela).
  const t = [{ de_conta_id: "a", para_conta_id: "b", valor: 500, dia: "2026-12-21" }];
  const consolidado = fluxoC3({ abertos: [], transferencias: t });
  const dia = (f: typeof consolidado, d: string) => f.periodos.find((p) => p.inicio === d)!;
  // No consolidado, o dinheiro saiu de A e ainda não "existe" em B: −500, como ajuste.
  assert.equal(dia(consolidado, "2026-12-21").ajustes, -500);
  assert.equal(dia(consolidado, "2026-12-21").saidas, 0);
  assert.equal(dia(consolidado, "2026-12-23").saldo, 1500 + 10_000);
  // Na conta A, é saída normal; na conta B, a transferência anterior à abertura não conta.
  assert.equal(dia(fluxoC3({ abertos: [], transferencias: t, contaId: "a" }), "2026-12-21").saidas, 500);
  assert.equal(fluxoC3({ abertos: [], transferencias: t, contaId: "b" }).saldo_final, 10_000);
  // Com as duas contas abertas, o consolidado não muda com a transferência.
  const ambas = montarFluxo({ contas: [contasC3[0]!, { id: "b", saldo_inicial: 0, saldo_inicial_em: "2026-12-01" }], pagos: [], abertos: [], transferencias: t, de: "2026-12-20", ate: "2026-12-31", hoje: "2026-12-20", agrupar: "dia" });
  assert.ok(ambas.periodos.every((p) => p.ajustes === 0 && p.saldo === 2000));
});

test("A.1 6: com vendas e outras receitas, todos os percentuais têm a mesma base (as vendas)", () => {
  const x = montarResultado([L("receber", "salao", 100_000), L("receber", "patrocinio", 20_000), L("pagar", "imp", 6_000), L("pagar", "bebidas", 30_000)], catsA3, { estado: "sem_dados", total: 0 });
  assert.equal(x.pct.vendas, 100);
  assert.equal(x.pct.outras_receitas, 20);
  assert.equal(x.pct.receita, 120);
  assert.equal(x.pct.receita_liquida, 114);
  assert.equal(x.pct.compras_sobre_vendas, 30);
});
