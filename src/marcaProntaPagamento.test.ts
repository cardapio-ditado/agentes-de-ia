import assert from "node:assert/strict";
import test from "node:test";
import { ErroDoBriefing } from "./marcaPronta.js";
import {
  Asaas,
  cpfValido,
  documentoDoCorpo,
  lerAviso,
  pagamentoAtivo,
  pagamentoEmTeste,
  pedidoDoCorpo,
  statusDoAsaas,
  tokenDoAvisoConfere,
  valorDaCall,
} from "./marcaProntaPagamento.js";

const recusa = (acao: () => unknown, status: number, trecho: RegExp) =>
  assert.throws(acao, (e) => e instanceof ErroDoBriefing && e.status === status && trecho.test(e.message));

// CPF de teste que passa nos dígitos verificadores (não é de ninguém).
const CPF = "52998224725";

test("o preço vem da configuração e nunca fica zerado ou negativo", () => {
  assert.equal(valorDaCall({}), 497);
  assert.equal(valorDaCall({ MARCA_PRONTA_VALOR: "797" }), 797);
  assert.equal(valorDaCall({ MARCA_PRONTA_VALOR: "497,90" }), 497.9);
  assert.equal(valorDaCall({ MARCA_PRONTA_VALOR: "0" }), 497);
  assert.equal(valorDaCall({ MARCA_PRONTA_VALOR: "-10" }), 497);
  assert.equal(valorDaCall({ MARCA_PRONTA_VALOR: "grátis" }), 497);
});

test("sem a chave do Asaas o pagamento pelo site fica desligado", () => {
  assert.equal(pagamentoAtivo({}), false);
  assert.equal(pagamentoAtivo({ ASAAS_API_KEY: "   " }), false);
  assert.equal(pagamentoAtivo({ ASAAS_API_KEY: "chave" }), true);
  recusa(() => Asaas.doAmbiente({}), 503, /ainda não está ligado/);
});

test("chave de sandbox é modo de teste: só a de produção abre o pagamento ao público", () => {
  assert.equal(pagamentoEmTeste({}), false);
  assert.equal(pagamentoEmTeste({ ASAAS_API_KEY: "chave" }), true);
  assert.equal(pagamentoEmTeste({ ASAAS_API_KEY: "chave", ASAAS_AMBIENTE: "sandbox" }), true);
  assert.equal(pagamentoEmTeste({ ASAAS_API_KEY: "chave", ASAAS_AMBIENTE: "producao" }), false);
});

test("CPF só passa com os dois dígitos verificadores certos", () => {
  assert.equal(cpfValido(CPF), true);
  assert.equal(cpfValido("52998224724"), false);
  assert.equal(cpfValido("11111111111"), false);
  assert.equal(cpfValido("5299822472"), false);
});

test("o documento aceita CPF com pontuação e CNPJ (inclusive o de letra)", () => {
  assert.equal(documentoDoCorpo("529.982.247-25"), CPF);
  assert.equal(documentoDoCorpo("12.061.357/0001-69"), "12061357000169");
  assert.equal(documentoDoCorpo("12.abc.345/01de-35"), "12ABC34501DE35");
  recusa(() => documentoDoCorpo("529.982.247-24"), 400, /CPF ou CNPJ/);
  recusa(() => documentoDoCorpo("123"), 400, /CPF ou CNPJ/);
  recusa(() => documentoDoCorpo(undefined), 400, /CPF ou CNPJ/);
});

test("o pedido pede nome, WhatsApp com DDD, documento e a forma", () => {
  const ok = { nome: " José  Almeida ", documento: CPF, whatsapp: "(65) 99999-0000", forma: "pix" };
  assert.deepEqual(pedidoDoCorpo(ok), { nome: "José Almeida", documento: CPF, whatsapp: "(65) 99999-0000", email: null, forma: "pix" });
  assert.equal(pedidoDoCorpo({ ...ok, email: " Ze@Bar.com ", forma: "cartao" }).email, "ze@bar.com");
  recusa(() => pedidoDoCorpo({ ...ok, nome: "Zé" }), 400, /nome completo/);
  recusa(() => pedidoDoCorpo({ ...ok, whatsapp: "9999-0000" }), 400, /WhatsApp/);
  recusa(() => pedidoDoCorpo({ ...ok, email: "ze@bar" }), 400, /e-mail/);
  recusa(() => pedidoDoCorpo({ ...ok, forma: "boleto" }), 400, /Pix ou cartão/);
  // O preço não vem do navegador: campo "valor" no corpo é ignorado.
  assert.ok(!("valor" in pedidoDoCorpo({ ...ok, valor: 1 })));
});

test("o estado do Asaas vira o daqui, e o desconhecido fica pendente", () => {
  assert.equal(statusDoAsaas("RECEIVED"), "aprovado");
  assert.equal(statusDoAsaas("CONFIRMED"), "aprovado");
  assert.equal(statusDoAsaas("PENDING"), "pendente");
  assert.equal(statusDoAsaas("OVERDUE"), "cancelado");
  assert.equal(statusDoAsaas("REFUNDED"), "estornado");
  assert.equal(statusDoAsaas("ALGO_NOVO"), "pendente");
  assert.equal(statusDoAsaas(undefined), "pendente");
});

test("o token do webhook confere só se for igual, e vazio nunca confere", () => {
  assert.equal(tokenDoAvisoConfere("segredo-123", "segredo-123"), true);
  assert.equal(tokenDoAvisoConfere("segredo-124", "segredo-123"), false);
  assert.equal(tokenDoAvisoConfere("segredo", "segredo-123"), false);
  assert.equal(tokenDoAvisoConfere("", ""), false);
  assert.equal(tokenDoAvisoConfere("qualquer", ""), false);
});

