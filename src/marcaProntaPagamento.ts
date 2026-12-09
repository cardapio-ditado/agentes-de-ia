import { randomBytes, timingSafeEqual } from "node:crypto";
import { ErroDoBriefing, hojeNaAgenda } from "./marcaPronta.js";
import { db, ehMigracaoPendente } from "./supabase.js";

/**
 * MARCA PRONTA — o pagamento da call, pelo Asaas.
 *
 * É o método do Vale Ditado (gorjetapro2, supabase/functions/vale/pagamento.ts)
 * trazido para cá: as mesmas chamadas ao Asaas, o mesmo desenho.
 *
 *   1. A página /marca/pagar manda nome, documento, WhatsApp e a forma.
 *   2. O servidor grava o pedido (pendente) e abre a cobrança no Asaas:
 *      Pix devolve o copia-e-cola; cartão devolve o link de pagamento.
 *   3. O Asaas avisa pelo webhook quando o dinheiro entra. O corpo do aviso
 *      não é confiável: o pagamento é consultado no Asaas, e só "aprovado"
 *      vira pedido pago. A página também pode perguntar ("Já paguei"), para
 *      o caso de o aviso atrasar.
 *   4. Pedido pago libera o briefing (/marca/briefing?p=<token>).
 *
 * PARA ONDE VAI O DINHEIRO quem decide é a chave: ASAAS_API_KEY é de uma
 * conta do Asaas, e a cobrança cai nela. Sem a chave, o pagamento fica
 * desligado e a página continua vendendo pelo WhatsApp.
 *
 * O CPF/CNPJ NÃO É GRAVADO. O Asaas exige o documento para cobrar; ele
 * passa por aqui a caminho de lá e some. Também não entra em log.
 *
 * Variáveis (na Vercel, nunca no código):
 *   ASAAS_API_KEY        a chave da conta que recebe
 *   ASAAS_WEBHOOK_TOKEN  o token cadastrado no webhook, no painel do Asaas
 *   ASAAS_AMBIENTE       "producao" ou "sandbox" (padrão: sandbox)
 *   MARCA_PRONTA_VALOR   o preço da call em reais (padrão: 497)
 */

const PEDIDOS = "marca_pronta_pedidos";
const AVISOS = "marca_pronta_avisos";

/** O que identifica, no Asaas, uma cobrança que é daqui (a conta pode ter outras, como o Vale). */
const PREFIXO_DA_REFERENCIA = "marca-pronta:";
/** As cobranças do ebook Muse no Balcão (src/ebookMuse.ts). */
export const PREFIXO_DO_EBOOK = "ebook-muse:";

const VALOR_PADRAO = 497;

type Ambiente = Record<string, string | undefined>;

// ============================================================
// Configuração
// ============================================================

/** O preço da call. Nunca vem do navegador. */
export function valorDaCall(env: Ambiente = process.env): number {
  const valor = Number(String(env.MARCA_PRONTA_VALOR ?? "").replace(",", "."));
  return Number.isFinite(valor) && valor > 0 ? Math.round(valor * 100) / 100 : VALOR_PADRAO;
}

/** Com a chave do Asaas configurada, a página mostra o "pagar agora". */
export function pagamentoAtivo(env: Ambiente = process.env): boolean {
  return Boolean(env.ASAAS_API_KEY?.trim());
}

/**
 * Chave configurada, mas do ambiente de testes (sandbox) do Asaas. A cobrança
 * de sandbox não recebe dinheiro de verdade, então o botão de pagar não pode
 * aparecer para o público: nesse modo a página só abre com ?teste=1.
 */
export function pagamentoEmTeste(env: Ambiente = process.env): boolean {
  return pagamentoAtivo(env) && (env.ASAAS_AMBIENTE ?? "sandbox") !== "producao";
}

function baseDoAsaas(env: Ambiente): string {
  return (env.ASAAS_AMBIENTE ?? "sandbox") === "producao" ? "https://api.asaas.com/v3" : "https://api-sandbox.asaas.com/v3";
}

// ============================================================
// Funções puras
// ============================================================

const limpo = (valor: unknown): string => (typeof valor === "string" ? valor.replace(/\s+/g, " ").trim() : "");

