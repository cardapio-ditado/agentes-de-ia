import { db, ehMigracaoPendente } from "./supabase.js";

/**
 * A CONEXÃO OFICIAL DO WHATSAPP, POR CASA.
 *
 * O canal oficial (Cloud API da Meta) nasceu preso às variáveis de ambiente:
 * um token, um telefone, um agente — para o sistema inteiro. Servia para a
 * primeira casa e para mais nenhuma. Aqui a conexão vira dado da casa: cada
 * uma cola o seu token e os seus IDs na tela de Ajustes, escolhe quem
 * responde, e o mesmo webhook atende todas.
 *
 * AS VARIÁVEIS DE AMBIENTE CONTINUAM VALENDO como conexão da casa que elas
 * nomeiam (`WHATSAPP_CLOUD_VENUE`). É o que mantém a primeira casa no ar
 * enquanto a linha dela não existe no banco — e o que faz este módulo
 * funcionar num banco sem a migração.
 *
 * OS DOIS IDs DA META não são intercambiáveis, e a Meta não avisa quando se
 * troca um pelo outro: o envio com o ID da conta falha em silêncio, e o
 * webhook ignora tudo. Foi exatamente isso que calou a primeira casa por
 * dias. Daí o teste: ele pergunta à Meta quem é o telefone (o ID do telefone
 * responde com o número; o da conta, com erro) e inscreve a conta no app —
 * o passo que ninguém sabe que existe até faltar.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const cliente = () => db() as any;

const VERSAO_PADRAO = "v21.0";

export class ErroDaConexao extends Error {
  constructor(
    public readonly status: number,
    mensagem: string,
  ) {
    super(mensagem);
    this.name = "ErroDaConexao";
  }
}

export interface ConexaoOficial {
  venue_id: string;
  token: string | null;
  phone_number_id: string | null;
  waba_id: string | null;
  agent_slug: string | null;
  telefone: string | null;
  nome_verificado: string | null;
  inscrita_em: string | null;
  testada_em: string | null;
}

export function conexaoVazia(venueId: string): ConexaoOficial {
  return {
    venue_id: venueId,
    token: null,
    phone_number_id: null,
    waba_id: null,
    agent_slug: null,
    telefone: null,
    nome_verificado: null,
    inscrita_em: null,
    testada_em: null,
  };
}

// ============================================================
// As regras — puras, testáveis sem banco
// ============================================================

/** O que ainda falta preencher para a conexão servir para alguma coisa. */
export function faltaOQue(c: ConexaoOficial): string[] {
  const falta: string[] = [];
  if (!c.token) falta.push("o token de acesso");
  if (!c.phone_number_id) falta.push("o ID do telefone");
  if (!c.waba_id) falta.push("o ID da conta");
  return falta;
}

/** Dá para ENVIAR por ela? Token e telefone bastam. */
export function prontaParaEnviar(c: ConexaoOficial | null): c is ConexaoOficial & { token: string; phone_number_id: string } {
  return Boolean(c?.token && c.phone_number_id);
}

/** Dá para ATENDER por ela? Enviar, e alguém do outro lado. */
export function prontaParaAtender(c: ConexaoOficial | null): c is ConexaoOficial & { token: string; phone_number_id: string; agent_slug: string } {
  return prontaParaEnviar(c) && Boolean(c.agent_slug);
}

export type SituacaoDaConexao = "nao_configurada" | "incompleta" | "falta_testar" | "ativa";

/**
 * Em que pé está a conexão, para a tela.
 *
 * "Ativa" exige o teste: preenchida mas nunca testada pode ter o ID trocado,
 * e a tela dizer "ativa" nesse estado é mentir justamente sobre o erro mais
 * comum.
 */
export function situacaoDa(c: ConexaoOficial): SituacaoDaConexao {
  const falta = faltaOQue(c);
  if (falta.length === 3) return "nao_configurada";
  if (falta.length > 0) return "incompleta";
  if (!c.testada_em || !c.inscrita_em) return "falta_testar";
  return "ativa";
}

/** "…k3Qa" — o bastante para reconhecer o token, nunca para usá-lo. */
export function mascarar(token: string | null): string | null {
  if (!token) return null;
  return `…${token.slice(-4)}`;
}

