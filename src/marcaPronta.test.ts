import assert from "node:assert/strict";
import test from "node:test";
import {
  arquivosDoCorpo,
  bloqueioDoCorpo,
  callDoCorpo,
  caminhosDosArquivos,
  dataPorExtenso,
  ErroDoBriefing,
  etapaDoCorpo,
  hojeNaAgenda,
  idDoCliente,
  nomeDaPasta,
  nomeNoBalde,
  respostasDoCorpo,
  slugDaCasa,
  textoDaAnotacao,
  textoDoBriefing,
  validarBriefing,
} from "./marcaPronta.js";

const HOJE = "2026-12-08";
const completo = (extra: Record<string, unknown> = {}) => ({
  casa: "Bar do Zé",
  nome: "José Almeida",
  whatsapp: "(65) 99999-0000",
  ia: "ChatGPT",
  consentimento: true,
  ...extra,
});
const recusa = (acao: () => unknown, status: number, trecho: RegExp) =>
  assert.throws(acao, (e) => e instanceof ErroDoBriefing && e.status === status && trecho.test(e.message));

test("o nome da casa vira um pedaço de caminho sem acento, espaço nem ponto", () => {
  assert.equal(slugDaCasa("Bar do Zé & Cia."), "bar-do-ze-cia");
  assert.equal(slugDaCasa("  Açaí   da   Praça  "), "acai-da-praca");
  // Nome só de símbolo não pode virar pasta vazia.
  assert.equal(slugDaCasa("!!!"), "casa");
  // Barra e ponto-ponto não escapam da pasta.
  assert.equal(slugDaCasa("../../etc/passwd"), "etc-passwd");
  assert.ok(slugDaCasa("a".repeat(200)).length <= 40);
});

test("a pasta do cliente leva a data, a casa e o começo do id", () => {
  assert.equal(
    nomeDaPasta("Bar do Zé", "1a2b3c4d-0000-4000-8000-000000000000", HOJE),
    "2026-12-08-bar-do-ze-1a2b3c4d",
  );
});

test("hoje é a data de Cuiabá, não a do servidor em UTC", () => {
  // 02h UTC do dia 9 ainda é 22h do dia 8 em Cuiabá.
  assert.equal(hojeNaAgenda(new Date("2026-12-09T02:00:00Z")), "2026-12-08");
  assert.equal(hojeNaAgenda(new Date("2026-12-09T05:00:00Z")), "2026-12-09");
});

test("o arquivo é guardado com a ordem, o nome saneado e a extensão do TIPO", () => {
  assert.equal(nomeNoBalde(1, "Logo Final (2).PNG", "png"), "01-logo-final-2.png");
  // A extensão que vale é a do tipo, não a que veio no nome.
  assert.equal(nomeNoBalde(12, "foto.pdf", "jpg"), "12-foto.jpg");
  assert.equal(nomeNoBalde(3, "📷.jpg", "jpg"), "03-arquivo.jpg");
  assert.equal(nomeNoBalde(2, "../../segredo.png", "png"), "02-segredo.png");
});

test("as respostas são cortadas no tamanho do campo e campo estranho é ignorado", () => {
  const r = respostasDoCorpo({ casa: "  Bar   do Zé ", nome: "x".repeat(500), invasor: "drop table", cores: 12 });
  assert.equal(r.casa, "Bar do Zé");
  assert.equal(r.nome!.length, 60);
  assert.ok(!("invasor" in r));
  assert.ok(!("cores" in r));
});