/** CPF de verdade: onze dígitos, não todos iguais, com os dois dígitos verificadores batendo. */
export function cpfValido(cpf: string): boolean {
  if (!/^\d{11}$/.test(cpf) || /^(\d)\1{10}$/.test(cpf)) return false;
  const digito = (ate: number) => {
    let soma = 0;
    for (let i = 0; i < ate; i += 1) soma += Number(cpf[i]) * (ate + 1 - i);
    const resto = (soma * 10) % 11;
    return resto === 10 ? 0 : resto;
  };
  return digito(9) === Number(cpf[9]) && digito(10) === Number(cpf[10]);
}

/**
 * O documento de quem paga: CPF (conferido) ou CNPJ.
 *
 * O CNPJ só é conferido no formato — doze posições e dois dígitos. Desde
 * julho de 2026 ele pode ter letra, e quem valida de verdade é o Asaas.
 */
export function documentoDoCorpo(valor: unknown): string {
  const documento = limpo(valor).toUpperCase().replace(/[^0-9A-Z]/g, "");
  if (documento.length === 11 && cpfValido(documento)) return documento;
  if (/^[0-9A-Z]{12}\d{2}$/.test(documento)) return documento;
  throw new ErroDoBriefing(400, "Confira o CPF ou CNPJ: o número não parece válido.");
}

export interface PedidoValidado {
  nome: string;
  documento: string;
  whatsapp: string;
  email: string | null;
  forma: "pix" | "cartao";
}

export function pedidoDoCorpo(corpo: Record<string, unknown>): PedidoValidado {
  const nome = limpo(corpo.nome).slice(0, 80);
  if (nome.length < 3) throw new ErroDoBriefing(400, "Falta o seu nome completo.");
  const whatsapp = limpo(corpo.whatsapp).slice(0, 20);
  if (whatsapp.replace(/\D/g, "").length < 10) throw new ErroDoBriefing(400, "Falta o seu WhatsApp, com DDD.");
  const email = limpo(corpo.email).slice(0, 120).toLowerCase();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new ErroDoBriefing(400, "Confira o e-mail.");
  const forma = limpo(corpo.forma);
  if (forma !== "pix" && forma !== "cartao") throw new ErroDoBriefing(400, "Escolha Pix ou cartão.");
  return { nome, documento: documentoDoCorpo(corpo.documento), whatsapp, email: email || null, forma };
}

export type StatusDoPagamento = "aprovado" | "pendente" | "cancelado" | "estornado";

/** O estado da cobrança no Asaas, na língua daqui. O que não se conhece fica "pendente". */
export function statusDoAsaas(status: unknown): StatusDoPagamento {
  const mapa: Record<string, StatusDoPagamento> = {
    RECEIVED: "aprovado",
    CONFIRMED: "aprovado",
    RECEIVED_IN_CASH: "aprovado",
    PENDING: "pendente",
    AWAITING_RISK_ANALYSIS: "pendente",
    OVERDUE: "cancelado",
    DELETED: "cancelado",
    REFUNDED: "estornado",
    REFUND_REQUESTED: "estornado",
    REFUND_IN_PROGRESS: "estornado",
    CHARGEBACK_REQUESTED: "estornado",
    CHARGEBACK_DISPUTE: "estornado",
    AWAITING_CHARGEBACK_REVERSAL: "estornado",
  };
  return mapa[String(status ?? "")] ?? "pendente";
}

/** O token do webhook confere? Comparação em tempo constante; token vazio nunca confere. */
export function tokenDoAvisoConfere(recebido: string, esperado: string): boolean {
  if (!esperado || !recebido) return false;
  const a = Buffer.from(recebido);
  const b = Buffer.from(esperado);
  return a.length === b.length && timingSafeEqual(a, b);
}

export interface AvisoLido {
  eventoId: string;
  tipo: string;
  /** A cobrança a consultar. `null` = evento que não interessa (cobrança criada, vista, etc.). */
  cobrancaId: string | null;
}

