import { hojeNaCasa } from "./fuso.js";
import { db, ehMigracaoPendente } from "./supabase.js";
import { ErroDoFinanceiro, GRUPOS, type Grupo, naturezaDaReceita, somarDias, somarMeses } from "./financeiro.js";

/**
 * Financeiro — Rodada 2: o fluxo de caixa e o painel.
 *
 * O fluxo responde "vai faltar dinheiro?": o saldo de hoje, mais o que vai
 * entrar, menos o que vai sair, dia a dia. O painel responde "sobrou quanto
 * este mês?": o resultado por competência, na ordem que a mentoria cobra
 * (receita, CMV, pessoal, ocupação…), com o prime cost e o ponto de
 * equilíbrio — quanto a casa precisa vender por dia para pagar as contas.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const cliente = () => db() as any;

const DATA = /^\d{4}-\d{2}-\d{2}$/;
const ehData = (v: unknown): v is string => typeof v === "string" && DATA.test(v) && !Number.isNaN(Date.parse(`${v}T12:00:00Z`));
const c = (v: unknown) => Math.round(Number(v ?? 0) * 100);
const r = (centavos: number) => Math.round(centavos) / 100;
const fimDoMes = (iso: string) => {
  const [a, m] = iso.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(a, m, 0)).toISOString().slice(0, 10);
};
const diasEntre = (de: string, ate: string) =>
  Math.round((Date.parse(`${ate}T12:00:00Z`) - Date.parse(`${de}T12:00:00Z`)) / 86_400_000);

// ============================================================
// Fluxo de caixa
// ============================================================

export interface ContaDoFluxo {
  id: string;
  saldo_inicial: number;
  saldo_inicial_em: string;
}
export interface Pago {
  tipo: "pagar" | "receber";
  conta_id: string | null;
  pago_em: string | null;
  valor_pago: number | null;
  valor: number;
}
export interface Aberto {
  tipo: "pagar" | "receber";
  conta_id: string | null;
  vencimento: string;
  valor: number;
}
export interface TransferenciaDoFluxo {
  de_conta_id: string;
  para_conta_id: string;
  valor: number;
  dia: string;
}
export type Agrupamento = "dia" | "semana" | "mes";

/** Segunda-feira da semana do dia. */
export function inicioDaSemana(iso: string): string {
  const dow = new Date(`${iso}T12:00:00Z`).getUTCDay(); // 0 = domingo
  return somarDias(iso, -((dow + 6) % 7));
}

function chaveDoPeriodo(iso: string, agrupar: Agrupamento) {
  if (agrupar === "mes") return `${iso.slice(0, 7)}-01`;
  if (agrupar === "semana") return inicioDaSemana(iso);
  return iso;
}

/**
 * O fluxo é feito dia a dia por dentro (o alerta de "fica negativo" precisa
 * do dia exato) e agrupado por semana ou mês só para mostrar.
 *
 * - Realizado: o que foi pago ou recebido (pela data do pagamento). O saldo
 *   realizado de hoje vem só daqui.
 * - Previsto: o que está em aberto, pela data do vencimento.
 *   · A PAGAR já vencido entra HOJE — ainda vai sair.
 *   · A RECEBER já vencido NÃO entra na previsão: vai para "a cobrar". Conta
 *     atrasada do cliente não é dinheiro com data; contar com ela é o que
 *     fazia o fluxo dizer que sobrava quando ia faltar. Entra quando for
 *     recebida (baixa). O vencimento original não é alterado.
 *   · A receber futuro entra na data prevista, como previsão — não garantia.
 * - Período que começa depois de hoje: o saldo de abertura leva junto o que
 *   está previsto entre hoje e a véspera do início (uma vez só), e o retorno
 *   diz que essa abertura é projetada, não realizada.
 * - Transferência só conta quando se olha UMA conta: no total da casa, o
 *   dinheiro só mudou de lugar.
 * - Movimento antes do dia do saldo inicial da conta já está dentro dele.
 */
