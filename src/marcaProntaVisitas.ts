import { hojeNaAgenda } from "./marcaPronta.js";
import { db } from "./supabase.js";

/**
 * MARCA PRONTA — o contador de visitas e o funil da administração.
 *
 * As páginas avisam "alguém abriu" uma vez por visita, dizendo qual página e
 * de onde a pessoa veio. O servidor soma num contador por dia. Não há cookie,
 * IP nem identificador de visitante: só o número. Quando a origem não é um
 * lugar conhecido ("outro"), soma também por nome do site de origem.
 *
 * Com isso a administração mostra o caminho inteiro: entrou na página, abriu
 * o pagamento, gerou cobrança, pagou, enviou o formulário.
 *
 * O contador nunca atrapalha a página: qualquer falha aqui é engolida.
 */

// ebook-form: viu a área de compra; ebook-amostra: copiou o pedido grátis;
// ebook-dados: passou do nome e e-mail; ebook-cpf: tentou gerar a cobrança.
export const PAGINAS = ["marca", "arte", "pagar", "briefing", "ebook", "ebook-form", "ebook-amostra", "ebook-dados", "ebook-cpf"] as const;
export const ORIGENS = ["direct", "instagram", "facebook", "whatsapp", "busca", "direto", "outro"] as const;
export type Pagina = (typeof PAGINAS)[number];
export type Origem = (typeof ORIGENS)[number];

/** O aviso de visita, ou `null` se não for um aviso que se entenda (aí não conta nada). */
export function visitaDoCorpo(corpo: Record<string, unknown>): { pagina: Pagina; origem: Origem; site?: string } | null {
  const pagina = PAGINAS.find((p) => p === corpo.pagina);
  if (!pagina) return null;
  const origem = ORIGENS.find((o) => o === corpo.origem) ?? "outro";
  const site = origem === "outro" ? siteDoCorpo(corpo.site) : null;
  return site ? { pagina, origem, site } : { pagina, origem };
}

/**
 * O nome do site de origem (só o endereço, sem caminho), ou `null` se não
 * parecer um. Vem do navegador de quem visita, então só passa letra, número,
 * ponto e hífen, e no máximo 60 caracteres.
 */
export function siteDoCorpo(valor: unknown): string | null {
  if (typeof valor !== "string") return null;
  const site = valor.trim().toLowerCase();
  return /^[a-z0-9][a-z0-9.-]{0,59}$/.test(site) ? site : null;
}

/**
 * Robô conhecido não conta como visita: buscadores e os programas que abrem o
 * link só para montar a prévia (WhatsApp, Facebook, Telegram, Slack).
 * O navegador de dentro do Instagram tem "Instagram" no nome e é gente — conta.
 */
export function ehRobo(agente: string): boolean {
  return !agente || /bot\b|bot\/|crawl|spider|facebookexternalhit|WhatsApp\/|preview|HeadlessChrome|Lighthouse|monitor|curl\/|python-requests/i.test(agente);
}

// Tabela e função fora do database.types.ts — o `any` deliberado do resto do código.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const banco = () => db() as any;

export async function contarVisita(corpo: Record<string, unknown>, agente: string): Promise<void> {
  const visita = visitaDoCorpo(corpo);
  if (!visita || ehRobo(agente)) return;
  try {
    const { error } = await banco().rpc("marca_pronta_contar_visita", { p_pagina: visita.pagina, p_origem: visita.origem });
    if (error) console.error(`[marca-pronta] a visita não foi contada: ${error.message}`);
    // De qual site vieram os "outros": só na página de venda, que é a porta de entrada.
    if (visita.site && visita.pagina === "marca") await banco().rpc("marca_pronta_contar_site", { p_site: visita.site });
  } catch (e) {
    console.error(`[marca-pronta] a visita não foi contada: ${e instanceof Error ? e.message : e}`);
  }
}

export interface LinhaDeVisita {
  dia: string;
  pagina: string;
  origem: string;
  total: number;
}

interface Etapas {
  pagina: number;
  arte: number;
  pagamento: number;
  cobrancas: number;
  pagos: number;
  formularios: number;
}

