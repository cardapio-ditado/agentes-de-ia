import { db, ehMigracaoPendente } from "./supabase.js";
import type { Tables } from "./database.types.js";
import type { Reservation, Venue } from "./venues.js";
import type { PapelWhatsapp } from "./ponteWhatsapp.js";
import { conexaoDaCasa, prontaParaEnviar, type ConexaoOficial } from "./whatsappOficial.js";
import { conexaoDaCasa as conexaoInstagramDaCasa } from "./instagramOficial.js";

export type Notification = Tables<"notifications">;

export const MAX_TENTATIVAS = 4;

// ============================================================
// Mensagens
// ============================================================
export type Template = "reserva_aprovada" | "reserva_recusada";

function formatarQuando(reserva: Reservation, venue: Venue): string {
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: venue.timezone,
    dateStyle: "full",
    timeStyle: "short",
  }).format(new Date(reserva.reserved_for));
}

/** Primeiro nome — mais natural em mensagem curta que o nome completo. */
function primeiroNome(nome: string): string {
  return nome.trim().split(/\s+/)[0] ?? nome;
}

export function montarMensagem(
  template: Template,
  reserva: Reservation,
  venue: Venue,
): string {
  const nome = primeiroNome(reserva.customer_name);
  const quando = formatarQuando(reserva, venue);
  const pessoas = `${reserva.party_size} pessoa${reserva.party_size > 1 ? "s" : ""}`;

  if (template === "reserva_aprovada") {
    const linhas = [
      `Olá, ${nome}! Sua reserva no ${venue.name} está confirmada. ✅`,
      ``,
      `${quando} — ${pessoas}`,
    ];
    if (reserva.area_preference) linhas.push(`Área: ${reserva.area_preference}`);
    linhas.push(``, `Está tudo certo — te aguardamos! 🥂`);
    linhas.push(`Se precisar alterar ou cancelar, é só responder por aqui.`);
    if (venue.phone) linhas.push(`Telefone: ${venue.phone}`);
    return linhas.join("\n");
  }

  const linhas = [
    `Olá, ${nome}. Infelizmente não conseguimos confirmar sua reserva no ${venue.name} para ${quando}.`,
  ];
  if (reserva.review_reason) linhas.push(``, `Motivo: ${reserva.review_reason}`);
  linhas.push(``, `Podemos tentar outro horário? É só responder por aqui.`);
  if (venue.phone) linhas.push(`Telefone: ${venue.phone}`);
  return linhas.join("\n");
}

// ============================================================
// Provedores
// ============================================================
export interface ResultadoEnvio {
  enviado: boolean;
  providerId?: string;
  erro?: string;
  /**
   * Não saiu, mas também não falhou: falta o conector, e só ele entrega.
   *
   * A diferença é prática. Falha gasta uma das quatro tentativas e, na
   * quarta, o aviso morre na fila. Espera não gasta nenhuma: o aviso fica
   * parado até o conector voltar, e aí sai.
   */
  aguardando?: boolean;
}

/**
 * Endereço que só o conector (Baileys) sabe entregar.
 *
 * O WhatsApp migrou parte das contas para LID — um identificador interno no
 * lugar do número. O conector conversa com LID numa boa; a Cloud API da Meta
 * não, porque ela só roteia telefone. Mandar um LID para a Cloud API é falha
 * garantida, e foi assim que a casa perdeu uma confirmação de reserva: quatro
 * tentativas queimadas numa porta que nunca ia abrir, e o aviso morreu na
 * fila com "Telefone inválido" — mensagem que não ajudava ninguém, porque o
 * telefone não tinha nada de inválido, só não era um telefone.
 */
export function soOConectorEntrega(destino: string): boolean {
  const bruto = String(destino ?? "").trim();
  if (bruto.endsWith("@lid")) return true;
  // LID gravado sem o sufixo, de conversa antiga: longo demais para telefone.
  return !bruto.includes("@") && bruto.replace(/\D/g, "").length >= 14;
}

export type EnvioWhatsapp = (telefone: string, corpo: string) => Promise<ResultadoEnvio>;

/**
 * Um provedor por papel.
 *
 * Com duas conexões vivas (o número administrativo e o do agente), guardar um
 * provedor só faria o ÚLTIMO a conectar virar o remetente de tudo — inclusive
 * dos checklists, que sairiam pelo número do atendimento ao cliente. Quem
 * envia é escolhido por prioridade, não por ordem de chegada.
 */
const provedores: { administrativo: EnvioWhatsapp | null; agente: EnvioWhatsapp | null } = {
  administrativo: null,
  agente: null,
};

/** O administrativo é o remetente natural; o do agente é a rede de segurança. */
function provedorWhatsappAtivo(): EnvioWhatsapp | null {
  return provedores.administrativo ?? provedores.agente;
}

/**
 * O conector Baileys se registra aqui ao conectar.
 *
 * A inversão existe para evitar ciclo de import: o conector já depende deste
 * módulo (e do agente), então este módulo não pode depender dele.
 */
