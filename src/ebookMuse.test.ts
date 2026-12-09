import assert from "node:assert/strict";
import { createCipheriv, randomBytes } from "node:crypto";
import test from "node:test";
import { arquivosDosItens, decifrar, pedidoDoEbook, totalDosItens } from "./ebookMuse.js";

const base = { nome: "Ana Souza", email: "ana@bar.com", forma: "pix", documento: "529.982.247-25" };

test("o pedido sempre leva o ebook; extras só os conhecidos, sem repetir", () => {
  assert.deepEqual(pedidoDoEbook(base).itens, ["ebook"]);
  assert.deepEqual(pedidoDoEbook({ ...base, extras: ["calendario", "pedidos", "pedidos", "ebook", "brinde"] }).itens, ["ebook", "pedidos", "calendario"]);
});

test("o pedido exige nome, e-mail, forma e documento válidos", () => {
  assert.throws(() => pedidoDoEbook({ ...base, nome: "A" }), /nome/);
  assert.throws(() => pedidoDoEbook({ ...base, email: "ana" }), /e-mail/);
  assert.throws(() => pedidoDoEbook({ ...base, forma: "boleto" }), /Pix ou cartão/);
  assert.throws(() => pedidoDoEbook({ ...base, documento: "111.111.111-11" }), /CPF/);
});

test("o total vem do servidor: 19 do ebook mais os extras", () => {
  assert.equal(totalDosItens(["ebook"]), 19);
  assert.equal(totalDosItens(["ebook", "pedidos", "kit", "calendario"]), 49);
});

test("o kit libera dois arquivos; o pedido só os dos seus itens", () => {
  assert.deepEqual(arquivosDosItens(["ebook", "kit"]).map((a) => a.id), ["ebook", "checklists", "planilha"]);
});

test("decifra o formato de entregaveis/ e recusa chave errada", () => {
  const chave = randomBytes(32);
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", chave, iv);
  const corpo = Buffer.concat([c.update(Buffer.from("conteudo do pdf")), c.final()]);
  const arquivo = Buffer.concat([iv, c.getAuthTag(), corpo]);
  assert.equal(decifrar(arquivo, chave.toString("hex")).toString(), "conteudo do pdf");
  assert.throws(() => decifrar(arquivo, randomBytes(32).toString("hex")));
});