/** O aviso do Asaas. Só pagamento que entrou ou voltou interessa; o resto é registrado e ignorado. */
export function lerAviso(corpo: string): AvisoLido {
  let aviso: { id?: unknown; event?: unknown; payment?: { id?: unknown } } = {};
  try {
    aviso = JSON.parse(corpo || "{}");
  } catch {
    // corpo que não é JSON: sai como evento sem cobrança
  }
  const tipo = String(aviso?.event ?? "");
  const cobranca = aviso?.payment?.id ? String(aviso.payment.id) : null;
  const interessa = /^PAYMENT_(RECEIVED|CONFIRMED|RECEIVED_IN_CASH|REFUNDED|CHARGEBACK_REQUESTED)$/.test(tipo);
  return { eventoId: String(aviso?.id ?? `${tipo}:${cobranca ?? "?"}`), tipo, cobrancaId: interessa ? cobranca : null };
}

// ============================================================
// Asaas
// ============================================================

type Buscar = typeof fetch;

export interface CobrancaDoAsaas {
  id: string;
  status: StatusDoPagamento;
  referencia: string | null;
  valor: number;
  link: string | null;
}

/**
 * As chamadas ao Asaas. As mesmas do Vale Ditado: cliente pelo documento
 * (reaproveita o que já existe), cobrança com vencimento hoje, e o
 * copia-e-cola do Pix. O Asaas não manda e-mail nem SMS para o cliente
 * (notificationDisabled): quem avisa é a página.
 */
export class Asaas {
  constructor(
    private readonly chave: string,
    private readonly base: string,
    private readonly buscar: Buscar = fetch,
  ) {}