export function montarFluxo(params: {
  contas: ContaDoFluxo[];
  pagos: Pago[];
  abertos: Aberto[];
  transferencias: TransferenciaDoFluxo[];
  de: string;
  ate: string;
  hoje: string;
  agrupar: Agrupamento;
  contaId?: string | null;
}) {
  const { de, ate, hoje } = params;
  const contas = params.contaId ? params.contas.filter((x) => x.id === params.contaId) : params.contas;
  const abertura = new Map(contas.map((x) => [x.id, x.saldo_inicial_em]));
  const valeNaConta = (conta: string | null, dia: string) => conta !== null && abertura.has(conta) && dia >= abertura.get(conta)!;

  // Tudo em centavos (+ entra / − sai).
  let saldoInicial = 0;
  let realizadoHoje = 0;
  const entra = new Map<string, number>();
  const sai = new Map<string, number>();
  const entraPrev = new Map<string, number>();
  const saiPrev = new Map<string, number>();
  // Mexe no saldo sem ser entrada nem saída da operação: o saldo inicial de
  // uma conta e, no consolidado, a transferência cuja outra ponta ainda não
  // existe. Não é receita nem despesa, e não aparece como tal.
  const ajustes = new Map<string, number>();
  const somar = (m: Map<string, number>, k: string, v: number) => m.set(k, (m.get(k) ?? 0) + v);

  const realizado = (dia: string, v: number, sinal: 1 | -1) => {
    if (dia <= hoje) realizadoHoje += sinal * v;
    if (dia < de) saldoInicial += sinal * v;
    else if (dia <= ate) somar(sinal > 0 ? entra : sai, dia, v);
  };
  const ajuste = (dia: string, v: number) => {
    if (dia <= hoje) realizadoHoje += v;
    if (dia < de) saldoInicial += v;
    else if (dia <= ate) somar(ajustes, dia, v);
  };

  // O saldo inicial de cada conta vale a partir da SUA data. Uma conta com
  // saldo informado para depois de hoje não engorda o saldo de hoje (antes,
  // R$ 10.000 marcados para 23/12 escondiam o déficit do dia 21).
  //
  // Conta que começa depois de hoje é avisada MESMO com saldo zero: tudo o
  // que for pago nela antes desse dia fica fora do saldo (o "Caixa da casa"
  // do Miguelzin nasceu assim, com R$ 0 para o dia seguinte). O aviso diz
  // quanto já ficou de fora; nada é corrigido sozinho.
  const saldoFuturo: { conta_id: string; dia: string; valor: number; antes_da_abertura: { quantidade: number; valor: number } }[] = [];
  for (const x of contas) {
    ajuste(x.saldo_inicial_em, c(x.saldo_inicial));
    if (x.saldo_inicial_em <= hoje) continue;
    let quantidade = 0;
    let fora = 0;
    for (const p of params.pagos) {
      if (p.conta_id !== x.id || !p.pago_em || p.pago_em >= x.saldo_inicial_em) continue;
      quantidade += 1;
      fora += (p.tipo === "receber" ? 1 : -1) * c(p.valor_pago ?? p.valor);
    }
    for (const t of params.transferencias) {
      if (t.dia >= x.saldo_inicial_em || (t.de_conta_id !== x.id && t.para_conta_id !== x.id)) continue;
      quantidade += 1;
      fora += (t.para_conta_id === x.id ? 1 : -1) * c(t.valor);
    }
    saldoFuturo.push({ conta_id: x.id, dia: x.saldo_inicial_em, valor: r(c(x.saldo_inicial)), antes_da_abertura: { quantidade, valor: r(fora) } });
  }
  for (const p of params.pagos) {
    if (!p.pago_em || !valeNaConta(p.conta_id, p.pago_em)) continue;
    realizado(p.pago_em, c(p.valor_pago ?? p.valor), p.tipo === "receber" ? 1 : -1);
  }
  // Transferência: numa conta só, é entrada ou saída dela. No consolidado,
  // as duas pontas se anulam — a não ser que uma conta ainda não tenha
  // começado (a outra ponta está dentro do saldo inicial dela): aí sobra a
  // diferença, como ajuste.
  for (const t of params.transferencias) {
    const v = c(t.valor);
    if (params.contaId) {
      for (const [conta, sinal] of [[t.para_conta_id, 1], [t.de_conta_id, -1]] as const) {
        if (valeNaConta(conta, t.dia)) realizado(t.dia, v, sinal);
      }
    } else {
      const liquido = (valeNaConta(t.para_conta_id, t.dia) ? v : 0) - (valeNaConta(t.de_conta_id, t.dia) ? v : 0);
      if (liquido !== 0) ajuste(t.dia, liquido);
    }
  }

  let atrasadoPagar = 0;
  let aCobrar = 0;
  let previstoNaAbertura = 0;
  for (const a of params.abertos) {
    if (params.contaId && a.conta_id !== params.contaId) continue;
    const v = c(a.valor);
    const atrasado = a.vencimento < hoje;
    if (atrasado && a.tipo === "receber") {
      aCobrar += v;
      continue;
    }
    if (atrasado) atrasadoPagar += v;
    // O que vai sair: o atrasado sai hoje; o resto, no vencimento.
    const dia = atrasado ? hoje : a.vencimento;
    const sinal = a.tipo === "receber" ? 1 : -1;
    if (dia < de) {
      // Só acontece com período que começa depois de hoje: a previsão até
      // a véspera entra na abertura, uma vez.
      saldoInicial += sinal * v;
      previstoNaAbertura += sinal * v;
      continue;
    }
    if (dia > ate) continue;
    somar(sinal > 0 ? entraPrev : saiPrev, dia, v);
  }

  type Periodo = {
    inicio: string;
    fim: string;
    entradas: number;
    saidas: number;
    entradas_previstas: number;
    saidas_previstas: number;
    ajustes: number;
    saldo: number;
    menor_saldo: number;
    menor_saldo_dia: string;
    primeiro_negativo: string | null;
  };
  const dias = Math.min(diasEntre(de, ate), 400);
  const periodos = new Map<string, Periodo>();
  let saldo = saldoInicial;
  let primeiroNegativo: { dia: string; saldo: number } | null = null;
  let menor: { dia: string; saldo: number } | null = null;
  for (let i = 0; i <= dias; i++) {
    const dia = somarDias(de, i);
    const e = entra.get(dia) ?? 0;
    const s = sai.get(dia) ?? 0;
    const ep = entraPrev.get(dia) ?? 0;
    const sp = saiPrev.get(dia) ?? 0;
    const aj = ajustes.get(dia) ?? 0;
    saldo += e - s + ep - sp + aj;
    if (dia >= hoje && saldo < 0 && !primeiroNegativo) primeiroNegativo = { dia, saldo: r(saldo) };
    if (dia >= hoje && (!menor || saldo < menor.saldo)) menor = { dia, saldo };
    const k = chaveDoPeriodo(dia, params.agrupar);
    // Agrupado por semana ou mês, o pior dia e o primeiro déficit de dentro
    // do período continuam visíveis: o saldo do fim da semana esconde a
    // terça em que faltou.
    const per = periodos.get(k) ?? { inicio: dia, fim: dia, entradas: 0, saidas: 0, entradas_previstas: 0, saidas_previstas: 0, ajustes: 0, saldo: 0, menor_saldo: saldo, menor_saldo_dia: dia, primeiro_negativo: null };
    per.fim = dia;
    per.entradas += e;
    per.saidas += s;
    per.entradas_previstas += ep;
    per.saidas_previstas += sp;
    per.ajustes += aj;
    per.saldo = saldo;
    if (saldo < per.menor_saldo) {
      per.menor_saldo = saldo;
      per.menor_saldo_dia = dia;
    }
    if (saldo < 0 && !per.primeiro_negativo) per.primeiro_negativo = dia;
    periodos.set(k, per);
  }

  return {
    de,
    ate,
    hoje,
    agrupar: params.agrupar,
    saldo_inicial: r(saldoInicial),
    // A abertura leva previsão quando o período começa depois de hoje.
    abertura_prevista: de > hoje,
    previsto_na_abertura: r(previstoNaAbertura),
    // O que de fato está no banco hoje: só movimento realizado.
    saldo_realizado_hoje: r(realizadoHoje),
    ja_negativo: realizadoHoje < 0,
    // Conta com saldo inicial marcado para depois de hoje: só conta a partir
    // desse dia, e a tela avisa (é quase sempre data digitada errada).
    contas_com_saldo_futuro: saldoFuturo,
    saldo_final: r(saldo),
    // O menor saldo daqui para frente (no período): é o dia de mais aperto.
    menor_saldo: menor ? { dia: menor.dia, saldo: r(menor.saldo) } : null,
    primeiro_negativo: primeiroNegativo,
    atrasado_pagar: r(atrasadoPagar),
    // A receber vencido, FORA da previsão: o que há para cobrar.
    atrasado_receber: r(aCobrar),
    a_cobrar: r(aCobrar),
    periodos: [...periodos.values()].map((p) => ({
      inicio: p.inicio,
      fim: p.fim,
      entradas: r(p.entradas),
      saidas: r(p.saidas),
      entradas_previstas: r(p.entradas_previstas),
      saidas_previstas: r(p.saidas_previstas),
      // Saldo inicial de conta e transferência sem a outra ponta: muda o
      // saldo, não é entrada nem saída.
      ajustes: r(p.ajustes),
      saldo: r(p.saldo),
      menor_saldo: r(p.menor_saldo),
      menor_saldo_dia: p.menor_saldo_dia,
      primeiro_negativo: p.primeiro_negativo,
    })),
  };
}