export function registrarProvedorWhatsapp(
  envio: EnvioWhatsapp | null,
  papel: "agente" | "administrativo" = "agente",
): void {
  provedores[papel] = envio;
}

/**
 * A conexão oficial da casa, pronta para enviar — ou null.
 *
 * Nunca estoura: um banco que falha ao ler a conexão não pode derrubar a
 * notificação inteira; ela cai no caminho de "sem provedor" e fica na fila.
 */
async function cloudApiDaCasa(
  venueId: string | null | undefined,
): Promise<(ConexaoOficial & { token: string; phone_number_id: string }) | null> {
  if (!venueId) return null;
  try {
    const c = await conexaoDaCasa({ id: venueId });
    return prontaParaEnviar(c) ? c : null;
  } catch (e) {
    console.error(`[notifications] não li a conexão oficial da casa ${venueId}: ${(e as Error).message}`);
    return null;
  }
}

/**
 * Provedor ativo, na ordem: Baileys conectado, depois a Cloud API da casa.
 *
 * Sem nenhum dos dois, cai no `console`: a mensagem é registrada no banco e
 * impressa no log em vez de sumir silenciosamente.
 */
export async function canalAtivo(venueId?: string | null): Promise<"whatsapp" | "console"> {
  if (provedorWhatsappAtivo()) return "whatsapp";
  return (await cloudApiDaCasa(venueId)) ? "whatsapp" : "console";
}

async function enviarPorConsole(destino: string, corpo: string): Promise<ResultadoEnvio> {
  console.log(`\n--- notificação para ${destino} ---\n${corpo}\n---\n`);
  return { enviado: true, providerId: "console" };
}

/**
 * Um modelo aprovado da Meta, com as lacunas já preenchidas.
 *
 * Vai junto do aviso quando ele pode sair pelo número oficial fora da janela
 * de 24 h (parabéns, promoção). O conector (Baileys) não precisa dele: manda
 * o texto do corpo, que é a mesma mensagem renderizada.
 */
export interface ModeloDeMensagem {
  name: string;
  language: string;
  parametros: string[];
  /**
   * O pedaço variável do botão de link do modelo (o que entra no lugar do
   * {{1}} da URL cadastrada na Meta). O convite da pesquisa vive aqui: o
   * botão "Responder" leva ao link daquela pessoa.
   */
  botao_url?: string | null;
}

/**
 * Por onde o aviso sai.
 *
 * Com MODELO e conexão oficial pronta, sai pelo oficial — mesmo com o
 * conector ligado. Modelo escolhido é a casa dizendo "este aviso vai pelo
 * número da Meta"; mandá-lo como texto pelo conector seria ignorar a
 * escolha. Sem modelo: conector quando conectado, senão a Cloud API.
 */
async function enviarPorWhatsapp(
  destino: string,
  corpo: string,
  venueId?: string | null,
  modelo?: ModeloDeMensagem | null,
): Promise<ResultadoEnvio> {
  const provedor = provedorWhatsappAtivo();
  if (modelo?.name && !soOConectorEntrega(destino)) {
    const oficial = await cloudApiDaCasa(venueId);
    if (oficial) {
      const r = await enviarModeloPelaCloudApi(destino, modelo, oficial);
      // O MODELO sumiu (em análise depois de uma edição, pausado, recusado,
      // apagado) e o conector está de pé: vai o texto por ele. É o erro do
      // modelo, não do número — insistir pela Meta gastaria as tentativas e
      // a pessoa ficaria sem o aviso. Os outros erros (número fora do
      // WhatsApp, entrega segurada) ficam como estão.
      if (!r.enviado && provedor && erroDeModelo(r.erro)) {
        console.warn(`[notifications] modelo "${modelo.name}" recusado pela Meta (${r.erro}); vai pelo conector.`);
        return await provedor(destino, corpo);
      }
      return r;
    }
  }
  if (provedor) return await provedor(destino, corpo);
  if (soOConectorEntrega(destino)) {
    return {
      enviado: false,
      aguardando: true,
      erro: "Esperando o conector do WhatsApp: este contato só é alcançável por ele.",
    };
  }
  const conexao = await cloudApiDaCasa(venueId);
  if (!conexao) {
    return { enviado: false, erro: "Nenhum provedor de WhatsApp configurado para esta casa." };
  }
  // Texto livre pelo oficial só dentro da janela de 24 h. Fora dela a Meta
  // ACEITA na hora e recusa minutos depois pelo webhook (131047) — e o aviso
  // morria com as tentativas no teto. Foi assim que o Ditado perdeu as
  // confirmações de reserva de 02/12 a 27/12: quem reserva pelo link nunca
  // escreveu para o número oficial. Fora da janela, espera o conector (sem
  // gastar tentativa), que entrega pelo número do agente em segundos.
  const ultima = await ultimaMensagemNoOficial(destino, venueId).catch(() => null);
  if (!textoPodeSairPeloOficial(ultima)) {
    return {
      enviado: false,
      aguardando: true,
      erro: "Esperando o conector do WhatsApp: fora da janela de 24 h do número oficial.",
    };
  }
  return await enviarPelaCloudApi(destino, corpo, conexao);
}