/** `dia` (AAAA-MM-DD) menos `n` dias. */
export function diasAtras(dia: string, n: number): string {
  const d = new Date(`${dia}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
}

/**
 * O funil de hoje e dos últimos sete dias (hoje incluído), mais de onde
 * vieram as visitas da página de venda nesses sete dias.
 */
export function resumoDoFunil(
  visitas: LinhaDeVisita[],
  pedidos: { criado_em: string; status: string }[],
  briefings: { criado_em: string }[],
  hoje: string,
  sites: { dia: string; site: string; total: number }[] = [],
): { hoje: Etapas; semana: Etapas; origens: { origem: string; total: number }[]; sites: { site: string; total: number }[] } {
  const desde = diasAtras(hoje, 6);
  const etapas = (dentro: (dia: string) => boolean): Etapas => {
    const soma = (pagina: string) => visitas.filter((v) => v.pagina === pagina && dentro(v.dia)).reduce((s, v) => s + Number(v.total), 0);
    const doPeriodo = pedidos.filter((p) => dentro(hojeNaAgenda(new Date(p.criado_em))));
    return {
      pagina: soma("marca"),
      arte: soma("arte"),
      pagamento: soma("pagar"),
      cobrancas: doPeriodo.length,
      pagos: doPeriodo.filter((p) => p.status === "pago").length,
      formularios: briefings.filter((b) => dentro(hojeNaAgenda(new Date(b.criado_em)))).length,
    };
  };
  const porOrigem = new Map<string, number>();
  for (const v of visitas) {
    if (v.pagina === "marca" && v.dia >= desde && v.dia <= hoje) porOrigem.set(v.origem, (porOrigem.get(v.origem) ?? 0) + Number(v.total));
  }
  return {
    sites: sitesDoPeriodo(sites, desde, hoje),
    hoje: etapas((dia) => dia === hoje),
    semana: etapas((dia) => dia >= desde && dia <= hoje),
    origens: [...porOrigem.entries()].map(([origem, total]) => ({ origem, total })).sort((a, b) => b.total - a.total),
  };
}

/** Os oito sites que mais mandaram visita de origem "outro" entre `desde` e `hoje`. */
function sitesDoPeriodo(sites: { dia: string; site: string; total: number }[], desde: string, hoje: string): { site: string; total: number }[] {
  const porSite = new Map<string, number>();
  for (const s of sites) {
    if (s.dia >= desde && s.dia <= hoje) porSite.set(s.site, (porSite.get(s.site) ?? 0) + Number(s.total));
  }
  return [...porSite.entries()].map(([site, total]) => ({ site, total })).sort((a, b) => b.total - a.total).slice(0, 8);
}

/** Os sites dos "outros" são um detalhe: se a tabela faltar, o funil segue sem eles. */
async function sitesDosOutros(desde: string): Promise<{ dia: string; site: string; total: number }[]> {
  const { data, error } = await banco().from("marca_pronta_sites").select("dia, site, total").gte("dia", desde);
  return error ? [] : (data ?? []);
}

/** O funil para a administração. Se algo faltar (tabela nova, banco fora), devolve `null` e o painel segue sem ele. */
export async function funilDaMarcaPronta(agora: Date = new Date()) {
  const hoje = hojeNaAgenda(agora);
  const desde = diasAtras(hoje, 6);
  const desdeInstante = new Date(`${diasAtras(hoje, 7)}T00:00:00Z`).toISOString();
  try {
    const [visitas, pedidos, briefings] = await Promise.all([
      banco().from("marca_pronta_visitas").select("dia, pagina, origem, total").gte("dia", desde),
      banco().from("marca_pronta_pedidos").select("criado_em, status").gte("criado_em", desdeInstante),
      banco().from("marca_pronta_briefings").select("criado_em").gte("criado_em", desdeInstante),
    ]);
    if (visitas.error || pedidos.error || briefings.error) return null;
    return resumoDoFunil(visitas.data ?? [], pedidos.data ?? [], briefings.data ?? [], hoje, await sitesDosOutros(desde));
  } catch {
    return null;
  }
}