export type Fluxo = ReturnType<typeof montarFluxo>;

/** "R$ 2.000" (sem centavos quando redondo) ou "R$ 1.234,56". */
export function reaisFalados(v: number): string {
  const centavos = Math.round(Math.abs(v) * 100) % 100 !== 0;
  return Math.abs(v).toLocaleString("pt-BR", { style: "currency", currency: "BRL", minimumFractionDigits: centavos ? 2 : 0, maximumFractionDigits: 2 }).replace(/\u00a0/g, " ");
}

/**
 * O aviso do caixa, em uma frase, para o painel, o fluxo e a tela Hoje.
 * Separa o que JÁ está negativo (realizado) do que PODE faltar (previsão), e
 * lembra o que há para cobrar — que não entrou na conta.
 */
export function avisoDoCaixa(f: Pick<Fluxo, "hoje" | "ja_negativo" | "saldo_realizado_hoje" | "primeiro_negativo" | "a_cobrar" | "atrasado_pagar">) {
  const cobrar = f.a_cobrar > 0 ? ` Há ${reaisFalados(f.a_cobrar)} em atraso para cobrar.` : "";
  if (f.ja_negativo) {
    return {
      tipo: "ja_negativo" as const,
      dia: f.hoje,
      titulo: `O caixa já está negativo: ${reaisFalados(f.saldo_realizado_hoje).replace("R$", "−R$")}.`,
      detalhe: `É o que já saiu e entrou de fato nas contas, não previsão.${cobrar}`,
      a_cobrar: f.a_cobrar,
    };
  }
  const neg = f.primeiro_negativo;
  if (!neg) return null;
  const quando = neg.dia === f.hoje ? "Hoje" : neg.dia === somarDias(f.hoje, 1) ? "Amanhã" : `Em ${neg.dia.slice(8, 10)}/${neg.dia.slice(5, 7)}`;
  return {
    tipo: "previsao" as const,
    dia: neg.dia,
    titulo: `${quando} podem faltar ${reaisFalados(neg.saldo)}.${cobrar}`,
    detalhe: `Previsão pelo que vence${f.atrasado_pagar > 0 ? " (o que já venceu e não foi pago conta para hoje)" : ""} e pelo que está para entrar na data combinada. Recebimento atrasado não entra até ser recebido.`,
    a_cobrar: f.a_cobrar,
  };
}

