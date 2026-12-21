import { createHash } from "node:crypto";
import Anthropic from "@anthropic-ai/sdk";
import { anthropicConfig } from "./config.js";
import { db } from "./supabase.js";
import { modeloDaTarefa } from "./modelos.js";
import { lerNumeroDeMaquina } from "./dinheiro.js";
import { baixarLancamento, criarLancamentos, ErroDoFinanceiro, lerValor, mensagemAntesDaAbertura, movimentosAntesDaAbertura, somarDias } from "./financeiro.js";

/**
 * CONCILIAÇÃO BANCÁRIA — o extrato do banco conferido com o Financeiro.
 *
 * O dono baixa o extrato (OFX, CSV) ou fotografa / salva em PDF, e cada
 * linha do banco vira uma de três coisas:
 *
 *   - já conciliada: o Financeiro já tem esse pagamento nesta conta;
 *   - casou: existe uma conta em aberto com o mesmo valor e data perto — um
 *     clique dá a baixa;
 *   - nova: o banco tem e o Financeiro não. Vira lançamento já pago, com a
 *     categoria e o fornecedor sugeridos.
 *
 * A MEMÓRIA é o próprio histórico: toda linha conciliada guarda o nome que
 * veio do banco ("Extrato: PIX ENVIADO AMBEV SA"). Na próxima vez que o
 * mesmo nome aparecer, a categoria, o fornecedor e a descrição que a pessoa
 * escolheu da última vez voltam sugeridos. Sem tabela nova, e sem nada que
 * a pessoa tenha de cadastrar: quanto mais concilia, mais acerta.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const cliente = () => db() as any;

/** Prefixo com que o nome original do banco fica guardado no lançamento. */
export const MARCA_DO_EXTRATO = "Extrato: ";

export interface LinhaDoExtrato {
  /** Identificador estável da linha (FITID do OFX ou um resumo da linha). */
  id: string;
  data: string;
  descricao: string;
  /** Negativo = saiu da conta; positivo = entrou. */
  valor: number;
}

export interface ExtratoLido {
  formato: "ofx" | "csv" | "ia";
  banco: string | null;
  linhas: LinhaDoExtrato[];
  avisos: string[];
}

// ============================================================
// Datas e valores do banco
// ============================================================

/** "05/12/2026", "05/12/26", "2026-12-05", "20261205…" → "2026-12-05". */
export function lerData(bruto: string): string | null {
  const s = bruto.trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return valida(`${m[1]}-${m[2]}-${m[3]}`);
  m = s.match(/^(\d{4})(\d{2})(\d{2})/);
  if (m) return valida(`${m[1]}-${m[2]}-${m[3]}`);
  m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/);
  if (m) {
    const ano = m[3]!.length === 2 ? `20${m[3]}` : m[3]!;
    return valida(`${ano}-${m[2]!.padStart(2, "0")}-${m[1]!.padStart(2, "0")}`);
  }
  return null;
}