  static doAmbiente(env: Ambiente = process.env, buscar: Buscar = fetch): Asaas {
    const chave = env.ASAAS_API_KEY?.trim();
    if (!chave) throw new ErroDoBriefing(503, "O pagamento pelo site ainda não está ligado. Chame no WhatsApp para pagar.");
    return new Asaas(chave, baseDoAsaas(env), buscar);
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- resposta do Asaas, lida campo a campo
  private async chamar(metodo: string, caminho: string, corpo?: unknown): Promise<any> {
    const resposta = await this.buscar(`${this.base}${caminho}`, {
      method: metodo,
      headers: { access_token: this.chave, "Content-Type": "application/json", "User-Agent": "MarcaPronta/1.0" },
      body: corpo ? JSON.stringify(corpo) : undefined,
    });
    const texto = await resposta.text();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let json: any = null;
    try {
      json = JSON.parse(texto);
    } catch {
      // resposta que não é JSON
    }
    if (!resposta.ok) {
      const detalhe = (json?.errors ?? []).map((e: { description?: string; code?: string }) => e.description ?? e.code).join("; ");
      throw new Error(`Asaas ${resposta.status}: ${detalhe || texto.slice(0, 300)}`);
    }
    return json;
  }

  private async cliente(pedido: PedidoValidado): Promise<string> {
    const achado = await this.chamar("GET", `/customers?cpfCnpj=${encodeURIComponent(pedido.documento)}&limit=1`);
    if (achado?.data?.[0]?.id) return String(achado.data[0].id);
    const novo = await this.chamar("POST", "/customers", {
      name: pedido.nome,
      cpfCnpj: pedido.documento,
      email: pedido.email ?? undefined,
      notificationDisabled: true,
    });
    return String(novo.id);
  }

  private converter(r: { id?: unknown; status?: unknown; externalReference?: unknown; value?: unknown; invoiceUrl?: unknown }): CobrancaDoAsaas {
    return {
      id: String(r.id),
      status: statusDoAsaas(r.status),
      referencia: r.externalReference ? String(r.externalReference) : null,
      valor: Number(r.value ?? 0),
      link: r.invoiceUrl ? String(r.invoiceUrl) : null,
    };
  }

  async criarCobranca(dados: {
    pedido: PedidoValidado;
    pedidoId: string;
    valor: number;
    hoje: string;
    /** O que aparece na fatura. Padrão: a call. */
    descricao?: string;
    /** Prefixo da referência, que diz ao webhook de que produto é a cobrança. Padrão: a call. */
    prefixo?: string;
  }): Promise<CobrancaDoAsaas> {
    const cliente = await this.cliente(dados.pedido);
    return this.converter(
      await this.chamar("POST", "/payments", {
        customer: cliente,
        billingType: dados.pedido.forma === "pix" ? "PIX" : "CREDIT_CARD",
        value: Number(dados.valor.toFixed(2)),
        dueDate: dados.hoje,
        description: dados.descricao ?? "Call Marca Pronta",
        externalReference: `${dados.prefixo ?? PREFIXO_DA_REFERENCIA}${dados.pedidoId}`,
      }),
    );
  }

  async copiaEColaDoPix(cobrancaId: string): Promise<string> {
    const qr = await this.chamar("GET", `/payments/${encodeURIComponent(cobrancaId)}/pixQrCode`);
    if (!qr?.payload) throw new Error("Asaas não devolveu o código Pix");
    return String(qr.payload);
  }

  /** A cobrança como está no Asaas agora, ou `null` se ela não existe lá. */
  async consultar(cobrancaId: string): Promise<CobrancaDoAsaas | null> {
    try {
      return this.converter(await this.chamar("GET", `/payments/${encodeURIComponent(cobrancaId)}`));
    } catch (e) {
      if (/^Asaas 404/.test((e as Error).message)) return null;
      throw e;
    }
  }
}

// ============================================================
// Banco
// ============================================================

// Tabelas fora do database.types.ts — o `any` deliberado do resto do código.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const de = (nome: string) => (db() as any).from(nome);

interface LinhaDoPedido {
  id: string;
  token: string;
  criado_em: string;
  nome: string;
  whatsapp: string;
  valor: number;
  forma: "pix" | "cartao";
  status: "pendente" | "pago" | "cancelado" | "estornado";
  cobranca_id: string | null;
  pix_copia_cola: string | null;
  link_cartao: string | null;
  pago_em: string | null;
  briefing_id: string | null;
}

const COLUNAS = "id, token, criado_em, nome, whatsapp, valor, forma, status, cobranca_id, pix_copia_cola, link_cartao, pago_em, briefing_id";

function falhar(oQue: string, mensagem: string): never {
  if (ehMigracaoPendente(mensagem)) {
    throw new ErroDoBriefing(503, "O pagamento pelo site ainda não está ligado ao banco. Chame no WhatsApp para pagar.");
  }
  throw new ErroDoBriefing(500, `Falha ao ${oQue}: ${mensagem}`);
}

/** O pedido como a página de pagamento vê: sem id interno e sem nada de outro pedido. */
async function pedidoParaAPagina(linha: LinhaDoPedido) {
  let qrcode: string | null = null;
  if (linha.status === "pendente" && linha.pix_copia_cola) {
    try {
      const { toDataURL } = await import("qrcode");
      qrcode = await toDataURL(linha.pix_copia_cola, { errorCorrectionLevel: "M", margin: 1, width: 440 });
    } catch {
      // sem a imagem, o copia-e-cola resolve
    }
  }
  return {
    token: linha.token,
    status: linha.status,
    valor: Number(linha.valor),
    forma: linha.forma,
    pix: linha.status === "pendente" && linha.pix_copia_cola ? { copia_cola: linha.pix_copia_cola, qrcode } : null,
    link_cartao: linha.status === "pendente" ? linha.link_cartao : null,
    pago_em: linha.pago_em,
    briefing_enviado: Boolean(linha.briefing_id),
  };
}

/**
 * Cria o pedido e abre a cobrança no Asaas.
 *
 * O pedido é gravado antes da cobrança, para a cobrança levar o id dele na
 * referência — é por ela que o webhook acha o pedido. Se o Asaas recusar
 * (documento inválido, conta fora do ar), o pedido fica cancelado e a pessoa
 * recebe a frase do Asaas, que costuma dizer o que corrigir.
 */
export async function criarPedido(corpo: Record<string, unknown>, asaas: Asaas = Asaas.doAmbiente(), agora: Date = new Date()) {
  const pedido = pedidoDoCorpo(corpo);
  const valor = valorDaCall();
  const token = randomBytes(20).toString("hex");

  const { data, error } = await de(PEDIDOS)
    .insert({ token, nome: pedido.nome, whatsapp: pedido.whatsapp, email: pedido.email, valor, forma: pedido.forma })
    .select(COLUNAS)
    .single();
  if (error) falhar("criar o pedido", error.message);
  const linha = data as LinhaDoPedido;

  try {
    const cobranca = await asaas.criarCobranca({ pedido, pedidoId: linha.id, valor, hoje: hojeNaAgenda(agora) });
    const mudancas: Partial<LinhaDoPedido> = { cobranca_id: cobranca.id };
    if (pedido.forma === "pix") mudancas.pix_copia_cola = await asaas.copiaEColaDoPix(cobranca.id);
    else if (cobranca.link) mudancas.link_cartao = cobranca.link;
    else throw new Error("Asaas não devolveu o link do cartão");

    const { error: erroGravar } = await de(PEDIDOS).update(mudancas).eq("id", linha.id);
    if (erroGravar) throw new Error(erroGravar.message);
    return pedidoParaAPagina({ ...linha, ...mudancas });
  } catch (e) {
    const mensagem = e instanceof Error ? e.message : String(e);
    console.error(`[marca-pronta] a cobrança do pedido ${linha.id} falhou: ${mensagem}`);
    await de(PEDIDOS).update({ status: "cancelado" }).eq("id", linha.id);
    // A frase do Asaas (sem o "Asaas 400:") ajuda a pessoa: "CPF/CNPJ inválido", por exemplo.
    const doAsaas = /^Asaas 4\d\d: (.+)$/.exec(mensagem)?.[1];
    throw new ErroDoBriefing(
      doAsaas ? 400 : 502,
      doAsaas ? `O Asaas não aceitou a cobrança: ${doAsaas}` : "Não deu para gerar a cobrança agora. Tente de novo em instantes ou chame no WhatsApp.",
    );
  }
}

async function linhaPeloToken(token: string): Promise<LinhaDoPedido> {
  if (!/^[0-9a-f]{40}$/.test(token)) throw new ErroDoBriefing(404, "Pedido não encontrado.");
  const { data, error } = await de(PEDIDOS).select(COLUNAS).eq("token", token).maybeSingle();
  if (error) falhar("abrir o pedido", error.message);
  if (!data) throw new ErroDoBriefing(404, "Pedido não encontrado.");
  return data as LinhaDoPedido;
}

/**
 * Marca o pedido como pago — uma vez só. A condição `status = pendente` faz
 * dois avisos do mesmo pagamento (ou o aviso e o "Já paguei" juntos) não
 * pisarem um no outro.
 */
async function confirmarPagamento(pedidoId: string, agora: Date = new Date()): Promise<void> {
  const { error } = await de(PEDIDOS).update({ status: "pago", pago_em: agora.toISOString() }).eq("id", pedidoId).eq("status", "pendente");
  if (error) throw new Error(error.message);
}

/**
 * O estado do pedido. Com `conferir`, pergunta ao Asaas antes de responder
 * — é o "Já paguei" e a volta do aplicativo do banco. Sem ele, responde só
 * do banco: a página pergunta a cada poucos segundos e não pode martelar o
 * Asaas.
 */
export async function estadoDoPedido(token: string, conferir = false) {
  let linha = await linhaPeloToken(token);
  if (conferir && linha.status === "pendente" && linha.cobranca_id) {
    try {
      const cobranca = await Asaas.doAmbiente().consultar(linha.cobranca_id);
      if (cobranca?.status === "aprovado") {
        await confirmarPagamento(linha.id);
        linha = await linhaPeloToken(token);
      }
    } catch (e) {
      console.error(`[marca-pronta] não deu para conferir o pedido ${linha.id} no Asaas: ${e instanceof Error ? e.message : e}`);
    }
  }
  return pedidoParaAPagina(linha);
}

/**
 * O aviso (webhook) do Asaas.
 *
 * Devolve o status HTTP da resposta: 401 sem token válido; 200 quando está
 * resolvido (inclusive "não é daqui" e "já vi este"); 500 quando algo falhou
 * no meio — aí o Asaas tenta de novo, e o registro do aviso é apagado para
 * a nova tentativa não ser tomada por repetição.
 */
export async function receberAviso(tokenRecebido: string, corpo: string, env: Ambiente = process.env): Promise<{ status: number; resultado: string }> {
  if (!tokenDoAvisoConfere(tokenRecebido, env.ASAAS_WEBHOOK_TOKEN?.trim() ?? "")) return { status: 401, resultado: "token" };

  const aviso = lerAviso(corpo);
  const { data: novo, error } = await de(AVISOS)
    .upsert({ evento_id: aviso.eventoId, tipo: aviso.tipo, cobranca_id: aviso.cobrancaId }, { onConflict: "evento_id", ignoreDuplicates: true })
    .select("evento_id");
  if (error) {
    console.error(`[marca-pronta] não deu para registrar o aviso ${aviso.eventoId}: ${error.message}`);
    return { status: 500, resultado: "banco" };
  }
  if (!novo || novo.length === 0) return { status: 200, resultado: "repetido" };

  let resultado = "ignorado";
  try {
    if (aviso.cobrancaId) {
      const cobranca = await Asaas.doAmbiente(env).consultar(aviso.cobrancaId);
      if (!cobranca) resultado = "cobrança não encontrada no Asaas";
      else if (cobranca.referencia?.startsWith(PREFIXO_DO_EBOOK)) {
        // O ebook usa a mesma conta e o mesmo webhook; quem resolve é o módulo dele.
        const { avisoDoEbook } = await import("./ebookMuse.js");
        resultado = await avisoDoEbook(cobranca.referencia.slice(PREFIXO_DO_EBOOK.length), cobranca.status);
      } else if (!cobranca.referencia?.startsWith(PREFIXO_DA_REFERENCIA)) resultado = "cobrança de outro produto";
      else {
        const pedidoId = cobranca.referencia.slice(PREFIXO_DA_REFERENCIA.length);
        if (cobranca.status === "aprovado") {
          await confirmarPagamento(pedidoId);
          resultado = "pago";
        } else if (cobranca.status === "estornado") {
          const { error: erroEstorno } = await de(PEDIDOS).update({ status: "estornado" }).eq("id", pedidoId).eq("status", "pago");
          if (erroEstorno) throw new Error(erroEstorno.message);
          resultado = "estornado";
        } else resultado = `status ${cobranca.status}`;
      }
    }
  } catch (e) {
    console.error(`[marca-pronta] o aviso ${aviso.eventoId} falhou: ${e instanceof Error ? e.message : e}`);
    await de(AVISOS).delete().eq("evento_id", aviso.eventoId);
    return { status: 500, resultado: "falhou" };
  }

  await de(AVISOS).update({ resultado }).eq("evento_id", aviso.eventoId);
  return { status: 200, resultado };
}

/**
 * Liga o briefing ao pedido que o pagou. Só pedido pago e ainda sem
 * briefing. Nunca derruba o envio do briefing: sem pedido válido, o briefing
 * fica guardado do mesmo jeito, e a administração mostra "sem pagamento".
 */
export async function ligarBriefingAoPedido(token: unknown, briefingId: string): Promise<void> {
  if (typeof token !== "string" || !/^[0-9a-f]{40}$/.test(token)) return;
  const { error } = await de(PEDIDOS).update({ briefing_id: briefingId }).eq("token", token).eq("status", "pago").is("briefing_id", null);
  if (error) console.error(`[marca-pronta] não deu para ligar o briefing ${briefingId} ao pedido: ${error.message}`);
}

/** Os pedidos para a administração: os mais novos primeiro, sem os cancelados antigos. */
export async function pedidosDaAdministracao() {
  const { data, error } = await de(PEDIDOS).select(COLUNAS).neq("status", "cancelado").order("criado_em", { ascending: false }).limit(300);
  if (error) {
    // A administração já existia antes do pagamento: sem a tabela, ela segue sem a lista.
    if (ehMigracaoPendente(error.message)) return [];
    falhar("listar os pedidos", error.message);
  }
  return ((data ?? []) as LinhaDoPedido[]).map((p) => ({
    criado_em: p.criado_em,
    nome: p.nome,
    whatsapp: p.whatsapp,
    valor: Number(p.valor),
    forma: p.forma,
    status: p.status,
    pago_em: p.pago_em,
    briefing_id: p.briefing_id,
    // O link do formulário, para mandar a quem pagou e ainda não preencheu.
    link_do_briefing: p.status === "pago" && !p.briefing_id ? `/marca/briefing?p=${p.token}` : null,
  }));
}
