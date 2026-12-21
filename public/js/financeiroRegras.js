/**
 * Regras do Financeiro que a tela e o PDF usam, sem DOM: dá para testar no
 * servidor (src/financeiro.loteA2.test.ts) o mesmo arquivo que o navegador
 * carrega.
 */

const diaMes = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;

/**
 * Dica no formulário, ANTES de gravar: o dia escolhido é anterior ao dia do
 * saldo inicial da conta, então o movimento não entra no saldo dela.
 */
export function dicaDeAbertura(conta, dia) {
  if (!conta?.saldo_inicial_em || !dia || dia >= conta.saldo_inicial_em) return null;
  return `${conta.nome} começa em ${diaMes(conta.saldo_inicial_em)} (dia do saldo inicial). Um movimento em ${diaMes(dia)} não entra no saldo dela: troque a conta ou corrija o dia do saldo inicial em Cadastros do financeiro.`;
}

/**
 * As linhas da tabela do fluxo — a MESMA regra na tela e no PDF. Por dia,
 * só os dias com algum movimento, incluindo os que só têm ajuste (saldo
 * inicial de uma conta ou transferência para conta que ainda não começou);
 * agrupado por semana ou mês, todos os períodos.
 */
export function periodosComMovimento(x) {
  return x.periodos.filter((p) => x.agrupar !== "dia" || p.entradas || p.saidas || p.entradas_previstas || p.saidas_previstas || p.ajustes);
}

/** O que explica a linha de ajuste, na tabela e no PDF. */
export function rotuloDoAjuste(valor, dinheiro) {
  return valor ? `saldo inicial / transferência: ${dinheiro(valor)}` : "";
}

/**
 * Selo do prime cost ESTIMADO (compras + pessoal sobre as vendas). Enquanto
 * a conta usar compras, e não o consumo apurado pelo estoque, o selo fala em
 * referência — não promete "saudável". Referência: até 60%; de 60 a 65%,
 * atenção; acima de 65%, acima da referência.
 */
export function seloDoPrimeCostEstimado(v) {
  if (v === null || v === undefined) return null;
  if (v <= 60) return { texto: "Dentro da referência estimada", tom: "ok" };
  if (v <= 65) return { texto: "Atenção", tom: "alerta" };
  return { texto: "Acima da referência estimada", tom: "perigo" };
}
