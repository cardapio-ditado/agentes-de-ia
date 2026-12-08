import assert from "node:assert/strict";
import test from "node:test";
import { diasAtras, ehRobo, resumoDoFunil, visitaDoCorpo } from "./marcaProntaVisitas.js";

test("o aviso de visita só vale para página conhecida; origem estranha vira 'outro'", () => {
  assert.deepEqual(visitaDoCorpo({ pagina: "marca", origem: "direct" }), { pagina: "marca", origem: "direct" });
  assert.deepEqual(visitaDoCorpo({ pagina: "pagar", origem: "tiktok" }), { pagina: "pagar", origem: "outro" });
  assert.deepEqual(visitaDoCorpo({ pagina: "pagar" }), { pagina: "pagar", origem: "outro" });
  assert.equal(visitaDoCorpo({ pagina: "admin", origem: "direct" }), null);
  assert.equal(visitaDoCorpo({}), null);
});

test("robô e prévia de link não contam; o navegador de dentro do Instagram conta", () => {
  assert.equal(ehRobo(""), true);
  assert.equal(ehRobo("Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)"), true);
  assert.equal(ehRobo("WhatsApp/2.23.20.0 A"), true);
  assert.equal(ehRobo("facebookexternalhit/1.1"), true);
  assert.equal(ehRobo("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Instagram 350.0.0.0"), false);
  assert.equal(ehRobo("Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36"), false);
});

test("dias atrás atravessa mês e ano", () => {
  assert.equal(diasAtras("2026-12-08", 6), "2026-12-02");
  assert.equal(diasAtras("2027-01-02", 6), "2026-12-27");
});

test("o funil separa hoje dos sete dias e soma as origens da página de venda", () => {
  const visitas = [
    { dia: "2026-12-08", pagina: "marca", origem: "direct", total: 7 },
    { dia: "2026-12-08", pagina: "marca", origem: "instagram", total: 3 },
    { dia: "2026-12-08", pagina: "pagar", origem: "direct", total: 2 },
    { dia: "2026-12-05", pagina: "marca", origem: "instagram", total: 10 },
    { dia: "2026-12-01", pagina: "marca", origem: "direct", total: 99 }, // fora dos sete dias
  ];
  const pedidos = [
    { criado_em: "2026-12-08T18:48:00Z", status: "pago" },
    { criado_em: "2026-12-08T16:33:00Z", status: "cancelado" },
    { criado_em: "2026-12-09T02:30:00Z", status: "pendente" }, // 22h30 do dia 8 em Cuiabá
    { criado_em: "2026-12-04T15:00:00Z", status: "pago" },
  ];
  const briefings = [{ criado_em: "2026-12-08T19:00:00Z" }, { criado_em: "2026-12-03T12:00:00Z" }];
  const funil = resumoDoFunil(visitas, pedidos, briefings, "2026-12-08");
  assert.deepEqual(funil.hoje, { pagina: 10, pagamento: 2, cobrancas: 3, pagos: 1, formularios: 1 });
  assert.deepEqual(funil.semana, { pagina: 20, pagamento: 2, cobrancas: 4, pagos: 2, formularios: 2 });
  assert.deepEqual(funil.origens, [
    { origem: "instagram", total: 13 },
    { origem: "direct", total: 7 },
  ]);
});