test("a call precisa de dia e horário juntos, num dia que existe e ainda não passou", () => {
  assert.equal(callDoCorpo({}, HOJE), null);
  assert.deepEqual(callDoCorpo({ dia: "2026-12-10", horario: "T16" }, HOJE), { dia: "2026-12-10", horario: "T16" });
  recusa(() => callDoCorpo({ dia: "2026-12-10" }, HOJE), 400, /dia e horário/);
  recusa(() => callDoCorpo({ horario: "T10" }, HOJE), 400, /dia e horário/);
  recusa(() => callDoCorpo({ dia: "2026-12-10", horario: "T12" }, HOJE), 400, /desconhecido/);
  recusa(() => callDoCorpo({ dia: "2026-02-31", horario: "T10" }, HOJE), 400, /inválido/);
  recusa(() => callDoCorpo({ dia: "10/12/2026", horario: "T10" }, HOJE), 400, /inválido/);
  recusa(() => callDoCorpo({ dia: "2026-12-07", horario: "T10" }, HOJE), 400, /já passou/);
  recusa(() => callDoCorpo({ dia: "2027-06-01", horario: "T10" }, HOJE), 400, /longe demais/);
});

test("os arquivos são conferidos por tipo, tamanho e quantidade por gaveta", () => {
  const foto = { gaveta: "fotos", nome: "salao.jpg", tipo: "image/jpeg", tamanho: 2_000_000 };
  assert.deepEqual(arquivosDoCorpo({ arquivos: [foto] }), [foto]);
  assert.deepEqual(arquivosDoCorpo({}), []);
  recusa(() => arquivosDoCorpo({ arquivos: [{ ...foto, gaveta: "segredos" }] }), 400, /desconhecido/);
  recusa(() => arquivosDoCorpo({ arquivos: [{ ...foto, tipo: "application/x-msdownload" }] }), 400, /JPG, PNG/);
  recusa(() => arquivosDoCorpo({ arquivos: [{ ...foto, tamanho: 0 }] }), 400, /vazio/);
  recusa(() => arquivosDoCorpo({ arquivos: [{ ...foto, tamanho: 30 * 1024 * 1024 }] }), 400, /25 MB/);
  const logo = { gaveta: "logo", nome: "logo.png", tipo: "image/png", tamanho: 1000 };
  recusa(() => arquivosDoCorpo({ arquivos: [logo, logo, logo, logo] }), 400, /máximo é 3/);
});

test("sem casa, nome, IA ou autorização o briefing não entra", () => {
  assert.equal(validarBriefing(completo(), HOJE).respostas.casa, "Bar do Zé");
  recusa(() => validarBriefing(completo({ casa: " " }), HOJE), 400, /nome da casa/);
  recusa(() => validarBriefing(completo({ nome: "" }), HOJE), 400, /seu nome/);
  recusa(() => validarBriefing(completo({ whatsapp: "9999-0000" }), HOJE), 400, /WhatsApp, com DDD/);
  recusa(() => validarBriefing(completo({ ia: undefined }), HOJE), 400, /qual IA/);
  // Só `true` de verdade vale: "sim", 1 ou "true" não são a caixa marcada.
  recusa(() => validarBriefing(completo({ consentimento: "true" }), HOJE), 400, /autorização/);
  recusa(() => validarBriefing(completo({ consentimento: undefined }), HOJE), 400, /autorização/);
});

test("cada gaveta numera os seus arquivos e todos caem dentro da pasta", () => {
  const caminhos = caminhosDosArquivos("2026-12-08-bar-do-ze-1a2b3c4d", [
    { gaveta: "fotos", nome: "Salão.JPG", tipo: "image/jpeg", tamanho: 1 },
    { gaveta: "logo", nome: "logo.svg", tipo: "image/svg+xml", tamanho: 1 },
    { gaveta: "fotos", nome: "Salão.JPG", tipo: "image/jpeg", tamanho: 1 },
  ]).map((a) => a.caminho);
  assert.deepEqual(caminhos, [
    "2026-12-08-bar-do-ze-1a2b3c4d/fotos/01-salao.jpg",
    "2026-12-08-bar-do-ze-1a2b3c4d/logo/01-logo.svg",
    // Dois arquivos de mesmo nome não se atropelam.
    "2026-12-08-bar-do-ze-1a2b3c4d/fotos/02-salao.jpg",
  ]);
});

