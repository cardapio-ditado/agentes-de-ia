/**
 * Dinheiro digitado em português do Brasil — no servidor.
 *
 * A MESMA regra mora em public/js/dinheiro.js (a tela confere antes de
 * mandar) e os dois são testados pela mesma tabela (src/dinheiro.casos.json).
 * O servidor confere de novo porque o que chega pela API não passou pela tela.
 *
 * Ponto com três casas agrupa milhar ("1.200" é mil e duzentos); ponto com
 * uma ou duas casas é decimal ("1.20", "1234.5"); vírgula é sempre decimal.
 * O que não dá para ter certeza ("1.2.00", "12,3,4", "1e3") é recusado: um
 * valor gravado errado vira saldo errado, e ninguém confere depois.
 */

const SO_DIGITOS = /^\d+$/;
const VIRGULA_DECIMAL = /^\d+,\d{1,2}$/;
const MILHAR = /^\d{1,3}(\.\d{3})+(,\d{1,2})?$/;
const PONTO_DECIMAL = /^\d+\.\d{1,2}$/;

export const MENSAGEM_DE_VALOR = "Confira o valor. Exemplo de mil e duzentos reais — R$ 1.200,00";

/** Valor em reais; NaN quando não dá para ter certeza do que foi digitado. */
export function lerDinheiro(v: unknown): number {
  if (typeof v === "number") return Number.isFinite(v) ? Math.round(v * 100) / 100 : NaN;
  if (typeof v !== "string") return NaN;
  let s = v.replace(/R\$/gi, "").replace(/[\s\u00a0]/g, "");
  let sinal = 1;
  if (/^[-−]/.test(s)) {
    sinal = -1;
    s = s.slice(1);
  }
  let n: number;
  if (SO_DIGITOS.test(s)) n = Number(s);
  else if (VIRGULA_DECIMAL.test(s)) n = Number(s.replace(",", "."));
  else if (MILHAR.test(s)) n = Number(s.replace(/\./g, "").replace(",", "."));
  else if (PONTO_DECIMAL.test(s)) n = Number(s);
  else return NaN;
  return Number.isFinite(n) ? (Math.round(n * 100) / 100) * sinal || 0 : NaN;
}

/** Percentual (taxa da maquininha): "2,5", "2.5", "2,5%". Até 4 casas, sem milhar. */
export function lerTaxa(v: unknown): number {
  if (typeof v === "number") return Number.isFinite(v) ? v : NaN;
  if (typeof v !== "string") return NaN;
  const s = v.replace(/%/g, "").replace(/[\s\u00a0]/g, "");
  if (!/^\d+([.,]\d{1,4})?$/.test(s)) return NaN;
  return Number(s.replace(",", "."));
}

/**
 * Número de arquivo de máquina (OFX, APIs): ponto é sempre decimal, como o
 * formato declara. "1.200" aqui é um real e vinte — o contrário do digitado.
 */
export function lerNumeroDeMaquina(v: unknown): number {
  if (typeof v === "number") return Number.isFinite(v) ? Math.round(v * 100) / 100 : NaN;
  const s = String(v ?? "").trim();
  if (!/^[-+]?\d+(\.\d+)?$/.test(s)) return NaN;
  return Math.round(Number(s) * 100) / 100;
}

/** Em centavos inteiros: somar e comparar sem o erro de 0,1 + 0,2. */
export const emCentavos = (v: number): number => Math.round(v * 100);
