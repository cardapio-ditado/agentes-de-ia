import { randomUUID } from "node:crypto";
import { db, ehMigracaoPendente } from "./supabase.js";

/**
 * MARCA PRONTA — o briefing da call e a pasta de cada cliente.
 *
 * A página /marca/briefing (public/marca-briefing.html) manda para cá as
 * respostas de quem comprou a call. Este módulo:
 *
 *   1. guarda as respostas numa linha de `marca_pronta_briefings`;
 *   2. reserva o horário da call — a reserva É a linha: o índice único
 *      (call_dia, call_horario) recusa a segunda casa no mesmo horário;
 *   3. abre a pasta do cliente no balde `marca-pronta`, deixa lá um
 *      briefing.txt legível e devolve, para cada arquivo que o navegador
 *      disse que ia mandar, um endereço assinado de envio.
 *
 * O ARQUIVO NÃO PASSA PELO SERVIDOR. A função na Vercel aceita corpo de até
 * ~4,5 MB, e cardápio em PDF passa disso fácil. O navegador sobe direto para
 * o balde pelo endereço assinado — que vale para um caminho só, um envio só.
 *
 * As funções puras (nomes, validação, texto) ficam separadas das que falam
 * com o banco: são elas que os testes cobrem (marcaPronta.test.ts).
 */

export const BALDE_MARCA_PRONTA = "marca-pronta";
const TABELA = "marca_pronta_briefings";
const ANOTACOES = "marca_pronta_anotacoes";
const BLOQUEIOS = "marca_pronta_bloqueios";

/** A agenda vive no relógio de Cuiabá, onde a call acontece. */
export const FUSO_DA_AGENDA = "America/Cuiaba";
/** Até quando dá para marcar: a página mostra duas semanas; a folga é para o relógio do cliente. */
const DIAS_A_FRENTE_NO_MAXIMO = 60;

export const HORARIOS_DA_CALL = { T10: "das 10h às 12h", T16: "das 16h às 18h" } as const;
export type HorarioDaCall = keyof typeof HORARIOS_DA_CALL;

/** O mesmo limite do balde (ver a migração). */
export const LIMITE_ARQUIVO_BYTES = 25 * 1024 * 1024;

/** Quantos arquivos cabem em cada gaveta da pasta. */
export const GAVETAS = { logo: 3, fotos: 20, cardapio: 5, artes: 8 } as const;
export type Gaveta = keyof typeof GAVETAS;

/** O que o balde aceita, e com que extensão o arquivo é guardado. */
const EXTENSAO_POR_TIPO: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/heic": "heic",
  "image/heif": "heif",
  "image/svg+xml": "svg",
  "application/pdf": "pdf",
};

/** Os campos de texto do formulário e o tamanho que cada um pode ter. */
const CAMPOS_DE_TEXTO: Record<string, number> = {
  casa: 60,
  nome: 60,
  whatsapp: 20,
  cidade: 50,
  instagram: 40,
  tipo: 60,
  ia: 20,
  conta: 40,
  logo: 40,
  cores: 80,
  palavras: 80,
  quem: 30,
  quantas: 30,
  promocoes: 240,
  programacao: 240,
  datas: 200,
  referencias: 200,
  evitar: 200,
  agenda: 100,
};

/** Como cada campo aparece no briefing.txt, na ordem em que aparece. */
const ROTULOS: Array<[string, string]> = [
  ["casa", "Casa"],
  ["tipo", "Tipo de casa"],
  ["cidade", "Cidade"],
  ["nome", "Responsável"],
  ["whatsapp", "WhatsApp"],
  ["instagram", "Instagram"],
  ["ia", "IA"],
  ["conta", "Conta da IA"],
  ["logo", "Logo"],
  ["cores", "Cores"],
  ["palavras", "Em três palavras"],
  ["quem", "Quem faz as artes hoje"],
  ["quantas", "Quantas artes"],
  ["promocoes", "Promoções"],
  ["programacao", "Programação"],
  ["datas", "Datas"],
  ["referencias", "Referências"],
  ["evitar", "Não quer"],
  ["agenda", "Outra opção de horário"],
];

