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
