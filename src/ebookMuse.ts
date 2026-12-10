import { createDecipheriv, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { ErroDoBriefing, hojeNaAgenda } from "./marcaPronta.js";
import { Asaas, PREFIXO_DO_EBOOK, documentoDoCorpo, type PedidoValidado, type StatusDoPagamento } from "./marcaProntaPagamento.js";
import { db, ehMigracaoPendente } from "./supabase.js";

/**
 * EBOOK "MUSE NO BALCÃO" — a venda pelo site (brasafood.app/ebook).
 *
 * O mesmo caminho do pagamento da Marca Pronta (src/marcaProntaPagamento.ts):
 * a página manda os dados e os extras escolhidos, o servidor grava o pedido e
 * abre a cobrança no Asaas (Pix ou cartão), e o webhook de lá, o mesmo
 * endereço, marca o pedido como pago. Pago, a página mostra os downloads.
 *
 * OS ARQUIVOS NÃO SÃO PÚBLICOS. Ficam cifrados (AES-256-GCM) em
 * entregaveis/ebook-muse/*.bin, que vão junto com a função. A chave mora no
 * banco (ebook_config), que só o servidor lê. O repositório é público: sem a
 * chave, o .bin não serve para nada.
 *
 * O preço de cada item está aqui, nunca vem do navegador. O CPF/CNPJ vai para
 * o Asaas e não é gravado.
 */

const PEDIDOS = "ebook_pedidos";

export interface Arquivo {
  id: string;
  nome: string;
  tipo: string;
}

export interface Item {
  id: "ebook" | "pedidos" | "kit" | "calendario";
  nome: string;
  valor: number;
  arquivos: Arquivo[];
}

const PDF = "application/pdf";
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

export const ITENS: Record<Item["id"], Item> = {
  ebook: { id: "ebook", nome: "Ebook Muse no Balcão", valor: 19, arquivos: [{ id: "ebook", nome: "Muse no Balcao - Kadu Meoli.pdf", tipo: PDF }] },
  pedidos: {
    id: "pedidos",
    nome: "50 pedidos prontos pro bar",
    valor: 9,
    arquivos: [{ id: "pedidos", nome: "50 pedidos prontos - Muse no Balcao.pdf", tipo: PDF }],
  },
  kit: {
    id: "kit",
    nome: "Kit checklists + planilha de estoque",
    valor: 9,
    arquivos: [
      { id: "checklists", nome: "Checklists do bar - Muse no Balcao.pdf", tipo: PDF },
      { id: "planilha", nome: "Planilha de estoque e quebra - Muse no Balcao.xlsx", tipo: XLSX },
    ],
  },
  calendario: {
    id: "calendario",
    nome: "Calendário 2027 do bar",
    valor: 12,
    arquivos: [{ id: "calendario", nome: "Calendario 2027 do bar - Muse no Balcao.pdf", tipo: PDF }],
  },
};

export const EXTRAS: Item["id"][] = ["pedidos", "kit", "calendario"];

// ============================================================
// Funções puras
// ============================================================

const limpo = (valor: unknown): string => (typeof valor === "string" ? valor.replace(/\s+/g, " ").trim() : "");

export interface PedidoDoEbook extends PedidoValidado {
  itens: Item["id"][];
}

/** O pedido da página: o ebook sempre, mais os extras marcados (sem repetir e sem item inventado). */
export function pedidoDoEbook(corpo: Record<string, unknown>): PedidoDoEbook {
  const nome = limpo(corpo.nome).slice(0, 80);
  if (nome.length < 3) throw new ErroDoBriefing(400, "Falta o seu nome completo.");
  const email = limpo(corpo.email).slice(0, 120).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new ErroDoBriefing(400, "Confira o e-mail: é por ele que você recupera os arquivos.");
  const whatsapp = limpo(corpo.whatsapp).slice(0, 20);
  const forma = limpo(corpo.forma);
  if (forma !== "pix" && forma !== "cartao") throw new ErroDoBriefing(400, "Escolha Pix ou cartão.");
  const pedidos = Array.isArray(corpo.extras) ? corpo.extras : [];
  const extras = EXTRAS.filter((id) => pedidos.includes(id));
  return { nome, email, whatsapp, forma, documento: documentoDoCorpo(corpo.documento), itens: ["ebook", ...extras] };
}

/** A soma, em reais, dos itens do pedido. */
export function totalDosItens(itens: Item["id"][]): number {
  return Math.round(itens.reduce((soma, id) => soma + ITENS[id].valor, 0) * 100) / 100;
}

/** Os arquivos que o pedido libera, na ordem dos itens. */
export function arquivosDosItens(itens: Item["id"][]): Arquivo[] {
  return itens.flatMap((id) => ITENS[id]?.arquivos ?? []);
}

/** Decifra um arquivo de entregaveis/: 12 bytes de IV, 16 de tag, o resto é o conteúdo. */
export function decifrar(cifrado: Buffer, chaveHex: string): Buffer {
  const chave = Buffer.from(chaveHex, "hex");
  if (chave.length !== 32) throw new Error("chave do ebook inválida");
  const decifrador = createDecipheriv("aes-256-gcm", chave, cifrado.subarray(0, 12));
  decifrador.setAuthTag(cifrado.subarray(12, 28));
  return Buffer.concat([decifrador.update(cifrado.subarray(28)), decifrador.final()]);
}

// ============================================================
// Banco
// ============================================================

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const de = (nome: string) => (db() as any).from(nome);

interface LinhaDoPedido {
  id: string;
  token: string;
  nome: string;
  itens: Item["id"][];
  valor: number;
  forma: "pix" | "cartao" | "presente";
  status: "pendente" | "pago" | "cancelado" | "estornado";
  cobranca_id: string | null;
  pix_copia_cola: string | null;
  link_cartao: string | null;
  pago_em: string | null;
}

const COLUNAS = "id, token, nome, itens, valor, forma, status, cobranca_id, pix_copia_cola, link_cartao, pago_em";

function falhar(oQue: string, mensagem: string): never {
  if (ehMigracaoPendente(mensagem)) throw new ErroDoBriefing(503, "A venda do ebook ainda não está ligada. Tente mais tarde.");
  throw new ErroDoBriefing(500, `Falha ao ${oQue}: ${mensagem}`);
}

async function paraAPagina(linha: LinhaDoPedido) {
  let qrcode: string | null = null;
  if (linha.status === "pendente" && linha.pix_copia_cola) {
    try {
      const { toDataURL } = await import("qrcode");
      qrcode = await toDataURL(linha.pix_copia_cola, { errorCorrectionLevel: "M", margin: 1, width: 440 });
    } catch {
      // sem a imagem, o copia-e-cola resolve
    }
  }
  const pago = linha.status === "pago";
  return {
    token: linha.token,
    status: linha.status,
    valor: Number(linha.valor),
    forma: linha.forma,
    itens: linha.itens.map((id) => ({ id, nome: ITENS[id]?.nome ?? id })),
    pix: linha.status === "pendente" && linha.pix_copia_cola ? { copia_cola: linha.pix_copia_cola, qrcode } : null,
    link_cartao: linha.status === "pendente" ? linha.link_cartao : null,
    arquivos: pago ? arquivosDosItens(linha.itens).map((a) => ({ id: a.id, nome: a.nome, url: `/v1/ebook/arquivo/${linha.token}/${a.id}` })) : [],
  };
}

/** Cria o pedido e abre a cobrança. Igual ao da Marca Pronta: grava antes, para a referência levar o id. */
export async function criarPedidoDoEbook(corpo: Record<string, unknown>, asaas: Asaas = Asaas.doAmbiente(), agora: Date = new Date()) {
  const pedido = pedidoDoEbook(corpo);
  const valor = totalDosItens(pedido.itens);
  const token = randomBytes(20).toString("hex");
  const origem = limpo(corpo.origem).slice(0, 30) || null;

  const { data, error } = await de(PEDIDOS)
    .insert({ token, nome: pedido.nome, email: pedido.email, whatsapp: pedido.whatsapp || null, itens: pedido.itens, valor, forma: pedido.forma, origem })
    .select(COLUNAS)
    .single();
  if (error) falhar("criar o pedido", error.message);
  const linha = data as LinhaDoPedido;

  try {
    const cobranca = await asaas.criarCobranca({
      pedido,
      pedidoId: linha.id,
      valor,
      hoje: hojeNaAgenda(agora),
      descricao: pedido.itens.length > 1 ? "Ebook Muse no Balcão + extras" : "Ebook Muse no Balcão",
      prefixo: PREFIXO_DO_EBOOK,
    });
    const mudancas: Partial<LinhaDoPedido> = { cobranca_id: cobranca.id };
    if (pedido.forma === "pix") mudancas.pix_copia_cola = await asaas.copiaEColaDoPix(cobranca.id);
    else if (cobranca.link) mudancas.link_cartao = cobranca.link;
    else throw new Error("Asaas não devolveu o link do cartão");
    const { error: erroGravar } = await de(PEDIDOS).update(mudancas).eq("id", linha.id);
    if (erroGravar) throw new Error(erroGravar.message);
    return paraAPagina({ ...linha, ...mudancas });
  } catch (e) {
    const mensagem = e instanceof Error ? e.message : String(e);
    console.error(`[ebook] a cobrança do pedido ${linha.id} falhou: ${mensagem}`);
    await de(PEDIDOS).update({ status: "cancelado" }).eq("id", linha.id);
    const doAsaas = /^Asaas 4\d\d: (.+)$/.exec(mensagem)?.[1];
    throw new ErroDoBriefing(
      doAsaas ? 400 : 502,
      doAsaas ? `O Asaas não aceitou a cobrança: ${doAsaas}` : "Não deu para gerar a cobrança agora. Tente de novo em instantes.",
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

async function confirmar(pedidoId: string, agora: Date = new Date()): Promise<void> {
  const { error } = await de(PEDIDOS).update({ status: "pago", pago_em: agora.toISOString() }).eq("id", pedidoId).eq("status", "pendente");
  if (error) throw new Error(error.message);
}

/** O estado do pedido. `conferir` pergunta ao Asaas (o "Já paguei" e a volta do aplicativo do banco). */
export async function estadoDoPedidoDoEbook(token: string, conferir = false) {
  let linha = await linhaPeloToken(token);
  if (conferir && linha.status === "pendente" && linha.cobranca_id) {
    try {
      const cobranca = await Asaas.doAmbiente().consultar(linha.cobranca_id);
      if (cobranca?.status === "aprovado") {
        await confirmar(linha.id);
        linha = await linhaPeloToken(token);
      }
    } catch (e) {
      console.error(`[ebook] não deu para conferir o pedido ${linha.id} no Asaas: ${e instanceof Error ? e.message : e}`);
    }
  }
  return paraAPagina(linha);
}

/** Chamado pelo webhook (src/marcaProntaPagamento.ts) quando a cobrança é do ebook. Devolve o que registrar. */
export async function avisoDoEbook(pedidoId: string, status: StatusDoPagamento): Promise<string> {
  if (status === "aprovado") {
    await confirmar(pedidoId);
    return "ebook pago";
  }
  if (status === "estornado") {
    const { error } = await de(PEDIDOS).update({ status: "estornado" }).eq("id", pedidoId).eq("status", "pago");
    if (error) throw new Error(error.message);
    return "ebook estornado";
  }
  return `ebook status ${status}`;
}

let chaveGuardada: string | null = null;
async function chaveDosArquivos(): Promise<string> {
  if (chaveGuardada) return chaveGuardada;
  const { data, error } = await de("ebook_config").select("valor").eq("chave", "cifra_entregaveis").maybeSingle();
  if (error || !data?.valor) throw new ErroDoBriefing(503, "Os arquivos estão indisponíveis agora. Tente em instantes.");
  chaveGuardada = String(data.valor);
  return chaveGuardada;
}

/** O arquivo de um pedido pago. Conta o download (só para a administração saber). */
export async function arquivoDoPedido(token: string, arquivoId: string): Promise<{ nome: string; tipo: string; conteudo: Buffer }> {
  const linha = await linhaPeloToken(token);
  if (linha.status !== "pago") throw new ErroDoBriefing(403, "Este pedido ainda não foi pago.");
  const arquivo = arquivosDosItens(linha.itens).find((a) => a.id === arquivoId);
  if (!arquivo) throw new ErroDoBriefing(404, "Arquivo não encontrado neste pedido.");
  const cifrado = await readFile(path.join(process.cwd(), "entregaveis", "ebook-muse", `${arquivo.id}.bin`));
  const conteudo = decifrar(cifrado, await chaveDosArquivos());
  await (db() as any).rpc("ebook_contar_download", { p_token: token }); // eslint-disable-line @typescript-eslint/no-explicit-any
  return { nome: arquivo.nome, tipo: arquivo.tipo, conteudo };
}