/** A Meta aceita texto livre até 24 h depois da última mensagem do cliente. Puro, testável. */
export function textoPodeSairPeloOficial(ultimaDoCliente: Date | null, agora = new Date()): boolean {
  if (!ultimaDoCliente) return false;
  // Uma folga de 15 minutos: no limite da janela, melhor esperar o conector.
  return agora.getTime() - ultimaDoCliente.getTime() < 24 * 3_600_000 - 15 * 60_000;
}

/**
 * Quando este número escreveu pela última vez para o número OFICIAL da casa.
 *
 * As conversas do oficial guardam o número em dígitos (sem "@"); as do
 * conector, o jid. Só as primeiras contam para a janela da Meta.
 */
async function ultimaMensagemNoOficial(destino: string, venueId?: string | null): Promise<Date | null> {
  const telefone = normalizarTelefone(destino);
  if (!telefone || !venueId) return null;
  const { data: conversas } = await db()
    .from("conversations")
    .select("id")
    .eq("venue_id", venueId)
    .eq("channel", "whatsapp")
    .in("external_id", variacoesDoTelefone(telefone));
  const ids = (conversas ?? []).map((c: { id: string }) => c.id);
  if (!ids.length) return null;
  const { data: msg } = await db()
    .from("messages")
    .select("created_at")
    .in("conversation_id", ids)
    .eq("role", "user")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return msg?.created_at ? new Date(msg.created_at) : null;
}

/**
 * A Meta recusou por causa do MODELO — e não do número ou da pessoa?
 *
 * Os códigos 132xxx são os do modelo: não existe (132001), parâmetros não
 * batem (132000/132012), pausado (132015), desativado (132016). Modelo em
 * análise depois de uma edição volta como "não existe". Puro, testável.
 */
export function erroDeModelo(erro: string | undefined): boolean {
  if (!erro) return false;
  return /\(#132\d{3}\)|#132\d{3}|\btemplate\b/i.test(erro) && !/131\d{3}/.test(erro);
}

/**
 * WhatsApp Cloud API (Meta), pela conexão da casa.
 *
 * Mensagem livre só é aceita dentro da janela de 24h desde a última mensagem
 * do cliente. Fora dela a Meta exige template aprovado — o envio falha e a
 * notificação fica registrada como `failed` para reenvio ou contato manual.
 */
export async function enviarPelaCloudApi(
  destino: string,
  corpo: string,
  conexao: { token: string; phone_number_id: string },
): Promise<ResultadoEnvio> {
  return await postarNaCloudApi(destino, { type: "text", text: { body: corpo } }, conexao);
}

/**
 * Um modelo aprovado, pela Cloud API. É o único jeito de a casa INICIAR
 * conversa pelo número oficial — e o que os disparos e o parabéns usam.
 */
export async function enviarModeloPelaCloudApi(
  destino: string,
  modelo: ModeloDeMensagem,
  conexao: { token: string; phone_number_id: string },
): Promise<ResultadoEnvio> {
  const components: Array<Record<string, unknown>> = modelo.parametros.length
    ? [{ type: "body", parameters: modelo.parametros.map((text) => ({ type: "text", text })) }]
    : [];
  if (modelo.botao_url) {
    components.push({ type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: modelo.botao_url }] });
  }
  return await postarNaCloudApi(
    destino,
    { type: "template", template: { name: modelo.name, language: { code: modelo.language }, components } },
    conexao,
  );
}

async function postarNaCloudApi(
  destino: string,
  mensagem: Record<string, unknown>,
  conexao: { token: string; phone_number_id: string },
): Promise<ResultadoEnvio> {
  const token = conexao.token;
  const phoneNumberId = conexao.phone_number_id;
  const versao = process.env.WHATSAPP_API_VERSION ?? "v21.0";

  const telefone = normalizarTelefone(destino);
  if (!telefone) return { enviado: false, erro: `Telefone inválido: "${destino}".` };

  try {
    const resposta = await fetch(
      `https://graph.facebook.com/${versao}/${phoneNumberId}/messages`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ messaging_product: "whatsapp", to: telefone, ...mensagem }),
        signal: AbortSignal.timeout(15_000),
      },
    );

    const dados = (await resposta.json().catch(() => null)) as
      | { messages?: { id?: string }[]; error?: { message?: string; code?: number; error_data?: { details?: string } } }
      | null;

    if (!resposta.ok) {
      // Com o código na frente: é por ele que se distingue "o modelo não
      // está aprovado" de "o número não existe" — e é o que aparece na tela.
      const codigo = dados?.error?.code ? `(#${dados.error.code}) ` : "";
      const detalhe = dados?.error?.error_data?.details ?? dados?.error?.message;
      return {
        enviado: false,
        erro: detalhe ? `${codigo}${detalhe}` : `HTTP ${resposta.status} da API do WhatsApp.`,
      };
    }
    return { enviado: true, providerId: dados?.messages?.[0]?.id };
  } catch (e) {
    return { enviado: false, erro: e instanceof Error ? e.message : String(e) };
  }
}