/** A conexão como a tela vê: tudo, menos o token. */
export function paraOPainel(c: ConexaoOficial): Record<string, unknown> {
  return {
    phone_number_id: c.phone_number_id,
    waba_id: c.waba_id,
    agent_slug: c.agent_slug,
    telefone: c.telefone,
    nome_verificado: c.nome_verificado,
    inscrita_em: c.inscrita_em,
    testada_em: c.testada_em,
    tem_token: Boolean(c.token),
    token_final: mascarar(c.token),
    situacao: situacaoDa(c),
    falta: faltaOQue(c),
  };
}

export type CamposDaConexao = Partial<Pick<ConexaoOficial, "token" | "phone_number_id" | "waba_id" | "agent_slug">>;

/**
 * Mistura o que veio da tela com o que está salvo.
 *
 * `undefined` não mexe; `""` apaga. É como o campo do token funciona: a
 * tela nunca recebe o token de volta, então "não digitei nada" tem de
 * significar "mantém o que está", senão salvar o agente apagaria o token.
 */
export function mesclar(atual: ConexaoOficial, campos: CamposDaConexao): ConexaoOficial {
  const proxima = { ...atual };
  for (const chave of ["token", "phone_number_id", "waba_id", "agent_slug"] as const) {
    const valor = campos[chave];
    if (valor === undefined) continue;
    const limpo = valor === null ? null : valor.trim() || null;
    if (limpo !== proxima[chave]) {
      proxima[chave] = limpo;
      // Trocou telefone, conta ou token: o teste anterior não vale mais.
      if (chave !== "agent_slug") {
        proxima.telefone = null;
        proxima.nome_verificado = null;
        proxima.inscrita_em = null;
        proxima.testada_em = null;
      }
    }
  }
  return proxima;
}

/**
 * O erro da Meta em português de gente.
 *
 * A Meta responde a tudo com "(#100) Unsupported get request" ou "Invalid
 * OAuth access token", e o dono do bar não tem como saber se colou o ID
 * errado ou se o token venceu. Os códigos dizem; a mensagem, não.
 */
export function explicarErroDaMeta(erro: { code?: number; message?: string; error_subcode?: number } | null | undefined, contexto: "telefone" | "conta"): string {
  const code = erro?.code;
  const msg = erro?.message ?? "";
  if (code === 190) return "O token de acesso não vale mais (venceu ou foi trocado). Gere um novo na Meta e cole aqui.";
  if (code === 10 || code === 200 || /permission/i.test(msg)) {
    return "O token não tem permissão para esta conta. Gere o token com whatsapp_business_management e whatsapp_business_messaging, no app certo.";
  }
  if (code === 100 || /does not exist|unsupported|cannot be loaded/i.test(msg)) {
    return contexto === "telefone"
      ? "A Meta não achou um telefone com este ID. Confira se é o ID do TELEFONE (e não o da conta) — os dois têm o mesmo tamanho."
      : "A Meta não achou uma conta com este ID. Confira se é o ID da CONTA do WhatsApp Business (e não o do telefone).";
  }
  return msg ? `A Meta respondeu: ${msg}` : "A Meta não respondeu como esperado.";
}

// ============================================================
// As variáveis de ambiente como conexão da casa que elas nomeiam
// ============================================================

function daVariaveisDeAmbiente(): (ConexaoOficial & { venue_slug: string }) | null {
  const token = process.env.WHATSAPP_TOKEN;
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  const venueSlug = process.env.WHATSAPP_CLOUD_VENUE || process.env.INSTAGRAM_VENUE || process.env.WHATSAPP_VENUE;
  if (!token || !phoneNumberId || !venueSlug) return null;
  return {
    venue_id: "",
    venue_slug: venueSlug,
    token,
    phone_number_id: phoneNumberId,
    waba_id: process.env.WHATSAPP_WABA_ID ?? null,
    agent_slug: process.env.WHATSAPP_CLOUD_AGENT || process.env.INSTAGRAM_AGENT || null,
    telefone: null,
    nome_verificado: null,
    inscrita_em: null,
    testada_em: null,
  };
}