export class ErroDoBriefing extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ErroDoBriefing";
  }
}

export interface ArquivoPedido {
  gaveta: Gaveta;
  /** O nome que veio do aparelho do cliente — só para ele reconhecer na tela. */
  nome: string;
  tipo: string;
  tamanho: number;
}

export interface CallEscolhida {
  dia: string;
  horario: HorarioDaCall;
}

export interface BriefingValidado {
  respostas: Record<string, string>;
  call: CallEscolhida | null;
  arquivos: ArquivoPedido[];
}

export interface EnvioAssinado {
  gaveta: Gaveta;
  nome: string;
  /** Onde o arquivo vai morar dentro do balde. */
  caminho: string;
  /** Endereço assinado para o PUT. `null` = não deu para assinar; a página avisa. */
  url: string | null;
}

// ============================================================
// Funções puras
// ============================================================

const limpo = (valor: unknown): string => (typeof valor === "string" ? valor.replace(/\s+/g, " ").trim() : "");

/** "Bar do Zé & Cia." → "bar-do-ze-cia". Sem acento, sem espaço, sem ponto. */
export function slugDaCasa(nome: string): string {
  const slug = nome
    .normalize("NFD")
    // \p{M}: os acentos que o NFD separou das letras.
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  return slug || "casa";
}

/** A data de hoje (AAAA-MM-DD) no relógio da agenda. */
export function hojeNaAgenda(agora: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: FUSO_DA_AGENDA,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(agora);
}

/**
 * O nome da pasta do cliente: data + casa + começo do id.
 *
 * A data na frente deixa a listagem do balde em ordem de chegada; o pedaço
 * do id separa duas casas de mesmo nome no mesmo dia.
 */
export function nomeDaPasta(casa: string, id: string, hoje: string): string {
  return `${hoje}-${slugDaCasa(casa)}-${id.replace(/-/g, "").slice(0, 8)}`;
}

/**
 * O nome com que o arquivo é guardado: a ordem na gaveta + o nome original
 * saneado + a extensão que o TIPO manda (não a que veio no nome — "foto.pdf"
 * que é JPEG fica .jpg).
 */
export function nomeNoBalde(indice: number, nomeOriginal: string, extensao: string): string {
  const semExtensao = nomeOriginal.replace(/\.[a-z0-9]{1,5}$/i, "");
  const base = slugDaCasa(semExtensao).slice(0, 40).replace(/-+$/g, "");
  return `${String(indice).padStart(2, "0")}-${base === "casa" ? "arquivo" : base}.${extensao}`;
}

/** Os textos do formulário, cortados no tamanho de cada campo. Campo estranho é ignorado. */
export function respostasDoCorpo(corpo: Record<string, unknown>): Record<string, string> {
  const respostas: Record<string, string> = {};
  for (const [campo, maximo] of Object.entries(CAMPOS_DE_TEXTO)) {
    const valor = limpo(corpo[campo]).slice(0, maximo);
    if (valor) respostas[campo] = valor;
  }
  return respostas;
}

/**
 * A call escolhida, ou `null` se a pessoa não escolheu.
 *
 * Dia sem horário (ou o contrário) é erro, não "sem call": a página avisa
 * antes, e se chegou aqui pela metade alguma coisa quebrou no caminho.
 */
export function callDoCorpo(corpo: Record<string, unknown>, hoje: string): CallEscolhida | null {
  const dia = limpo(corpo.dia);
  const horario = limpo(corpo.horario);
  if (!dia && !horario) return null;
  if (!dia || !horario) throw new ErroDoBriefing(400, "A call precisa de dia e horário.");
  if (!(horario in HORARIOS_DA_CALL)) throw new ErroDoBriefing(400, "Horário da call desconhecido.");

  const ms = /^\d{4}-\d{2}-\d{2}$/.test(dia) ? Date.parse(`${dia}T00:00:00Z`) : Number.NaN;
  // toISOString devolve a mesma data: barra "2026-02-31", que o Date.parse aceita e empurra para março.
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== dia) {
    throw new ErroDoBriefing(400, "Dia da call inválido.");
  }
  const dias = Math.round((ms - Date.parse(`${hoje}T00:00:00Z`)) / 86_400_000);
  if (dias < 0) throw new ErroDoBriefing(400, "Esse dia já passou. Escolha outro.");
  if (dias > DIAS_A_FRENTE_NO_MAXIMO) throw new ErroDoBriefing(400, "Esse dia está longe demais. Escolha um mais perto.");
  return { dia, horario: horario as HorarioDaCall };
}

