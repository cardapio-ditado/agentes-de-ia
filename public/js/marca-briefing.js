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

// ---------- Agenda da call ----------
// Dois horários por dia, todos os dias, no relógio de Cuiabá. A página não
// reserva nada sozinha: a pessoa escolhe, a escolha vai na mensagem e quem
// confirma é o Kadu, no WhatsApp. O que já foi confirmado entra em
// /marca-agenda.json e some daqui.
const FUSO = "America/Cuiaba";
// Dois dias de antecedência: o cliente precisa mandar o material e a base da
// call é preparada antes.
const ANTECEDENCIA_DIAS = 2;
const JANELA_DIAS = 14;
const HORARIOS = { T10: "das 10h às 12h", T16: "das 16h às 18h" };
const UM_DIA = 86_400_000;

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

  // ---------- Agenda ----------
  const caixaDias = document.getElementById("mp-dias");
  const horarios = [...form.querySelectorAll('input[name="horario"]')];
  let ocupados = new Set();

  /** A data de hoje em Cuiabá, como meia-noite UTC (só para fazer conta de dias). */
  const hojeEmCuiaba = () => {
    const [ano, mes, dia] = new Intl.DateTimeFormat("en-CA", {
      timeZone: FUSO,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    })
      .format(new Date())
      .split("-")
      .map(Number);
    return Date.UTC(ano, mes - 1, dia);
  };
  const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
  const semPonto = (texto) => texto.replace(".", "");
  const diaDaSemana = (ms, estilo) =>
    semPonto(new Intl.DateTimeFormat("pt-BR", { timeZone: "UTC", weekday: estilo }).format(ms));
  const diaEMes = (ms) =>
    semPonto(new Intl.DateTimeFormat("pt-BR", { timeZone: "UTC", day: "numeric", month: "short" }).format(ms)).replace(
      " de ",
      " ",
    );
  /** "quinta, 10/12" — o jeito que vai na mensagem. */
  const dataPorExtenso = (valorIso) => {
    const ms = Date.parse(`${valorIso}T00:00:00Z`);
    if (Number.isNaN(ms)) return "";
    const numero = new Intl.DateTimeFormat("pt-BR", { timeZone: "UTC", day: "2-digit", month: "2-digit" }).format(ms);
    return `${diaDaSemana(ms, "long").replace("-feira", "")}, ${numero}`;
  };

  const livre = (dia, horario) => !ocupados.has(dia) && !ocupados.has(`${dia}${horario}`);

  const montarDias = () => {
    if (!caixaDias) return;
    const inicio = hojeEmCuiaba() + ANTECEDENCIA_DIAS * UM_DIA;
    caixaDias.replaceChildren(
      ...Array.from({ length: JANELA_DIAS }, (_, i) => {
        const ms = inicio + i * UM_DIA;
        const etiqueta = document.createElement("label");
        etiqueta.className = "mp-dia";
        const radio = Object.assign(document.createElement("input"), { type: "radio", name: "dia", value: iso(ms) });
        const texto = document.createElement("span");
        const semana = Object.assign(document.createElement("small"), { textContent: diaDaSemana(ms, "short") });
        const data = Object.assign(document.createElement("b"), { textContent: diaEMes(ms) });
        texto.append(semana, data);
        etiqueta.append(radio, texto);
        return etiqueta;
      }),
    );
  };

  /** Risca o que está ocupado e desmarca uma escolha que deixou de valer. */
  const atualizarAgenda = () => {
    if (!caixaDias) return;
    for (const radio of caixaDias.querySelectorAll("input")) {
      radio.disabled = Object.keys(HORARIOS).every((h) => !livre(radio.value, h));
      if (radio.disabled) radio.checked = false;
    }
    const dia = caixaDias.querySelector("input:checked")?.value;
    for (const radio of horarios) {
      radio.disabled = Boolean(dia) && !livre(dia, radio.value);
      if (radio.disabled) radio.checked = false;
    }
  };

  // Os dias precisam existir antes de o rascunho voltar, senão a escolha do
  // dia não tem onde pousar.
  montarDias();
  restaurarRascunho();
  atualizarAgenda();
  caixaDias?.addEventListener("change", atualizarAgenda);

  // Se a lista de ocupados não carregar, a agenda aparece toda livre — e a
  // confirmação pelo WhatsApp continua sendo a palavra final.
  fetch("/marca-agenda.json", { cache: "no-store" })
    .then((resposta) => (resposta.ok ? resposta.json() : null))
    .then((dados) => {
      if (!Array.isArray(dados?.ocupados)) return;
      ocupados = new Set(dados.ocupados.map(String));
      atualizarAgenda();
      gravarRascunho();
    })
    .catch(() => {});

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
    // A call só entra com dia E horário; um sem o outro não marca nada.
    const call =
      t("dia") && HORARIOS[t("horario")]
        ? `${dataPorExtenso(t("dia"))}, ${HORARIOS[t("horario")]} (horário de Cuiabá)`
        : "";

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
      ["Call", call],
      [call ? "Outra opção de horário" : "Call", t("agenda")],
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

    // Dia sem horário (ou o contrário) não marca call nenhuma: melhor avisar
    // do que mandar a mensagem sem a data que a pessoa achou que escolheu.
    const dia = form.querySelector('input[name="dia"]:checked');
    const horario = form.querySelector('input[name="horario"]:checked');
    if (dia && !horario) {
      mostrarErro("Você escolheu o dia da call. Falta o horário.", horarios.find((h) => !h.disabled));
      return;
    }
    if (horario && !dia) {
      mostrarErro("Você escolheu o horário da call. Falta o dia.", caixaDias?.querySelector("input:not(:disabled)"));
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