// ============================================================
// Banco
// ============================================================

function daLinha(linha: Record<string, unknown>): ConexaoOficial {
  return {
    venue_id: String(linha.venue_id),
    token: (linha.token as string | null) ?? null,
    phone_number_id: (linha.phone_number_id as string | null) ?? null,
    waba_id: (linha.waba_id as string | null) ?? null,
    agent_slug: (linha.agent_slug as string | null) ?? null,
    telefone: (linha.telefone as string | null) ?? null,
    nome_verificado: (linha.nome_verificado as string | null) ?? null,
    inscrita_em: (linha.inscrita_em as string | null) ?? null,
    testada_em: (linha.testada_em as string | null) ?? null,
  };
}

/**
 * A conexão da casa: a do banco, ou a das variáveis de ambiente se elas
 * nomeiam esta casa, ou vazia.
 */
export async function conexaoDaCasa(venue: { id: string; slug?: string }): Promise<ConexaoOficial> {
  const { data, error } = await cliente()
    .from("whatsapp_oficial")
    .select("*")
    .eq("venue_id", venue.id)
    .maybeSingle();
  if (error && !ehMigracaoPendente(error.message)) {
    throw new ErroDaConexao(500, `Falha ao ler a conexão do WhatsApp oficial: ${error.message}`);
  }
  if (data) return daLinha(data);

  const doAmbiente = daVariaveisDeAmbiente();
  if (doAmbiente) {
    // Quem chama com a notificação na mão só tem o id da casa.
    const slug = venue.slug ?? (await slugDaCasa(venue.id));
    if (slug === doAmbiente.venue_slug) return { ...doAmbiente, venue_id: venue.id };
  }
  return conexaoVazia(venue.id);
}

async function slugDaCasa(venueId: string): Promise<string | null> {
  const { data } = await cliente().from("venues").select("slug").eq("id", venueId).maybeSingle();
  return (data?.slug as string | undefined) ?? null;
}

/**
 * De quem é este telefone? É a pergunta do webhook.
 *
 * Devolve a conexão E o slug da casa, porque é o slug que o agente usa.
 */
export async function conexaoPeloNumero(
  phoneNumberId: string | null | undefined,
): Promise<(ConexaoOficial & { venue_slug: string }) | null> {
  if (!phoneNumberId) return null;

  const { data, error } = await cliente()
    .from("whatsapp_oficial")
    .select("*, venues!inner(slug)")
    .eq("phone_number_id", phoneNumberId)
    .maybeSingle();
  if (error && !ehMigracaoPendente(error.message)) {
    console.error(`[whatsapp-oficial] não li a conexão do telefone ${phoneNumberId}: ${error.message}`);
  }
  if (data) {
    const venues = data.venues as { slug: string } | { slug: string }[] | null;
    const slug = Array.isArray(venues) ? venues[0]?.slug : venues?.slug;
    if (slug) return { ...daLinha(data), venue_slug: slug };
  }

  const doAmbiente = daVariaveisDeAmbiente();
  if (doAmbiente && doAmbiente.phone_number_id === phoneNumberId) return doAmbiente;
  return null;
}

export async function salvarConexao(
  venue: { id: string; slug: string },
  campos: CamposDaConexao,
): Promise<ConexaoOficial> {
  const proxima = mesclar(await conexaoDaCasa(venue), campos);
  const { error } = await cliente()
    .from("whatsapp_oficial")
    .upsert(
      {
        venue_id: venue.id,
        token: proxima.token,
        phone_number_id: proxima.phone_number_id,
        waba_id: proxima.waba_id,
        agent_slug: proxima.agent_slug,
        telefone: proxima.telefone,
        nome_verificado: proxima.nome_verificado,
        inscrita_em: proxima.inscrita_em,
        testada_em: proxima.testada_em,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "venue_id" },
    );
  if (error) {
    if (ehMigracaoPendente(error.message)) {
      throw new ErroDaConexao(503, "O banco ainda não tem a tabela da conexão oficial. Aplique a migração e tente de novo.");
    }
    if (String(error.code) === "23505") {
      throw new ErroDaConexao(409, "Este ID de telefone já está conectado em outra casa.");
    }
    throw new ErroDaConexao(500, `Falha ao salvar a conexão: ${error.message}`);
  }
  return proxima;
}