/** A lista de arquivos que o navegador diz que vai mandar, conferida. */
export function arquivosDoCorpo(corpo: Record<string, unknown>): ArquivoPedido[] {
  const brutos = Array.isArray(corpo.arquivos) ? corpo.arquivos : [];
  const porGaveta: Record<string, number> = {};
  return brutos.map((bruto) => {
    const o = (bruto ?? {}) as Record<string, unknown>;
    const gaveta = limpo(o.gaveta);
    const nome = limpo(o.nome).slice(0, 120) || "arquivo";
    const tipo = limpo(o.tipo).toLowerCase();
    const tamanho = Number(o.tamanho);

    if (!(gaveta in GAVETAS)) throw new ErroDoBriefing(400, "Tipo de arquivo do formulário desconhecido.");
    if (!EXTENSAO_POR_TIPO[tipo]) {
      throw new ErroDoBriefing(400, `Não consigo guardar "${nome}". Mande em JPG, PNG, WEBP, HEIC, SVG ou PDF.`);
    }
    if (!Number.isFinite(tamanho) || tamanho <= 0) throw new ErroDoBriefing(400, `O arquivo "${nome}" chegou vazio.`);
    if (tamanho > LIMITE_ARQUIVO_BYTES) throw new ErroDoBriefing(400, `O arquivo "${nome}" passa de 25 MB.`);

    porGaveta[gaveta] = (porGaveta[gaveta] ?? 0) + 1;
    if (porGaveta[gaveta] > GAVETAS[gaveta as Gaveta]) {
      throw new ErroDoBriefing(400, `Arquivos demais em "${gaveta}": o máximo é ${GAVETAS[gaveta as Gaveta]}.`);
    }
    return { gaveta: gaveta as Gaveta, nome, tipo, tamanho };
  });
}

/** Confere o corpo inteiro do formulário. Estoura `ErroDoBriefing` com a frase que vai para a tela. */
export function validarBriefing(corpo: Record<string, unknown>, hoje: string): BriefingValidado {
  const respostas = respostasDoCorpo(corpo);
  if (!respostas.casa) throw new ErroDoBriefing(400, "Falta o nome da casa.");
  if (!respostas.nome) throw new ErroDoBriefing(400, "Falta o seu nome.");
  // O número é o único jeito de falar com a pessoa: o briefing não passa mais pelo WhatsApp.
  if ((respostas.whatsapp ?? "").replace(/\D/g, "").length < 10) {
    throw new ErroDoBriefing(400, "Falta o seu WhatsApp, com DDD.");
  }
  if (!respostas.ia) throw new ErroDoBriefing(400, "Falta dizer qual IA você usa.");
  if (corpo.consentimento !== true) {
    throw new ErroDoBriefing(400, "Para guardar suas respostas e arquivos, marque a caixa de autorização.");
  }
  return { respostas, call: callDoCorpo(corpo, hoje), arquivos: arquivosDoCorpo(corpo) };
}

/** "2026-12-10" → "quinta, 10/12". */
export function dataPorExtenso(dia: string): string {
  const ms = Date.parse(`${dia}T00:00:00Z`);
  const semana = new Intl.DateTimeFormat("pt-BR", { timeZone: "UTC", weekday: "long" }).format(ms).replace("-feira", "");
  const numero = new Intl.DateTimeFormat("pt-BR", { timeZone: "UTC", day: "2-digit", month: "2-digit" }).format(ms);
  return `${semana}, ${numero}`;
}

