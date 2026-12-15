/**
 * Venda do ebook Muse no Balcão (/ebook).
 *
 * Mesmo desenho do pagamento da Marca Pronta (js/marca-pagar.js): dados →
 * Pix ou cartão → pago (downloads). O pedido aberto mora depois do "#".
 * Os preços aparecem aqui só para a pessoa ver; quem soma e cobra é o servidor.
 */

import { contarVisita } from "./marca-visita.js";
import { eventoDaMeta } from "./meta-pixel.js";

const BASE = "/v1/ebook";
contarVisita("ebook");

// Funil: onde a pessoa para. Cada etapa conta uma vez por visita.
const secaoCompra = document.getElementById("comprar");
if ("IntersectionObserver" in window && secaoCompra) {
  const olho = new IntersectionObserver((itens) => {
    if (itens.some((i) => i.isIntersecting)) {
      contarVisita("ebook-form");
      olho.disconnect();
    }
  }, { threshold: 0.25 });
  olho.observe(secaoCompra);
}
document.getElementById("eb-copiar-pedido")?.addEventListener("click", async (evento) => {
  const botao = evento.currentTarget;
  const texto = document.getElementById("eb-pedido-texto").textContent;
  try {
    await navigator.clipboard.writeText(texto);
    botao.textContent = "Copiado. Agora cola no Muse";
  } catch {
    const faixa = document.createRange();
    faixa.selectNodeContents(document.getElementById("eb-pedido-texto"));
    getSelection().removeAllRanges();
    getSelection().addRange(faixa);
    botao.textContent = "Texto selecionado: copia e cola no Muse";
  }
  contarVisita("ebook-amostra");
});

const OLHAR_A_CADA_MS = 5_000;
const CONFERIR_A_CADA = 6;
const DESCRICAO = {
  pedidos: "Copie e cole no Muse, no ChatGPT ou no Claude",
  kit: "4 checklists pra imprimir + planilha que calcula a compra",
  calendario: "As datas que enchem a casa, com a ação de cada uma",
};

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
const vitrine = [document.getElementById("eb-vitrine"), document.getElementById("dentro")];

const EM_TESTE = new URLSearchParams(location.search).has("teste");
const reais = (valor) => new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: valor % 1 ? 2 : 0 }).format(valor);
let precos = { ebook: 19 };

function mostrar(nome) {
  for (const [chave, tela] of Object.entries(telas)) tela.hidden = chave !== nome;
  espera.hidden = nome !== "pix" && nome !== "cartao";
  // Depois de gerar a cobrança, a vitrine some: a tela é só do pagamento.
  for (const no of vitrine) no.hidden = nome !== "dados" && nome !== "carregando";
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
    const lista = document.getElementById("eb-downloads");
    lista.replaceChildren(
      ...pedido.arquivos.map((a) => {
        const li = document.createElement("li");
        const link = document.createElement("a");
        link.href = a.url;
        link.textContent = `Baixar: ${a.nome}`;
        li.append(link);
        return li;
      }),
    );
    if (pedido.forma === "presente") {
      telas.pago.querySelector("h2").textContent = "Um presente pra você.";
      telas.pago.querySelector(".mp-lide").textContent = "O Kadu te deu o ebook Muse no Balcão com todos os extras. Baixe os arquivos e guarde este endereço: ele abre os downloads de novo quando você quiser.";
    }
    if (!EM_TESTE && pedido.forma !== "presente" && pedido.valor > 0) eventoDaMeta("Purchase", { value: pedido.valor, currency: "BRL", content_name: "Muse no Balcão" }, `compra-${token.slice(0, 16)}`);
    const jaEstava = !telas.pago.hidden;
    mostrar("pago");
    if (!jaEstava) telas.pago.focus();
    return;
  }
  if (pedido.status === "estornado") return foraDoAr("Este pagamento foi devolvido.", "O valor foi estornado. Se quiser o ebook, gere outra cobrança.", true);
  if (pedido.status === "cancelado") return foraDoAr("Esta cobrança não vale mais.", "Ela venceu ou foi cancelada. Gere outra.", true);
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
    foraDoAr("Não deu para gerar a cobrança.", "Gere outra, ou me chama no WhatsApp.", true);
  }
}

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
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && relogio) olhar(true);
});

// ============================================================
// Dados e extras
// ============================================================
function atualizarTotal() {
  const marcados = [...form.querySelectorAll("input[name=extras]:checked")].map((i) => i.value);
  const total = marcados.reduce((soma, id) => soma + (precos[id] ?? 0), precos.ebook);
  document.getElementById("eb-total").textContent = reais(total);
}

