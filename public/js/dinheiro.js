/**
 * Dinheiro digitado em português do Brasil — no navegador.
 *
 * A MESMA regra mora em src/dinheiro.ts (o servidor confere de novo) e os
 * dois são testados pela mesma tabela de casos (src/dinheiro.casos.json).
 *
 *   1.200 · 1200 · 1.200,00      → 1200     (ponto agrupa milhar)
 *   1,20 · 1.20 · 1234.5         → 1,20 · 1,20 · 1234,50 (ponto com 1 ou 2 casas é decimal)
 *   1.2.00 · 12,3,4 · 1e3 · ""   → inválido (NaN)
 *
 * O caso que motivou: "1.200" era lido como R$ 1,20.
 */

const SO_DIGITOS = /^\d+$/;
const VIRGULA_DECIMAL = /^\d+,\d{1,2}$/;
const MILHAR = /^\d{1,3}(\.\d{3})+(,\d{1,2})?$/;
const PONTO_DECIMAL = /^\d+\.\d{1,2}$/;

/** Valor em reais; NaN quando não dá para ter certeza do que foi digitado. */
export function lerDinheiro(v) {
  if (typeof v === "number") return Number.isFinite(v) ? Math.round(v * 100) / 100 : NaN;
  if (typeof v !== "string") return NaN;
  let s = v.replace(/R\$/gi, "").replace(/[\s\u00a0]/g, "");
  let sinal = 1;
  if (/^[-−]/.test(s)) {
    sinal = -1;
    s = s.slice(1);
  }
  let n;
  if (SO_DIGITOS.test(s)) n = Number(s);
  else if (VIRGULA_DECIMAL.test(s)) n = Number(s.replace(",", "."));
  else if (MILHAR.test(s)) n = Number(s.replace(/\./g, "").replace(",", "."));
  else if (PONTO_DECIMAL.test(s)) n = Number(s);
  else return NaN;
  return Number.isFinite(n) ? (Math.round(n * 100) / 100) * sinal || 0 : NaN;
}

/** Percentual (taxa da maquininha): "2,5", "2.5", "2,5%". Até 4 casas, sem milhar. */
export function lerTaxa(v) {
  if (typeof v === "number") return Number.isFinite(v) ? v : NaN;
  if (typeof v !== "string") return NaN;
  const s = v.replace(/%/g, "").replace(/[\s\u00a0]/g, "");
  if (!/^\d+([.,]\d{1,4})?$/.test(s)) return NaN;
  return Number(s.replace(",", "."));
}

/** 1200 → "1.200,00" (para o campo; sem "R$", que o rótulo já diz). */
export function reaisNoCampo(n) {
  if (n === null || n === undefined || n === "" || !Number.isFinite(Number(n))) return "";
  return Number(n).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export const MENSAGEM_DE_VALOR = "Confira o valor. Exemplo de mil e duzentos reais — R$ 1.200,00";