// ============================================================
// Instagram (API oficial da Meta, login pelo Instagram)
// ============================================================

export function instagramConfigurado(): boolean {
  return Boolean(process.env.INSTAGRAM_ACCESS_TOKEN);
}

/**
 * Envia um DM pela Graph API do Instagram.
 *
 * Diferente do Baileys, é só HTTPS com token — funciona em qualquer processo,
 * inclusive serverless. A janela de 24h da Meta se aplica: só dá para
 * responder quem mandou mensagem nas últimas 24 horas, que é exatamente o
 * caso das notificações de reserva.
 */
export async function enviarPorInstagram(
  igsid: string,
  corpo: string,
  /** O token da casa (conexão por login). Sem ele, vale o das variáveis. */
  tokenDaCasa?: string | null,
): Promise<ResultadoEnvio> {
  const token = tokenDaCasa || process.env.INSTAGRAM_ACCESS_TOKEN;
  if (!token) return { enviado: false, erro: "O Instagram desta casa não está conectado." };
  const versao = process.env.INSTAGRAM_API_VERSION ?? "v23.0";

  try {
    const resposta = await fetch(`https://graph.instagram.com/${versao}/me/messages`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        recipient: { id: igsid },
        message: { text: corpo },
      }),
      signal: AbortSignal.timeout(15_000),
    });

    const dados = (await resposta.json().catch(() => null)) as
      | { message_id?: string; error?: { message?: string } }
      | null;

    if (!resposta.ok) {
      return {
        enviado: false,
        erro: dados?.error?.message ?? `HTTP ${resposta.status} da API do Instagram.`,
      };
    }
    return { enviado: true, providerId: dados?.message_id };
  } catch (e) {
    return { enviado: false, erro: e instanceof Error ? e.message : String(e) };
  }
}

/** Formato E.164 sem "+", assumindo Brasil quando o país não vem no número. */
export function normalizarTelefone(bruto: string): string | null {
  const digitos = bruto.replace(/\D/g, "");
  if (digitos.length === 10 || digitos.length === 11) return `55${digitos}`;
  if (digitos.length === 12 || digitos.length === 13) return digitos;
  return null;
}

/**
 * O mesmo celular brasileiro com e sem o nono dígito.
 *
 * O WhatsApp registrou muitos números antigos sem o 9 que a Anatel acrescentou
 * — quem digita "65 98138-2139" pode estar cadastrado como "65 8138-2139".
 * Errar isso manda a mensagem para um número que não existe, sem erro visível.
 */
export function variacoesDoTelefone(e164: string): string[] {
  const variacoes = [e164];
  if (!e164.startsWith("55")) return variacoes;

  const ddd = e164.slice(2, 4);
  const resto = e164.slice(4);
  if (resto.length === 9 && resto.startsWith("9")) variacoes.push(`55${ddd}${resto.slice(1)}`);
  else if (resto.length === 8) variacoes.push(`55${ddd}9${resto}`);
  return variacoes;
}

/**
 * Endereço de WhatsApp já usado numa conversa com este número.
 *
 * É a fonte mais confiável que existe: se recebemos mensagem dali, dali se
 * responde. Contas migradas para LID só são alcançáveis por esse endereço —
 * reconstruir a partir do telefone aponta para o vazio.
 */
export async function jidConhecidoDoTelefone(
  candidatos: string[],
  venueId?: string | null,
): Promise<string | null> {
  let busca = db()
    .from("conversations")
    .select("external_id, metadata")
    .eq("channel", "whatsapp");
  // Só as conversas DESTA casa: o endereço aprendido no número do Ditado não
  // serve para o conector do The 20 — e olhar a conversa de outro bar é
  // exatamente o "compartilhar" que o multi-casa proíbe.
  if (venueId) busca = busca.eq("venue_id", venueId);
  const { data, error } = await busca.order("updated_at", { ascending: false }).limit(200);
  if (error || !data) return null;
  return escolherJidConhecido(data, candidatos);
}

/**
 * A parte pura de `jidConhecidoDoTelefone`: a conversa mais recente com este
 * número cujo endereço o CONECTOR entende.
 *
 * Só serve jid de verdade (com "@"). A conversa do número oficial guarda só
 * os dígitos ("5565981382139") — é a convenção da Cloud API — e entregar isso
 * ao WhatsApp Web quebra o envio com "Cannot destructure property 'user' of
 * 'jidDecode(...)'". Foi o que derrubou TODOS os avisos de reserva nova ao
 * gestor do Ditado de 01/12 a 28/12: o dono falou com o Zé pelo número
 * oficial, essa conversa virou a mais recente, e passou a ser "o endereço".
 */
