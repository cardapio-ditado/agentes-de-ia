import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { escolherJidConhecido, textoPodeSairPeloOficial, variacoesDoTelefone } from "./notifications.js";

// Casos reais do Ditado (28/12/2026): o aviso de reserva nova ao gestor
// falhava desde 01/12 e a confirmação ao cliente desde 02/12.

describe("escolherJidConhecido — o endereço que o conector (WhatsApp Web) usa", () => {
  const candidatos = variacoesDoTelefone("5565981382139");

  it("ignora a conversa do número oficial (só dígitos) e fica com o jid do conector", () => {
    // A conversa com o Zé (número oficial) é a mais recente e guarda só os
    // dígitos. Passada ao conector, quebrava com "jidDecode(...) undefined".
    const conversas = [
      { external_id: "5565981382139", metadata: { contato: "+5565981382139" } },
      { external_id: "123456789012345@lid", metadata: { contato: "+5565981382139" } },
    ];
    assert.equal(escolherJidConhecido(conversas, candidatos), "123456789012345@lid");
  });

  it("só a conversa do oficial: não há endereço conhecido (o conector descobre sozinho)", () => {
    assert.equal(escolherJidConhecido([{ external_id: "5565981382139", metadata: {} }], candidatos), null);
  });

  it("jid clássico continua valendo, com ou sem o nono dígito", () => {
    assert.equal(escolherJidConhecido([{ external_id: "556581382139@s.whatsapp.net", metadata: {} }], candidatos), "556581382139@s.whatsapp.net");
  });
});

describe("textoPodeSairPeloOficial — a janela de 24 h da Meta", () => {
  const agora = new Date("2026-12-27T23:46:00-04:00");

  it("cliente que nunca escreveu para o número oficial (reservou pelo link): não vai pelo oficial", () => {
    assert.equal(textoPodeSairPeloOficial(null, agora), false);
  });

  it("escreveu há mais de 24 h: fora da janela", () => {
    assert.equal(textoPodeSairPeloOficial(new Date("2026-12-26T23:00:00-04:00"), agora), false);
  });

  it("escreveu há pouco: dentro da janela, pode ir pelo oficial", () => {
    assert.equal(textoPodeSairPeloOficial(new Date("2026-12-27T20:00:00-04:00"), agora), true);
  });
});
