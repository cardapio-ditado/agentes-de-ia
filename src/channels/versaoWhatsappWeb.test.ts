import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { esquecerVersaoGuardada, lerVersao, VERSAO_DE_RESERVA, versaoDoWhatsappWeb } from "./versaoWhatsappWeb.js";

type Perguntar = NonNullable<Parameters<typeof versaoDoWhatsappWeb>[0]>["perguntar"];

function respondendo(version: [number, number, number], isLatest = true): Perguntar {
  return (async () => ({ version, isLatest })) as unknown as Perguntar;
}

afterEach(() => {
  esquecerVersaoGuardada();
  delete process.env.WHATSAPP_WEB_VERSAO;
});

describe("lerVersao", () => {
  it("lê 2.3000.N e recusa o resto", () => {
    assert.deepEqual(lerVersao("2.3000.1056491763"), [2, 3000, 1056491763]);
    assert.equal(lerVersao("2.3000"), null);
    assert.equal(lerVersao("2.3000.abc"), null);
    assert.equal(lerVersao(""), null);
    assert.equal(lerVersao(undefined), null);
  });
});

describe("versaoDoWhatsappWeb", () => {
  it("usa a versão que o WhatsApp Web informa", async () => {
    assert.deepEqual(await versaoDoWhatsappWeb({ perguntar: respondendo([2, 3000, 1099999999]) }), [2, 3000, 1099999999]);
  });

  it("sem resposta atual, usa a reserva — nunca a versão velha do pacote", async () => {
    assert.deepEqual(await versaoDoWhatsappWeb({ perguntar: respondendo([2, 3000, 1043857760], false) }), VERSAO_DE_RESERVA);
    const falhando = (async () => {
      throw new Error("rede");
    }) as unknown as Perguntar;
    assert.deepEqual(await versaoDoWhatsappWeb({ perguntar: falhando }), VERSAO_DE_RESERVA);
  });

  it("guarda por um tempo e pergunta de novo quando forçado", async () => {
    await versaoDoWhatsappWeb({ agora: 0, perguntar: respondendo([2, 3000, 1]) });
    assert.deepEqual(await versaoDoWhatsappWeb({ agora: 1000, perguntar: respondendo([2, 3000, 2]) }), [2, 3000, 1]);
    assert.deepEqual(await versaoDoWhatsappWeb({ agora: 2000, forcarNova: true, perguntar: respondendo([2, 3000, 2]) }), [2, 3000, 2]);
  });

  it("a variável do .env manda em tudo", async () => {
    process.env.WHATSAPP_WEB_VERSAO = "2.3000.123";
    assert.deepEqual(await versaoDoWhatsappWeb({ perguntar: respondendo([2, 3000, 9]) }), [2, 3000, 123]);
  });
});