export function escolherJidConhecido(
  conversas: { external_id: string | null; metadata: unknown }[],
  candidatos: string[],
): string | null {
  const alvos = new Set(candidatos);
  for (const conversa of conversas) {
    if (!conversa.external_id || !conversa.external_id.includes("@")) continue;
    const meta = (conversa.metadata ?? {}) as Record<string, unknown>;
    const contato = typeof meta.contato === "string" ? meta.contato.replace(/\D/g, "") : "";
    const doExternalId = conversa.external_id.split("@")[0]?.replace(/\D/g, "") ?? "";

    for (const digitos of [contato, doExternalId]) {
      if (!digitos) continue;
      const normalizado = normalizarTelefone(digitos);
      if (!normalizado) continue;
      if (variacoesDoTelefone(normalizado).some((v) => alvos.has(v))) {
        return conversa.external_id;
      }
    }
  }
  return null;
}

// ============================================================
// Fila
// ============================================================

/** O texto, ou null quando vazio — para a linha não virar " · · ". */
function texto(v: unknown): string | null {
  const limpo = String(v ?? "").trim();
  return limpo || null;
}

/** Sem acento e em minúscula, para comparar texto de provedor. */
function semAcento(txt: string): string {
  return txt.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

/** Uma linha da fila de um agente, pronta para a tela. */
export interface LinhaDaFila {
  titulo: string;
  detalhe: string | null;
  quando: string | null;
  /** Deu errado: a tela marca em vermelho. */
  ruim: boolean;
}

/**
 * Como cada aviso se chama para quem não escreveu o sistema.
 *
 * `reserva_aprovada` é nome de código; "Confirmação de reserva" é o que o
 * dono do bar reconhece. O que não estiver na lista vira o próprio nome com
 * os sublinhados trocados por espaço — errar para o lado de mostrar algo.
 */
const NOME_DO_AVISO: Record<string, string> = {
  reserva_aprovada: "Confirmação de reserva",
  reserva_lembrete: "Lembrete de reserva",
  reserva_nova_gestor: "Aviso de reserva nova",
  pesquisa_convite: "Convite da pesquisa",
  pesquisa_detrator: "Alerta de nota baixa",
  aniversario_2026: "Mensagem de aniversário",
  checklist_link: "Link do checklist",
  checklist_resumo: "Resumo do checklist",
  cmv_lembrete_contagem: "Lembrete de contagem",
  cardapio_chamou_garcom: "Mesa chamou o garçom",
  mesa_chamando: "Mesa chamando",
  conector_caiu: "Aviso de conexão caída",
  teste_canal: "Mensagem de teste",
  rh_convite_ficha: "Link da ficha do funcionário",
  rh_convite_disc: "Link do teste DISC",
  rh_convite_portal: "Link do espaço do funcionário",
  rh_atestado: "Atestado enviado pelo funcionário",
  rh_clima: "Pesquisa de clima da equipe",
  rh_elogio_cliente: "Elogio de cliente para o funcionário",
  rh_experiencia: "Aviso do contrato de experiência",
  resposta_humana: "Resposta de gente",
};

export function nomeDoAviso(template: string | null): string {
  const chave = String(template ?? "").trim();
  if (!chave) return "Aviso";
  return NOME_DO_AVISO[chave] ?? chave.replace(/_/g, " ");
}

export interface AvisoNaFila {
  status: string;
  template: string | null;
  destination: string | null;
  error: string | null;
  created_at: string;
}

/**
 * A fila do Carteiro aberta, um aviso por linha.
 *
 * O que falhou vem primeiro, e com o motivo junto: é o que alguém pode
 * resolver. O que está só esperando vem depois, porque em um minuto ele
 * sai sozinho e não é problema de ninguém.
 */
export function filaDoCarteiro(avisos: AvisoNaFila[]): LinhaDaFila[] {
  const ordem = [...avisos].sort((a, b) => {
    const falhou = Number(b.status === "failed") - Number(a.status === "failed");
    return falhou !== 0 ? falhou : b.created_at.localeCompare(a.created_at);
  });

  return ordem.map((a) => {
    const ruim = a.status === "failed";
    const para = texto(a.destination);
    return {
      titulo: nomeDoAviso(a.template),
      detalhe: ruim
        ? [motivoDaFalha(a.error), para ? `para ${para}` : null].filter(Boolean).join(" · ")
        // Aviso parado costuma estar só na fila. Quando ele traz um motivo —
        // "esperando o conector" — é esse motivo que importa, e não a frase
        // genérica que faria o dono achar que está tudo correndo.
        : [para ? `para ${para}` : null, texto(a.error) || "na fila para enviar"]
          .filter(Boolean).join(" · "),
      quando: a.created_at,
      ruim,
    };
  });
}

/**
 * O motivo da falha em uma linha.
 *
 * O provedor devolve parágrafo, json e código de erro. Quem toca o bar
 * precisa de uma frase — e a frase tem de dizer o que fazer, não o que o
 * servidor achou.
 */
export function motivoDaFalha(erro: string | null): string {
  const cru = String(erro ?? "").trim();
  if (!cru) return "Não deu para enviar";
  const baixo = semAcento(cru);
  if (baixo.includes("telefone")) return "O telefone do cadastro não é um número de WhatsApp";
  if (baixo.includes("24") && baixo.includes("hora")) return "Passou da janela de 24 h do WhatsApp";
  if (baixo.includes("template")) return "O modelo da mensagem não está aprovado na Meta";
  if (baixo.includes("token") || baixo.includes("auth")) return "A conexão com o WhatsApp caiu";
  // Uma linha só, e curta: a gaveta tem de caber na tela do celular.
  return cru.split("\n")[0]!.slice(0, 120);
}


/**
 * Prefere o endereço exato da conversa ao telefone que o cliente digitou.
 *
 * O endereço da conversa é garantidamente roteável — acabamos de receber
 * mensagem dali — e carrega o canal certo: reserva feita pelo Instagram é
 * confirmada pelo Instagram, não por um WhatsApp que talvez nem exista. O
 * telefone digitado é texto livre (erro de digitação, contas LID); só é
 * usado quando não há conversa vinculada (reserva lançada manualmente).
 */
async function resolverEntrega(
  reserva: Reservation,
): Promise<{ destino: string; canal: "whatsapp" | "instagram" }> {
  const padrao = { destino: reserva.customer_phone, canal: "whatsapp" as const };
  if (!reserva.conversation_id) return padrao;

  const { data, error } = await db()
    .from("conversations")
    .select("channel, external_id")
    .eq("id", reserva.conversation_id)
    .maybeSingle();

  if (error || !data?.external_id) return padrao;
  if (data.channel === "whatsapp") return { destino: data.external_id, canal: "whatsapp" };
  if (data.channel === "instagram") return { destino: data.external_id, canal: "instagram" };
  return padrao;
}

/**
 * Registra a notificação e tenta enviar na hora.
 *
 * Nunca lança: uma falha de envio não pode desfazer a aprovação já gravada.
 * O que não sair fica como `failed` e o worker de reenvio cuida depois.
 */
export async function notificarCliente(params: {
  template: Template;
  reserva: Reservation;
  venue: Venue;
}): Promise<Notification | null> {
  const { template, reserva, venue } = params;
  const corpo = montarMensagem(template, reserva, venue);
  const entrega = await resolverEntrega(reserva);

  // A notificação sai pelo canal da conversa de origem. O processo que
  // aprovou pode não ter provedor de WhatsApp (painel na Vercel, onde o
  // Baileys não roda) — nesse caso ela NÃO é "enviada" para um console que
  // ninguém lê: fica `pending` na fila, e o conector, onde estiver rodando,
  // entrega em segundos. Instagram é só HTTPS e sai de qualquer processo.
  const { data: notificacao, error } = await inserirAvisos<Notification>(
    {
      venue_id: venue.id,
      reservation_id: reserva.id,
      channel: entrega.canal,
      destination: entrega.destino,
      template,
      // A CONFIRMAÇÃO VOLTA PELO NÚMERO EM QUE O CLIENTE PEDIU.
      //
      // Ele conversou com o agente para reservar; receber a resposta de um
      // número desconhecido é o mesmo que não reconhecer a reserva. E se ele
      // responder "obrigado, dá para mudar para as 21h?", quem precisa estar
      // do outro lado é justamente a IA.
      papel: "agente",
      body: corpo,
    },
    { devolver: true },
  );

  if (error || !notificacao) {
    console.error(`[notifications] não registrou a notificação: ${error?.message}`);
    return null;
  }

  if (entrega.canal === "whatsapp" && (await canalAtivo(venue.id)) === "console") {
    console.log(
      `[notifications] sem provedor de WhatsApp neste processo — ` +
        `notificação ${notificacao.id} aguardando o conector na fila.`,
    );
    return notificacao;
  }

  return await tentarEnviar(notificacao);
}

/** Tenta enviar uma notificação já registrada e atualiza o resultado. */
export async function tentarEnviar(notificacao: Notification): Promise<Notification> {
  const resultado =
    notificacao.channel === "whatsapp"
      ? await enviarPorWhatsapp(
          notificacao.destination,
          notificacao.body,
          notificacao.venue_id,
          (notificacao as Notification & { modelo?: ModeloDeMensagem | null }).modelo ?? null,
        )
      : notificacao.channel === "instagram"
        ? await enviarPorInstagram(
            notificacao.destination,
            notificacao.body,
            (await conexaoInstagramDaCasa({ id: notificacao.venue_id }).catch(() => null))?.token ?? null,
          )
        : await enviarPorConsole(notificacao.destination, notificacao.body);

  const { data, error } = await db()
    .from("notifications")
    .update({
      status: resultado.enviado ? "sent" : resultado.aguardando ? "pending" : "failed",
      // Esperar pelo conector não gasta tentativa: gastar as quatro numa
      // porta que não abre é o que matou a confirmação de reserva de agosto.
      attempts: resultado.aguardando ? notificacao.attempts : notificacao.attempts + 1,
      error: resultado.erro ?? null,
      provider_id: resultado.providerId ?? null,
      sent_at: resultado.enviado ? new Date().toISOString() : null,
    })
    .eq("id", notificacao.id)
    .select()
    .single();

  if (error) {
    console.error(`[notifications] não atualizou o status: ${error.message}`);
    return notificacao;
  }
  if (!resultado.enviado && !resultado.aguardando) {
    console.error(`[notifications] ${notificacao.id} falhou: ${resultado.erro}`);
  }
  return data;
}

/**
 * O nome da coluna que o banco não reconheceu — ou null, se o erro é outro.
 *
 * O Postgres e o PostgREST dizem a mesma coisa de dois jeitos:
 *   column "papel" of relation "notifications" does not exist        (42703)
 *   Could not find the 'papel' column of 'notifications' ...         (PGRST204)
 */
export function colunaFaltante(mensagem: string): string | null {
  const aspasDuplas = /column "([^"]+)" of relation .* does not exist/i.exec(mensagem);
  if (aspasDuplas) return aspasDuplas[1]!;
  const aspasSimples = /could not find the '([^']+)' column/i.exec(mensagem);
  if (aspasSimples) return aspasSimples[1]!;
  return null;
}