export async function apagarConexao(venueId: string): Promise<void> {
  const { error } = await cliente().from("whatsapp_oficial").delete().eq("venue_id", venueId);
  if (error && !ehMigracaoPendente(error.message)) {
    throw new ErroDaConexao(500, `Falha ao remover a conexão: ${error.message}`);
  }
}

// ============================================================
// O teste: perguntar à Meta quem é o telefone, e inscrever a conta
// ============================================================

export interface ResultadoDoTeste {
  telefone: string;
  nome_verificado: string | null;
  qualidade: string | null;
  inscrita: boolean;
}

type RespostaDaMeta<T> = T & { error?: { code?: number; message?: string; error_subcode?: number; error_user_msg?: string } };

async function graph<T>(
  caminho: string,
  token: string,
  metodo: "GET" | "POST" = "GET",
  corpo?: Record<string, unknown>,
): Promise<RespostaDaMeta<T>> {
  const versao = process.env.WHATSAPP_API_VERSION ?? VERSAO_PADRAO;
  const resposta = await fetch(`https://graph.facebook.com/${versao}/${caminho}`, {
    method: metodo,
    headers: {
      authorization: `Bearer ${token}`,
      ...(corpo ? { "content-type": "application/json" } : {}),
    },
    body: corpo ? JSON.stringify(corpo) : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  return ((await resposta.json().catch(() => ({}))) ?? {}) as RespostaDaMeta<T>;
}

/**
 * Testa a conexão contra a Meta e a deixa pronta.
 *
 * Dois passos, e a ordem importa: primeiro o telefone (é onde o ID trocado
 * aparece), depois a inscrição da conta no app. A inscrição é idempotente
 * — repetir não faz mal, e é justamente o "de novo" que salva quando
 * alguém trocou a conta.
 */
export async function testarConexao(c: ConexaoOficial): Promise<ResultadoDoTeste> {
  const falta = faltaOQue(c);
  if (falta.length > 0) {
    throw new ErroDaConexao(400, `Antes de testar, preencha ${falta.join(", ")}.`);
  }

  const telefone = await graph<{ display_phone_number?: string; verified_name?: string; quality_rating?: string }>(
    `${c.phone_number_id}?fields=display_phone_number,verified_name,quality_rating`,
    c.token!,
  );
  if (telefone.error || !telefone.display_phone_number) {
    throw new ErroDaConexao(400, explicarErroDaMeta(telefone.error, "telefone"));
  }

  const inscricao = await graph<{ success?: boolean }>(`${c.waba_id}/subscribed_apps`, c.token!, "POST");
  if (inscricao.error || inscricao.success !== true) {
    throw new ErroDaConexao(400, explicarErroDaMeta(inscricao.error, "conta"));
  }

  return {
    telefone: telefone.display_phone_number,
    nome_verificado: telefone.verified_name ?? null,
    qualidade: telefone.quality_rating ?? null,
    inscrita: true,
  };
}

// ============================================================
// Número ativo na API — o passo que a BM não mostra
// ============================================================

/**
 * Como a Meta vê o número AGORA. Token e IDs certos não bastam: o número
 * também precisa ser ativado na API (o "register", com o PIN de seis
 * dígitos da verificação em duas etapas). Sem isso a BM mostra "Não
 * conectado", nada chega e nada sai — e o teste antigo dizia "ativa". Foi
 * assim que o número oficial do Ditado ficou parado de 28/09 a 01/12/2026.
 */
export interface NumeroNaMeta {
  /** CONNECTED, DISCONNECTED, PENDING, FLAGGED, RESTRICTED, BANNED… */
  status: string | null;
  conectado: boolean;
  /** O nome de exibição já foi aprovado? Sem aprovação o limite fica baixo. */
  nome_aprovado: boolean;
  limite: string | null;
  qualidade: string | null;
}

export function lerNumeroNaMeta(bruto: {
  status?: string;
  name_status?: string;
  messaging_limit_tier?: string;
  quality_rating?: string;
}): NumeroNaMeta {
  const status = bruto.status ? String(bruto.status).toUpperCase() : null;
  return {
    status,
    conectado: status === "CONNECTED",
    nome_aprovado: bruto.name_status === "APPROVED",
    limite: bruto.messaging_limit_tier ?? null,
    qualidade: bruto.quality_rating ?? null,
  };
}

export async function numeroNaMeta(c: ConexaoOficial): Promise<NumeroNaMeta> {
  if (!prontaParaEnviar(c)) throw new ErroDaConexao(400, "Preencha o token e o ID do telefone antes.");
  const r = await graph<{ status?: string; name_status?: string; messaging_limit_tier?: string; quality_rating?: string }>(
    `${c.phone_number_id}?fields=status,name_status,messaging_limit_tier,quality_rating`,
    c.token,
  );
  if (r.error) throw new ErroDaConexao(400, explicarErroDaMeta(r.error, "telefone"));
  return lerNumeroNaMeta(r);
}

/** Seis dígitos, nada mais: é o formato que a Meta aceita no register. */
export function pinValido(pin: unknown): pin is string {
  return typeof pin === "string" && /^\d{6}$/.test(pin);
}

/** Os erros do register, em português de quem está na frente da tela. */
export function explicarErroDaAtivacao(erro: { code?: number; message?: string } | null | undefined): string {
  const code = erro?.code;
  if (code === 133005) {
    return "O PIN não confere com o da verificação em duas etapas deste número. Confira na BM (Gerenciador do WhatsApp → o número → Verificação em duas etapas) ou troque o PIN lá e tente de novo.";
  }
  if (code === 133006) {
    return "A Meta pede para confirmar que o número é seu antes de ativar: peça o código por SMS ou ligação logo abaixo.";
  }
  if (code === 133016 || code === 133009 || code === 4 || code === 80007) {
    return "Muitas tentativas seguidas. A Meta bloqueou por um tempo; tente de novo daqui a algumas horas.";
  }
  if (code === 133010) return "Este número não está cadastrado na conta do WhatsApp Business. Confira o ID do telefone.";
  if (code === 190 || code === 10 || code === 200 || code === 100) return explicarErroDaMeta(erro, "telefone");
  return erro?.message ? `A Meta respondeu: ${erro.message}` : "A Meta não respondeu como esperado.";
}

/**
 * Ativa o número na API com o PIN. O PIN vai direto para a Meta e não é
 * guardado em lugar nenhum: serve uma vez, e é segredo do dono do número.
 */
export async function ativarNumero(c: ConexaoOficial, pin: unknown): Promise<NumeroNaMeta> {
  if (!prontaParaEnviar(c)) throw new ErroDaConexao(400, "Preencha o token e o ID do telefone antes.");
  if (!pinValido(pin)) throw new ErroDaConexao(400, "O PIN tem 6 números, sem espaço nem traço.");
  const r = await graph<{ success?: boolean }>(`${c.phone_number_id}/register`, c.token, "POST", {
    messaging_product: "whatsapp",
    pin,
  });
  // 409 = "falta verificar o número": a tela mostra o passo do código.
  if (r.error || r.success !== true) throw new ErroDaConexao(r.error?.code === 133006 ? 409 : 400, explicarErroDaAtivacao(r.error));
  return numeroNaMeta(c);
}

/** Os erros do pedido e da conferência do código de verificação. */
export function explicarErroDoCodigo(erro: { code?: number; message?: string; error_user_msg?: string } | null | undefined): string {
  const code = erro?.code;
  if (code === 136024 || code === 136025 || code === 4 || code === 80007 || /too many|limit/i.test(erro?.message ?? "")) {
    return "Muitos pedidos de código seguidos. A Meta bloqueou por um tempo; tente de novo daqui a algumas horas.";
  }
  if (code === 136023 || /code.*(invalid|incorrect|wrong)|invalid.*code/i.test(erro?.message ?? "")) {
    return "Código errado ou vencido. Confira os 6 números ou peça um código novo.";
  }
  if (code === 190 || code === 10 || code === 200 || code === 100) return explicarErroDaMeta(erro, "telefone");
  const texto = erro?.error_user_msg || erro?.message;
  return texto ? `A Meta respondeu: ${texto}` : "A Meta não respondeu como esperado.";
}

export type JeitoDoCodigo = "SMS" | "VOICE";

/** Pede à Meta o código de verificação, por SMS ou ligação, para o próprio número. */
export async function pedirCodigo(c: ConexaoOficial, jeito: unknown): Promise<{ jeito: JeitoDoCodigo }> {
  if (!prontaParaEnviar(c)) throw new ErroDaConexao(400, "Preencha o token e o ID do telefone antes.");
  const metodo: JeitoDoCodigo = jeito === "VOICE" ? "VOICE" : "SMS";
  const r = await graph<{ success?: boolean }>(`${c.phone_number_id}/request_code`, c.token, "POST", {
    code_method: metodo,
    language: "pt_BR",
  });
  if (r.error || r.success !== true) throw new ErroDaConexao(400, explicarErroDoCodigo(r.error));
  return { jeito: metodo };
}

/** Confere o código que chegou no número. Não é guardado. */
export async function conferirCodigo(c: ConexaoOficial, codigo: unknown): Promise<{ verificado: true }> {
  if (!prontaParaEnviar(c)) throw new ErroDaConexao(400, "Preencha o token e o ID do telefone antes.");
  const limpo = typeof codigo === "string" ? codigo.replace(/\D/g, "") : "";
  if (limpo.length !== 6) throw new ErroDaConexao(400, "O código tem 6 números.");
  const r = await graph<{ success?: boolean }>(`${c.phone_number_id}/verify_code`, c.token, "POST", { code: limpo });
  if (r.error || r.success !== true) throw new ErroDaConexao(400, explicarErroDoCodigo(r.error));
  return { verificado: true };
}

/** Testa e grava o resultado: é o botão "Testar e ativar". */
export async function testarESalvar(venue: { id: string; slug: string }): Promise<ResultadoDoTeste & { conexao: ConexaoOficial }> {
  const atual = await conexaoDaCasa(venue);
  const r = await testarConexao(atual);
  const agora = new Date().toISOString();
  const pronta: ConexaoOficial = {
    ...atual,
    telefone: r.telefone,
    nome_verificado: r.nome_verificado,
    inscrita_em: agora,
    testada_em: agora,
  };
  const { error } = await cliente()
    .from("whatsapp_oficial")
    .upsert(
      {
        venue_id: venue.id,
        token: pronta.token,
        phone_number_id: pronta.phone_number_id,
        waba_id: pronta.waba_id,
        agent_slug: pronta.agent_slug,
        telefone: pronta.telefone,
        nome_verificado: pronta.nome_verificado,
        inscrita_em: pronta.inscrita_em,
        testada_em: pronta.testada_em,
        updated_at: agora,
      },
      { onConflict: "venue_id" },
    );
  if (error && !ehMigracaoPendente(error.message)) {
    throw new ErroDaConexao(500, `A Meta respondeu bem, mas não consegui gravar: ${error.message}`);
  }
  return { ...r, conexao: pronta };
}

// ============================================================
// Os modelos aprovados da conta
// ============================================================

export interface ModeloDaMeta {
  name: string;
  idioma: string;
  categoria: string;
  status: string;
  corpo: string;
  cabecalho: string | null;
  rodape: string | null;
  botoes: string[];
  /**
   * A URL do botão de link, como cadastrada na Meta — com {{1}} no fim
   * quando o pedaço final varia por pessoa (é assim que o link da pesquisa
   * vai: "https://brasafood.app/pesquisa?t={{1}}").
   */
  botao_url: string | null;
  botao_url_dinamico: boolean;
  /** Quantas lacunas o corpo tem ({{1}}, {{2}}…). */
  lacunas: number;
  /**
   * Dá para mandar daqui? Modelo com lacuna no cabeçalho, ou com cabeçalho
   * de imagem/vídeo, precisa de parâmetro que ainda não montamos.
   */
  suportado: boolean;
  motivo: string | null;
}

interface ComponenteDaMeta {
  type?: string;
  format?: string;
  text?: string;
  buttons?: Array<{ type?: string; text?: string; url?: string }>;
}

/**
 * O pedaço que vai no botão de link, para este link.
 *
 * A Meta guarda a URL com {{1}} no fim ("…/pesquisa?t={{1}}") e só aceita
 * o SUFIXO na hora de mandar. Se o link começa com o pedaço fixo, sobra o
 * resto; se não começa, vai o link inteiro — e a URL final fica errada, o
 * que é melhor descobrir num teste do que engolir em silêncio.
 */
export function sufixoParaBotao(urlDoModelo: string | null | undefined, link: string): string {
  const fixo = (urlDoModelo ?? "").split("{{")[0] ?? "";
  return fixo && link.startsWith(fixo) ? link.slice(fixo.length) : link;
}

/** O modelo como a Meta devolve, no nosso vocabulário. Puro, testável. */
export function resumirModelo(bruto: {
  name?: string;
  language?: string;
  category?: string;
  status?: string;
  components?: ComponenteDaMeta[];
}): ModeloDaMeta {
  const comps = bruto.components ?? [];
  const corpo = comps.find((c) => c.type === "BODY")?.text ?? "";
  const cab = comps.find((c) => c.type === "HEADER");
  const rodape = comps.find((c) => c.type === "FOOTER")?.text ?? null;
  const todosOsBotoes = comps.find((c) => c.type === "BUTTONS")?.buttons ?? [];
  const botoes = todosOsBotoes.map((b) => b.text ?? "").filter(Boolean);
  const deLink = todosOsBotoes.find((b) => b.type === "URL" && b.url);
  const botao_url = deLink?.url ?? null;

  let lacunas = 0;
  for (const m of corpo.matchAll(/\{\{\s*(\d+)\s*\}\}/g)) lacunas = Math.max(lacunas, Number(m[1]));

  let motivo: string | null = null;
  const FORMATO: Record<string, string> = { IMAGE: "imagem", VIDEO: "vídeo", DOCUMENT: "documento", LOCATION: "localização" };
  if (cab && cab.format && cab.format !== "TEXT") {
    motivo = `cabeçalho de ${FORMATO[cab.format] ?? cab.format.toLowerCase()} ainda não é suportado`;
  }
  else if (cab?.text && /\{\{/.test(cab.text)) motivo = "lacuna no cabeçalho ainda não é suportada";
  else if (bruto.status !== "APPROVED") motivo = "a Meta ainda não aprovou este modelo";

  return {
    name: bruto.name ?? "",
    idioma: bruto.language ?? "pt_BR",
    categoria: bruto.category ?? "",
    status: bruto.status ?? "",
    corpo,
    cabecalho: cab?.text ?? null,
    rodape,
    botoes,
    botao_url,
    botao_url_dinamico: /\{\{\s*1\s*\}\}/.test(botao_url ?? ""),
    lacunas,
    suportado: motivo === null,
    motivo,
  };
}

// Um minuto de cache por conta: a tela pede a lista a cada abertura, e a
// Meta não precisa saber disso.
const modelosEmCache = new Map<string, { ate: number; lista: ModeloDaMeta[] }>();

export async function modelosDaConta(c: ConexaoOficial, opcoes: { semCache?: boolean } = {}): Promise<ModeloDaMeta[]> {
  if (!c.token || !c.waba_id) {
    throw new ErroDaConexao(400, "Conecte o WhatsApp oficial (token e ID da conta) para ver os modelos.");
  }
  const chave = c.waba_id;
  const guardado = modelosEmCache.get(chave);
  if (!opcoes.semCache && guardado && guardado.ate > Date.now()) return guardado.lista;

  const r = await graph<{ data?: Array<Parameters<typeof resumirModelo>[0]> }>(
    `${c.waba_id}/message_templates?fields=name,language,category,status,components&limit=200`,
    c.token,
  );
  if (r.error) throw new ErroDaConexao(400, explicarErroDaMeta(r.error, "conta"));

  const lista = (r.data ?? []).map(resumirModelo).sort((a, b) => a.name.localeCompare(b.name));
  modelosEmCache.set(chave, { ate: Date.now() + 60_000, lista });
  return lista;
}

// ============================================================
// Criar um modelo na Meta, daqui
// ============================================================

export interface NovoModelo {
  name: string;
  categoria: "MARKETING" | "UTILITY";
  corpo: string;
  /** Um exemplo por lacuna, na ordem. A Meta exige para revisar. */
  exemplos: string[];
  botoes: string[];
  rodape?: string | null;
}

/** O que impede de mandar este modelo à Meta. Vazio = pode. Puro, testável. */
export function porQueNaoCria(m: NovoModelo): string[] {
  const motivos: string[] = [];
  if (!/^[a-z0-9_]{1,512}$/.test(m.name)) motivos.push("o nome só pode ter letras minúsculas, números e _");
  const corpo = m.corpo.trim();
  if (!corpo) motivos.push("o texto está vazio");
  if (corpo.length > 1024) motivos.push(`o texto tem ${corpo.length} caracteres; a Meta aceita até 1024`);
  let lacunas = 0;
  for (const x of corpo.matchAll(/\{\{\s*(\d+)\s*\}\}/g)) lacunas = Math.max(lacunas, Number(x[1]));
  for (let i = 1; i <= lacunas; i += 1) {
    if (!corpo.includes(`{{${i}}}`)) motivos.push(`as lacunas têm de ser seguidas: falta {{${i}}}`);
  }
  if (m.exemplos.length < lacunas) motivos.push(`dê um exemplo para cada lacuna (${lacunas})`);
  if (/^\s*\{\{\d+\}\}/.test(corpo) || /\{\{\d+\}\}\s*$/.test(corpo)) motivos.push("a Meta não aceita texto que começa ou termina com uma lacuna");
  if (m.botoes.length > 10) motivos.push("no máximo 10 botões");
  for (const b of m.botoes) {
    if (!b.trim() || b.length > 25) motivos.push(`o botão "${b}" precisa ter de 1 a 25 caracteres`);
  }
  if (m.rodape && m.rodape.length > 60) motivos.push("o rodapé aceita até 60 caracteres");
  return motivos;
}

/** O corpo da chamada à Meta, como ela espera. Puro, testável. */
export function corpoParaAMeta(m: NovoModelo): Record<string, unknown> {
  const corpo = m.corpo.trim();
  const components: Array<Record<string, unknown>> = [
    {
      type: "BODY",
      text: corpo,
      ...(m.exemplos.length ? { example: { body_text: [m.exemplos] } } : {}),
    },
  ];
  if (m.rodape?.trim()) components.push({ type: "FOOTER", text: m.rodape.trim() });
  if (m.botoes.length) {
    components.push({ type: "BUTTONS", buttons: m.botoes.map((text) => ({ type: "QUICK_REPLY", text: text.trim() })) });
  }
  return { name: m.name, language: "pt_BR", category: m.categoria, components };
}

/**
 * Manda o modelo para a Meta revisar. Volta com o status ("PENDING", quase
 * sempre) — a aprovação chega em minutos, às vezes horas, e o modelo
 * aparece na lista quando vier.
 */
export async function criarModelo(c: ConexaoOficial, m: NovoModelo): Promise<{ id: string; status: string }> {
  if (!c.token || !c.waba_id) {
    throw new ErroDaConexao(400, "Conecte o WhatsApp oficial (token e ID da conta) para criar modelos.");
  }
  const motivos = porQueNaoCria(m);
  if (motivos.length) throw new ErroDaConexao(400, `Ainda não dá para criar: ${motivos.join("; ")}.`);

  const r = await graph<{ id?: string; status?: string }>(`${c.waba_id}/message_templates`, c.token, "POST", corpoParaAMeta(m));
  if (r.error || !r.id) {
    const msg = r.error?.message ?? "";
    if (/already exists|name.*exist/i.test(msg)) {
      throw new ErroDaConexao(409, `Já existe um modelo chamado "${m.name}" nesta conta. Escolha outro nome.`);
    }
    if (r.error?.code === 100 && msg) throw new ErroDaConexao(400, `A Meta recusou o modelo: ${msg}`);
    throw new ErroDaConexao(400, explicarErroDaMeta(r.error, "conta"));
  }
  modelosEmCache.delete(c.waba_id);
  return { id: r.id, status: r.status ?? "PENDING" };
}