const comNomes = <T extends { conta_id: string }>(lista: T[], contas: { id: string; nome: string }[]) => lista.map((f) => ({ ...f, nome: contas.find((x) => x.id === f.conta_id)?.nome ?? "Uma conta" }));

async function lerTudo(venueId: string) {
  const [contas, pagos, abertos, transf] = await Promise.all([
    cliente().from("fin_contas").select("id, nome, saldo_inicial, saldo_inicial_em, ativo").eq("venue_id", venueId),
    cliente().from("fin_lancamentos").select("tipo, conta_id, pago_em, valor_pago, valor").eq("venue_id", venueId).eq("situacao", "pago").limit(50_000),
    cliente().from("fin_lancamentos").select("tipo, conta_id, vencimento, valor").eq("venue_id", venueId).eq("situacao", "aberto").limit(50_000),
    cliente().from("fin_transferencias").select("de_conta_id, para_conta_id, valor, dia").eq("venue_id", venueId).limit(20_000),
  ]);
  for (const x of [contas, pagos, abertos, transf]) if (x.error) throw new ErroDoFinanceiro(500, `Falha ao montar o fluxo: ${x.error.message}`);
  return { contas: contas.data ?? [], pagos: pagos.data ?? [], abertos: abertos.data ?? [], transferencias: transf.data ?? [] };
}

export async function fluxoDeCaixa(params: { venueId: string; timezone: string; de?: string | null; ate?: string | null; agrupar?: string | null; contaId?: string | null }) {
  const hoje = hojeNaCasa(params.timezone);
  const de = ehData(params.de) ? params.de : somarDias(hoje, -7);
  const ate = ehData(params.ate) ? params.ate : somarDias(hoje, 60);
  if (ate < de) throw new ErroDoFinanceiro(400, "A data final vem antes da inicial.");
  if (diasEntre(de, ate) > 400) throw new ErroDoFinanceiro(400, "O período vai até 400 dias.");
  const agrupar: Agrupamento = params.agrupar === "semana" || params.agrupar === "mes" ? params.agrupar : "dia";
  const dados = await lerTudo(params.venueId);
  const fluxo = montarFluxo({ ...dados, de, ate, hoje, agrupar, contaId: params.contaId && /^[0-9a-f-]{36}$/i.test(params.contaId) ? params.contaId : null });
  return {
    ...fluxo,
    contas_com_saldo_futuro: comNomes(fluxo.contas_com_saldo_futuro, dados.contas),
    aviso: avisoDoCaixa(fluxo),
    contas: dados.contas.filter((x: { ativo: boolean }) => x.ativo).map((x: { id: string; nome: string }) => ({ id: x.id, nome: x.nome })),
  };
}

// ============================================================
// Resultado do mês (competência) e painel
// ============================================================

export interface LancamentoDoResultado {
  tipo: "pagar" | "receber";
  categoria_id: string | null;
  valor: number;
  competencia: string;
  /** "pdv" = a receita veio das mesmas vendas do PDV: é o vínculo que permite não somar duas vezes. */
  origem?: string | null;
}

