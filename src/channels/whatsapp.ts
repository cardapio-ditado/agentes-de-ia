import { Boom } from "@hapi/boom";
import makeWASocket, {
  DisconnectReason,
  downloadMediaMessage,
  useMultiFileAuthState,
  type proto,
  type WAMessage,
  type WASocket,
} from "@whiskeysockets/baileys";
import { toDataURL } from "qrcode";
import { mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { runAgent } from "../agent.js";
import { PlanoBloqueadoError } from "../pontos.js";
import { longoDemais, transcreverAudio, transcricaoConfigurada } from "../transcrever.js";
import { venueDoConector, type PapelWhatsapp } from "../ponteWhatsapp.js";
import { versaoDoWhatsappWeb } from "./versaoWhatsappWeb.js";
import { db } from "../supabase.js";
import {
  inserirAvisos,
  jidConhecidoDoTelefone,
  listPendingNotifications,
  normalizarTelefone,
  registrarProvedorWhatsapp,
  tentarEnviar,
  variacoesDoTelefone,
} from "../notifications.js";
import { interpretarComando, responderComandoDeReserva } from "../comandosDeReserva.js";
import { conversaAtendidaPorHumano, registrarRecebidoSemResposta } from "../inbox.js";
import { descadastrarPorTelefone, despedidaDoDescadastro, pediuParaSair } from "../clientes.js";
import { findVenueBySlug } from "../venues.js";

/**
 * Conector WhatsApp via Baileys (protocolo do WhatsApp Web).
 *
 * NÃO É OFICIAL. Está fora dos termos de uso da Meta e o número pode ser
 * banido. Use um chip separado do número principal da casa: um ban derruba
 * o canal de atendimento inteiro.
 *
 * Em troca: sem burocracia de aprovação e sem a janela de 24h da Cloud API.
 */

/**
 * A pasta da sessão é POR PAPEL.
 *
 * Duas conexões dividindo a mesma pasta significam uma sobrescrevendo as
 * credenciais da outra — e as duas caem, alternadamente, sem que ninguém
 * entenda por quê.
 */
/**
 * Multi-casa: com `WHATSAPP_VENUE` definido (e sem WHATSAPP_SESSION_DIR
 * explícito), cada casa ganha a própria pasta de sessão —
 * `.whatsapp/casas/<slug>/<papel>`. Dois conectores de casas diferentes na
 * mesma máquina nunca disputam as mesmas credenciais.
 */
const CASA_FIXADA = (process.env.WHATSAPP_VENUE ?? "").trim().replace(/[^a-z0-9-]/gi, "") || null;
const RAIZ_SESSAO = resolve(
  process.cwd(),
  process.env.WHATSAPP_SESSION_DIR ?? (CASA_FIXADA ? `.whatsapp/casas/${CASA_FIXADA}` : ".whatsapp"),
);
const pastaDaSessao = (papel: PapelWhatsapp) => resolve(RAIZ_SESSAO, papel);

/**
 * Herda a sessão de quando havia UMA conexão só.
 *
 * Antes dos papéis, as credenciais moravam soltas na raiz de `.whatsapp/`.
 * Sem isto, atualizar o código faria toda casa já instalada pedir QR de novo
 * — e reparear exige alguém com o celular do chip na mão, o que numa VPS
 * significa o agente mudo até que alguém perceba e vá até o aparelho.
 *
 * Só o papel `agente` herda: a conexão antiga sempre foi a que atende.
 */
/**
 * Já existe sessão pareada em disco para este papel?
 *
 * É o que permite religar sozinho depois de um reinício, sem QR: as
 * credenciais do WhatsApp continuam válidas até alguém desconectar o
 * aparelho no celular.
 */
export async function temSessaoSalva(papel: PapelWhatsapp): Promise<boolean> {
  const alvo = resolve(pastaDaSessao(papel), "creds.json");
  const raiz = resolve(RAIZ_SESSAO, "creds.json");
  const existe = async (caminho: string) =>
    await stat(caminho).then(
      () => true,
      () => false,
    );
  // A raiz conta para o papel `agente`: é onde mora a sessão das instalações
  // anteriores, que `herdarSessaoAntiga` move na primeira subida.
  return (await existe(alvo)) || (papel === "agente" && (await existe(raiz)));
}

async function herdarSessaoAntiga(papel: PapelWhatsapp, destino: string): Promise<void> {
  if (papel !== "agente") return;

  const temCredenciais = async (pasta: string) =>
    await stat(resolve(pasta, "creds.json")).then(
      () => true,
      () => false,
    );

  if (await temCredenciais(destino)) return;
  if (!(await temCredenciais(RAIZ_SESSAO))) return;

  const arquivos = await readdir(RAIZ_SESSAO, { withFileTypes: true });
  let movidos = 0;
  for (const arquivo of arquivos) {
    // Só arquivos: as pastas da raiz são os próprios papéis.
    if (!arquivo.isFile()) continue;
    await rename(resolve(RAIZ_SESSAO, arquivo.name), resolve(destino, arquivo.name));
    movidos += 1;
  }
  console.log(
    `[whatsapp:agente] sessão herdada da instalação anterior (${movidos} arquivo(s)) — não precisa ler o QR de novo.`,
  );
}

/**
 * Apaga as credenciais salvas deste papel.
 *
 * É o que transforma "desconectar" em desconectar de verdade. Sem isto, o
 * próximo Conectar encontra a sessão antiga no disco e tenta religá-la em
 * vez de gerar QR — a tela fica esperando um código que nunca aparece, e o
 * número velho continua no cabeçalho como se nada tivesse mudado.
 */
async function esquecerSessaoSalva(papel: PapelWhatsapp): Promise<void> {
  await rm(pastaDaSessao(papel), { recursive: true, force: true });
  console.log(`[whatsapp:${papel}] credenciais apagadas — o próximo Conectar vai pedir QR.`);
}

export type ConexaoStatus = "desconectado" | "aguardando_qr" | "conectando" | "conectado";

interface EstadoConector {
  status: ConexaoStatus;
  /** QR em data URL, pronto para <img src>. Só existe enquanto não pareia. */
  qr: string | null;
  telefone: string | null;
  ultimoErro: string | null;
  iniciadoEm: number;
  /** Qual agente e estabelecimento este número está atendendo agora. */
  agentSlug: string | null;
  venueSlug: string | null;
  /**
   * O que este número faz: atender com IA ou só enviar.
   *
   * É a única coisa que separa as duas conexões. O administrativo recebe
   * mensagem e não responde — o funcionário que manda "ok" depois do
   * checklist fala com o vazio, em vez de ser atendido pela recepcionista
   * virtual como se fosse cliente novo.
   */
  papel: PapelWhatsapp;
}

const estado: EstadoConector = {
  status: "desconectado",
  qr: null,
  telefone: null,
  ultimoErro: null,
  iniciadoEm: 0,
  agentSlug: null,
  venueSlug: null,
  papel: "agente",
};

let socket: WASocket | null = null;
let parando = false;

export function estadoWhatsapp(): Readonly<EstadoConector> {
  return { ...estado };
}

export interface OpcoesWhatsapp {
  /** Vazio no papel administrativo: lá ninguém responde. */
  agentSlug: string;
  venueSlug: string;
  /**
   * O id da casa que este conector serve. É o que amarra a entrega: só as
   * notificações desta casa saem por este número, e só as conversas dela
   * ensinam endereços. Ausente (instalação antiga de casa única), o conector
   * resolve sozinho pela ponte.
   */
  venueId?: string | null;
  papel?: PapelWhatsapp;
}

/** A casa deste conector, para os filtros de fila e de conversa. */
let venueIdDoConector: string | null = null;

/**
 * Sobe o conector e mantém a conexão. Reconecta sozinho, exceto quando a
 * sessão foi encerrada no celular — aí é preciso parear de novo.
 */
/** Código da última queda: um 405 pede versão nova na próxima tentativa. */
let ultimoCodigoDeQueda: number | null = null;
/** Quedas desde a última conexão boa, para espaçar as tentativas. */
let quedasSeguidas = 0;

export async function iniciarWhatsapp(opcoes: OpcoesWhatsapp): Promise<void> {
  parando = false;
  const papel = opcoes.papel ?? "agente";
  const pasta = pastaDaSessao(papel);
  await mkdir(pasta, { recursive: true });
  await herdarSessaoAntiga(papel, pasta);
  const { state, saveCreds } = await useMultiFileAuthState(pasta);

  estado.status = "conectando";
  estado.iniciadoEm = Date.now();
  estado.agentSlug = opcoes.agentSlug;
  estado.venueSlug = opcoes.venueSlug;
  estado.papel = papel;
  if (opcoes.venueId) venueIdDoConector = opcoes.venueId;

  // Versão perguntada ao WhatsApp Web, não a que veio no pacote: a do pacote
  // envelhece e o WhatsApp passa a recusar tudo com 405 (ver versaoWhatsappWeb).
  const versao = await versaoDoWhatsappWeb({ forcarNova: ultimoCodigoDeQueda === 405 });

  socket = makeWASocket({
    version: versao,
    auth: state,
    // O QR vai para o painel; imprimir no terminal aqui poluiria o log.
    printQRInTerminal: false,
    markOnlineOnConnect: false,
    syncFullHistory: false,
  });

  socket.ev.on("creds.update", () => void saveCreds());

  socket.ev.on("connection.update", (update) => {
    void aoAtualizarConexao(update, opcoes);
  });

  socket.ev.on("messages.upsert", (lote) => {
    if (lote.type !== "notify") return;
    for (const mensagem of lote.messages) {
      void aoReceberMensagem(mensagem, opcoes);
    }
  });
}

async function aoAtualizarConexao(
  update: { connection?: string; lastDisconnect?: { error?: Error }; qr?: string },
  opcoes: OpcoesWhatsapp,
): Promise<void> {
  const { connection, lastDisconnect, qr } = update;

  if (qr) {
    estado.status = "aguardando_qr";
    estado.qr = await toDataURL(qr, { margin: 1, width: 320 });
    console.log("[whatsapp] QR gerado — pareie pelo painel em /whatsapp");
  }

  if (connection === "open") {
    quedasSeguidas = 0;
    ultimoCodigoDeQueda = null;
    estado.status = "conectado";
    estado.qr = null;
    estado.ultimoErro = null;
    estado.telefone = socket?.user?.id?.split(":")[0] ?? null;
    // Notificação sai preferencialmente pelo administrativo — é o número que
    // a equipe conhece e para o qual pode responder sem ser atendida por uma
    // IA. Sem administrativo conectado, o agente serve: melhor a mensagem
    // sair pelo número do atendimento do que não sair.
    registrarProvedorWhatsapp(enviarPeloWhatsapp, estado.papel);
    iniciarFilaDeNotificacoes();
    console.log(
      `[whatsapp:${estado.papel}] conectado como ${estado.telefone ?? "?"}` +
        (estado.papel === "administrativo" ? " — só envia, não responde." : ""),
    );
  }

  if (connection === "close") {
    const codigo = (lastDisconnect?.error as Boom | undefined)?.output?.statusCode;
    const deslogado = codigo === DisconnectReason.loggedOut;
    ultimoCodigoDeQueda = codigo ?? null;

    estado.status = "desconectado";
    estado.ultimoErro = lastDisconnect?.error?.message ?? null;
    // Sem conexão, as notificações voltam para a fila até reconectar. Com o
    // papel: derrubar o administrativo não pode apagar o provedor do agente,
    // que continua vivo e serve de rede.
    registrarProvedorWhatsapp(null, estado.papel);
    pararFilaDeNotificacoes();

    if (parando) return;

    if (deslogado) {
      // Sessão encerrada no celular: as credenciais não valem mais, e guardar
      // credencial morta só serve para travar o próximo pareamento. Antes
      // isto pedia para "apagar a pasta de sessão" — instrução que ninguém
      // executa numa VPS, e que deixava o painel sem gerar QR sem explicar
      // por quê.
      const numeroCaido = estado.telefone;
      estado.qr = null;
      estado.telefone = null;
      await esquecerSessaoSalva(estado.papel);
      console.warn(
        `[whatsapp:${estado.papel}] desconectado pelo aparelho. Use Conectar no painel para parear outro número.`,
      );
      await avisarQuedaDoNumero(estado.papel, numeroCaido);
      return;
    }

    // 405 seguido é o WhatsApp recusando a conexão: insistir a cada 3s por
    // horas não ajuda e pode chamar atenção. Espera cresce até 1 minuto.
    quedasSeguidas += 1;
    const espera = codigo === 405 ? Math.min(60_000, 3000 * quedasSeguidas) : 3000;
    console.warn(`[whatsapp] conexão caiu (${codigo ?? "?"}). Reconectando em ${Math.round(espera / 1000)}s…`);
    setTimeout(() => void iniciarWhatsapp(opcoes), espera);
  }
}

async function aoReceberMensagem(
  mensagem: WAMessage,
  opcoes: OpcoesWhatsapp,
): Promise<void> {
  const jid = mensagem.key.remoteJid;
  if (!jid || mensagem.key.fromMe) return;

  // Grupos e status não são atendimento — responder ali seria constrangedor.
  if (jid.endsWith("@g.us") || jid === "status@broadcast") return;

  // Ao conectar, o WhatsApp reentrega mensagens antigas. Sem este corte, o
  // agente responderia conversas de dias atrás como se fossem novas.
  const timestamp = normalizarTimestamp(mensagem.messageTimestamp);
  if (timestamp && timestamp * 1000 < estado.iniciadoEm) return;

  // O NÚMERO ADMINISTRATIVO NÃO ATENDE — com UMA exceção.
  //
  // Ele existe para enviar: link de checklist, confirmação de reserva, aviso
  // de ruptura. Quem recebe é a equipe, e a equipe responde "ok" — se a IA
  // atendesse, o cozinheiro seria tratado como cliente novo querendo reserva.
  //
  // A exceção é o gestor de reservas decidindo pelo WhatsApp. Ela é estreita
  // por construção (ver `comandosDeReserva.ts`): só o número cadastrado no
  // painel, e só palavra explícita — "ok" e "sim" não decidem nada. Qualquer
  // outra mensagem, de qualquer outro remetente, continua sendo só uma linha
  // de log, exatamente como antes.
  if ((opcoes.papel ?? "agente") === "administrativo") {
    const de = mensagem.pushName?.trim() || jid.split("@")[0];
    const texto = extrairTexto(mensagem.message);

    // O TELEFONE VEM DA MESMA CASCATA QUE O AGENTE USA.
    //
    // Em conta migrada para LID o `jid` é um id interno, não o telefone —
    // comparar ele com o número cadastrado no painel nunca casa, e o comando
    // do gestor morre no silêncio reservado a estranhos. Foi exatamente isso
    // que aconteceu no primeiro teste em produção.
    const telefoneDoRemetente = extrairTelefone(jid, mensagem.key.remoteJidAlt);

    if (texto) {
      try {
        const resposta = telefoneDoRemetente
          ? await responderComandoDeReserva({ telefoneDoRemetente, texto })
          : null;
        if (resposta) {
          await responder(jid, resposta);
          console.log(`[whatsapp:adm] ${de} decidiu uma reserva pelo WhatsApp.`);
          return;
        }

        // Diagnóstico de quem tentou e não conseguiu.
        //
        // Sem esta linha, "escrevi CONFIRMAR e não aconteceu nada" não tem
        // como ser investigado: silêncio é a resposta correta para estranho e
        // o sintoma de bug para o gestor, e no log os dois eram idênticos.
        if (interpretarComando(texto)) {
          console.warn(
            `[whatsapp:adm] ${de} escreveu um comando de reserva, mas ` +
              (telefoneDoRemetente
                ? `${telefoneDoRemetente} não é o número cadastrado em Reservas → Avisos (ou não há reserva pendente).`
                : `não deu para descobrir o telefone dele (conta LID sem número no evento).`),
          );
        }
      } catch (e) {
        // Falhar aqui não pode derrubar o conector: o gestor decide pelo
        // painel, que continua sendo o caminho principal.
        console.error(`[whatsapp:adm] comando de reserva falhou:`, e instanceof Error ? e.message : e);
      }
    }

    console.log(`[whatsapp:adm] ${de} respondeu — número administrativo não atende.`);
    return;
  }

  // UMA PESSOA ASSUMIU ESTA CONVERSA?
  //
  // Decidido AQUI, antes de qualquer resposta pronta. O `runAgent` já cala o
  // agente quando há texto — mas "recebi sua mídia", "não consegui ouvir o
  // áudio" e "pode escrever?" saem sem texto nenhum para o modelo, e por
  // isso passavam por fora da trava. Era o que restava do "robô que não
  // para de falar": o gerente assumia, o cliente mandava uma foto, e o robô
  // agradecia a foto.
  const conversaHumana = await conversaAtendidaPorHumano({
    agentSlug: opcoes.agentSlug,
    channel: "whatsapp",
    externalId: jid,
  });

  /**
   * Resposta pronta que respeita quem assumiu.
   *
   * Com o agente no comando, manda a frase. Com uma pessoa no comando, fica
   * calado — e registra na conversa O QUE chegou ("[áudio]", "[foto]"), para
   * quem assumiu ver que o cliente falou e responder pelo aplicativo.
   */
  const acolher = async (frase: string, oQueChegou: string): Promise<void> => {
    if (!conversaHumana) {
      await responder(jid, frase);
      return;
    }
    await registrarRecebidoSemResposta(conversaHumana.id, oQueChegou).catch(() => undefined);
    await socket?.sendPresenceUpdate("paused", jid);
    console.log(`[whatsapp] ${jid.split("@")[0]}: ${oQueChegou} numa conversa com pessoa — não respondi.`);
  };

  let texto = extrairTexto(mensagem.message);

  // Áudio vira texto antes de qualquer coisa: metade das mensagens de bar
  // chega em voz — o cliente está dirigindo, está na rua, ou não gosta de
  // digitar. Sem isto o agente pede "pode escrever?", e boa parte dessa
  // gente não escreve: desiste, e a reserva não acontece.
  if (!texto && mensagem.message?.audioMessage && transcricaoConfigurada()) {
    try {
      const bytes = Number(mensagem.message.audioMessage.fileLength ?? 0);
      if (longoDemais(bytes)) {
        await acolher(
          "Esse áudio ficou longo demais para eu ouvir. Me conta em poucas palavras o que você precisa?",
          "[áudio longo recebido — não transcrito]",
        );
        return;
      }
      await socket?.sendPresenceUpdate("composing", jid);
      const audio = (await downloadMediaMessage(mensagem, "buffer", {})) as Buffer;
      texto = await transcreverAudio({
        audio,
        mimeType: mensagem.message.audioMessage.mimetype ?? undefined,
      });
      console.log(`[whatsapp:${estado.papel}] áudio transcrito: ${texto.slice(0, 80)}`);
    } catch (e) {
      // Falha de transcrição não pode virar silêncio: o cliente mandou algo e
      // está esperando. Ele é acolhido e convidado a escrever — que é
      // exatamente o comportamento de quando não há transcrição configurada.
      console.warn(`[whatsapp:${estado.papel}] não transcrevi o áudio:`, e);
      await acolher(
        "Não consegui ouvir direito o seu áudio. Pode me escrever o que precisa? 😊",
        "[áudio recebido — não consegui transcrever]",
      );
      return;
    }
  }

  if (!texto) {
    // Resposta específica por tipo: "não entendi" genérico soa quebrado.
    // Áudio ainda não é transcrito — a API do Claude não recebe áudio; quando
    // houver um provedor de transcrição configurado, este é o ponto de entrada.
    if (mensagem.message?.audioMessage) {
      await acolher(
        "Recebi seu áudio! Por enquanto ainda não consigo ouvir mensagens de voz — pode escrever? Prometo que respondo rapidinho. 😊",
        "[áudio recebido]",
      );
    } else if (mensagem.message?.imageMessage || mensagem.message?.videoMessage) {
      await acolher(
        "Recebi sua mídia! Consigo te ajudar melhor por texto — me conta o que você precisa?",
        mensagem.message?.imageMessage ? "[foto recebida]" : "[vídeo recebido]",
      );
    } else {
      await acolher("Por enquanto consigo ler só mensagens de texto. Pode escrever?", "[mensagem sem texto recebida]");
    }
    return;
  }

  // Em contas migradas para LID, o jid é um id interno ilegível — o número
  // de verdade vem em remoteJidAlt. O nome vem do perfil (pushName).
  const nomePerfil = mensagem.pushName?.trim() || null;
  const telefoneReal = extrairTelefone(jid, mensagem.key.remoteJidAlt);
  const telefoneExibicao = telefoneReal ?? jid.split("@")[0] ?? jid;
  console.log(`[whatsapp] ${nomePerfil ?? "?"} (${telefoneExibicao}): ${texto.slice(0, 80)}`);

  // "SAIR" é sagrado, neste número também: quem respondeu ao parabéns pedindo
  // para sair, sai da base na hora — e o agente não tenta convencer.
  if (pediuParaSair(texto) && telefoneReal) {
    try {
      const venue = await findVenueBySlug(opcoes.venueSlug);
      await descadastrarPorTelefone(venue.id, telefoneReal, nomePerfil);
    } catch (e) {
      console.error(`[whatsapp] não descadastrei ${telefoneExibicao}: ${(e as Error).message}`);
    }
    await responder(jid, despedidaDoDescadastro(nomePerfil));
    console.log(`[whatsapp] ${telefoneExibicao}: pediu para sair — descadastrado.`);
    return;
  }

  try {
    await socket?.sendPresenceUpdate("composing", jid);
    const resultado = await runAgent({
      agentSlug: opcoes.agentSlug,
      venueSlug: opcoes.venueSlug,
      userMessage: texto,
      channel: "whatsapp",
      // O jid completo (com "@s.whatsapp.net" ou "@lid") — não só os dígitos.
      // Contas migradas para LID só são alcançáveis por esse endereço exato;
      // reconstruir a partir do número de telefone pode apontar para um jid
      // que o WhatsApp não resolve (ver enviarPeloWhatsapp mais abaixo).
      externalId: jid,
      // A inbox mostra isto no lugar do id técnico.
      contato: { nome: nomePerfil, telefone: telefoneReal },
    });
    if (resultado.respondeu) {
      await responder(jid, resultado.text || "Desculpe, não consegui responder agora.");
    } else {
      // Alguém do salão assumiu esta conversa. Sair sem falar nada é o
      // comportamento certo — e apagar o "digitando…" é parte disso: deixá-lo
      // aceso promete uma resposta que o agente não vai dar.
      await socket?.sendPresenceUpdate("paused", jid);
      console.log(`[whatsapp] ${telefoneExibicao}: atendimento é humano, não respondi.`);
    }
  } catch (e) {
    // Plano travado não é falha técnica: o cliente do restaurante não pode
    // receber "erro" nem ficar no vácuo. Ele é acolhido com uma frase fixa
    // (custo zero, nenhuma chamada de IA) e a conversa já foi marcada para
    // atendimento humano lá no runAgent.
    if (e instanceof PlanoBloqueadoError) {
      console.warn(
        `[whatsapp] pontos esgotados: ${telefoneExibicao} não foi atendido pelo agente. ` +
          `Renove o plano no painel para religar.`,
      );
      await responder(
        jid,
        "Recebi sua mensagem! Em instantes alguém da equipe fala com você por aqui.",
      );
    } else {
      console.error(`[whatsapp] falha ao atender ${telefoneExibicao}:`, e);
      await responder(
        jid,
        "Tive um problema técnico aqui. Pode tentar de novo em instantes?",
      );
    }
  } finally {
    await socket?.sendPresenceUpdate("paused", jid).catch(() => undefined);
  }
}

/** O timestamp vem como número ou como Long do protobuf, conforme a origem. */
function normalizarTimestamp(valor: WAMessage["messageTimestamp"]): number | null {
  if (typeof valor === "number") return valor;
  if (valor && typeof valor === "object" && "toNumber" in valor) return valor.toNumber();
  return null;
}

/** Texto de uma mensagem simples, de resposta ou de legenda de mídia. */
function extrairTexto(message: proto.IMessage | null | undefined): string | null {
  if (!message) return null;

  if (message.conversation?.trim()) return message.conversation.trim();
  if (message.extendedTextMessage?.text?.trim()) {
    return message.extendedTextMessage.text.trim();
  }

  const legenda =
    message.imageMessage?.caption ??
    message.videoMessage?.caption ??
    message.documentMessage?.caption;

  return legenda?.trim() ? legenda.trim() : null;
}

async function responder(jid: string, texto: string): Promise<void> {
  try {
    await socket?.sendMessage(jid, { text: texto });
  } catch (e) {
    console.error(`[whatsapp] falha ao enviar para ${jid}:`, e);
  }
}

/**
 * Telefone legível (+5565...) a partir dos jids da mensagem.
 *
 * Só um jid de número de verdade serve ("@s.whatsapp.net") — o "@lid" é
 * id interno, não telefone. Sem nenhum dos dois, devolve null e a inbox
 * fica só com o nome do perfil.
 */
function extrairTelefone(jid: string, jidAlt: string | null | undefined): string | null {
  for (const candidato of [jid, jidAlt]) {
    if (candidato?.endsWith("@s.whatsapp.net")) {
      const digitos = candidato.split("@")[0]?.split(":")[0]?.replace(/\D/g, "");
      if (digitos) return `+${digitos}`;
    }
  }
  return null;
}

/**
 * Descobre o endereço que realmente entrega a mensagem.
 *
 * Reconstruir "telefone@s.whatsapp.net" só funciona para contas clássicas com
 * o número digitado exatamente como o WhatsApp o registrou. Duas armadilhas
 * derrubam isso em silêncio (o envio "dá certo" e nada chega): contas
 * migradas para LID, que só respondem pelo id interno, e o nono dígito, que
 * muitos números antigos não têm. Por isso a busca é em cascata, da fonte
 * mais confiável para a menos:
 *
 *   1. jid pronto — veio de uma conversa real
 *   2. conversa já existente com esse número — endereço que já funcionou
 *   3. o próprio WhatsApp (onWhatsApp), testando com e sem o nono dígito
 *   4. reconstrução — o palpite de sempre, para contas clássicas
 */
async function resolverJid(destino: string): Promise<string | null> {
  if (destino.includes("@")) return destino;

  const digitos = destino.replace(/\D/g, "");
  // Longo demais para telefone: é um LID gravado sem o sufixo.
  if (digitos.length >= 14) return `${digitos}@lid`;

  const telefone = normalizarTelefone(destino);
  if (!telefone) return null;
  const candidatos = variacoesDoTelefone(telefone);

  // Só as conversas desta casa ensinam endereço — dado de um bar não serve
  // (nem pode servir) ao número do outro.
  const conhecido = await jidConhecidoDoTelefone(candidatos, await venueDesteConector())
    .catch(() => null);
  if (conhecido) {
    console.log(`[whatsapp] ${destino} → ${conhecido} (conversa conhecida)`);
    return conhecido;
  }

  try {
    const achados = await socket?.onWhatsApp(...candidatos);
    const valido = achados?.find((a) => a.exists && a.jid);
    if (valido?.jid) {
      console.log(`[whatsapp] ${destino} → ${valido.jid} (consulta ao WhatsApp)`);
      return valido.jid;
    }
    console.warn(
      `[whatsapp] ${destino}: o WhatsApp não reconheceu ${candidatos.join(" nem ")}.`,
    );
  } catch (e) {
    console.error("[whatsapp] consulta de número falhou:", e);
  }

  // Último recurso, e o mais frágil: se a conta for LID ou o número estiver
  // registrado com outro formato, o envio "dá certo" e não chega a ninguém.
  console.warn(`[whatsapp] ${destino} → ${telefone}@s.whatsapp.net (palpite; pode não chegar)`);
  return `${telefone}@s.whatsapp.net`;
}

/**
 * Envia uma mensagem avulsa — usado pelas notificações de reserva.
 * Devolve o id da mensagem no WhatsApp, para rastrear a entrega.
 */
export async function enviarPeloWhatsapp(
  destino: string,
  texto: string,
): Promise<{ enviado: boolean; providerId?: string; erro?: string }> {
  if (estado.status !== "conectado" || !socket) {
    return { enviado: false, erro: `WhatsApp não conectado (${estado.status}).` };
  }

  const jid = await resolverJid(destino);
  if (!jid) return { enviado: false, erro: `Telefone inválido: "${destino}".` };

  try {
    const resultado = await socket.sendMessage(jid, { text: texto });
    console.log(`[whatsapp] mensagem enviada para ${jid} (id ${resultado?.key?.id ?? "?"})`);
    return { enviado: true, providerId: resultado?.key?.id ?? undefined };
  } catch (e) {
    return { enviado: false, erro: e instanceof Error ? e.message : String(e) };
  }
}

export async function pararWhatsapp(opcoes: { esquecerSessao?: boolean } = {}): Promise<void> {
  parando = true;

  // Desconexão pedida pela pessoa: avisa o WhatsApp para tirar este aparelho
  // da lista do celular dela. Falhar aqui é comum e não é problema — quando
  // ela já desconectou pelo aparelho, não há sessão para encerrar.
  if (opcoes.esquecerSessao) {
    try {
      await socket?.logout();
    } catch {
      /* já estava fora */
    }
  }
  socket?.end(undefined);
  socket = null;

  estado.status = "desconectado";
  estado.qr = null;
  estado.agentSlug = null;
  estado.venueSlug = null;
  registrarProvedorWhatsapp(null, estado.papel);
  pararFilaDeNotificacoes();

  if (opcoes.esquecerSessao) {
    // O telefone sai junto: ele é o que a tela mostra no cabeçalho, e deixá-lo
    // faria o painel anunciar um número que não está mais conectado.
    estado.telefone = null;
    await esquecerSessaoSalva(estado.papel);
  }
}

// ============================================================
// Fila de notificações
// ============================================================

let timerFila: ReturnType<typeof setInterval> | null = null;
let processandoFila = false;

/**
 * Entrega o que outros processos deixaram na fila.
 *
 * Aprovar uma reserva pelo painel na Vercel registra a notificação como
 * `pending` — lá não existe WhatsApp conectado. Este processo, que tem o
 * número pareado, varre a fila a cada 15s e envia. É o que faz a aprovação
 * feita de qualquer lugar chegar no cliente.
 */
function iniciarFilaDeNotificacoes(): void {
  if (timerFila) return;
  timerFila = setInterval(() => void processarFila(), 15_000);
  // Primeira varredura imediata: se algo ficou pendente enquanto o conector
  // estava fora, o cliente não espera os 15s.
  void processarFila();
}

function pararFilaDeNotificacoes(): void {
  if (timerFila) clearInterval(timerFila);
  timerFila = null;
}

/**
 * O id da casa deste conector, resolvendo uma vez quando a conexão veio de
 * um religamento antigo que só conhecia o slug.
 */
async function venueDesteConector(): Promise<string | null> {
  if (venueIdDoConector) return venueIdDoConector;
  const venue = await venueDoConector();
  venueIdDoConector = venue?.id ?? null;
  return venueIdDoConector;
}

/**
 * Um disparo em massa — a casa falando primeiro com muita gente de uma vez.
 *
 * É o padrão que o WhatsApp pune. O resto da fila é mensagem que alguém está
 * esperando: confirmação de reserva, link do checklist, aviso de nota baixa.
 */
function ehDisparoEmMassa(template: string | null): boolean {
  const t = template ?? "";
  return t === "pesquisa_convite" || t.startsWith("aniversario_");
}

/**
 * Quanto esperar antes da PRÓXIMA mensagem.
 *
 * DOIS RITMOS, PORQUE SÃO DUAS COISAS DIFERENTES.
 *
 * O disparo em massa vai devagar: 20 a 40 segundos. Vinte convites levam uns
 * dez minutos, e é isso que faz o padrão parecer gente. O intervalo antigo
 * (2 a 5 segundos) mandava vinte em um minuto e meio — e foi assim que o
 * número administrativo do Ditado levou uma restrição por alcance e foi
 * derrubado pelo WhatsApp no mesmo segundo.
 *
 * O resto continua rápido: quem confirmou uma reserva está com o celular na
 * mão esperando, e não pode ficar atrás de vinte convites de pesquisa numa
 * fila lenta. A separação é o que permite ir devagar onde precisa sem
 * atrasar o que é urgente.
 *
 * O intervalo varia de propósito nos dois casos: ritmo cravado também é
 * assinatura de robô.
 */
export function esperaAntesDe(template: string | null): number {
  return ehDisparoEmMassa(template)
    ? 20_000 + Math.random() * 20_000
    : 2_000 + Math.random() * 3_000;
}

/**
 * Avisa a casa, pelo OUTRO número, que este aqui caiu de vez.
 *
 * Existe por um caso real: o administrativo do Ditado foi derrubado pelo
 * WhatsApp às 14h28 de uma quinta ("device_removed", logo depois de uma
 * restrição por disparo em massa). O sistema soube na hora, escreveu no log
 * — e ninguém lê log. O dono descobriu no dia seguinte, investigando outra
 * coisa, depois de um dia inteiro de mensagem saindo pelo número errado.
 *
 * Só na queda DEFINITIVA: queda comum reconecta sozinha em três segundos, e
 * avisar a cada oscilação de rede é ensinar o dono a ignorar o aviso.
 *
 * Vai com o papel do OUTRO conector porque é ele quem está vivo — mandar
 * pelo número que acabou de morrer seria escrever a carta e deixá-la na
 * gaveta. E nunca estoura: perder o aviso não pode virar mais um problema
 * em cima do problema.
 */
async function avisarQuedaDoNumero(
  papelCaido: PapelWhatsapp,
  numero: string | null,
): Promise<void> {
  try {
    const venueId = await venueDesteConector();
    if (!venueId) return;

    // `database.types.ts` ainda não conhece `reservas_avisar_whatsapp` — é
    // coluna de migração recente, e os tipos só são regerados depois.
    const { data } = (await db()
      .from("venues")
      .select("name, reservas_avisar_whatsapp")
      .eq("id", venueId)
      .single()) as { data: { name?: string; reservas_avisar_whatsapp?: string } | null };
    const destino = (data?.reservas_avisar_whatsapp ?? "").trim();
    if (!destino) return;

    const qual = papelCaido === "administrativo" ? "administrativo" : "do agente";
    const corpo = [
      `🔌 O WhatsApp ${qual} do ${data?.name ?? "seu estabelecimento"} caiu.`,
      ``,
      numero ? `Número: ${numero}` : null,
      `O WhatsApp encerrou a sessão deste aparelho — não é queda de internet, e ele não volta sozinho.`,
      ``,
      papelCaido === "administrativo"
        ? `Enquanto isso, checklist, convite de pesquisa e avisos saem pelo número do agente, que responde com IA.`
        : `Enquanto isso, o atendimento ao cliente está parado.`,
      ``,
      `Para religar: painel → Ajustes da casa → WhatsApp da casa → Conectar. Vai pedir QR.`,
    ]
      .filter((l) => l !== null)
      .join("\n");

    await inserirAvisos({
      venue_id: venueId,
      channel: "whatsapp",
      destination: destino,
      // Pelo outro número: este aqui é justamente o que morreu.
      papel: papelCaido === "administrativo" ? "agente" : "administrativo",
      template: "conector_caiu",
      body: corpo,
    });
    console.log(`[whatsapp:${papelCaido}] aviso de queda enfileirado para ${destino}.`);
  } catch (e) {
    console.error(`[whatsapp] não avisei a queda: ${(e as Error).message}`);
  }
}

/**
 * Entrega o que é DESTE número.
 *
 * Antes o critério era por processo: o agente cedia a fila INTEIRA quando via
 * um administrativo no ar. Errava dos dois lados. Bastava o administrativo
 * reiniciar para o agente assumir um lote de convites de pesquisa e mandá-los
 * pelo número que responde com IA — o cliente respondia "não gostei do
 * garçom" e era atendido como quem quer fazer reserva. E, com o
 * administrativo no ar, o agente não entregava nem a confirmação de reserva
 * do cliente que estava conversando com ele.
 *
 * Agora o critério é por MENSAGEM: cada aviso nasce sabendo quem deve
 * entregá-lo, e a carência de dez minutos (ver `filtroDePapel`) mantém a rede
 * de segurança sem abrir a porta para um reinício de quarenta segundos.
 */
async function processarFila(): Promise<void> {
  if (processandoFila || estado.status !== "conectado") return;
  processandoFila = true;
  try {
    // Só a fila DESTA casa. Sem casa resolvida, não envia nada: mandar a
    // mensagem de um bar pelo número do outro é pior que atrasar a entrega.
    const venueId = await venueDesteConector();
    if (!venueId) return;
    const pendentes = await listPendingNotifications(50, venueId, estado.papel);
    let enviadas = 0;
    for (const notificacao of pendentes) {
      if (notificacao.channel !== "whatsapp") continue;
      if (enviadas > 0) {
        await new Promise((r) => setTimeout(r, esperaAntesDe(notificacao.template)));
      }
      const resultado = await tentarEnviar(notificacao);
      enviadas++;
      if (resultado.status === "sent") {
        console.log(`[whatsapp] notificação ${notificacao.id} entregue pela fila.`);
      }
    }
  } catch (e) {
    console.error("[whatsapp] falha ao processar a fila de notificações:", e);
  } finally {
    processandoFila = false;
  }
}