test("a data da call sai por extenso, do jeito que vai para a tela", () => {
  assert.equal(dataPorExtenso("2026-12-10"), "quinta, 10/12");
  assert.equal(dataPorExtenso("2026-12-13"), "domingo, 13/12");
});

test("o briefing.txt traz a call, as respostas respondidas e os arquivos previstos", () => {
  const pasta = "2026-12-08-bar-do-ze-1a2b3c4d";
  const texto = textoDoBriefing({
    pasta,
    recebidoEm: "08/12/2026, 07:40",
    respostas: { casa: "Bar do Zé", nome: "José", ia: "Claude", cores: "vermelho e amarelo" },
    call: { dia: "2026-12-10", horario: "T10" },
    caminhos: [`${pasta}/logo/01-logo.png`],
  });
  assert.match(texto, /Call: quinta, 10\/12, das 10h às 12h \(horário de Cuiabá\)/);
  assert.match(texto, /Casa: Bar do Zé\n/);
  assert.match(texto, /Cores: vermelho e amarelo\n/);
  // Campo não respondido não vira linha vazia.
  assert.ok(!texto.includes("Instagram:"));
  assert.match(texto, / {2}logo\/01-logo\.png\n/);

  const semNada = textoDoBriefing({ pasta, recebidoEm: "x", respostas: { casa: "A" }, call: null, caminhos: [] });
  assert.match(semNada, /Call: nenhum horário escolhido/);
  assert.match(semNada, /Nenhum arquivo enviado pelo formulário\./);
});

// ---------- Administração ----------

test("a etapa do cliente só aceita as quatro que a tela conhece", () => {
  assert.equal(etapaDoCorpo("call_feita"), "call_feita");
  assert.equal(etapaDoCorpo(" entregue "), "entregue");
  recusa(() => etapaDoCorpo("cancelado"), 400, /desconhecida/);
  recusa(() => etapaDoCorpo(undefined), 400, /desconhecida/);
});

test("a anotação guarda as quebras de linha e recusa o vazio e o exagero", () => {
  assert.equal(textoDaAnotacao("  Call feita.\r\n\r\n\r\n\r\nFaltou o logo em vetor.  "), "Call feita.\n\nFaltou o logo em vetor.");
  recusa(() => textoDaAnotacao("   \n "), 400, /Escreva/);
  recusa(() => textoDaAnotacao(42), 400, /Escreva/);
  recusa(() => textoDaAnotacao("x".repeat(4001)), 400, /4\.000/);
});

test("o bloqueio da agenda pede um dia de verdade e diz se fecha ou abre", () => {
  assert.deepEqual(bloqueioDoCorpo({ dia: "2026-12-25", fechado: true, motivo: "  Natal " }), {
    dia: "2026-12-25",
    horario: "",
    fechado: true,
    motivo: "Natal",
  });
  assert.deepEqual(bloqueioDoCorpo({ dia: "2026-12-24", horario: "T16", fechado: false }), {
    dia: "2026-12-24",
    horario: "T16",
    fechado: false,
    motivo: null,
  });
  recusa(() => bloqueioDoCorpo({ dia: "2026-02-30", fechado: true }), 400, /Dia inválido/);
  recusa(() => bloqueioDoCorpo({ dia: "2026-12-24", horario: "T14", fechado: true }), 400, /Horário desconhecido/);
  // "true" em texto não é a decisão de fechar.
  recusa(() => bloqueioDoCorpo({ dia: "2026-12-24", fechado: "true" }), 400, /fechar ou abrir/);
});

test("id que não é uuid é cliente que não existe, não erro de banco", () => {
  assert.equal(idDoCliente("1A2B3C4D-0000-4000-8000-000000000000"), "1a2b3c4d-0000-4000-8000-000000000000");
  recusa(() => idDoCliente("agenda"), 404, /não encontrado/);
  recusa(() => idDoCliente("1 or 1=1"), 404, /não encontrado/);
});