/**
 * As vendas de fora do Financeiro (faturamento do dia, da Zig ou digitado no
 * Custos e estoque) num mês. `falhou` não é zero: é "não sei".
 */
export interface VendasExternas {
  estado: "com_dados" | "sem_dados" | "falhou";
  total: number;
  /** De onde veio: "pdv" (Zig), "manual" (digitado) ou os dois. */
  origens?: string[];
}

/**
 * Em que pé está o resultado do mês:
 *  - completo: dá para concluir (só Financeiro, ou vendas de fora vinculadas);
 *  - incompleto: há vendas de fora e nenhuma receita no Financeiro;
 *  - a_conferir: há os dois, sem vínculo que prove que são as mesmas vendas;
 *  - indisponivel: a consulta das vendas de fora falhou.
 * Fora de "completo", lucro, prejuízo, margem, percentuais e ponto de
 * equilíbrio não saem: sairiam errados (a casa que lança a venda só na Zig
 * aparecia com prejuízo do tamanho das compras).
 */
export type SituacaoDoResultado = "completo" | "incompleto" | "a_conferir" | "indisponivel";

export interface CategoriaDoResultado {
  id: string;
  nome: string;
  pai_id: string | null;
  grupo: Grupo;
  tipo: "receita" | "despesa";
}

const FIXOS: Grupo[] = ["pessoal", "ocupacao", "operacao", "administrativo", "marketing", "financeiro"];

/**
 * O resultado do mês, por competência: o que é DO mês, pago ou não. A conta
 * sem categoria cai em "Outros" (despesa) ou em Receitas (receita) — e o
 * painel avisa quanto está sem categoria, porque número sem categoria é
 * número que ninguém confere.
 *
 * Receita de VENDAS (categorias debaixo de "Vendas") fica separada das
 * outras receitas (patrocínio, rendimento): é ela que se compara com as
 * vendas de fora e que serve de base aos percentuais.
 *
 * `vendas` são as vendas registradas fora do Financeiro (ver VendasExternas).
 * Um número sozinho é aceito por compatibilidade: maior que zero = com dados.
 */