/** Os caminhos dos arquivos dentro da pasta, na ordem em que chegaram. */
export function caminhosDosArquivos(pasta: string, arquivos: ArquivoPedido[]): Array<ArquivoPedido & { caminho: string }> {
  const ordem: Record<string, number> = {};
  return arquivos.map((arquivo) => {
    ordem[arquivo.gaveta] = (ordem[arquivo.gaveta] ?? 0) + 1;
    const nome = nomeNoBalde(ordem[arquivo.gaveta]!, arquivo.nome, EXTENSAO_POR_TIPO[arquivo.tipo]!);
    return { ...arquivo, caminho: `${pasta}/${arquivo.gaveta}/${nome}` };
  });
}

/** O briefing.txt que fica na pasta: as respostas, para ler sem abrir o banco. */
export function textoDoBriefing(dados: {
  pasta: string;
  recebidoEm: string;
  respostas: Record<string, string>;
  call: CallEscolhida | null;
  caminhos: string[];
}): string {
  const linhas = [
    "BRIEFING — MARCA PRONTA",
    `Pasta: ${dados.pasta}`,
    `Recebido em: ${dados.recebidoEm} (horário de Cuiabá)`,
    dados.call
      ? `Call: ${dataPorExtenso(dados.call.dia)}, ${HORARIOS_DA_CALL[dados.call.horario]} (horário de Cuiabá)`
      : "Call: nenhum horário escolhido",
    "",
    ...ROTULOS.filter(([campo]) => dados.respostas[campo]).map(([campo, rotulo]) => `${rotulo}: ${dados.respostas[campo]}`),
    "",
    dados.caminhos.length
      ? `Arquivos previstos (${dados.caminhos.length}) — o que chegou de verdade é o que está nesta pasta:`
      : "Nenhum arquivo enviado pelo formulário.",
    ...dados.caminhos.map((caminho) => `  ${caminho.slice(dados.pasta.length + 1)}`),
  ];
  return `${linhas.join("\n")}\n`;
}

// ---------- Administração: o que chega da página /marca/admin ----------

export const ETAPAS = {
  recebido: "Recebido",
  confirmado: "Call confirmada",
  call_feita: "Call feita",
  entregue: "Entregue",
} as const;
export type Etapa = keyof typeof ETAPAS;

export function etapaDoCorpo(valor: unknown): Etapa {
  const etapa = limpo(valor);
  if (!(etapa in ETAPAS)) throw new ErroDoBriefing(400, "Etapa desconhecida.");
  return etapa as Etapa;
}

/** O texto de uma anotação: as quebras de linha ficam, o resto é aparado. */
export function textoDaAnotacao(valor: unknown): string {
  const texto = typeof valor === "string" ? valor.replace(/\r\n?/g, "\n").replace(/\n{3,}/g, "\n\n").trim() : "";
  if (!texto) throw new ErroDoBriefing(400, "Escreva a anotação antes de salvar.");
  if (texto.length > 4000) throw new ErroDoBriefing(400, "A anotação passa de 4.000 caracteres. Divida em duas.");
  return texto;
}

export interface PedidoDeBloqueio {
  dia: string;
  /** Vazio = o dia inteiro. */
  horario: "" | HorarioDaCall;
  fechado: boolean;
  motivo: string | null;
}

/** Fechar ou abrir um horário (ou o dia inteiro) da agenda. */
export function bloqueioDoCorpo(corpo: Record<string, unknown>): PedidoDeBloqueio {
  const dia = limpo(corpo.dia);
  const horario = limpo(corpo.horario);
  const ms = /^\d{4}-\d{2}-\d{2}$/.test(dia) ? Date.parse(`${dia}T00:00:00Z`) : Number.NaN;
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== dia) throw new ErroDoBriefing(400, "Dia inválido.");
  if (horario && !(horario in HORARIOS_DA_CALL)) throw new ErroDoBriefing(400, "Horário desconhecido.");
  if (typeof corpo.fechado !== "boolean") throw new ErroDoBriefing(400, "Diga se é para fechar ou abrir o horário.");
  return { dia, horario: horario as "" | HorarioDaCall, fechado: corpo.fechado, motivo: limpo(corpo.motivo).slice(0, 120) || null };
}

const EH_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** O id que veio no endereço. Qualquer coisa que não seja um uuid é "não existe". */
export function idDoCliente(valor: string): string {
  if (!EH_UUID.test(valor)) throw new ErroDoBriefing(404, "Cliente não encontrado.");
  return valor.toLowerCase();
}

