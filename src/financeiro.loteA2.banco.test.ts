import { test, after } from "node:test";
import assert from "node:assert/strict";
import { postgrestFalso } from "./postgrestFalso.js";
import { garantirPadroes, salvarCadastro } from "./financeiro.js";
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
