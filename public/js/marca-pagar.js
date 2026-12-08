/**
 * Pagamento da call Marca Pronta (/marca/pagar).
 *
 * Quatro telas, uma de cada vez:
 *   dados   → nome, documento, WhatsApp e a forma de pagamento
 *   pix     → QR e copia-e-cola        } enquanto o pedido está pendente
 *   cartão  → o link do Asaas          }
 *   pago    → o botão para o formulário da call
 *
 * O pedido aberto mora depois do "#" no endereço (o token). Com ele a
 * página sabe voltar para o Pix certo depois de a pessoa ir ao aplicativo
 * do banco — que, no celular, costuma recarregar a aba.
 *
 * A PÁGINA NÃO DECIDE NADA SOBRE DINHEIRO: o preço vem do servidor e quem
 * diz que está pago é o servidor, que ouviu do Asaas.
 */

import { contarVisita } from "./marca-visita.js";

const BASE = "/v1/marca-pronta";

contarVisita("pagar");
// De quanto em quanto tempo a página olha o pedido (no banco, que é barato)…
const OLHAR_A_CADA_MS = 5_000;
// …e de quantas olhadas em quantas pede para o servidor perguntar ao Asaas,
// para o caso de o aviso de lá atrasar.
const CONFERIR_A_CADA = 6;

const telas = {
  carregando: document.getElementById("pg-carregando"),
  dados: document.getElementById("pg-dados"),
  pix: document.getElementById("pg-pix"),
  cartao: document.getElementById("pg-cartao"),
  pago: document.getElementById("pg-pago"),
  fora: document.getElementById("pg-fora"),
};
const espera = document.getElementById("pg-espera");
const form = document.getElementById("pg-form");
const erro = document.getElementById("pg-erro");
const enviar = document.getElementById("pg-enviar");
const status = document.getElementById("pg-status");

const EM_TESTE = new URLSearchParams(location.search).has("teste");
const reais = (valor) => new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: valor % 1 ? 2 : 0 }).format(valor);

function mostrar(nome) {
  for (const [chave, tela] of Object.entries(telas)) tela.hidden = chave !== nome;
  espera.hidden = nome !== "pix" && nome !== "cartao";
}

async function chamar(caminho, opcoes) {
  let resposta;
  try {
    resposta = await fetch(`${BASE}${caminho}`, opcoes);
  } catch {
    throw Object.assign(new Error("Não deu para falar com o servidor. Confira a internet e tente de novo."), { status: 0 });
  }
  const corpo = await resposta.json().catch(() => ({}));
  if (!resposta.ok || corpo?.success === false) {
    throw Object.assign(new Error(corpo?.error?.message ?? "Não deu certo. Tente de novo."), { status: resposta.status });
  }
  return corpo.data;
}

// ============================================================
// O pedido aberto
// ============================================================
let token = /^#[0-9a-f]{40}$/.test(location.hash) ? location.hash.slice(1) : "";
let relogio = null;
let olhadas = 0;

const parar = () => {
  clearInterval(relogio);
  relogio = null;
};

function foraDoAr(titulo, texto, podeGerarOutra) {
  parar();
  document.getElementById("pg-fora-titulo").textContent = titulo;
  document.getElementById("pg-fora-texto").textContent = texto;
  document.getElementById("pg-de-novo").hidden = !podeGerarOutra;
  mostrar("fora");
}

function desenhar(pedido) {
  for (const no of document.querySelectorAll(".pg-valor")) no.textContent = reais(pedido.valor);

  if (pedido.status === "pago") {
    parar();
    document.getElementById("pg-ir-briefing").href = `/marca/briefing?p=${pedido.token}`;
    if (pedido.briefing_enviado) {
      document.getElementById("pg-pago-texto").textContent = "Você já enviou o formulário da call. Qualquer coisa, me chama no WhatsApp.";
      document.getElementById("pg-ir-briefing").hidden = true;
    }
    const jaEstava = !telas.pago.hidden;
    mostrar("pago");
    if (!jaEstava) telas.pago.focus();
    return;
  }
  if (pedido.status === "estornado") {
    return foraDoAr("Este pagamento foi devolvido.", "O valor foi estornado. Se quiser a call, gere outra cobrança ou me chama no WhatsApp.", true);
  }
  if (pedido.status === "cancelado") {
    return foraDoAr("Esta cobrança não vale mais.", "Ela venceu ou foi cancelada. Gere outra, ou me chama no WhatsApp.", true);
  }

  if (pedido.forma === "pix" && pedido.pix) {
    document.getElementById("pg-copia-cola").value = pedido.pix.copia_cola;
    const qr = document.getElementById("pg-qrcode");
    qr.hidden = !pedido.pix.qrcode;
    if (pedido.pix.qrcode) qr.src = pedido.pix.qrcode;
    mostrar("pix");
  } else if (pedido.forma === "cartao" && pedido.link_cartao) {
    document.getElementById("pg-link-cartao").href = pedido.link_cartao;
    mostrar("cartao");
  } else {
    foraDoAr("Não deu para gerar a cobrança.", "Gere outra, ou me chama no WhatsApp que eu te mando o Pix.", true);
  }
}