/**
 * Enfileira avisos — e sobrevive a um banco que ainda não recebeu a migração.
 *
 * O CÓDIGO SOBE ANTES DO SQL RODAR, SEMPRE.
 *
 * O painel está na Vercel e publica sozinho a cada push; a migração é um SQL
 * que alguém cola no Supabase depois. Entre as duas coisas há uma janela — e
 * nessa janela um `insert` com uma coluna nova falha inteiro. Não é um detalhe
 * teórico: foi assim que a coluna `papel` derrubou, de uma vez, o convite da
 * pesquisa, o link do checklist, o aviso de ruptura e o parabéns — todos
 * silenciosamente, porque cada um só registra o erro no log e segue.
 *
 * Aqui a coluna que o banco recusa é retirada e o aviso entra sem ela. Pior
 * que um aviso sem a marca do número é um aviso que nunca sai.
 */
export async function inserirAvisos<T = unknown>(
  linhas: Record<string, unknown> | Record<string, unknown>[],
  opcoes: { devolver?: boolean } = {},
): Promise<{ data: T | null; error: { message: string } | null }> {
  let corpo = Array.isArray(linhas) ? linhas : [linhas];

  // Três voltas: são três colunas novas em circulação (papel, cliente_id,
  // pesquisa_resposta_id) e um banco muito atrasado pode não ter nenhuma.
  for (let volta = 0; volta < 4; volta++) {
    const consulta = db().from("notifications").insert(corpo as never);
    const r = opcoes.devolver ? await consulta.select().single() : await consulta;
    if (!r.error) return { data: (r.data ?? null) as T | null, error: null };

    const faltando = colunaFaltante(r.error.message);
    // Coluna que nem estava na linha: o erro é outro, e mascará-lo esconderia
    // o problema de verdade de quem lê o log.
    if (!faltando || !corpo.some((l) => faltando in l)) {
      return { data: null, error: r.error };
    }
    console.warn(
      `[notifications] a coluna "${faltando}" ainda não existe no banco — ` +
        `enfileirando sem ela. Rode a migração pendente.`,
    );
    corpo = corpo.map((linha) => {
      const semAColuna = { ...linha };
      delete semAColuna[faltando];
      return semAColuna;
    });
  }
  return { data: null, error: { message: "Colunas demais faltando na tabela notifications." } };
}