function valida(iso: string): string | null {
  const d = new Date(`${iso}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso ? iso : null;
}

/** "-1.234,56", "1.234,56 D", "R$ 10,00 C", "(50,00)" → número com sinal. */
export function lerValorDoBanco(bruto: string): number {
  let s = bruto.trim().toUpperCase();
  if (!s) return NaN;
  let sinal = 1;
  if (/\bD$/.test(s) || /^\(.*\)$/.test(s)) sinal = -1;
  s = s.replace(/\s*[DC]$/, "").replace(/[()]/g, "");
  if (s.startsWith("-") || s.endsWith("-")) {
    sinal = -sinal;
    s = s.replace(/-/g, "");
  }
  const n = lerValor(s.replace(/^\+/, ""));
  return Number.isFinite(n) ? n * sinal : NaN;
}

/** Linhas que não são movimento: saldo do dia, saldo anterior, totais. */
function ehSaldo(descricao: string): boolean {
  return /^(saldo|s\s*a\s*l\s*d\s*o|total|sdo\b)/i.test(descricao.trim());
}

function idDaLinha(data: string, valor: number, descricao: string, ordem: number): string {
  return createHash("sha1").update(`${data}|${valor.toFixed(2)}|${descricao}|${ordem}`).digest("hex").slice(0, 20);
}

/**
 * O mesmo movimento pode aparecer duas vezes no mesmo dia com o mesmo valor
 * (dois Pix de R$ 50 para o mesmo fornecedor). A ordem entre os iguais entra
 * no id para os dois não virarem um só.
 */
function comIds(linhas: Omit<LinhaDoExtrato, "id">[], fitids: (string | null)[] = []): LinhaDoExtrato[] {
  const vistos = new Map<string, number>();
  return linhas.map((l, i) => {
    const base = `${l.data}|${l.valor.toFixed(2)}|${l.descricao}`;
    const ordem = vistos.get(base) ?? 0;
    vistos.set(base, ordem + 1);
    return { ...l, id: fitids[i] ? `fit:${fitids[i]}` : idDaLinha(l.data, l.valor, l.descricao, ordem) };
  });
}

// ============================================================
// OFX — o formato que todo banco brasileiro exporta
// ============================================================

export function lerOfx(texto: string): ExtratoLido {
  const campo = (bloco: string, tag: string) => bloco.match(new RegExp(`<${tag}>([^<\\r\\n]*)`, "i"))?.[1]?.trim() ?? "";
  const banco = campo(texto, "ORG") || campo(texto, "BANKID") || null;
  const blocos = texto.split(/<STMTTRN>/i).slice(1).map((b) => b.split(/<\/STMTTRN>/i)[0]!);
  const avisos: string[] = [];
  const linhas: Omit<LinhaDoExtrato, "id">[] = [];
  const fitids: (string | null)[] = [];
  for (const b of blocos) {
    const data = lerData(campo(b, "DTPOSTED"));
    // OFX declara o ponto como decimal: "1.200" ali é R$ 1,20, não mil e duzentos.
    const valor = lerNumeroDeMaquina(campo(b, "TRNAMT"));
    const descricao = [campo(b, "NAME"), campo(b, "MEMO")].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join(" ").replace(/\s+/g, " ").trim();
    if (!data || !Number.isFinite(valor) || valor === 0) {
      avisos.push(`Uma linha do arquivo foi ignorada por falta de data ou valor${descricao ? ` ("${descricao}")` : ""}.`);
      continue;
    }
    linhas.push({ data, valor, descricao: descricao || "(sem descrição)" });
    fitids.push(campo(b, "FITID") || null);
  }
  if (blocos.length === 0) avisos.push("O arquivo OFX não tem nenhum movimento.");
  return { formato: "ofx", banco, linhas: comIds(linhas, fitids), avisos };
}

// ============================================================
// CSV — cada banco de um jeito; as colunas são descobertas
// ============================================================

function separarCsv(linha: string, sep: string): string[] {
  const celulas: string[] = [];
  let atual = "";
  let aspas = false;
  for (const ch of linha) {
    if (ch === '"') aspas = !aspas;
    else if (ch === sep && !aspas) {
      celulas.push(atual.trim());
      atual = "";
    } else atual += ch;
  }
  celulas.push(atual.trim());
  return celulas;
}

const sem = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

export function lerCsv(texto: string): ExtratoLido {
  const brutas = texto.split(/\r?\n/).filter((l) => l.trim());
  const sep = [";", "\t", ","].map((s) => [s, brutas.slice(0, 20).filter((l) => l.includes(s)).length] as const).sort((a, b) => b[1] - a[1])[0]![0];
  const tabela = brutas.map((l) => separarCsv(l, sep));
  const avisos: string[] = [];

  // Acha o cabeçalho: a primeira linha com uma coluna de data e uma de valor.
  let col = { data: -1, desc: -1, valor: -1, credito: -1, debito: -1 };
  let inicio = 0;
  for (let i = 0; i < Math.min(tabela.length, 30); i++) {
    const nomes = tabela[i]!.map(sem);
    const achar = (re: RegExp) => nomes.findIndex((n) => re.test(n));
    const c = {
      data: achar(/^data|^dt\b|date/),
      desc: achar(/hist|descri|lancamento|memo|detalhe|estabelecimento|favorecido/),
      valor: achar(/^valor|quantia|montante|amount|^vlr/),
      credito: achar(/^credito|entrada/),
      debito: achar(/^debito|saida/),
    };
    if (c.data >= 0 && (c.valor >= 0 || (c.credito >= 0 && c.debito >= 0))) {
      col = c;
      inicio = i + 1;
      break;
    }
  }
  // Sem cabeçalho: data é a coluna com cara de data, valor a última numérica.
  if (col.data < 0) {
    const amostra = tabela.find((r) => r.some((c) => lerData(c))) ?? [];
    col.data = amostra.findIndex((c) => lerData(c));
    const numericas = amostra.map((c, i) => (i !== col.data && Number.isFinite(lerValorDoBanco(c)) && /\d/.test(c) ? i : -1)).filter((i) => i >= 0);
    col.valor = numericas.at(-1) ?? -1;
    col.desc = amostra.findIndex((c, i) => i !== col.data && i !== col.valor && /[a-z]/i.test(c));
  }
  if (col.data < 0 || (col.valor < 0 && col.credito < 0)) {
    return { formato: "csv", banco: null, linhas: [], avisos: ["Não reconheci as colunas de data e valor deste arquivo. Tente o OFX do banco, ou mande o PDF do extrato."] };
  }

  const linhas: Omit<LinhaDoExtrato, "id">[] = [];
  for (const r of tabela.slice(inicio)) {
    const data = lerData(r[col.data] ?? "");
    if (!data) continue;
    const descricao = (col.desc >= 0 ? r[col.desc] : r.filter((_, i) => i !== col.data && i !== col.valor).join(" ")) ?? "";
    if (ehSaldo(descricao)) continue;
    let valor = col.valor >= 0 ? lerValorDoBanco(r[col.valor] ?? "") : NaN;
    if (!Number.isFinite(valor) && col.credito >= 0) {
      const c = lerValorDoBanco(r[col.credito] ?? "");
      const d = lerValorDoBanco(r[col.debito] ?? "");
      valor = Number.isFinite(c) && c !== 0 ? Math.abs(c) : Number.isFinite(d) ? -Math.abs(d) : NaN;
    }
    if (!Number.isFinite(valor) || valor === 0) continue;
    linhas.push({ data, valor, descricao: descricao.replace(/\s+/g, " ").trim() || "(sem descrição)" });
  }
  if (linhas.length === 0) avisos.push("Não achei nenhum movimento neste arquivo.");
  return { formato: "csv", banco: null, linhas: comIds(linhas), avisos };
}

/** Texto do arquivo: UTF-8, e se vier quebrado, o Latin-1 que banco velho usa. */
export function textoDoArquivo(arquivo: Buffer): string {
  const utf8 = arquivo.toString("utf8");
  return utf8.includes("\uFFFD") ? arquivo.toString("latin1") : utf8;
}

// ============================================================
// IA — extrato em PDF ou foto
// ============================================================

const TIPOS_PARA_IA = new Set(["application/pdf", "image/jpeg", "image/png", "image/webp"]);

export function servePraIA(mediaType: string): boolean {
  return TIPOS_PARA_IA.has(mediaType.toLowerCase());
}

const ESQUEMA_DO_EXTRATO = {
  type: "object",
  additionalProperties: false,
  properties: {
    banco: { type: ["string", "null"] },
    linhas: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          data: { type: "string", description: "AAAA-MM-DD" },
          descricao: { type: "string" },
          valor: { type: "number", description: "Negativo para saída (débito), positivo para entrada (crédito)." },
        },
        required: ["data", "descricao", "valor"],
      },
    },
    avisos: { type: "array", items: { type: "string" } },
  },
  required: ["banco", "linhas", "avisos"],
};

const INSTRUCOES_DO_EXTRATO = `Você transcreve extratos bancários brasileiros (PDF ou foto) para um bar ou restaurante.

Devolva cada MOVIMENTO do extrato, na ordem em que aparece:
- data no formato AAAA-MM-DD (o ano vem do cabeçalho ou do período do extrato quando a linha só tem dia e mês);
- descrição exatamente como está escrita, juntando as linhas da mesma operação (ex.: "PIX ENVIADO" + "AMBEV SA");
- valor com sinal: saída/débito negativo, entrada/crédito positivo. Vírgula decimal vira ponto.

Não inclua linhas de saldo (saldo anterior, saldo do dia, saldo final), totais nem cabeçalhos.
Se um número estiver ilegível, NÃO CHUTE: deixe a linha de fora e explique em "avisos". Se a página estiver cortada, diga em "avisos".`;

function clienteIA(): Anthropic {
  return new Anthropic({ apiKey: anthropicConfig().apiKey });
}

/** Lê o texto JSON da resposta com saída estruturada. */
function jsonDaResposta(r: Anthropic.Message): Record<string, unknown> {
  const texto = r.content.filter((b): b is Anthropic.TextBlock => b.type === "text").map((b) => b.text).join("");
  try {
    return JSON.parse(texto) as Record<string, unknown>;
  } catch {
    throw new ErroDoFinanceiro(502, r.stop_reason === "max_tokens" ? "O extrato é grande demais para ler de uma vez. Mande um período menor (uma semana ou um mês)." : "A IA não conseguiu ler o extrato. Tente o arquivo OFX ou CSV do banco.");
  }
}

export async function lerExtratoComIA(arquivo: Buffer, mediaType: string): Promise<ExtratoLido> {
  const tipo = mediaType.toLowerCase();
  if (!servePraIA(tipo)) throw new ErroDoFinanceiro(400, "Para a IA ler, mande o extrato em PDF ou foto (JPG, PNG).");
  const conteudo: Anthropic.ContentBlockParam =
    tipo === "application/pdf"
      ? { type: "document", source: { type: "base64", media_type: "application/pdf", data: arquivo.toString("base64") } }
      : { type: "image", source: { type: "base64", media_type: tipo as "image/png", data: arquivo.toString("base64") } };
  // Extrato de um mês tem centenas de linhas: streaming para não estourar o
  // tempo de uma chamada comum.
  const resposta = await clienteIA()
    .messages.stream({
      model: modeloDaTarefa("conciliacao"),
      max_tokens: 64000,
      system: INSTRUCOES_DO_EXTRATO,
      output_config: { format: { type: "json_schema", schema: ESQUEMA_DO_EXTRATO } },
      messages: [{ role: "user", content: [conteudo, { type: "text", text: "Transcreva os movimentos deste extrato." }] }],
    })
    .finalMessage();
  if (resposta.stop_reason === "refusal") throw new ErroDoFinanceiro(422, "A IA não leu este arquivo. Tente o OFX ou CSV do banco.");
  const bruto = jsonDaResposta(resposta);
  const avisos = Array.isArray(bruto.avisos) ? bruto.avisos.map(String) : [];
  const linhas: Omit<LinhaDoExtrato, "id">[] = [];
  for (const l of (Array.isArray(bruto.linhas) ? bruto.linhas : []) as Record<string, unknown>[]) {
    const data = lerData(String(l.data ?? ""));
    const valor = Number(l.valor);
    const descricao = String(l.descricao ?? "").replace(/\s+/g, " ").trim();
    if (!data || !Number.isFinite(valor) || valor === 0 || ehSaldo(descricao)) continue;
    linhas.push({ data, valor: Math.round(valor * 100) / 100, descricao: descricao || "(sem descrição)" });
  }
  if (linhas.length === 0 && avisos.length === 0) avisos.push("A IA não achou nenhum movimento neste arquivo.");
  return { formato: "ia", banco: typeof bruto.banco === "string" ? bruto.banco : null, linhas: comIds(linhas), avisos };
}

/** Descobre o formato e lê. */
export async function lerExtrato(arquivo: Buffer, nome: string, mediaType: string): Promise<ExtratoLido> {
  if (arquivo.length === 0) throw new ErroDoFinanceiro(400, "O arquivo chegou vazio.");
  const ext = nome.toLowerCase().split(".").pop() ?? "";
  const inicio = arquivo.subarray(0, 600).toString("latin1");
  if (ext === "ofx" || ext === "qfx" || /<OFX>|OFXHEADER/i.test(inicio)) return lerOfx(textoDoArquivo(arquivo));
  if (ext === "pdf" || mediaType === "application/pdf" || /^%PDF/.test(inicio)) return lerExtratoComIA(arquivo, "application/pdf");
  if (mediaType.startsWith("image/")) return lerExtratoComIA(arquivo, mediaType);
  if (ext === "csv" || ext === "txt" || mediaType.startsWith("text/")) return lerCsv(textoDoArquivo(arquivo));
  throw new ErroDoFinanceiro(400, "Formato não reconhecido. Mande o extrato em OFX, CSV, PDF ou foto.");
}

// ============================================================
// A memória dos nomes
// ============================================================

/** Palavras que o banco põe em tudo e não dizem quem é. */
const RUIDO = new Set([
  "pix", "enviado", "enviada", "recebido", "recebida", "transf", "transferencia", "ted", "doc", "tev", "pagamento", "pagto", "pgto", "pag",
  "compra", "cartao", "debito", "credito", "deb", "cred", "boleto", "titulo", "cobranca", "liquidacao", "remetente", "destinatario",
  "de", "da", "do", "das", "dos", "para", "p", "em", "a", "o", "e", "ltda", "me", "epp", "eireli", "sa", "s", "cia", "conta", "qr", "code",
  "agendado", "agendamento", "automatico", "aut", "internet", "banking", "envio", "recebimento", "estabelecimento", "app", "mobile", "elo", "visa", "master", "mastercard", "maestro", "elec", "intern",
]);

/**
 * A chave do nome: "PIX ENVIADO 05/12 AMBEV S.A. 12.345.678/0001-90" e
 * "Pix enviado - Ambev SA" viram a mesma coisa ("ambev"). Sem números, sem
 * acento, sem as palavras que o banco repete em toda linha.
 */
export function chaveDoNome(descricao: string): string {
  const palavras = sem(descricao)
    .replace(/[^a-z0-9 ]+/g, " ")
    .split(/\s+/)
    .filter((p) => p && !/\d/.test(p) && !RUIDO.has(p) && p.length > 1);
  return palavras.slice(0, 4).join(" ");
}

export interface Lembranca {
  chave: string;
  tipo: "pagar" | "receber";
  descricao: string;
  categoria_id: string | null;
  fornecedor_id: string | null;
  usos: number;
  ultimo: string;
}

/** Junta o histórico em lembranças: por chave e tipo, a escolha mais recente vence. */
export function lembrancasDoHistorico(
  historico: { tipo: string; descricao: string; categoria_id: string | null; fornecedor_id: string | null; observacoes: string | null; criado_em: string }[],
): Map<string, Lembranca> {
  const mapa = new Map<string, Lembranca>();
  const ordenado = [...historico].sort((a, b) => String(a.criado_em).localeCompare(String(b.criado_em)));
  for (const l of ordenado) {
    const original = (l.observacoes ?? "").split("\n").find((x) => x.startsWith(MARCA_DO_EXTRATO))?.slice(MARCA_DO_EXTRATO.length);
    if (!original) continue;
    const chave = chaveDoNome(original);
    if (!chave) continue;
    const tipo = l.tipo === "receber" ? "receber" : "pagar";
    const id = `${tipo}|${chave}`;
    const antes = mapa.get(id);
    mapa.set(id, { chave, tipo, descricao: l.descricao, categoria_id: l.categoria_id, fornecedor_id: l.fornecedor_id, usos: (antes?.usos ?? 0) + 1, ultimo: l.criado_em });
  }
  return mapa;
}

/** A lembrança desta linha: a chave igual, ou a mais parecida (metade das palavras ou mais). */
export function lembrar(chave: string, tipo: "pagar" | "receber", memoria: Map<string, Lembranca>): Lembranca | null {
  if (!chave) return null;
  const exata = memoria.get(`${tipo}|${chave}`);
  if (exata) return exata;
  // Só palavras de 3 letras ou mais contam: "mt", "sp" e iniciais não dizem quem é.
  const fortes = (c: string) => c.split(" ").filter((p) => p.length >= 3);
  const minhas = new Set(fortes(chave));
  if (minhas.size === 0) return null;
  let melhor: Lembranca | null = null;
  let nota = 0;
  for (const m of memoria.values()) {
    if (m.tipo !== tipo) continue;
    const delas = fortes(m.chave);
    const comuns = delas.filter((p) => minhas.has(p)).length;
    const n = comuns / Math.max(minhas.size, delas.length, 1);
    if (comuns > 0 && n >= 0.5 && n > nota) {
      melhor = m;
      nota = n;
    }
  }
  return melhor;
}

/** Fornecedor cujo nome aparece na descrição do banco. */
export function fornecedorNaDescricao(descricao: string, fornecedores: { id: string; nome: string; razao_social?: string | null; categoria_id?: string | null }[]) {
  const alvo = ` ${chaveDoNome(descricao)} `;
  for (const f of fornecedores) {
    for (const nome of [f.nome, f.razao_social ?? ""]) {
      const chave = chaveDoNome(nome);
      if (chave.length >= 3 && alvo.includes(` ${chave} `)) return f;
    }
  }
  return null;
}

// ============================================================
// Casar cada linha com o Financeiro
// ============================================================

export interface LancamentoParaCasar {
  id: string;
  tipo: "pagar" | "receber";
  descricao: string;
  vencimento: string;
  valor: number;
  situacao: string;
  pago_em: string | null;
  valor_pago: number | null;
  conta_id: string | null;
  origem: string;
  origem_id: string | null;
  fornecedor_id: string | null;
  categoria_id: string | null;
  pessoa: string | null;
}

export type SituacaoDaLinha = "conciliado" | "casou" | "novo";

export interface LinhaConferida extends LinhaDoExtrato {
  tipo: "pagar" | "receber";
  chave: string;
  situacao: SituacaoDaLinha;
  /** Na conciliada, o lançamento que já existe; na que casou, o que vai ser baixado. */
  lancamento: LancamentoParaCasar | null;
  /** Outras contas em aberto que também poderiam ser esta. */
  alternativas: LancamentoParaCasar[];
  sugestao: { descricao: string; categoria_id: string | null; fornecedor_id: string | null; fonte: "memoria" | "fornecedor" | null; usos: number };
}

const dias = (a: string, b: string) => Math.round((Date.parse(`${a}T12:00:00Z`) - Date.parse(`${b}T12:00:00Z`)) / 86_400_000);
const centavos = (v: number) => Math.round(Math.abs(v) * 100);

/** Tolerância para achar a conta em aberto: pago até 15 dias antes ou depois do vencimento. */
export const JANELA_DIAS = 15;

export function conferirLinhas(params: {
  linhas: LinhaDoExtrato[];
  contaId: string;
  lancamentos: LancamentoParaCasar[];
  memoria: Map<string, Lembranca>;
  fornecedores: { id: string; nome: string; razao_social?: string | null; categoria_id?: string | null }[];
}): LinhaConferida[] {
  const usados = new Set<string>();
  const saida: LinhaConferida[] = [];

  // Primeiro o que já está no Financeiro: senão uma linha antiga "rouba" o
  // pagamento de outra, e a mesma conta aparece como conciliada e como nova.
  const conferidas = params.linhas.map((linha) => {
    const tipo: "pagar" | "receber" = linha.valor < 0 ? "pagar" : "receber";
    const ja =
      params.lancamentos.find((l) => l.origem === "extrato" && l.origem_id === linha.id && !usados.has(l.id)) ??
      params.lancamentos
        .filter((l) => !usados.has(l.id) && l.situacao === "pago" && l.tipo === tipo && l.conta_id === params.contaId && l.pago_em && centavos(l.valor_pago ?? l.valor) === centavos(linha.valor) && Math.abs(dias(l.pago_em, linha.data)) <= 3)
        .sort((a, b) => Math.abs(dias(a.pago_em!, linha.data)) - Math.abs(dias(b.pago_em!, linha.data)))[0];
    if (ja) usados.add(ja.id);
    return { linha, tipo, ja: ja ?? null };
  });

  for (const { linha, tipo, ja } of conferidas) {
    const chave = chaveDoNome(linha.descricao);
    const lembranca = lembrar(chave, tipo, params.memoria);
    const fornecedor = lembranca ? null : fornecedorNaDescricao(linha.descricao, params.fornecedores);
    const sugestao = lembranca
      ? { descricao: lembranca.descricao, categoria_id: lembranca.categoria_id, fornecedor_id: lembranca.fornecedor_id, fonte: "memoria" as const, usos: lembranca.usos }
      : fornecedor
        ? { descricao: fornecedor.nome, categoria_id: fornecedor.categoria_id ?? null, fornecedor_id: fornecedor.id, fonte: "fornecedor" as const, usos: 0 }
        : { descricao: linha.descricao, categoria_id: null, fornecedor_id: null, fonte: null, usos: 0 };

    if (ja) {
      saida.push({ ...linha, tipo, chave, situacao: "conciliado", lancamento: ja, alternativas: [], sugestao });
      continue;
    }

    const candidatos = params.lancamentos
      .filter((l) => !usados.has(l.id) && l.situacao === "aberto" && l.tipo === tipo && Math.abs(dias(l.vencimento, linha.data)) <= JANELA_DIAS)
      .map((l) => {
        // Mesmo valor vale muito; o fornecedor ou o nome lembrado batendo
        // desempata; a data mais perto desempata o resto.
        const mesmoValor = centavos(l.valor) === centavos(linha.valor);
        const mesmoFornecedor = Boolean(sugestao.fornecedor_id && l.fornecedor_id === sugestao.fornecedor_id);
        const nomeParecido = chave && chaveDoNome(`${l.descricao} ${l.pessoa ?? ""}`).split(" ").some((p) => p.length >= 3 && chave.split(" ").includes(p));
        const nota = (mesmoValor ? 100 : 0) + (mesmoFornecedor ? 30 : 0) + (nomeParecido ? 20 : 0) - Math.abs(dias(l.vencimento, linha.data));
        return { l, nota, mesmoValor, parecido: mesmoFornecedor || nomeParecido };
      })
      .filter((c) => c.mesmoValor || c.parecido)
      .sort((a, b) => b.nota - a.nota);

    const escolhido = candidatos.find((c) => c.mesmoValor);
    if (escolhido) usados.add(escolhido.l.id);
    saida.push({
      ...linha,
      tipo,
      chave,
      situacao: escolhido ? "casou" : "novo",
      lancamento: escolhido?.l ?? null,
      alternativas: candidatos.filter((c) => c !== escolhido).slice(0, 4).map((c) => c.l),
      sugestao,
    });
  }
  return saida;
}

// ============================================================
// Banco
// ============================================================

const CAMPOS = "id, tipo, descricao, vencimento, valor, situacao, pago_em, valor_pago, conta_id, origem, origem_id, fornecedor_id, categoria_id, pessoa";

async function historicoDeNomes(venueId: string) {
  const { data, error } = await cliente()
    .from("fin_lancamentos")
    .select("tipo, descricao, categoria_id, fornecedor_id, observacoes, criado_em")
    .eq("venue_id", venueId)
    .like("observacoes", `%${MARCA_DO_EXTRATO}%`)
    .order("criado_em", { ascending: false })
    .limit(3000);
  if (error) throw new ErroDoFinanceiro(500, `Falha ao ler a memória: ${error.message}`);
  return lembrancasDoHistorico(data ?? []);
}

async function contaDaCasa(venueId: string, contaId: string) {
  const { data, error } = await cliente().from("fin_contas").select("id, nome, saldo_inicial_em").eq("venue_id", venueId).eq("id", contaId).maybeSingle();
  if (error) throw new ErroDoFinanceiro(500, `Falha ao abrir a conta: ${error.message}`);
  if (!data) throw new ErroDoFinanceiro(400, "Escolha de qual banco é este extrato.");
  return data as { id: string; nome: string; saldo_inicial_em: string };
}

/** Lê o arquivo e confere linha por linha. Não grava nada: a tela confirma. */
export async function prepararConciliacao(params: { venueId: string; contaId: string; arquivo: Buffer; nome: string; mediaType: string }) {
  await contaDaCasa(params.venueId, params.contaId);
  const extrato = await lerExtrato(params.arquivo, params.nome, params.mediaType);
  if (extrato.linhas.length === 0) return { ...extrato, conferidas: [] as LinhaConferida[], periodo: null };

  const datas = extrato.linhas.map((l) => l.data).sort();
  const de = somarDias(datas[0]!, -(JANELA_DIAS + 3));
  const ate = somarDias(datas.at(-1)!, JANELA_DIAS + 3);
  const [abertos, pagos, extratos, fornecedores, memoria] = await Promise.all([
    cliente().from("fin_lancamentos").select(CAMPOS).eq("venue_id", params.venueId).eq("situacao", "aberto").gte("vencimento", de).lte("vencimento", ate).limit(5000),
    cliente().from("fin_lancamentos").select(CAMPOS).eq("venue_id", params.venueId).eq("situacao", "pago").gte("pago_em", de).lte("pago_em", ate).limit(5000),
    cliente().from("fin_lancamentos").select(CAMPOS).eq("venue_id", params.venueId).eq("origem", "extrato").in("origem_id", extrato.linhas.map((l) => l.id)),
    cliente().from("fornecedores").select("id, nome, razao_social, categoria_id").eq("venue_id", params.venueId),
    historicoDeNomes(params.venueId),
  ]);
  for (const r of [abertos, pagos, extratos, fornecedores]) if (r.error) throw new ErroDoFinanceiro(500, `Falha ao conferir: ${r.error.message}`);
  const porId = new Map<string, LancamentoParaCasar>();
  for (const l of [...(extratos.data ?? []), ...(pagos.data ?? []), ...(abertos.data ?? [])] as LancamentoParaCasar[]) {
    porId.set(l.id, { ...l, valor: Number(l.valor), valor_pago: l.valor_pago === null ? null : Number(l.valor_pago) });
  }
  const conferidas = conferirLinhas({ linhas: extrato.linhas, contaId: params.contaId, lancamentos: [...porId.values()], memoria, fornecedores: fornecedores.data ?? [] });
  return { ...extrato, conferidas, periodo: { de: datas[0]!, ate: datas.at(-1)! } };
}

// ============================================================
// A IA sugere a categoria do que a memória não conhece
// ============================================================

export async function sugerirCategoriasComIA(params: { venueId: string; descricoes: { id: string; descricao: string; tipo: "pagar" | "receber" }[] }) {
  const itens = params.descricoes.slice(0, 120);
  if (itens.length === 0) return [];
  const [categorias, fornecedores] = await Promise.all([
    cliente().from("fin_categorias").select("id, nome, tipo, pai_id").eq("venue_id", params.venueId).eq("ativo", true),
    cliente().from("fornecedores").select("id, nome").eq("venue_id", params.venueId),
  ]);
  if (categorias.error) throw new ErroDoFinanceiro(500, `Falha ao ler as categorias: ${categorias.error.message}`);
  const cats = (categorias.data ?? []) as { id: string; nome: string; tipo: string; pai_id: string | null }[];
  const nomeDe = new Map(cats.map((c) => [c.id, c.nome]));
  const lista = cats.map((c) => `${c.id} | ${c.tipo} | ${c.pai_id ? `${nomeDe.get(c.pai_id)} > ` : ""}${c.nome}`).join("\n");
  const forn = ((fornecedores.data ?? []) as { id: string; nome: string }[]).map((f) => `${f.id} | ${f.nome}`).join("\n");

  const esquema = {
    type: "object",
    additionalProperties: false,
    properties: {
      itens: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          properties: {
            id: { type: "string" },
            categoria_id: { type: ["string", "null"] },
            fornecedor_id: { type: ["string", "null"] },
            descricao: { type: "string" },
          },
          required: ["id", "categoria_id", "fornecedor_id", "descricao"],
        },
      },
    },
    required: ["itens"],
  };

  const resposta = await clienteIA()
    .messages.stream({
      model: modeloDaTarefa("conciliacao"),
      max_tokens: 16000,
      system:
        "Você classifica movimentos de extrato bancário de um bar ou restaurante no plano de contas da casa.\n" +
        "Para cada movimento: escolha a categoria (de preferência uma subcategoria) do mesmo tipo (pagar = despesa, receber = receita); " +
        "o fornecedor só se o nome bater claramente com um da lista; e uma descrição curta e limpa, do jeito que o dono escreveria " +
        '(ex.: "PIX ENVIADO 05/12 AMBEV SA 12345" → "Ambev"). Sem certeza da categoria, devolva null. Use só ids das listas.',
      output_config: { format: { type: "json_schema", schema: esquema } },
      messages: [
        {
          role: "user",
          content: `Categorias (id | tipo | nome):\n${lista}\n\nFornecedores (id | nome):\n${forn || "(nenhum)"}\n\nMovimentos (id | tipo | descrição do banco):\n${itens.map((i) => `${i.id} | ${i.tipo} | ${i.descricao}`).join("\n")}`,
        },
      ],
    })
    .finalMessage();
  if (resposta.stop_reason === "refusal") return [];
  const bruto = jsonDaResposta(resposta);
  const validasCat = new Set(cats.map((c) => c.id));
  const validosForn = new Set(((fornecedores.data ?? []) as { id: string }[]).map((f) => f.id));
  const pedidos = new Set(itens.map((i) => i.id));
  return ((Array.isArray(bruto.itens) ? bruto.itens : []) as Record<string, unknown>[])
    .filter((i) => pedidos.has(String(i.id)))
    .map((i) => ({
      id: String(i.id),
      categoria_id: validasCat.has(String(i.categoria_id)) ? String(i.categoria_id) : null,
      fornecedor_id: validosForn.has(String(i.fornecedor_id)) ? String(i.fornecedor_id) : null,
      descricao: String(i.descricao ?? "").trim().slice(0, 200),
    }));
}

// ============================================================
// Confirmar
// ============================================================

export interface DecisaoDaLinha {
  id: string;
  data: string;
  valor: number;
  descricao_banco: string;
  acao: "baixar" | "criar" | "ignorar";
  lancamento_id?: string | null;
  descricao?: string | null;
  categoria_id?: string | null;
  fornecedor_id?: string | null;
}

function lerDecisoes(bruto: unknown): DecisaoDaLinha[] {
  if (!Array.isArray(bruto)) throw new ErroDoFinanceiro(400, "Nada para conciliar.");
  return bruto.slice(0, 2000).map((d: Record<string, unknown>) => {
    const data = lerData(String(d.data ?? ""));
    const valor = Number(d.valor);
    if (!data || !Number.isFinite(valor) || valor === 0) throw new ErroDoFinanceiro(400, "Uma linha veio sem data ou valor. Leia o extrato de novo.");
    const acao = d.acao === "baixar" || d.acao === "criar" ? d.acao : "ignorar";
    return {
      id: String(d.id ?? "").slice(0, 80),
      data,
      valor,
      descricao_banco: String(d.descricao_banco ?? "").slice(0, 300),
      acao,
      lancamento_id: typeof d.lancamento_id === "string" ? d.lancamento_id : null,
      descricao: typeof d.descricao === "string" ? d.descricao : null,
      categoria_id: typeof d.categoria_id === "string" && d.categoria_id ? d.categoria_id : null,
      fornecedor_id: typeof d.fornecedor_id === "string" && d.fornecedor_id ? d.fornecedor_id : null,
    };
  });
}

/**
 * Aplica o que a pessoa confirmou. Cada linha vai sozinha: uma que falhar
 * (alguém pagou aquela conta por outro caminho no meio tempo) não desfaz as
 * outras, e volta na lista de problemas.
 */
export async function confirmarConciliacao(params: { venueId: string; contaId: string; decisoes: unknown; quem?: string | null; timezone: string }) {
  const conta = await contaDaCasa(params.venueId, params.contaId);
  const decisoes = lerDecisoes(params.decisoes);
  const resultado = { baixados: 0, criados: 0, ignorados: 0, problemas: [] as string[] };

  for (const d of decisoes) {
    const marca = `${MARCA_DO_EXTRATO}${d.descricao_banco}`;
    try {
      if (d.acao === "ignorar") {
        resultado.ignorados += 1;
        continue;
      }
      // Linha de antes do saldo inicial da conta: não grava. Se o saldo
      // inicial já a inclui, o certo é ignorá-la; se não, corrigir o dia.
      const antes = movimentosAntesDaAbertura([conta], [{ conta_id: conta.id, dia: d.data }]);
      if (antes.length) throw new ErroDoFinanceiro(409, `${mensagemAntesDaAbertura(antes, { podeConfirmar: false })} Se o saldo inicial já inclui esta linha, marque "Ignorar".`);
      if (d.acao === "baixar") {
        if (!d.lancamento_id) throw new ErroDoFinanceiro(400, "sem a conta escolhida");
        const { data: atual, error } = await cliente().from("fin_lancamentos").select("valor, observacoes, descricao, categoria_id, fornecedor_id").eq("venue_id", params.venueId).eq("id", d.lancamento_id).maybeSingle();
        if (error || !atual) throw new ErroDoFinanceiro(404, "a conta não existe mais");
        // O banco mostra o que saiu de fato: acima da conta é juros; abaixo, desconto.
        const pago = Math.abs(d.valor);
        const diferenca = Math.round((pago - Number(atual.valor)) * 100) / 100;
        await baixarLancamento({
          venueId: params.venueId,
          id: d.lancamento_id,
          timezone: params.timezone,
          campos: { pago_em: d.data, conta_id: params.contaId, juros: diferenca > 0 ? diferenca : 0, desconto: diferenca < 0 ? -diferenca : 0 },
        });
        // A memória: o nome do banco fica no lançamento, com o que a pessoa
        // escolheu para ele. Na próxima vez, volta sugerido.
        const mudancas: Record<string, unknown> = { observacoes: [atual.observacoes, marca].filter(Boolean).join("\n").slice(0, 1000) };
        if (d.categoria_id && !atual.categoria_id) mudancas.categoria_id = d.categoria_id;
        if (d.fornecedor_id && !atual.fornecedor_id) mudancas.fornecedor_id = d.fornecedor_id;
        await cliente().from("fin_lancamentos").update(mudancas).eq("venue_id", params.venueId).eq("id", d.lancamento_id);
        resultado.baixados += 1;
      } else {
        await criarLancamentos({
          venueId: params.venueId,
          tipo: d.valor < 0 ? "pagar" : "receber",
          campos: {
            descricao: (d.descricao ?? "").trim() || d.descricao_banco || "Movimento do extrato",
            categoria_id: d.categoria_id,
            fornecedor_id: d.fornecedor_id,
            conta_id: params.contaId,
            observacoes: marca,
            competencia: d.data,
            ja_pago: true,
            pago_em: d.data,
          },
          parcelas: [{ vencimento: d.data, valor: Math.abs(d.valor) }],
          quem: params.quem ?? null,
          origem: "extrato",
          origemId: d.id,
        });
        resultado.criados += 1;
      }
    } catch (e) {
      const motivo = e instanceof Error ? e.message : String(e);
      const [a, m, dd] = d.data.split("-");
      resultado.problemas.push(`${dd}/${m}/${a} ${d.descricao_banco} (R$ ${Math.abs(d.valor).toFixed(2).replace(".", ",")}): ${/já foi lançada/i.test(motivo) ? "já estava conciliada" : motivo}`);
    }
  }
  return resultado;
}

/** O que o sistema já aprendeu: para a tela mostrar e deixar esquecer. */
export async function memoriaDosNomes(venueId: string): Promise<Lembranca[]> {
  const mapa = await historicoDeNomes(venueId);
  return [...mapa.values()].sort((a, b) => b.usos - a.usos || b.ultimo.localeCompare(a.ultimo));
}

/** Esquecer um nome: tira a marca dos lançamentos que a guardavam. */
export async function esquecerNome(venueId: string, chave: string): Promise<{ esquecidos: number }> {
  const { data, error } = await cliente()
    .from("fin_lancamentos")
    .select("id, observacoes")
    .eq("venue_id", venueId)
    .like("observacoes", `%${MARCA_DO_EXTRATO}%`)
    .limit(5000);
  if (error) throw new ErroDoFinanceiro(500, `Falha ao ler a memória: ${error.message}`);
  let esquecidos = 0;
  for (const l of (data ?? []) as { id: string; observacoes: string }[]) {
    const linhas = l.observacoes.split("\n");
    const ficam = linhas.filter((x) => !(x.startsWith(MARCA_DO_EXTRATO) && chaveDoNome(x.slice(MARCA_DO_EXTRATO.length)) === chave));
    if (ficam.length === linhas.length) continue;
    // O nome do banco continua legível; só sai do formato que a memória lê.
    const novas = [...ficam, ...linhas.filter((x) => !ficam.includes(x)).map((x) => `Banco: ${x.slice(MARCA_DO_EXTRATO.length)}`)];
    await cliente().from("fin_lancamentos").update({ observacoes: novas.join("\n") }).eq("venue_id", venueId).eq("id", l.id);
    esquecidos += 1;
  }
  return { esquecidos };
}