export function montarResultado(lancamentos: LancamentoDoResultado[], categorias: CategoriaDoResultado[], vendas: VendasExternas | number = 0) {
  const externas: VendasExternas = typeof vendas === "number" ? { estado: vendas > 0 ? "com_dados" : "sem_dados", total: vendas } : vendas;
  const porId = new Map(categorias.map((x) => [x.id, x]));
  const topo = (id: string | null) => {
    const cat = id ? porId.get(id) : undefined;
    if (!cat) return null;
    return cat.pai_id ? porId.get(cat.pai_id) ?? cat : cat;
  };
  const porGrupo = new Map<Grupo, number>();
  const porCategoria = new Map<string, { id: string; nome: string; grupo: Grupo; valor: number }>();
  let semCategoria = 0;
  let semCategoriaQtd = 0;
  let receitaDeVendas = 0;
  let vendasVinculadas = 0;
  for (const l of lancamentos) {
    const v = c(l.valor);
    const cat = l.categoria_id ? porId.get(l.categoria_id) : undefined;
    const pai = topo(l.categoria_id);
    const grupo: Grupo = cat?.grupo ?? (l.tipo === "receber" ? "receita" : "outros");
    // Receita lançada em categoria de despesa (ou o contrário) entra com o sinal certo.
    const sinal = (grupo === "receita") === (l.tipo === "receber") ? 1 : -1;
    porGrupo.set(grupo, (porGrupo.get(grupo) ?? 0) + sinal * v);
    if (grupo === "receita" && l.tipo === "receber") {
      const ehVenda = l.origem === "pdv" || (pai ? naturezaDaReceita(pai.nome) === "vendas" : false);
      if (ehVenda) receitaDeVendas += v;
      if (l.origem === "pdv") vendasVinculadas += v;
    }
    if (!cat) {
      semCategoria += v;
      semCategoriaQtd++;
    }
    const chave = pai?.id ?? `sem-${grupo}`;
    const atual = porCategoria.get(chave) ?? { id: chave, nome: pai?.nome ?? "Sem categoria", grupo, valor: 0 };
    atual.valor += sinal * v;
    porCategoria.set(chave, atual);
  }
  const g = (id: Grupo) => porGrupo.get(id) ?? 0;
  const receita = g("receita");
  const outrasReceitas = receita - receitaDeVendas;
  const vendasDeFora = c(externas.total);

  // Em que pé está, comparando sempre em centavos.
  let situacao: SituacaoDoResultado;
  if (externas.estado === "falhou") situacao = "indisponivel";
  else if (externas.estado === "sem_dados" || vendasDeFora <= 0) situacao = "completo";
  // Com vínculo (origem "pdv"), só é completo se o vinculado bate com as
  // vendas de fora E não há outra venda lançada à mão: sem vínculo
  // individual, não dá para provar que a venda manual é de outro canal e não
  // a mesma venda lançada de novo. Nada é apagado nem descontado: fica a
  // conferir. Outras receitas (patrocínio) não entram nessa dúvida.
  else if (vendasVinculadas > 0) situacao = vendasVinculadas === vendasDeFora && receitaDeVendas === vendasVinculadas ? "completo" : "a_conferir";
  else if (receita === 0) situacao = "incompleto";
  else situacao = "a_conferir";
  const conclusivo = situacao === "completo";

  // A base dos percentuais é SÓ a venda. Patrocínio, rendimento e outras
  // receitas entram no resultado, nunca no denominador: R$ 500 de patrocínio
  // como base fazia R$ 35.000 de compras virarem 7.000%. Sem venda
  // identificada, os indicadores que dependem dela ficam indisponíveis.
  const base = conclusivo && receitaDeVendas > 0 ? receitaDeVendas : 0;
  const pct = (v: number) => (base > 0 ? Math.round((v / base) * 1000) / 10 : null);
  const receitaLiquida = receita - g("deducao");
  const margemBruta = receitaLiquida - g("cmv");
  const operacionais = g("pessoal") + g("ocupacao") + g("operacao") + g("administrativo") + g("marketing");
  const resultadoOperacional = margemBruta - operacionais;
  const antesDosSocios = resultadoOperacional - g("financeiro") - g("outros");
  const resultadoFinal = antesDosSocios - g("investimento") - g("retirada");

  // Ponto de equilíbrio: o custo fixo dividido pela margem de contribuição
  // (o que sobra de cada real vendido depois do imposto, da taxa e do CMV).
  const variaveis = g("deducao") + g("cmv");
  const fixos = FIXOS.reduce((s, x) => s + g(x), 0);
  const margemContribuicao = base > 0 ? 1 - variaveis / base : null;
  const pontoDeEquilibrio = margemContribuicao && margemContribuicao > 0 ? Math.round(fixos / margemContribuicao) : null;
  const seConclusivo = (v: number) => (conclusivo ? r(v) : null);

  return {
    situacao,
    conclusivo,
    aviso: avisoDoResultado(situacao, vendasDeFora, receita, outrasReceitas, { vinculadas: vendasVinculadas, manuais: receitaDeVendas - vendasVinculadas }),
    // Resultado completo, mas sem venda identificada: os valores valem, os
    // percentuais sobre vendas não existem.
    indicadores_de_vendas: base > 0,
    aviso_dos_indicadores:
      conclusivo && base === 0 && (receita !== 0 || GRUPOS.some((x) => x.id !== "receita" && g(x.id) !== 0))
        ? outrasReceitas > 0
          ? `Nenhuma receita do mês está classificada como venda (há ${reaisInteiros(outrasReceitas)} em outras receitas). Os percentuais sobre vendas e o ponto de equilíbrio ficam indisponíveis até as vendas serem lançadas numa categoria dentro de "Vendas".`
          : `Nenhuma venda lançada no mês. Os percentuais sobre vendas e o ponto de equilíbrio ficam indisponíveis.`
        : null,
    vendas_externas: { estado: externas.estado, total: r(vendasDeFora), origens: externas.origens ?? [] },
    receita_de_vendas: r(receitaDeVendas),
    outras_receitas: r(outrasReceitas),
    base_dos_percentuais: base > 0 ? ("vendas" as const) : null,
    receita: r(receita),
    deducoes: r(g("deducao")),
    receita_liquida: seConclusivo(receitaLiquida),
    cmv: r(g("cmv")),
    margem_bruta: seConclusivo(margemBruta),
    despesas: r(GRUPOS.filter((x) => x.id !== "receita").reduce((t, x) => t + g(x.id), 0)),
    linhas: GRUPOS.filter((x) => x.id !== "receita").map((x) => ({ grupo: x.id, nome: x.nome, valor: r(g(x.id)), pct: pct(g(x.id)) })),
    resultado_operacional: seConclusivo(resultadoOperacional),
    resultado_final: seConclusivo(resultadoFinal),
    pct: {
      // Tudo sobre a MESMA base (as vendas): a receita total pode passar de
      // 100% quando há patrocínio, e é isso que deixa as linhas comparáveis.
      vendas: pct(receitaDeVendas),
      outras_receitas: pct(outrasReceitas),
      receita: pct(receita),
      receita_liquida: pct(receitaLiquida),
      // Hoje a única fonte de custo de mercadoria são as COMPRAS lançadas:
      // é "compras sobre vendas", não o consumo real (o estoque não entra).
      cmv: pct(g("cmv")),
      compras_sobre_vendas: pct(g("cmv")),
      pessoal: pct(g("pessoal")),
      prime_cost: pct(g("cmv") + g("pessoal")),
      ocupacao: pct(g("ocupacao")),
      resultado_operacional: pct(resultadoOperacional),
      resultado_final: pct(resultadoFinal),
    },
    custos_fixos: r(fixos),
    margem_de_contribuicao: margemContribuicao === null ? null : Math.round(margemContribuicao * 1000) / 10,
    ponto_de_equilibrio: pontoDeEquilibrio === null ? null : r(pontoDeEquilibrio),
    sem_categoria: { valor: r(semCategoria), quantidade: semCategoriaQtd },
    categorias: [...porCategoria.values()]
      .map((x) => ({ ...x, valor: r(x.valor), pct: pct(x.valor) }))
      .sort((a, b) => b.valor - a.valor),
  };
}