// ============================================================
// Banco e balde
// ============================================================

// Tabelas fora do database.types.ts — o `any` deliberado do resto do código.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const de = (nome: string) => (db() as any).from(nome);
const tabela = () => de(TABELA);

/** O BOM: três bytes no começo do arquivo que dizem "isto é UTF-8". */
const MARCA_DE_UTF8 = String.fromCharCode(0xfeff);

const SEM_MIGRACAO =
  "O formulário ainda não está ligado ao banco. Mande suas respostas pelo WhatsApp enquanto isso.";

/**
 * O que a página não pode oferecer, de hoje em diante: os horários já
 * reservados ("2026-12-10T10") e o que a administração fechou à mão — um
 * horário ("2026-12-24T16") ou o dia inteiro ("2026-12-25").
 */
export async function agendaOcupada(agora: Date = new Date()): Promise<string[]> {
  const hoje = hojeNaAgenda(agora);
  const [reservas, bloqueios] = await Promise.all([
    tabela().select("call_dia, call_horario").not("call_dia", "is", null).gte("call_dia", hoje),
    de(BLOQUEIOS).select("dia, horario").gte("dia", hoje),
  ]);
  if (reservas.error) {
    if (ehMigracaoPendente(reservas.error.message)) throw new ErroDoBriefing(503, SEM_MIGRACAO);
    throw new ErroDoBriefing(500, `Falha ao ler a agenda: ${reservas.error.message}`);
  }
  // Bloqueio é o que veio depois (migração da administração): se a tabela
  // ainda não existe, a agenda vale só com as reservas.
  const fechados = bloqueios.error ? [] : ((bloqueios.data ?? []) as Array<{ dia: string; horario: string }>);
  return [
    ...((reservas.data ?? []) as Array<{ call_dia: string; call_horario: string }>).map((l) => `${l.call_dia}${l.call_horario}`),
    ...fechados.map((b) => `${b.dia}${b.horario}`),
  ];
}

/**
 * Guarda o briefing, reserva a call e abre a pasta do cliente.
 *
 * A ordem importa: a linha vem primeiro porque é ela que reserva o horário —
 * descobrir que o horário foi tomado DEPOIS de subir vinte fotos no 4G seria
 * cruel. Daí para a frente nada mais derruba o envio: se o briefing.txt ou
 * uma assinatura falhar, a resposta diz qual arquivo ficou sem endereço e a
 * página pede para mandar aquele pelo WhatsApp.
 */
