import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as servidor from "./dinheiro.js";
// O mesmo arquivo que o navegador carrega: as duas regras não podem divergir.
import * as navegador from "../public/js/dinheiro.js";

const CASOS = JSON.parse(readFileSync(new URL("./dinheiro.casos.json", import.meta.url), "utf8")) as {
  dinheiro: [string, number | null][];
  numeros: [number, number][];
  taxa: [string, number | null][];
};

const confere = (obtido: number, esperado: number | null, entrada: unknown, onde: string) => {
  if (esperado === null) assert.ok(Number.isNaN(obtido), `${onde}: "${String(entrada)}" devia ser recusado, deu ${obtido}`);
  else assert.equal(obtido, esperado, `${onde}: "${String(entrada)}"`);
};

for (const [nome, lado] of [["servidor", servidor], ["navegador", navegador]] as const) {
  test(`dinheiro em pt-BR (${nome})`, () => {
    for (const [entrada, esperado] of CASOS.dinheiro) confere(lado.lerDinheiro(entrada), esperado, entrada, nome);
    for (const [entrada, esperado] of CASOS.numeros) confere(lado.lerDinheiro(entrada), esperado, entrada, nome);
    assert.ok(Number.isNaN(lado.lerDinheiro(Number.NaN)));
    assert.ok(Number.isNaN(lado.lerDinheiro(null)));
  });
  test(`taxa em % (${nome})`, () => {
    for (const [entrada, esperado] of CASOS.taxa) confere(lado.lerTaxa(entrada), esperado, entrada, nome);
  });
}

test("o campo mostra o valor em reais, com milhar e centavos", () => {
  assert.equal(navegador.reaisNoCampo(1200), "1.200,00");
  assert.equal(navegador.reaisNoCampo(1234567.89), "1.234.567,89");
  assert.equal(navegador.reaisNoCampo(1.2), "1,20");
  assert.equal(navegador.reaisNoCampo(""), "");
});

test("número de arquivo de máquina: ponto é decimal", () => {
  assert.equal(servidor.lerNumeroDeMaquina("1.200"), 1.2);
  assert.equal(servidor.lerNumeroDeMaquina("-1250.40"), -1250.4);
  assert.ok(Number.isNaN(servidor.lerNumeroDeMaquina("1,20")));
});