async function abrirDados() {
  let oferta;
  try {
    oferta = await chamar("/oferta");
  } catch {
    oferta = { ativo: false };
  }
  if (!oferta.ativo || (oferta.teste && !EM_TESTE)) {
    return foraDoAr("A venda pelo site está pausada.", "Me chama no WhatsApp que eu te mando o ebook.", false);
  }
  precos = Object.fromEntries(oferta.itens.map((i) => [i.id, i.valor]));
  const caixa = document.getElementById("eb-extras");
  if (!caixa.childElementCount) {
    for (const item of oferta.itens.filter((i) => i.id !== "ebook")) {
      const rotulo = document.createElement("label");
      rotulo.className = "eb-extra";
      rotulo.innerHTML = `<input type="checkbox" name="extras" value="${item.id}" /><span><b></b><small></small></span><span class="eb-preco"></span>`;
      rotulo.querySelector("b").textContent = item.nome;
      rotulo.querySelector("small").textContent = DESCRICAO[item.id] ?? "";
      rotulo.querySelector(".eb-preco").textContent = `+ ${reais(item.valor)}`;
      caixa.append(rotulo);
    }
  }
  document.getElementById("pg-aviso-teste").hidden = !oferta.teste;
  atualizarTotal();
  mostrar("dados");
}

form.addEventListener("change", () => {
  atualizarTotal();
  rotularEnviar();
});

// Duas etapas: primeiro nome e e-mail; o CPF vem depois, perto do botão.
const etapaDoc = document.getElementById("eb-etapa-doc");
function rotularEnviar() {
  if (etapaDoc.hidden) enviar.textContent = "Ir para o pagamento";
  else enviar.textContent = form.elements.forma.value === "cartao" ? "Ir para o cartão" : "Gerar o Pix";
}

// CPF e CNPJ com pontuação enquanto digita. Com letra (CNPJ alfanumérico) fica como está.
form.elements.documento.addEventListener("input", (evento) => {
  const campo = evento.currentTarget;
  if (/[a-z]/i.test(campo.value)) return;
  const d = campo.value.replace(/\D/g, "").slice(0, 14);
  campo.value =
    d.length <= 11
      ? d.replace(/(\d{3})(\d)/, "$1.$2").replace(/(\d{3})(\d)/, "$1.$2").replace(/(\d{3})(\d{1,2})$/, "$1-$2")
      : d.replace(/^(\d{2})(\d)/, "$1.$2").replace(/^(\d{2})\.(\d{3})(\d)/, "$1.$2.$3").replace(/\.(\d{3})(\d)/, ".$1/$2").replace(/(\d{4})(\d)/, "$1-$2");
});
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
  dados.extras = [...form.querySelectorAll("input[name=extras]:checked")].map((i) => i.value);
  try {
    dados.origem = sessionStorage.getItem("marca-pronta:origem") ?? "";
  } catch {
    dados.origem = "";
  }
  if (String(dados.nome ?? "").trim().length < 3) return mostrarErro("Falta o seu nome completo.", form.elements.nome);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(dados.email ?? "").trim())) return mostrarErro("Confira o e-mail.", form.elements.email);
  // Etapa 1 (nome e e-mail) feita: agora aparece o documento, junto do botão.
  if (etapaDoc.hidden) {
    contarVisita("ebook-dados");
    etapaDoc.hidden = false;
    rotularEnviar();
    form.elements.documento.focus();
    return;
  }
  if (String(dados.documento ?? "").replace(/[^0-9a-z]/gi, "").length < 11) return mostrarErro("Falta o CPF ou CNPJ.", form.elements.documento);

  contarVisita("ebook-cpf");
  enviar.disabled = true;
  enviar.textContent = "Gerando a cobrança…";
  try {
    const pedido = await chamar("/pedido", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(dados) });
    if (!pedido?.token) return;
    token = pedido.token;
    form.elements.documento.value = "";
    history.replaceState(null, "", `#${token}`);
    if (!EM_TESTE) eventoDaMeta("InitiateCheckout", { value: pedido.valor, currency: "BRL", num_items: 1 + dados.extras.length }, `inicio-${token.slice(0, 16)}`);
    desenhar(pedido);
    acompanhar();
    document.getElementById("comprar").scrollIntoView();
  } catch (e) {
    mostrarErro(e.message);
  } finally {
    enviar.disabled = false;
    rotularEnviar();
  }
});

// ============================================================
// Botões das telas de pagamento
// ============================================================
document.getElementById("pg-copiar").addEventListener("click", async (evento) => {
  const botao = evento.currentTarget;
  const campo = document.getElementById("pg-copia-cola");
  try {
    await navigator.clipboard.writeText(campo.value);
  } catch {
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
    status.textContent = "Ainda não apareceu. O Pix costuma cair em segundos; no cartão pode levar um minuto. Se já pagou, espere um instante e toque de novo.";
  }
});

for (const botao of document.querySelectorAll(".eb-copiar-link")) {
  botao.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(location.href);
      botao.textContent = "Link copiado. Guarde no bloco de notas ou mande pra você no WhatsApp.";
    } catch {
      botao.textContent = location.href;
    }
  });
}

const recomecar = async () => {
  parar();
  token = "";
  history.replaceState(null, "", location.pathname + location.search);
  mostrar("carregando");
  await abrirDados();
};
document.getElementById("pg-trocar").addEventListener("click", recomecar);
document.getElementById("pg-de-novo").addEventListener("click", recomecar);

if (token) {
  const pedido = await olhar(true);
  if (pedido && pedido.status === "pendente") acompanhar();
  if (pedido) document.getElementById("comprar").scrollIntoView();
} else {
  await abrirDados();
}