export async function criarBriefing(
  corpo: Record<string, unknown>,
  agora: Date = new Date(),
): Promise<{ id: string; pasta: string; call: string | null; envios: EnvioAssinado[] }> {
  const hoje = hojeNaAgenda(agora);
  const { respostas, call, arquivos } = validarBriefing(corpo, hoje);

  const id = randomUUID();
  const pasta = nomeDaPasta(respostas.casa!, id, hoje);
  const comCaminho = caminhosDosArquivos(pasta, arquivos);

  const { error } = await tabela().insert({
    id,
    pasta,
    casa: respostas.casa,
    responsavel: respostas.nome,
    respostas,
    call_dia: call?.dia ?? null,
    call_horario: call?.horario ?? null,
    arquivos_previstos: comCaminho.map(({ gaveta, nome, tipo, tamanho, caminho }) => ({ gaveta, nome, tipo, tamanho, caminho })),
    consentiu_em: agora.toISOString(),
  });
  if (error) {
    if (ehMigracaoPendente(error.message)) throw new ErroDoBriefing(503, SEM_MIGRACAO);
    // 23505 = índice único: outra casa reservou este horário enquanto a pessoa preenchia.
    if (error.code === "23505" && call) {
      throw new ErroDoBriefing(409, "Esse horário acabou de ser reservado por outra casa. Escolha outro.");
    }
    throw new ErroDoBriefing(500, `Falha ao guardar o briefing: ${error.message}`);
  }

  const balde = db().storage.from(BALDE_MARCA_PRONTA);

  // O briefing.txt abre a pasta. Com BOM, para o bloco de notas e o navegador
  // lerem os acentos direito sem precisar de charset no tipo do arquivo.
  const recebidoEm = new Intl.DateTimeFormat("pt-BR", {
    timeZone: FUSO_DA_AGENDA,
    dateStyle: "short",
    timeStyle: "short",
  }).format(agora);
  const texto = textoDoBriefing({ pasta, recebidoEm, respostas, call, caminhos: comCaminho.map((a) => a.caminho) });
  const { error: erroTexto } = await balde.upload(`${pasta}/briefing.txt`, Buffer.from(MARCA_DE_UTF8 + texto, "utf8"), {
    contentType: "text/plain",
    upsert: false,
  });
  if (erroTexto) console.error(`[marca-pronta] não deu para gravar o briefing.txt de ${pasta}: ${erroTexto.message}`);

  const envios: EnvioAssinado[] = await Promise.all(
    comCaminho.map(async ({ gaveta, nome, caminho }) => {
      const { data, error: erroAssinatura } = await balde.createSignedUploadUrl(caminho);
      if (erroAssinatura || !data?.signedUrl) {
        console.error(`[marca-pronta] sem endereço de envio para ${caminho}: ${erroAssinatura?.message ?? "resposta vazia"}`);
        return { gaveta, nome, caminho, url: null };
      }
      return { gaveta, nome, caminho, url: data.signedUrl };
    }),
  );

  return {
    id,
    pasta,
    call: call ? `${dataPorExtenso(call.dia)}, ${HORARIOS_DA_CALL[call.horario]} (horário de Cuiabá)` : null,
    envios,
  };
}

// ============================================================
// Administração (/marca/admin) — só a equipe Brasa Food chega aqui
// ============================================================

interface LinhaDoBriefing {
  id: string;
  criado_em: string;
  pasta: string;
  casa: string;
  responsavel: string;
  respostas: Record<string, string>;
  call_dia: string | null;
  call_horario: HorarioDaCall | null;
  etapa: Etapa;
  arquivos_previstos: unknown[];
}

const COLUNAS = "id, criado_em, pasta, casa, responsavel, respostas, call_dia, call_horario, etapa, arquivos_previstos";

const callDaLinha = (linha: Pick<LinhaDoBriefing, "call_dia" | "call_horario">) =>
  linha.call_dia && linha.call_horario
    ? {
        dia: linha.call_dia,
        horario: linha.call_horario,
        texto: `${dataPorExtenso(linha.call_dia)}, ${HORARIOS_DA_CALL[linha.call_horario]}`,
      }
    : null;

/** Falha de banco vira frase: sem migração é 503, o resto é 500. */
function falharNoBanco(oQue: string, mensagem: string): never {
  if (ehMigracaoPendente(mensagem)) {
    throw new ErroDoBriefing(503, "A administração da Marca Pronta ainda não está ligada ao banco. Rode a migração.");
  }
  throw new ErroDoBriefing(500, `Falha ao ${oQue}: ${mensagem}`);
}

/**
 * A tela inicial da administração: os clientes (mais novo primeiro) e a
 * agenda de hoje em diante — as calls marcadas saem dos próprios clientes,
 * os bloqueios vêm à parte.
 */
export async function painelDaMarcaPronta(agora: Date = new Date()) {
  const hoje = hojeNaAgenda(agora);
  const [clientes, anotacoes, bloqueios] = await Promise.all([
    tabela().select(COLUNAS).order("criado_em", { ascending: false }).limit(500),
    de(ANOTACOES).select("briefing_id"),
    de(BLOQUEIOS).select("dia, horario, motivo").gte("dia", hoje).order("dia"),
  ]);
  if (clientes.error) falharNoBanco("listar os clientes", clientes.error.message);
  if (anotacoes.error) falharNoBanco("contar as anotações", anotacoes.error.message);
  if (bloqueios.error) falharNoBanco("ler os bloqueios", bloqueios.error.message);

  const quantas = new Map<string, number>();
  for (const { briefing_id } of (anotacoes.data ?? []) as Array<{ briefing_id: string }>) {
    quantas.set(briefing_id, (quantas.get(briefing_id) ?? 0) + 1);
  }

  return {
    hoje,
    etapas: ETAPAS,
    clientes: ((clientes.data ?? []) as LinhaDoBriefing[]).map((linha) => ({
      id: linha.id,
      criado_em: linha.criado_em,
      pasta: linha.pasta,
      casa: linha.casa,
      responsavel: linha.responsavel,
      cidade: linha.respostas?.cidade ?? null,
      etapa: linha.etapa,
      call: callDaLinha(linha),
      arquivos_previstos: Array.isArray(linha.arquivos_previstos) ? linha.arquivos_previstos.length : 0,
      anotacoes: quantas.get(linha.id) ?? 0,
    })),
    bloqueios: (bloqueios.data ?? []) as Array<{ dia: string; horario: string; motivo: string | null }>,
  };
}

