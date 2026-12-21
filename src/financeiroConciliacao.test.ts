import { test } from "node:test";
import assert from "node:assert/strict";
import {
  chaveDoNome,
  conferirLinhas,
  fornecedorNaDescricao,
  lembrancasDoHistorico,
  lembrar,
  lerCsv,
  lerData,
  lerOfx,
  lerValorDoBanco,
  textoDoArquivo,
  MARCA_DO_EXTRATO,
  type LancamentoParaCasar,
} from "./financeiroConciliacao.js";

const OFX = `OFXHEADER:100
DATA:OFXSGML
<OFX><SIGNONMSGSRSV1><SONRS><FI><ORG>Banco do Brasil</ORG></FI></SONRS></SIGNONMSGSRSV1>
<BANKMSGSRSV1><STMTTRNRS><STMTRS><BANKTRANLIST>
<STMTTRN>
<TRNTYPE>DEBIT
<DTPOSTED>20261205120000[-3:BRT]
<TRNAMT>-1250.40
<FITID>2026120501
<MEMO>PIX ENVIADO AMBEV SA
</STMTTRN>
<STMTTRN>
<TRNTYPE>CREDIT
<DTPOSTED>20261206
<TRNAMT>3200.00
<FITID>2026120602
<NAME>STONE PAGAMENTOS
<MEMO>RECEBIMENTO VENDAS
</STMTTRN>
</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;

test("OFX: lê data, valor com sinal, nome e o FITID do banco", () => {
  const r = lerOfx(OFX);
  assert.equal(r.banco, "Banco do Brasil");
  assert.equal(r.linhas.length, 2);
  assert.deepEqual(
    r.linhas.map((l) => [l.data, l.valor, l.descricao, l.id]),
    [
      ["2026-12-05", -1250.4, "PIX ENVIADO AMBEV SA", "fit:2026120501"],
      ["2026-12-06", 3200, "STONE PAGAMENTOS RECEBIMENTO VENDAS", "fit:2026120602"],
    ],
  );
});

test("CSV com cabeçalho e coluna de valor com sinal (ponto e vírgula, vírgula decimal)", () => {
  const csv = "Extrato conta corrente\nData;Histórico;Documento;Valor;Saldo\n01/12/2026;SALDO ANTERIOR;;;1.000,00\n02/12/2026;PIX ENVIADO JOAO;123;-150,00;850,00\n03/12/2026;DEP DINHEIRO;;1.234,56;2.084,56";
  const r = lerCsv(csv);
  assert.deepEqual(r.linhas.map((l) => [l.data, l.descricao, l.valor]), [
    ["2026-12-02", "PIX ENVIADO JOAO", -150],
    ["2026-12-03", "DEP DINHEIRO", 1234.56],
  ]);
});

test("CSV com crédito e débito em colunas separadas", () => {
  const csv = "data,descrição,crédito,débito\n2026-12-02,Tarifa pacote,,32.90\n2026-12-03,TED recebida,500.00,";
  const r = lerCsv(csv);
  assert.deepEqual(r.linhas.map((l) => [l.data, l.valor]), [
    ["2026-12-02", -32.9],
    ["2026-12-03", 500],
  ]);
});

test("CSV sem cabeçalho: acha data e valor pela cara", () => {
  const r = lerCsv("05/12/26;COMPRA CARTAO ATACADAO;-89,90\n06/12/26;PIX RECEBIDO MARIA;45,00");
  assert.deepEqual(r.linhas.map((l) => [l.data, l.descricao, l.valor]), [
    ["2026-12-05", "COMPRA CARTAO ATACADAO", -89.9],
    ["2026-12-06", "PIX RECEBIDO MARIA", 45],
  ]);
});

test("CSV que não dá para entender avisa em vez de inventar", () => {
  const r = lerCsv("nome;idade\nana;30");
  assert.equal(r.linhas.length, 0);
  assert.match(r.avisos[0]!, /Não reconheci/);
});

test("dois movimentos iguais no mesmo dia viram duas linhas com ids diferentes", () => {
  const r = lerCsv("Data;Histórico;Valor\n02/12/2026;PIX ENVIADO JOAO;-50,00\n02/12/2026;PIX ENVIADO JOAO;-50,00");
  assert.equal(r.linhas.length, 2);
  assert.notEqual(r.linhas[0]!.id, r.linhas[1]!.id);
});

test("datas e valores do jeito que os bancos escrevem", () => {
  assert.equal(lerData("05/12/2026"), "2026-12-05");
  assert.equal(lerData("5/1/26"), "2026-01-05");
  assert.equal(lerData("20261205093000"), "2026-12-05");
  assert.equal(lerData("31/02/2026"), null);
  assert.equal(lerValorDoBanco("1.234,56 D"), -1234.56);
  assert.equal(lerValorDoBanco("R$ 10,00 C"), 10);
  assert.equal(lerValorDoBanco("(50,00)"), -50);
  assert.equal(lerValorDoBanco("150,00-"), -150);
});

test("arquivo em Latin-1 (banco antigo) é lido sem quebrar o acento", () => {
  assert.equal(textoDoArquivo(Buffer.from("Histórico", "latin1")), "Histórico");
  assert.equal(textoDoArquivo(Buffer.from("Histórico", "utf8")), "Histórico");
});

test("a chave do nome tira o que o banco repete em toda linha", () => {
  assert.equal(chaveDoNome("PIX ENVIADO 05/12 AMBEV S.A. 12.345.678/0001-90"), "ambev");
  assert.equal(chaveDoNome("Pix enviado - Ambev SA"), "ambev");
  assert.equal(chaveDoNome("COMPRA CARTAO DEB ATACADAO CUIABA"), "atacadao cuiaba");
  assert.equal(chaveDoNome("TED 123"), "");
});

const historico = [
  { tipo: "pagar", descricao: "Ambev - chopp", categoria_id: "cat-bebidas", fornecedor_id: "f-ambev", observacoes: `${MARCA_DO_EXTRATO}PIX ENVIADO AMBEV SA`, criado_em: "2026-11-01T10:00:00Z" },
  { tipo: "pagar", descricao: "Ambev", categoria_id: "cat-bebidas", fornecedor_id: "f-ambev", observacoes: `nota 123\n${MARCA_DO_EXTRATO}PIX ENVIADO 20/11 AMBEV S.A.`, criado_em: "2026-11-20T10:00:00Z" },
  { tipo: "pagar", descricao: "Energia", categoria_id: "cat-energia", fornecedor_id: null, observacoes: `${MARCA_DO_EXTRATO}PAGTO ENERGISA MT`, criado_em: "2026-11-10T10:00:00Z" },
  { tipo: "pagar", descricao: "Sem marca", categoria_id: "x", fornecedor_id: null, observacoes: "digitado à mão", criado_em: "2026-11-10T10:00:00Z" },
];

test("memória: o nome repetido conta os usos e guarda a escolha mais recente", () => {
  const m = lembrancasDoHistorico(historico);
  assert.equal(m.size, 2);
  const ambev = m.get("pagar|ambev")!;
  assert.equal(ambev.usos, 2);
  assert.equal(ambev.descricao, "Ambev");
  assert.equal(ambev.categoria_id, "cat-bebidas");
});

test("memória: acha o nome igual e o parecido; não confunde entrada com saída", () => {
  const m = lembrancasDoHistorico(historico);
  assert.equal(lembrar(chaveDoNome("PIX ENVIADO AMBEV S/A 999"), "pagar", m)?.fornecedor_id, "f-ambev");
  assert.equal(lembrar(chaveDoNome("DEB AUTOMATICO ENERGISA MT CONTA 11/26"), "pagar", m)?.categoria_id, "cat-energia");
  assert.equal(lembrar(chaveDoNome("PIX RECEBIDO AMBEV SA"), "receber", m), null);
  assert.equal(lembrar(chaveDoNome("PIX ENVIADO PADARIA"), "pagar", m), null);
});

test("fornecedor cadastrado aparece na descrição do banco", () => {
  const f = fornecedorNaDescricao("PIX ENVIADO FRIGORIFICO BOI BOM LTDA", [
    { id: "f1", nome: "Ambev" },
    { id: "f2", nome: "Frigorífico Boi Bom", categoria_id: "cat-carnes" },
  ]);
  assert.equal(f?.id, "f2");
});

function lanc(mudar: Partial<LancamentoParaCasar>): LancamentoParaCasar {
  return {
    id: "l1", tipo: "pagar", descricao: "Conta", vencimento: "2026-12-05", valor: 100, situacao: "aberto",
    pago_em: null, valor_pago: null, conta_id: null, origem: "manual", origem_id: null, fornecedor_id: null, categoria_id: null, pessoa: null,
    ...mudar,
  };
}

test("conferir: casa com a conta em aberto de mesmo valor e data perto, a mais perto primeiro", () => {
  const r = conferirLinhas({
    linhas: [{ id: "a", data: "2026-12-06", descricao: "PIX ENVIADO AMBEV SA", valor: -1250.4 }],
    contaId: "c1",
    lancamentos: [
      lanc({ id: "longe", valor: 1250.4, vencimento: "2026-12-18" }),
      lanc({ id: "perto", valor: 1250.4, vencimento: "2026-12-05" }),
      lanc({ id: "outro-valor", valor: 999, vencimento: "2026-12-06" }),
    ],
    memoria: new Map(),
    fornecedores: [],
  });
  assert.equal(r[0]!.situacao, "casou");
  assert.equal(r[0]!.lancamento?.id, "perto");
  assert.deepEqual(r[0]!.alternativas.map((l) => l.id), ["longe"]);
});

test("conferir: o que já foi pago nesta conta, ou já veio de extrato, aparece como conciliado", () => {
  const r = conferirLinhas({
    linhas: [
      { id: "a", data: "2026-12-06", descricao: "TARIFA", valor: -32.9 },
      { id: "fit:9", data: "2026-12-07", descricao: "PIX RECEBIDO", valor: 50 },
    ],
    contaId: "c1",
    lancamentos: [
      lanc({ id: "pago", situacao: "pago", pago_em: "2026-12-05", valor: 32.9, valor_pago: 32.9, conta_id: "c1" }),
      lanc({ id: "do-extrato", tipo: "receber", situacao: "pago", origem: "extrato", origem_id: "fit:9", valor: 50, conta_id: "c1" }),
    ],
    memoria: new Map(),
    fornecedores: [],
  });
  assert.deepEqual(r.map((l) => [l.situacao, l.lancamento?.id]), [
    ["conciliado", "pago"],
    ["conciliado", "do-extrato"],
  ]);
});

test("conferir: pago em OUTRA conta não conta como conciliado; uma conta não serve duas linhas", () => {
  const r = conferirLinhas({
    linhas: [
      { id: "a", data: "2026-12-05", descricao: "X", valor: -100 },
      { id: "b", data: "2026-12-05", descricao: "X", valor: -100 },
    ],
    contaId: "c1",
    lancamentos: [lanc({ id: "pago-outra", situacao: "pago", pago_em: "2026-12-05", valor_pago: 100, conta_id: "c2" }), lanc({ id: "aberto" })],
    memoria: new Map(),
    fornecedores: [],
  });
  assert.deepEqual(r.map((l) => l.situacao), ["casou", "novo"]);
});

test("conferir: linha nova vem com a sugestão da memória, ou do fornecedor cadastrado", () => {
  const memoria = lembrancasDoHistorico(historico);
  const r = conferirLinhas({
    linhas: [
      { id: "a", data: "2026-12-05", descricao: "PIX ENVIADO AMBEV SA", valor: -300 },
      { id: "b", data: "2026-12-05", descricao: "PIX ENVIADO FRIGORIFICO BOI BOM", valor: -400 },
      { id: "c", data: "2026-12-05", descricao: "PIX ENVIADO FULANO", valor: -10 },
    ],
    contaId: "c1",
    lancamentos: [],
    memoria,
    fornecedores: [{ id: "f2", nome: "Frigorífico Boi Bom", categoria_id: "cat-carnes" }],
  });
  assert.deepEqual(r.map((l) => [l.situacao, l.sugestao.fonte, l.sugestao.categoria_id]), [
    ["novo", "memoria", "cat-bebidas"],
    ["novo", "fornecedor", "cat-carnes"],
    ["novo", null, null],
  ]);
  assert.equal(r[0]!.sugestao.usos, 2);
});