/**
 * Quanto tempo um aviso espera pelo número certo antes de aceitar o outro.
 *
 * O administrativo reinicia (systemd sobe de novo em 5 segundos) e some da
 * ponte por até 45. Sem carência, esses 45 segundos bastavam para o agente
 * assumir um lote inteiro de convites de pesquisa e mandá-los pelo número
 * que responde com IA — dano que não se desfaz, porque mensagem enviada não
 * volta.
 *
 * Dez minutos é a conta: muito mais que qualquer reinício, muito menos que um
 * conector realmente morto. Passado isso, entregar pelo número errado é
 * melhor que não entregar — o checklist das 17h não pode esperar o técnico.
 */
export const CARENCIA_DO_OUTRO_PAPEL_MS = 10 * 60_000;

/**
 * O filtro que decide o que ESTE conector pode entregar agora.
 *
 * Três casos, nesta ordem de leitura: o que é meu; o que não tem dono (tudo
 * que existia antes desta coluna, e o que nenhum produtor marcou); e o que é
 * do outro mas está parado há tempo demais para continuar esperando.
 *
 * Separado da consulta porque é a regra que decide qual número o cliente vê —
 * e regra que decide isso merece teste, não confiança.
 */
export function filtroDePapel(papel: PapelWhatsapp, agora = new Date()): string {
  const corte = new Date(agora.getTime() - CARENCIA_DO_OUTRO_PAPEL_MS).toISOString();
  return `papel.is.null,papel.eq.${papel},created_at.lt.${corte}`;
}