function reaisInteiros(centavos: number): string {
  return reaisFalados(centavos / 100);
}

/** A frase do resultado que não dá para concluir — sem conta que não fecha. */
export function avisoDoResultado(
  situacao: SituacaoDoResultado,
  vendasDeFora: number,
  receita: number,
  outras: number,
  vendas: { vinculadas: number; manuais: number } = { vinculadas: 0, manuais: 0 },
): string | null {
  if (situacao === "completo") return null;
  if (situacao === "a_conferir" && vendas.vinculadas > 0 && vendas.manuais > 0) {
    return `As vendas do PDV no Financeiro (${reaisInteiros(vendas.vinculadas)}) batem com as vendas registradas, e há mais ${reaisInteiros(vendas.manuais)} em vendas lançadas à mão. Pode ser outro canal ou a mesma venda lançada duas vezes: confira antes de avaliar o resultado. Nenhum lançamento foi descontado.`;
  }
  if (situacao === "a_conferir" && vendas.vinculadas > 0) {
    return `As vendas do PDV no Financeiro (${reaisInteiros(vendas.vinculadas)}) não batem com as vendas registradas (${reaisInteiros(vendasDeFora)}). Confira a diferença antes de avaliar o resultado.`;
  }
  if (situacao === "indisponivel") return "Não consegui consultar as vendas registradas deste mês agora. O resultado fica sem conclusão até a consulta voltar.";
  if (situacao === "incompleto") {
    return `Há ${reaisInteiros(vendasDeFora)} em vendas registradas, e nenhuma receita no Financeiro. Lance as vendas no Financeiro (ou confira o período) antes de avaliar lucro ou prejuízo.`;
  }
  return `Há ${reaisInteiros(vendasDeFora)} em vendas registradas e ${reaisInteiros(receita)} em receitas no Financeiro${outras > 0 && outras === receita ? " (nenhuma como venda)" : ""}. Confira a diferença antes de avaliar o resultado.`;
}

/** Quanto vence (e quanto já atrasou) daqui até N dias. */
export function aVencer(abertos: Aberto[], hoje: string) {
  const em = (dias: number) => somarDias(hoje, dias);
  const soma = (tipo: "pagar" | "receber", f: (a: Aberto) => boolean) => r(abertos.filter((a) => a.tipo === tipo && f(a)).reduce((s, a) => s + c(a.valor), 0));
  const bloco = (tipo: "pagar" | "receber") => ({
    atrasado: soma(tipo, (a) => a.vencimento < hoje),
    hoje: soma(tipo, (a) => a.vencimento === hoje),
    proximos_7: soma(tipo, (a) => a.vencimento > hoje && a.vencimento <= em(7)),
    proximos_30: soma(tipo, (a) => a.vencimento > hoje && a.vencimento <= em(30)),
  });
  return { pagar: bloco("pagar"), receber: bloco("receber") };
}