async function linhaDoCliente(id: string): Promise<LinhaDoBriefing> {
  const { data, error } = await tabela().select(COLUNAS).eq("id", idDoCliente(id)).maybeSingle();
  if (error) falharNoBanco("abrir o cliente", error.message);
  if (!data) throw new ErroDoBriefing(404, "Cliente não encontrado.");
  return data as LinhaDoBriefing;
}

/**
 * O que está DE VERDADE na pasta do cliente — não o que ele disse que ia
 * mandar. Cada arquivo sai com um endereço assinado de uma hora: o balde é
 * privado, e é por esse endereço que a página mostra a foto e baixa o PDF.
 */
async function arquivosDaPasta(pasta: string) {
  const balde = db().storage.from(BALDE_MARCA_PRONTA);
  const gavetas = ["", ...Object.keys(GAVETAS)];
  const listas = await Promise.all(
    gavetas.map(async (gaveta) => {
      const prefixo = gaveta ? `${pasta}/${gaveta}` : pasta;
      const { data, error } = await balde.list(prefixo, { limit: 200, sortBy: { column: "name", order: "asc" } });
      if (error) {
        console.error(`[marca-pronta] não deu para listar ${prefixo}: ${error.message}`);
        return [];
      }
      // Pasta dentro de pasta chega sem id; arquivo chega com.
      return (data ?? [])
        .filter((item) => item.id)
        .map((item) => ({
          gaveta: gaveta || "raiz",
          nome: item.name,
          caminho: `${prefixo}/${item.name}`,
          tamanho: Number((item.metadata as { size?: number } | null)?.size ?? 0),
          tipo: String((item.metadata as { mimetype?: string } | null)?.mimetype ?? ""),
        }));
    }),
  );
  const arquivos = listas.flat();
  if (arquivos.length === 0) return [];

  const { data: assinados, error } = await balde.createSignedUrls(
    arquivos.map((a) => a.caminho),
    3600,
  );
  if (error) console.error(`[marca-pronta] não deu para assinar os arquivos de ${pasta}: ${error.message}`);
  return arquivos.map((arquivo, i) => ({ ...arquivo, url: assinados?.[i]?.signedUrl ?? null }));
}

/** Um cliente por inteiro: respostas, call, etapa, anotações e os arquivos da pasta. */
export async function abrirClienteDaMarca(id: string) {
  const linha = await linhaDoCliente(id);
  const [anotacoes, arquivos] = await Promise.all([
    de(ANOTACOES).select("id, criado_em, texto, autor").eq("briefing_id", linha.id).order("criado_em", { ascending: false }),
    arquivosDaPasta(linha.pasta),
  ]);
  if (anotacoes.error) falharNoBanco("ler as anotações", anotacoes.error.message);

  return {
    id: linha.id,
    criado_em: linha.criado_em,
    pasta: linha.pasta,
    casa: linha.casa,
    responsavel: linha.responsavel,
    etapa: linha.etapa,
    call: callDaLinha(linha),
    // Na ordem e com os rótulos do briefing.txt: a tela não precisa saber os nomes dos campos.
    respostas: ROTULOS.filter(([campo]) => linha.respostas?.[campo]).map(([campo, rotulo]) => ({
      rotulo,
      valor: linha.respostas[campo]!,
    })),
    anotacoes: (anotacoes.data ?? []) as Array<{ id: string; criado_em: string; texto: string; autor: string | null }>,
    arquivos,
  };
}

