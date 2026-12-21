import { test, after } from "node:test";
import assert from "node:assert/strict";
import { postgrestFalso } from "./postgrestFalso.js";
import { baixarLancamento, criarLancamentos, editarLancamento, garantirPadroes, salvarCadastro, transferir } from "./financeiro.js";
import { confirmarConciliacao } from "./financeiroConciliacao.js";
import { hojeNaCasa } from "./fuso.js";

// Lote A.2 com um PostgREST de mentira (localhost): prova o que é gravado,
// e o que NÃO é, sem tocar em banco nenhum.
const banco = await postgrestFalso({});
after(() => banco.fechar());

test("A.2 1: o caixa criado sozinho vai para o banco com o dia da casa (não depende do current_date)", async () => {
  await garantirPadroes("casa-1", "America/Cuiaba");
  const [criacao] = banco.gravacoes("fin_contas");
  assert.equal((criacao!.corpo as { saldo_inicial_em: string }).saldo_inicial_em, hojeNaCasa("America/Cuiaba"));
});

test("A.2 1: conta nova sem dia do saldo vai com o dia da casa", async () => {
  await salvarCadastro({ venueId: "casa-1", qual: "contas", campos: { nome: "Itaú", saldo_inicial: "0" }, timezone: "America/Cuiaba" });
  const ultima = banco.gravacoes("fin_contas").at(-1)!;
  assert.equal((ultima.corpo as { saldo_inicial_em: string }).saldo_inicial_em, hojeNaCasa("America/Cuiaba"));
});

// ------------------------------------------------------------
// Item 2 — movimento antes da abertura da conta
// Cenário da revisão: hoje 20/12, "Caixa da casa" com R$ 0 a partir de
// 21/12, pagamento de R$ 350 feito em 20/12.
// ------------------------------------------------------------
const CASA = "casa-2";
const CAIXA = "00000000-0000-4000-8000-000000000001";
const ITAU = "00000000-0000-4000-8000-000000000002";
const L1 = "00000000-0000-4000-8000-000000000011";
const L2 = "00000000-0000-4000-8000-000000000012";
const L3 = "00000000-0000-4000-8000-000000000013";
(banco.tabelas.fin_contas ??= []).push(
  { id: CAIXA, venue_id: CASA, nome: "Caixa da casa", saldo_inicial: 0, saldo_inicial_em: "2026-12-21", ativo: true },
  { id: ITAU, venue_id: CASA, nome: "Itaú", saldo_inicial: 1000, saldo_inicial_em: "2026-12-01", ativo: true },
);
const conta = (id: string, extra: Record<string, unknown> = {}) => ({
  id, venue_id: CASA, tipo: "pagar", descricao: "Gelo", valor: 350, situacao: "aberto", vencimento: "2026-12-20", competencia: "2026-12-20",
  conta_id: null, forma_id: null, grupo_id: null, parcela: null, juros: 0, desconto: 0, ...extra,
});
(banco.tabelas.fin_lancamentos ??= []).push(conta(L1), conta(L2), conta(L3, { situacao: "pago", pago_em: "2026-12-20", valor_pago: 350, conta_id: ITAU }));
const recusa = (codigo: string) => (e: unknown) => {
  assert.equal((e as { status: number }).status, 409);
  assert.equal((e as { codigo: string }).codigo, codigo);
  assert.match((e as Error).message, /Caixa da casa começa em 21\/12/);
  return true;
};

test("A.2 2: baixa em 20/12 no caixa que começa em 21/12 é recusada antes de gravar", async () => {
  const antes = banco.gravacoes("fin_lancamentos").length;
  await assert.rejects(baixarLancamento({ venueId: CASA, id: L1, campos: { pago_em: "2026-12-20", conta_id: CAIXA } }), recusa("antes_da_abertura"));
  assert.equal(banco.gravacoes("fin_lancamentos").length, antes);
});

test("A.2 2: confirmada (o saldo inicial já inclui esse pagamento), a baixa grava", async () => {
  await baixarLancamento({ venueId: CASA, id: L2, campos: { pago_em: "2026-12-20", conta_id: CAIXA, confirmar_antes_da_abertura: true } });
  assert.equal(banco.tabelas.fin_lancamentos!.find((l) => l.id === L2)!.situacao, "pago");
});

test("A.2 2: pagamento na hora recusado não deixa conta em aberto para trás", async () => {
  const antes = banco.gravacoes("fin_lancamentos").length;
  await assert.rejects(
    criarLancamentos({ venueId: CASA, tipo: "pagar", campos: { descricao: "Gelo", conta_id: CAIXA, ja_pago: true, pago_em: "2026-12-20" }, parcelas: [{ vencimento: "2026-12-20", valor: 350 }] }),
    recusa("antes_da_abertura"),
  );
  assert.equal(banco.gravacoes("fin_lancamentos").length, antes);
});

test("A.2 2: pagamento na hora sem conta é recusado antes de gravar (antes, ficava em aberto)", async () => {
  const antes = banco.gravacoes("fin_lancamentos").length;
  await assert.rejects(
    criarLancamentos({ venueId: CASA, tipo: "pagar", campos: { descricao: "Gelo", ja_pago: true, pago_em: "2026-12-20" }, parcelas: [{ vencimento: "2026-12-20", valor: 350 }] }),
    /Escolha de qual conta/,
  );
  assert.equal(banco.gravacoes("fin_lancamentos").length, antes);
});

test("A.2 2: transferência confere as duas contas antes de gravar", async () => {
  const antes = banco.gravacoes("fin_transferencias").length;
  await assert.rejects(
    transferir({ venueId: CASA, timezone: "America/Cuiaba", campos: { de_conta_id: ITAU, para_conta_id: CAIXA, valor: "500", dia: "2026-12-20" } }),
    recusa("antes_da_abertura"),
  );
  assert.equal(banco.gravacoes("fin_transferencias").length, antes);
  await transferir({ venueId: CASA, timezone: "America/Cuiaba", campos: { de_conta_id: ITAU, para_conta_id: CAIXA, valor: "500", dia: "2026-12-21" } });
  assert.equal(banco.gravacoes("fin_transferencias").length, antes + 1);
});

test("A.2 2: mudar a conta de um pagamento já feito também é conferido", async () => {
  const antes = banco.gravacoes("fin_lancamentos").length;
  await assert.rejects(editarLancamento({ venueId: CASA, id: L3, campos: { conta_id: CAIXA } }), recusa("antes_da_abertura"));
  assert.equal(banco.gravacoes("fin_lancamentos").length, antes);
});

test("A.2 2: na conciliação, a linha anterior à abertura volta como problema e não é gravada", async () => {
  const antes = banco.gravacoes("fin_lancamentos").length;
  const r = await confirmarConciliacao({
    venueId: CASA, contaId: CAIXA, timezone: "America/Cuiaba",
    decisoes: [{ id: "x1", data: "2026-12-20", valor: -350, descricao_banco: "PIX GELO", acao: "criar" }],
  });
  assert.equal(r.criados, 0);
  assert.equal(r.problemas.length, 1);
  assert.match(r.problemas[0]!, /Caixa da casa começa em 21\/12/);
  assert.equal(banco.gravacoes("fin_lancamentos").length, antes);
});