/** Busca o pedido e redesenha. Devolve o pedido, ou `null` se não deu. */
async function olhar(conferir) {
  if (!token) return null;
  try {
    const pedido = await chamar(`/pedido/${token}${conferir ? "?conferir=1" : ""}`);
    desenhar(pedido);
    return pedido;
  } catch (e) {
    if (e.status === 404) {
      token = "";
      history.replaceState(null, "", location.pathname + location.search);
      parar();
      await abrirDados();
    }
    // Falha de rede numa olhada não muda a tela: a próxima tenta de novo.
    return null;
  }
}

function acompanhar() {
  parar();
  olhadas = 0;
  relogio = setInterval(() => {
    if (document.hidden) return;
    olhadas += 1;
    olhar(olhadas % CONFERIR_A_CADA === 0);
  }, OLHAR_A_CADA_MS);
}

// Voltou do aplicativo do banco: é a hora em que mais provavelmente acabou de pagar.
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && relogio) olhar(true);
});

// ============================================================
// Tela de dados
// ============================================================
async function abrirDados() {
  let config;
  try {
    config = await chamar("/pagamento");
  } catch {
    config = { ativo: false };
  }
  // Chave de sandbox: a cobrança é de mentira. Só abre para quem veio testar (?teste=1).
  if (!config.ativo || (config.teste && !EM_TESTE)) {
    return foraDoAr("O pagamento é pelo WhatsApp.", "Me chama que eu te mando o Pix e já reservo a sua call.", false);
  }
  document.getElementById("pg-aviso-teste").hidden = !config.teste;
  document.getElementById("pg-valor-texto").textContent = reais(config.valor);
  mostrar("dados");
}

const mostrarErro = (texto, campo) => {
  erro.textContent = texto;
  erro.hidden = false;
  campo?.focus();
};
form.addEventListener("input", () => {
  erro.hidden = true;
});

form.addEventListener("submit", async (evento) => {
  evento.preventDefault();
  erro.hidden = true;
  const dados = Object.fromEntries(new FormData(form).entries());
  const digitos = (texto) => String(texto ?? "").replace(/\D/g, "");

  if (String(dados.nome ?? "").trim().length < 3) return mostrarErro("Falta o seu nome completo.", form.elements.nome);
  if (String(dados.documento ?? "").replace(/[^0-9a-z]/gi, "").length < 11) {
    return mostrarErro("Falta o CPF ou CNPJ.", form.elements.documento);
  }
  if (digitos(dados.whatsapp).length < 10) return mostrarErro("Falta o seu WhatsApp, com DDD.", form.elements.whatsapp);

  enviar.disabled = true;
  enviar.textContent = "Gerando a cobrança…";
  try {
    const pedido = await chamar("/pedido", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(dados),
    });
    // Robô que caiu na armadilha recebe um "ok" sem pedido: não há o que mostrar.
    if (!pedido?.token) return;
    token = pedido.token;
    // O documento sai do formulário assim que a cobrança existe.
    form.elements.documento.value = "";
    history.replaceState(null, "", `#${token}`);
    desenhar(pedido);
    acompanhar();
    scrollTo(0, 0);
  } catch (e) {
    mostrarErro(e.message);
  } finally {
    enviar.disabled = false;
    enviar.textContent = "Ir para o pagamento";
  }
});

// ============================================================
// Botões das telas de pagamento
// ============================================================
document.getElementById("pg-copiar").addEventListener("click", async (evento) => {
  // Guardado antes do await: depois dele o evento já não aponta para o botão.
  const botao = evento.currentTarget;
  const campo = document.getElementById("pg-copia-cola");
  try {
    await navigator.clipboard.writeText(campo.value);
  } catch {
    // Navegador sem permissão de área de transferência: seleciona para a pessoa copiar na mão.
    campo.focus();
    campo.select();
  }
  botao.textContent = "Código copiado";
  status.textContent = "Código copiado. Abra o aplicativo do banco, escolha Pix copia e cola e cole.";
});

document.getElementById("pg-ja-paguei").addEventListener("click", async (evento) => {
  const botao = evento.currentTarget;
  botao.disabled = true;
  status.textContent = "Conferindo com o Asaas…";
  const pedido = await olhar(true);
  botao.disabled = false;
  if (!pedido || pedido.status === "pendente") {
    status.textContent = "Ainda não apareceu. O Pix costuma cair em segundos; no cartão pode levar um minuto. Se você já pagou, espere um instante e toque de novo.";
  }
});

const recomecar = async () => {
  parar();
  token = "";
  history.replaceState(null, "", location.pathname + location.search);
  mostrar("carregando");
  await abrirDados();
};
document.getElementById("pg-trocar").addEventListener("click", recomecar);
document.getElementById("pg-de-novo").addEventListener("click", recomecar);

// ============================================================
// Partida
// ============================================================
if (token) {
  const pedido = await olhar(true);
  if (pedido && pedido.status === "pendente") acompanhar();
} else {
  await abrirDados();
}