export async function painelFinanceiro(params: { venueId: string; timezone: string; mes?: string | null }) {
  const hoje = hojeNaCasa(params.timezone);
  const mes = typeof params.mes === "string" && /^\d{4}-\d{2}$/.test(params.mes) ? `${params.mes}-01` : `${hoje.slice(0, 7)}-01`;
  const fim = fimDoMes(mes);
  const seisMeses = somarMeses(mes, -5);

  const [cats, competencia, caixa, fatur, dados] = await Promise.all([
    cliente().from("fin_categorias").select("id, nome, pai_id, grupo, tipo").eq("venue_id", params.venueId),
    cliente().from("fin_lancamentos").select("tipo, categoria_id, valor, competencia, origem").eq("venue_id", params.venueId).neq("situacao", "cancelado").gte("competencia", seisMeses).lte("competencia", fim).limit(50_000),
    cliente().from("fin_lancamentos").select("tipo, valor_pago, valor").eq("venue_id", params.venueId).eq("situacao", "pago").gte("pago_em", mes).lte("pago_em", fim).limit(50_000),
    cliente().from("faturamento_diario").select("data_referencia, valor, origem").eq("venue_id", params.venueId).gte("data_referencia", seisMeses).lte("data_referencia", fim).limit(5_000),
    lerTudo(params.venueId),
  ]);
  for (const x of [cats, competencia, caixa]) if (x.error) throw new ErroDoFinanceiro(500, `Falha ao montar o painel: ${x.error.message}`);
  const categorias = (cats.data ?? []) as CategoriaDoResultado[];
  const lanc = (competencia.data ?? []) as LancamentoDoResultado[];
  // O faturamento do estoque (Zig ou digitado) é opcional: casa sem o
  // Custos e estoque simplesmente não tem (a tabela nem existe = sem dados).
  // Uma consulta que FALHOU é outra coisa: não vira zero.
  const falhouVendas = Boolean(fatur.error && !ehMigracaoPendente(fatur.error.message));
  if (fatur.error && falhouVendas) console.error("[financeiro] vendas registradas indisponíveis:", fatur.error.message);
  const vendasPorMes = new Map<string, { total: number; origens: Set<string> }>();
  for (const f of (fatur.error ? [] : fatur.data ?? []) as { data_referencia: string; valor: number; origem: string | null }[]) {
    const k = `${f.data_referencia.slice(0, 7)}-01`;
    const atual = vendasPorMes.get(k) ?? { total: 0, origens: new Set<string>() };
    atual.total += c(f.valor);
    if (f.origem) atual.origens.add(f.origem);
    vendasPorMes.set(k, atual);
  }
  const vendasDe = (m: string): VendasExternas => {
    if (falhouVendas) return { estado: "falhou", total: 0 };
    const v = vendasPorMes.get(m);
    return v && v.total > 0 ? { estado: "com_dados", total: r(v.total), origens: [...v.origens] } : { estado: "sem_dados", total: 0 };
  };

  const doMes = (m: string) => lanc.filter((l) => l.competencia >= m && l.competencia <= fimDoMes(m));
  const resultado = montarResultado(doMes(mes), categorias, vendasDe(mes));
  const meses = Array.from({ length: 6 }, (_, i) => somarMeses(seisMeses, i)).map((m) => {
    const x = montarResultado(doMes(m), categorias, vendasDe(m));
    // Mês sem conclusão vai com resultado nulo: o gráfico e o PDF mostram
    // "incompleto", nunca um prejuízo que não existiu.
    return { mes: m, situacao: x.situacao, receita: x.receita, vendas: x.vendas_externas.estado === "falhou" ? null : x.vendas_externas.total, despesas: x.despesas, resultado: x.resultado_final, prime_cost: x.pct.prime_cost };
  });

  const caixaDoMes = { entradas: 0, saidas: 0 };
  for (const l of (caixa.data ?? []) as { tipo: string; valor_pago: number | null; valor: number }[]) {
    caixaDoMes[l.tipo === "receber" ? "entradas" : "saidas"] += c(l.valor_pago ?? l.valor);
  }

  const fluxo = montarFluxo({ ...dados, de: hoje, ate: somarDias(hoje, 30), hoje, agrupar: "dia" });
  const diasNoMes = Number(fim.slice(8, 10));
  return {
    mes,
    hoje,
    // Só o realizado: o que já foi pago e recebido, até hoje.
    saldo_hoje: fluxo.saldo_realizado_hoje,
    saldo_em_30_dias: fluxo.saldo_final,
    menor_saldo_30_dias: fluxo.menor_saldo,
    primeiro_negativo: fluxo.primeiro_negativo,
    a_cobrar: fluxo.a_cobrar,
    aviso_do_caixa: avisoDoCaixa(fluxo),
    // Conta que começa depois de hoje (mesmo com R$ 0): o painel também avisa.
    contas_com_saldo_futuro: comNomes(fluxo.contas_com_saldo_futuro, dados.contas),
    a_vencer: aVencer(dados.abertos, hoje),
    resultado,
    vendas_do_mes: falhouVendas ? null : r(vendasPorMes.get(mes)?.total ?? 0),
    vendas_indisponiveis: falhouVendas,
    ponto_de_equilibrio_por_dia: resultado.ponto_de_equilibrio === null ? null : Math.round((resultado.ponto_de_equilibrio / diasNoMes) * 100) / 100,
    caixa_do_mes: { entradas: r(caixaDoMes.entradas), saidas: r(caixaDoMes.saidas), saldo: r(caixaDoMes.entradas - caixaDoMes.saidas) },
    meses,
  };
}