test("do aviso só interessa pagamento que entrou ou voltou", () => {
  assert.deepEqual(lerAviso(JSON.stringify({ id: "evt_1", event: "PAYMENT_RECEIVED", payment: { id: "pay_9" } })), {
    eventoId: "evt_1",
    tipo: "PAYMENT_RECEIVED",
    cobrancaId: "pay_9",
  });
  assert.equal(lerAviso(JSON.stringify({ id: "evt_2", event: "PAYMENT_CREATED", payment: { id: "pay_9" } })).cobrancaId, null);
  assert.equal(lerAviso(JSON.stringify({ id: "evt_3", event: "PAYMENT_REFUNDED", payment: { id: "pay_9" } })).cobrancaId, "pay_9");
  // Sem id de evento, a chave vira tipo + cobrança; corpo quebrado não derruba.
  assert.equal(lerAviso(JSON.stringify({ event: "PAYMENT_CONFIRMED", payment: { id: "pay_7" } })).eventoId, "PAYMENT_CONFIRMED:pay_7");
  assert.deepEqual(lerAviso("isto não é json"), { eventoId: ":?", tipo: "", cobrancaId: null });
});

// ---------- As chamadas ao Asaas, com um Asaas de mentira ----------

type Chamada = { metodo: string; url: string; chave: string | null; corpo: Record<string, unknown> | null };

function asaasDeMentira(respostas: Record<string, { status?: number; corpo: unknown }>) {
  const chamadas: Chamada[] = [];
  const buscar = (async (entrada: string | URL | Request, init?: RequestInit) => {
    const url = String(entrada);
    const metodo = init?.method ?? "GET";
    chamadas.push({
      metodo,
      url,
      chave: new Headers(init?.headers).get("access_token"),
      corpo: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null,
    });
    const chave = Object.keys(respostas).find((k) => `${metodo} ${url}`.includes(k));
    const r = chave ? respostas[chave]! : { status: 404, corpo: { errors: [{ description: "não encontrado" }] } };
    return new Response(JSON.stringify(r.corpo), { status: r.status ?? 200 });
  }) as typeof fetch;
  return { chamadas, asaas: new Asaas("chave-secreta", "https://asaas.teste/v3", buscar) };
}

const pedido = { nome: "José Almeida", documento: CPF, whatsapp: "65999990000", email: null, forma: "pix" as const };

test("cliente novo é criado sem aviso do Asaas, e a cobrança leva a referência do pedido", async () => {
  const { asaas, chamadas } = asaasDeMentira({
    "GET https://asaas.teste/v3/customers": { corpo: { data: [] } },
    "POST https://asaas.teste/v3/customers": { corpo: { id: "cus_1" } },
    "POST https://asaas.teste/v3/payments": { corpo: { id: "pay_1", status: "PENDING", value: 497, externalReference: "marca-pronta:abc", invoiceUrl: "https://asaas.teste/i/1" } },
    "/payments/pay_1/pixQrCode": { corpo: { payload: "00020126...6304ABCD" } },
  });
  const cobranca = await asaas.criarCobranca({ pedido, pedidoId: "abc", valor: 497, hoje: "2026-12-08" });

  assert.deepEqual(cobranca, { id: "pay_1", status: "pendente", referencia: "marca-pronta:abc", valor: 497, link: "https://asaas.teste/i/1" });
  assert.ok(chamadas.every((c) => c.chave === "chave-secreta"));
  assert.match(chamadas[0]!.url, /customers\?cpfCnpj=52998224725&limit=1$/);
  assert.deepEqual(chamadas[1]!.corpo, { name: "José Almeida", cpfCnpj: CPF, notificationDisabled: true });
  assert.deepEqual(chamadas[2]!.corpo, {
    customer: "cus_1",
    billingType: "PIX",
    value: 497,
    dueDate: "2026-12-08",
    description: "Call Marca Pronta",
    externalReference: "marca-pronta:abc",
  });
  assert.equal(await asaas.copiaEColaDoPix("pay_1"), "00020126...6304ABCD");
});

test("cliente que já existe no Asaas é reaproveitado, e cartão vira CREDIT_CARD", async () => {
  const { asaas, chamadas } = asaasDeMentira({
    "GET https://asaas.teste/v3/customers": { corpo: { data: [{ id: "cus_velho" }] } },
    "POST https://asaas.teste/v3/payments": { corpo: { id: "pay_2", status: "PENDING", value: 497, invoiceUrl: "https://asaas.teste/i/2" } },
  });
  const cobranca = await asaas.criarCobranca({ pedido: { ...pedido, forma: "cartao" }, pedidoId: "abc", valor: 497, hoje: "2026-12-08" });
  assert.equal(chamadas.length, 2);
  assert.equal(chamadas[1]!.corpo!.customer, "cus_velho");
  assert.equal(chamadas[1]!.corpo!.billingType, "CREDIT_CARD");
  assert.equal(cobranca.link, "https://asaas.teste/i/2");
});

test("erro do Asaas sobe com a frase dele, e cobrança que não existe é null", async () => {
  const { asaas } = asaasDeMentira({
    "GET https://asaas.teste/v3/customers": { status: 400, corpo: { errors: [{ description: "O CPF ou CNPJ informado é inválido." }] } },
    "/payments/pay_ok": { corpo: { id: "pay_ok", status: "RECEIVED", value: 497, externalReference: "marca-pronta:abc" } },
  });
  await assert.rejects(() => asaas.criarCobranca({ pedido, pedidoId: "abc", valor: 497, hoje: "2026-12-08" }), /Asaas 400: O CPF ou CNPJ informado é inválido\./);
  assert.equal(await asaas.consultar("pay_sumiu"), null);
  assert.equal((await asaas.consultar("pay_ok"))?.status, "aprovado");
});