/**
 * Muda a etapa e/ou a call do cliente. `call: null` libera o horário;
 * `call: { dia, horario }` remarca — e esbarra no mesmo índice único da
 * página pública se outra casa já estiver lá.
 */
export async function atualizarClienteDaMarca(id: string, corpo: Record<string, unknown>, agora: Date = new Date()) {
  const linha = await linhaDoCliente(id);
  const mudancas: Record<string, unknown> = {};

  if (corpo.etapa !== undefined) mudancas.etapa = etapaDoCorpo(corpo.etapa);
  if (corpo.call === null) {
    mudancas.call_dia = null;
    mudancas.call_horario = null;
  } else if (corpo.call !== undefined) {
    const call = callDoCorpo((corpo.call ?? {}) as Record<string, unknown>, hojeNaAgenda(agora));
    if (!call) throw new ErroDoBriefing(400, "A call precisa de dia e horário.");
    mudancas.call_dia = call.dia;
    mudancas.call_horario = call.horario;
  }
  if (Object.keys(mudancas).length === 0) throw new ErroDoBriefing(400, "Nada para mudar.");

  const { error } = await tabela().update(mudancas).eq("id", linha.id);
  if (error) {
    if (error.code === "23505") throw new ErroDoBriefing(409, "Esse horário já está com outra casa.");
    falharNoBanco("atualizar o cliente", error.message);
  }
  return { salvo: true };
}

export async function anotarNoCliente(id: string, texto: unknown, autor: string | null) {
  const linha = await linhaDoCliente(id);
  const { data, error } = await de(ANOTACOES)
    .insert({ briefing_id: linha.id, texto: textoDaAnotacao(texto), autor: autor?.slice(0, 80) ?? null })
    .select("id, criado_em, texto, autor")
    .single();
  if (error) falharNoBanco("guardar a anotação", error.message);
  return data as { id: string; criado_em: string; texto: string; autor: string | null };
}

export async function apagarAnotacao(id: string, anotacaoId: string) {
  // Os dois ids na mesma condição: uma anotação só sai pelo cliente dela.
  const { error } = await de(ANOTACOES).delete().eq("id", idDoCliente(anotacaoId)).eq("briefing_id", idDoCliente(id));
  if (error) falharNoBanco("apagar a anotação", error.message);
  return { apagada: true };
}

/**
 * Apaga o cliente de vez: os arquivos da pasta, as anotações e o briefing.
 * É o "pode apagar tudo" que a página de privacidade promete.
 *
 * Os arquivos saem PRIMEIRO. Se o balde falhar, a linha fica — melhor um
 * cliente ainda na lista do que arquivo de gente perdido num balde sem dono.
 */
export async function apagarClienteDaMarca(id: string) {
  const linha = await linhaDoCliente(id);
  const arquivos = await arquivosDaPasta(linha.pasta);
  if (arquivos.length > 0) {
    const { error } = await db()
      .storage.from(BALDE_MARCA_PRONTA)
      .remove(arquivos.map((a) => a.caminho));
    if (error) throw new ErroDoBriefing(500, `Não deu para apagar os arquivos: ${error.message}`);
  }
  const { error } = await tabela().delete().eq("id", linha.id);
  if (error) falharNoBanco("apagar o cliente", error.message);
  return { apagado: true, arquivos: arquivos.length };
}

/** Fecha ou abre um horário (ou o dia inteiro) da agenda. */
export async function mudarBloqueio(corpo: Record<string, unknown>) {
  const pedido = bloqueioDoCorpo(corpo);
  const { error } = pedido.fechado
    ? await de(BLOQUEIOS).upsert({ dia: pedido.dia, horario: pedido.horario, motivo: pedido.motivo }, { onConflict: "dia,horario" })
    : await de(BLOQUEIOS).delete().eq("dia", pedido.dia).eq("horario", pedido.horario);
  if (error) falharNoBanco("mudar a agenda", error.message);
  return { dia: pedido.dia, horario: pedido.horario, fechado: pedido.fechado };
}