/**
 * Notificações que ainda merecem uma nova tentativa.
 *
 * Com `venueId`, só as DAQUELA casa: cada conector entrega as mensagens do
 * seu estabelecimento e de mais nenhum — sem o filtro, o convite de pesquisa
 * do The 20 sairia pelo número do Ditado, com o nome do bar errado no perfil.
 *
 * Com `papel`, só as que são deste número. Sem ele (scripts de reenvio, testes
 * manuais), a fila inteira, como sempre foi.
 */
export async function listPendingNotifications(
  limite = 50,
  venueId?: string | null,
  papel?: PapelWhatsapp | null,
): Promise<Notification[]> {
  let busca = db()
    .from("notifications")
    .select("*")
    .in("status", ["pending", "failed"])
    .lt("attempts", MAX_TENTATIVAS);
  if (venueId) busca = busca.eq("venue_id", venueId);
  if (papel) busca = busca.or(filtroDePapel(papel));
  const { data, error } = await busca.order("created_at", { ascending: true }).limit(limite);

  if (error) {
    // Banco sem a migração ainda: a coluna não existe, e a fila volta a ser
    // uma só em vez de parar. Degradar é melhor que emudecer.
    if (papel && ehMigracaoPendente(error.message)) {
      return await listPendingNotifications(limite, venueId, null);
    }
    throw new Error(`Falha ao listar notificações: ${error.message}`);
  }
  return data ?? [];
}

export async function listNotificationsForReservation(
  reservationId: string,
): Promise<Notification[]> {
  const { data, error } = await db()
    .from("notifications")
    .select("*")
    .eq("reservation_id", reservationId)
    .order("created_at", { ascending: true });

  if (error) throw new Error(`Falha ao listar notificações: ${error.message}`);
  return data ?? [];
}

// ============================================================
// O que a casa mandou a esta pessoa — para o agente saber a que ela responde
// ============================================================

/** Resposta até aqui depois do aviso ainda é resposta ao aviso. */
export const HORAS_DE_RESPOSTA_AO_AVISO = 72;

/**
 * O último aviso que a casa mandou a este telefone e que chegou.
 *
 * O parabéns e o convite da pesquisa não passam pelos disparos — saem
 * pela fila de avisos. Sem isto, quem responde "quero!" ao parabéns cai
 * no agente como se tivesse puxado conversa do nada, e ele responde com
 * o treinamento que tiver mais à mão — a promoção errada, no caso real.
 */
export async function ultimoAvisoParaOTelefone(
  venueId: string,
  telefone: string,
  opcoes: { contextoId?: string | null; agora?: Date } = {},
): Promise<Notification | null> {
  const e164 = normalizarTelefone(telefone);
  if (!e164) return null;
  const agora = opcoes.agora ?? new Date();

  if (opcoes.contextoId) {
    const { data } = await db()
      .from("notifications")
      .select("*")
      .eq("venue_id", venueId)
      .eq("provider_id", opcoes.contextoId)
      .maybeSingle();
    if (data) return data;
  }

  const desde = new Date(agora.getTime() - HORAS_DE_RESPOSTA_AO_AVISO * 3_600_000).toISOString();
  const { data, error } = await db()
    .from("notifications")
    .select("*")
    .eq("venue_id", venueId)
    .eq("status", "sent")
    .in("destination", variacoesDoTelefone(e164))
    .gte("sent_at", desde)
    .order("sent_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) {
    console.error(`[notifications] não li o último aviso de ${e164}: ${error.message}`);
    return null;
  }
  return data ?? null;
}

/**
 * A pessoa escreveu de volta: carimba o aviso como respondido.
 *
 * Só o primeiro carimbo vale — a segunda mensagem dela não é uma segunda
 * resposta ao parabéns. É o último degrau do quadro de envios, e o único
 * que a Meta não conta: vem da conversa, não do webhook de status.
 */
export async function marcarRespondido(avisoId: string, quando = new Date()): Promise<void> {
  const { error } = await db()
    .from("notifications")
    .update({ respondido_em: quando.toISOString() } as never)
    .eq("id", avisoId)
    .is("respondido_em", null);
  if (error) console.error(`[notifications] não carimbei a resposta ao aviso ${avisoId}: ${error.message}`);
}

/** O aviso numa frase para o agente. Puro, testável. */
export function contextoDoAviso(
  aviso: { template: string; body: string; sent_at: string | null },
  timezone: string,
): string {
  const quando = aviso.sent_at
    ? ` em ${new Intl.DateTimeFormat("pt-BR", { timeZone: timezone, day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).format(new Date(aviso.sent_at))}`
    : "";
  const tipo = nomeDoAviso(aviso.template).toLowerCase();
  return (
    `Esta pessoa está RESPONDENDO a uma mensagem que a casa mandou${quando} (${tipo}). ` +
    `O texto que ela recebeu foi: "${aviso.body.trim()}". ` +
    `Responda como continuação dessa mensagem, com as regras DELA — não confunda com outra promoção. ` +
    `Não pergunte "como posso ajudar": ela já sabe do que se trata.`
  );
}
