import { WHATSAPP_COMERCIAL } from "./contato.js";

/**
 * Formulário de pré-call da oferta Marca Pronta (/marca/briefing).
 *
 * As respostas não vão para servidor nenhum: viram uma mensagem de WhatsApp
 * para o número comercial. É a mesma decisão da landing (ver landing.js) —
 * guardar dado de gente pede consentimento e um lugar seguro, e a conversa
 * no WhatsApp ainda resolve o envio dos arquivos (logo, fotos, cardápio).
 *
 * O rascunho fica no localStorage do aparelho de quem preenche: dono de bar
 * é interrompido no meio de tudo, e perder cinco minutos de digitação é o
 * jeito mais rápido de o formulário não voltar.
 */

const CHAVE_RASCUNHO = "marca-pronta:briefing";

const form = document.getElementById("mp-briefing");
const painel = document.getElementById("mp-enviado");

if (form && painel) {
  const erro = document.getElementById("mp-form-erro");
  const abrir = document.getElementById("mp-enviado-abrir");
  const copiar = document.getElementById("mp-enviado-copiar");
  const editar = document.getElementById("mp-enviado-editar");
  const estado = document.getElementById("mp-enviado-status");
  const listaArquivos = document.getElementById("mp-enviado-arquivos");

  // ---------- Rascunho ----------
  // O armazenamento pode falhar (modo privado, cota cheia): nesse caso o
  // formulário só deixa de lembrar, sem quebrar.
  const lerRascunho = () => {
    try {
      return JSON.parse(localStorage.getItem(CHAVE_RASCUNHO) ?? "{}") ?? {};
    } catch {
      return {};
    }
  };
  const gravarRascunho = () => {
    try {
      const dados = {};
      for (const campo of form.elements) {
        if (!campo.name) continue;
        if (campo.type === "checkbox") {
          dados[campo.name] ??= [];
          if (campo.checked) dados[campo.name].push(campo.value);
        } else if (campo.type === "radio") {
          if (campo.checked) dados[campo.name] = campo.value;
        } else {
          dados[campo.name] = campo.value;
        }
      }
      localStorage.setItem(CHAVE_RASCUNHO, JSON.stringify(dados));
    } catch {
      // sem rascunho, segue o jogo
    }
  };
  const restaurarRascunho = () => {
    const dados = lerRascunho();
    for (const campo of form.elements) {
      if (!campo.name || !(campo.name in dados)) continue;
      const valor = dados[campo.name];
      if (campo.type === "checkbox") campo.checked = Array.isArray(valor) && valor.includes(campo.value);
      else if (campo.type === "radio") campo.checked = valor === campo.value;
      else if (typeof valor === "string") campo.value = valor;
    }
  };

  restaurarRascunho();
  form.addEventListener("input", gravarRascunho);
  form.addEventListener("change", gravarRascunho);
  // O aviso de "falta preencher" some assim que a pessoa mexe em algo: aviso
  // velho ao lado de campo já corrigido só confunde.
  const limparErro = () => {
    if (erro) erro.hidden = true;
  };
  form.addEventListener("input", limparErro);
  form.addEventListener("change", limparErro);

  // ---------- A mensagem ----------
  const limpo = (valor) => String(valor ?? "").replace(/\s+/g, " ").trim();

  /** Junta itens em português: "a", "a e b", "a, b e c". */
  const emLista = (itens) =>
    itens.length <= 1 ? (itens[0] ?? "") : `${itens.slice(0, -1).join(", ")} e ${itens.at(-1)}`;

  const montarMensagem = () => {
    const dados = new FormData(form);
    const t = (nome) => limpo(dados.get(nome));
    const arquivos = dados.getAll("arquivos").map(limpo);

    const casa = [t("casa"), t("tipo") && `(${t("tipo")})`].filter(Boolean).join(" ");
    const ia = [t("ia"), t("conta")].filter(Boolean).join(", ");
    const artes = [t("quem"), t("quantas")].filter(Boolean).join(", ");

    // Só entra linha respondida: mensagem curta chega inteira no WhatsApp.
    const linhas = [
      ["Casa", casa],
      ["Cidade", t("cidade")],
      ["Responsável", t("nome")],
      ["Instagram", t("instagram")],
      ["IA", ia],
      ["Logo", t("logo")],
      ["Cores", t("cores")],
      ["Em três palavras", t("palavras")],
      ["Artes hoje", artes],
      ["Promoções", t("promocoes")],
      ["Programação", t("programacao")],
      ["Datas", t("datas")],
      ["Referências", t("referencias")],
      ["Não quero", t("evitar")],
      ["Call", t("agenda")],
      ["Vou mandar aqui", emLista(arquivos)],
    ]
      .filter(([, valor]) => valor)
      .map(([rotulo, valor]) => `${rotulo}: ${valor}`);

    return { texto: ["*Briefing Marca Pronta*", ...linhas].join("\n"), arquivos };
  };

  // ---------- Envio ----------
  let ultimaMensagem = "";

  const mostrarErro = (texto, campo) => {
    erro.textContent = texto;
    erro.hidden = false;
    campo?.focus();
  };

  form.addEventListener("submit", (evento) => {
    evento.preventDefault();
    erro.hidden = true;

    // Validação na mão, com frase que diz o que falta: o balão padrão do
    // navegador some rápido e, no celular, muitas vezes nem aparece.
    const faltando = [...form.querySelectorAll("[required]")].find((campo) =>
      campo.type === "radio" ? !form.querySelector(`[name="${campo.name}"]:checked`) : !limpo(campo.value),
    );
    if (faltando) {
      const oQue = { casa: "o nome da casa", nome: "o seu nome", ia: "qual IA você usa" }[faltando.name] ?? "um campo";
      mostrarErro(`Falta preencher ${oQue}.`, faltando);
      return;
    }

    const { texto, arquivos } = montarMensagem();
    ultimaMensagem = texto;
    const url = `https://wa.me/${WHATSAPP_COMERCIAL}?text=${encodeURIComponent(texto)}`;

    abrir.href = url;
    listaArquivos.textContent = arquivos.length ? emLista(arquivos) : "logo, fotos e cardápio";
    estado.textContent = "";
    form.hidden = true;
    painel.hidden = false;
    painel.focus();
    painel.scrollIntoView({ block: "start" });

    window.open(url, "_blank", "noopener");
  });

  copiar.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(ultimaMensagem);
      estado.textContent = "Respostas copiadas. Cole na conversa do WhatsApp.";
    } catch {
      estado.textContent = "Não deu para copiar por aqui. Use o botão “Abrir o WhatsApp de novo”.";
    }
  });

  editar.addEventListener("click", () => {
    painel.hidden = true;
    form.hidden = false;
    form.querySelector("input")?.focus();
  });
}
