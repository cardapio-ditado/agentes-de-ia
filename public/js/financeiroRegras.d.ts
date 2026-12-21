// Tipos do módulo do navegador, para os testes do servidor.
export function dicaDeAbertura(conta: { nome: string; saldo_inicial_em?: string | null } | null | undefined, dia: string | null | undefined): string | null;
export function periodosComMovimento<P>(x: { agrupar: string; periodos: P[] }): P[];
export function rotuloDoAjuste(valor: number, dinheiro: (n: number) => string): string;
export function seloDoPrimeCostEstimado(v: number | null | undefined): { texto: string; tom: "ok" | "alerta" | "perigo" } | null;
