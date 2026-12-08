import { WHATSAPP_COMERCIAL } from "./contato.js";
import { contarVisita } from "./marca-visita.js";

contarVisita("briefing");

/**
 * Formulário de pré-call da oferta Marca Pronta (/marca/briefing).
 *
 * O caminho feliz:
 *   1. a pessoa responde, escolhe dia e horário da call e os arquivos;
 *   2. as respostas vão para POST /v1/marca-pronta/briefing, que guarda no
 *      banco, reserva o horário e devolve um endereço assinado por arquivo;
 *   3. cada arquivo sobe do navegador DIRETO para a pasta da casa no balde —
 *      não passa pelo servidor (cardápio em PDF não cabe no corpo da função);
 *   4. a tela final oferece avisar no WhatsApp, com o nome da pasta.
 *
 * Quando algo falha, a pessoa não fica presa: horário tomado → escolhe outro;
 * arquivo que não subiu → tenta de novo ou manda pelo WhatsApp; servidor fora
 * do ar → as respostas seguem pelo WhatsApp, como era antes do banco.
 *
 * O rascunho das respostas fica no localStorage do aparelho de quem preenche
 * (arquivo não dá para guardar): dono de bar é interrompido no meio de tudo.
 */

const CHAVE_RASCUNHO = "marca-pronta:briefing";

// ---------- Agenda da call ----------
// Dois horários por dia, todos os dias, no relógio de Cuiabá. Ocupado é o
// que vem do servidor — reservado por outro briefing ou fechado na
// administração (/marca/admin) — mais o que estiver em /marca-agenda.json,
// o arquivo de antes da administração existir.
const FUSO = "America/Cuiaba";
// Dois dias de antecedência: a base da call é preparada antes, com o material.
const ANTECEDENCIA_DIAS = 2;
const JANELA_DIAS = 14;
const HORARIOS = { T10: "das 10h às 12h", T16: "das 16h às 18h" };
const UM_DIA = 86_400_000;

// ---------- Arquivos ----------
// Os mesmos limites do servidor (src/marcaPronta.ts) e do balde. Conferir
// aqui é gentileza: a pessoa descobre na hora de escolher, não depois de
// esperar o envio.
const LIMITE_ARQUIVO_BYTES = 25 * 1024 * 1024;
const TIPO_POR_EXTENSAO = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  heic: "image/heic",
  heif: "image/heif",
  svg: "image/svg+xml",
  pdf: "application/pdf",
};
const TIPOS_ACEITOS = new Set(Object.values(TIPO_POR_EXTENSAO));

const form = document.getElementById("mp-briefing");
const painel = document.getElementById("mp-enviado");

if (form && painel) {
  const erro = document.getElementById("mp-form-erro");
  const erroArquivos = document.getElementById("mp-arquivos-erro");
  const planoB = document.getElementById("mp-plano-b");
  const enviar = document.getElementById("mp-enviar");
  const andamento = document.getElementById("mp-andamento");
  const titulo = document.getElementById("mp-enviado-titulo");
  const textoFinal = document.getElementById("mp-enviado-texto");
  const listaFalhas = document.getElementById("mp-enviado-falhas");
  const abrir = document.getElementById("mp-enviado-abrir");
  const deNovo = document.getElementById("mp-enviado-de-novo");
  const estado = document.getElementById("mp-enviado-status");

  const limpo = (valor) => String(valor ?? "").replace(/\s+/g, " ").trim();

  /** Junta itens em português: "a", "a e b", "a, b e c". */
  const emLista = (itens) =>
    itens.length <= 1 ? (itens[0] ?? "") : `${itens.slice(0, -1).join(", ")} e ${itens.at(-1)}`;

  // ============================================================
  // Rascunho
  // ============================================================
  // O armazenamento pode falhar (modo privado, cota cheia): nesse caso o
  // formulário só deixa de lembrar, sem quebrar.
  // A autorização não entra no rascunho: é para ser marcada por quem está
  // enviando agora, não lembrada de outra visita.
  const ehDeRascunho = (campo) =>
    campo.name && campo.type !== "file" && campo.name !== "site" && campo.name !== "consentimento";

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
        if (!ehDeRascunho(campo)) continue;
        if (campo.type === "checkbox") dados[campo.name] = campo.checked;
        else if (campo.type === "radio") {
          if (campo.checked) dados[campo.name] = campo.value;
        } else dados[campo.name] = campo.value;
      }
      localStorage.setItem(CHAVE_RASCUNHO, JSON.stringify(dados));
    } catch {
      // sem rascunho, segue o jogo
    }
  };
  const restaurarRascunho = () => {
    const dados = lerRascunho();
    for (const campo of form.elements) {
      if (!ehDeRascunho(campo) || !(campo.name in dados)) continue;
      const valor = dados[campo.name];
      if (campo.type === "checkbox") campo.checked = valor === true;
      else if (campo.type === "radio") campo.checked = valor === campo.value;
      else if (typeof valor === "string") campo.value = valor;
    }
  };
  const esquecerRascunho = () => {
    try {
      localStorage.removeItem(CHAVE_RASCUNHO);
    } catch {
      // nada a esquecer
    }
  };

  // ============================================================
  // Agenda
  // ============================================================
  const caixaDias = document.getElementById("mp-dias");
  const horarios = [...form.querySelectorAll('input[name="horario"]')];
  let fechadosNaMao = new Set();
  let reservados = new Set();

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

  // As duas listas falam a mesma língua: "2026-12-10T10" é um horário,
  // "2026-12-25" é o dia inteiro.
  const livre = (dia, horario) =>
    [fechadosNaMao, reservados].every((lista) => !lista.has(dia) && !lista.has(`${dia}${horario}`));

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

  /** Busca as duas listas de ocupados. Qualquer uma que falhe só deixa de riscar. */
  const carregarAgenda = async () => {
    const [naMao, doBanco] = await Promise.all([
      fetch("/marca-agenda.json", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
      fetch("/v1/marca-pronta/agenda", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
    ]);
    if (Array.isArray(naMao?.ocupados)) fechadosNaMao = new Set(naMao.ocupados.map(String));
    if (Array.isArray(doBanco?.data?.ocupados)) reservados = new Set(doBanco.data.ocupados.map(String));
    atualizarAgenda();
  };

  // ============================================================
  // Arquivos escolhidos
  // ============================================================
  // FileList do <input> não deixa tirar um item nem somar duas escolhas.
  // Por isso os arquivos moram aqui, e o <input> só serve de porta de entrada.
  const gavetas = [...form.querySelectorAll(".mp-gaveta")].map((caixa) => ({
    nome: caixa.dataset.gaveta,
    rotulo: caixa.querySelector(".mp-gaveta-nome")?.textContent ?? caixa.dataset.gaveta,
    maximo: Number(caixa.dataset.maximo) || 1,
    entrada: caixa.querySelector('input[type="file"]'),
    lista: caixa.querySelector(".mp-gaveta-lista"),
    arquivos: [],
  }));

  const tamanhoLegivel = (bytes) =>
    bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1).replace(".", ",")} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;

  /** O tipo do arquivo. Foto HEIC chega muitas vezes sem tipo: aí vale a extensão. */
  const tipoDe = (arquivo) => {
    const declarado = String(arquivo.type ?? "").toLowerCase();
    if (TIPOS_ACEITOS.has(declarado)) return declarado;
    const extensao = arquivo.name.split(".").pop()?.toLowerCase() ?? "";
    return TIPO_POR_EXTENSAO[extensao] ?? "";
  };

  const desenharGaveta = (gaveta) => {
    gaveta.lista.replaceChildren(
      ...gaveta.arquivos.map((arquivo, indice) => {
        const item = document.createElement("li");
        const nome = Object.assign(document.createElement("span"), { textContent: arquivo.name });
        const peso = Object.assign(document.createElement("small"), { textContent: tamanhoLegivel(arquivo.size) });
        const tirar = Object.assign(document.createElement("button"), { type: "button", textContent: "Tirar" });
        tirar.setAttribute("aria-label", `Tirar ${arquivo.name}`);
        tirar.addEventListener("click", () => {
          gaveta.arquivos.splice(indice, 1);
          desenharGaveta(gaveta);
        });
        item.append(nome, peso, tirar);
        return item;
      }),
    );
  };

  for (const gaveta of gavetas) {
    gaveta.entrada?.addEventListener("change", () => {
      const recusados = [];
      for (const arquivo of gaveta.entrada.files ?? []) {
        if (!tipoDe(arquivo)) recusados.push(`“${arquivo.name}” não é JPG, PNG, WEBP, HEIC, SVG nem PDF`);
        else if (arquivo.size > LIMITE_ARQUIVO_BYTES) recusados.push(`“${arquivo.name}” passa de 25 MB`);
        else if (arquivo.size === 0) recusados.push(`“${arquivo.name}” está vazio`);
        else if (gaveta.arquivos.length >= gaveta.maximo) recusados.push(`“${arquivo.name}” passou do limite de ${gaveta.maximo} em ${gaveta.rotulo}`);
        else gaveta.arquivos.push(arquivo);
      }
      // Zera o <input>: sem isto, escolher o mesmo arquivo de novo não dispara "change".
      gaveta.entrada.value = "";
      desenharGaveta(gaveta);
      erroArquivos.hidden = recusados.length === 0;
      erroArquivos.textContent = recusados.length ? `Ficou de fora: ${recusados.join("; ")}.` : "";
    });
  }

  // Modo de teste (/marca/briefing?teste=1): põe um PNG de um pixel na gaveta
  // do logo. Serve para conferir o envio de ponta a ponta — respostas, pasta e
  // arquivo no balde — de um navegador que não tem como abrir o seletor de
  // arquivos. Quem cair aqui por engano só ganha um pixel na lista, e pode tirar.
  if (new URLSearchParams(location.search).has("teste") && gavetas[0]) {
    const pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    const bytes = Uint8Array.from(atob(pixel), (letra) => letra.charCodeAt(0));
    gavetas[0].arquivos.push(new File([bytes], "teste-de-envio.png", { type: "image/png" }));
    desenharGaveta(gavetas[0]);
  }

  // ============================================================
  // A mensagem do WhatsApp (plano B: quando o servidor não responde)
  // ============================================================
  const lerRespostas = () => {
    const dados = new FormData(form);
    const t = (nome) => limpo(dados.get(nome));
    return { t };
  };

  const callEscolhida = (t) =>
    t("dia") && HORARIOS[t("horario")] ? `${dataPorExtenso(t("dia"))}, ${HORARIOS[t("horario")]} (horário de Cuiabá)` : "";

  const mensagemCompleta = () => {
    const { t } = lerRespostas();
    const casa = [t("casa"), t("tipo") && `(${t("tipo")})`].filter(Boolean).join(" ");
    const ia = [t("ia"), t("conta")].filter(Boolean).join(", ");
    const artes = [t("quem"), t("quantas")].filter(Boolean).join(", ");
    const call = callEscolhida(t);
    const linhas = [
      ["Casa", casa],
      ["Cidade", t("cidade")],
      ["Responsável", t("nome")],
      ["WhatsApp", t("whatsapp")],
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
    ]
      .filter(([, valor]) => valor)
      .map(([rotulo, valor]) => `${rotulo}: ${valor}`);
    return ["*Briefing Marca Pronta*", ...linhas, "Os arquivos eu mando aqui na conversa."].join("\n");
  };

  const enderecoDoWhatsApp = (texto) => `https://wa.me/${WHATSAPP_COMERCIAL}?text=${encodeURIComponent(texto)}`;

  // ============================================================
  // Envio
  // ============================================================
  const mostrarErro = (texto, campo) => {
    erro.textContent = texto;
    erro.hidden = false;
    campo?.focus();
    if (!campo) erro.scrollIntoView({ block: "center" });
  };
  const limparErro = () => {
    erro.hidden = true;
    planoB.hidden = true;
  };
  const ocupar = (texto) => {
    enviar.disabled = Boolean(texto);
    enviar.textContent = texto ? "Enviando…" : "Enviar briefing";
    andamento.hidden = !texto;
    andamento.textContent = texto ?? "";
  };

  /** Confere o formulário. Devolve `false` (com o aviso na tela) se faltar algo. */
  const conferir = () => {
    const faltando = [...form.querySelectorAll("[required]")].find((campo) => {
      if (campo.type === "radio") return !form.querySelector(`[name="${campo.name}"]:checked`);
      if (campo.type === "checkbox") return !campo.checked;
      // Telefone "preenchido" com meia dúzia de dígitos não serve para ligar de volta.
      if (campo.type === "tel") return campo.value.replace(/\D/g, "").length < 10;
      return !limpo(campo.value);
    });
    if (faltando) {
      const frases = {
        casa: "Falta preencher o nome da casa.",
        nome: "Falta preencher o seu nome.",
        whatsapp: "Falta o seu WhatsApp, com DDD.",
        ia: "Falta dizer qual IA você usa.",
        consentimento: "Para eu guardar suas respostas e arquivos, marque a caixa de autorização.",
      };
      mostrarErro(frases[faltando.name] ?? "Falta preencher um campo.", faltando);
      return false;
    }
    // Dia sem horário (ou o contrário) não marca call nenhuma: melhor avisar
    // do que guardar o briefing sem a data que a pessoa achou que escolheu.
    const dia = form.querySelector('input[name="dia"]:checked');
    const horario = form.querySelector('input[name="horario"]:checked');
    if (dia && !horario) {
      mostrarErro("Você escolheu o dia da call. Falta o horário.", horarios.find((h) => !h.disabled));
      return false;
    }
    if (horario && !dia) {
      mostrarErro("Você escolheu o horário da call. Falta o dia.", caixaDias?.querySelector("input:not(:disabled)"));
      return false;
    }
    return true;
  };

  /** Os arquivos escolhidos, em fila, cada um já com o tipo certo. */
  const filaDeArquivos = () =>
    gavetas.flatMap((gaveta) =>
      gaveta.arquivos.map((arquivo) => ({
        gaveta: gaveta.nome,
        nome: arquivo.name,
        tipo: tipoDe(arquivo),
        tamanho: arquivo.size,
        arquivo,
      })),
    );

  /**
   * Sobe um arquivo pelo endereço assinado. O corpo é o mesmo que a biblioteca
   * do Supabase monta no navegador: um FormData com `cacheControl` e o arquivo
   * num campo sem nome. O tipo vai no próprio arquivo — o balde recusa o que
   * chegar sem tipo.
   */
  const subir = async (item) => {
    if (!item.url) return false;
    try {
      const corpo = new FormData();
      corpo.append("cacheControl", "3600");
      corpo.append("", new File([item.arquivo], item.nome, { type: item.tipo }));
      // Sem cabeçalho próprio de propósito: o endereço assinado já carrega a
      // permissão, e cada cabeçalho a mais é uma chance de o navegador barrar
      // o envio entre um domínio e outro.
      const resposta = await fetch(item.url, { method: "PUT", body: corpo });
      return resposta.ok;
    } catch {
      return false;
    }
  };

  // O que a tela final precisa lembrar entre uma tentativa e outra.
  const envio = { casa: "", pasta: "", call: "", fila: [], subiram: 0 };

  const subirFila = async () => {
    const pendentes = envio.fila.filter((item) => !item.ok);
    for (const [indice, item] of pendentes.entries()) {
      const texto = `Enviando arquivo ${indice + 1} de ${pendentes.length}: ${item.nome}`;
      ocupar(texto);
      estado.textContent = texto;
      item.ok = await subir(item);
      if (item.ok) envio.subiram += 1;
    }
    ocupar(null);
    estado.textContent = "";
  };

  const mostrarFim = () => {
    const falharam = envio.fila.filter((item) => !item.ok);
    const total = envio.fila.length;

    titulo.textContent = falharam.length ? "Recebi suas respostas." : "Recebi tudo.";
    const partes = [];
    if (envio.call) partes.push(`Sua call ficou reservada para ${envio.call}.`);
    if (total && !falharam.length) partes.push(total === 1 ? "O arquivo chegou." : `Os ${total} arquivos chegaram.`);
    if (!total) partes.push("Você não mandou arquivos por aqui: se preferir, mande pelo WhatsApp.");
    if (falharam.length) {
      partes.push(
        falharam.length === 1
          ? "Um arquivo não subiu. Tente de novo ou mande pelo WhatsApp:"
          : `${falharam.length} arquivos não subiram. Tente de novo ou mande pelo WhatsApp:`,
      );
    } else {
      partes.push("Último passo: me avisa no WhatsApp para eu confirmar.");
    }
    textoFinal.textContent = partes.join(" ");

    listaFalhas.hidden = falharam.length === 0;
    listaFalhas.replaceChildren(
      ...falharam.map((item) => Object.assign(document.createElement("li"), { textContent: item.nome })),
    );
    // Só dá para tentar de novo o que tem endereço assinado.
    deNovo.hidden = !falharam.some((item) => item.url);

    const linhas = [
      "*Briefing enviado — Marca Pronta*",
      `Casa: ${envio.casa}`,
      envio.call && `Call: ${envio.call}`,
      `Pasta: ${envio.pasta}`,
      total ? `Arquivos enviados: ${envio.subiram} de ${total}` : "Arquivos: nenhum pelo formulário",
      falharam.length ? `Não subiram: ${emLista(falharam.map((item) => item.nome))}` : "",
    ].filter(Boolean);
    abrir.href = enderecoDoWhatsApp(linhas.join("\n"));

    form.hidden = true;
    painel.hidden = false;
    painel.focus();
    painel.scrollIntoView({ block: "start" });
  };

  form.addEventListener("submit", async (evento) => {
    evento.preventDefault();
    limparErro();
    if (!conferir()) return;

    const { t } = lerRespostas();
    const fila = filaDeArquivos();
    const corpo = Object.fromEntries(
      [...new FormData(form).entries()].filter(([nome, valor]) => typeof valor === "string" && nome !== "consentimento"),
    );
    corpo.consentimento = true;
    // Quem chegou pela página de pagamento traz o pedido no endereço (?p=<token>):
    // vai junto, para o servidor ligar este briefing ao pagamento.
    const pedido = new URLSearchParams(location.search).get("p");
    if (pedido && /^[0-9a-f]{40}$/.test(pedido)) corpo.pedido = pedido;
    corpo.arquivos = fila.map(({ gaveta, nome, tipo, tamanho }) => ({ gaveta, nome, tipo, tamanho }));

    ocupar("Guardando suas respostas…");
    let resposta;
    let dados;
    try {
      resposta = await fetch("/v1/marca-pronta/briefing", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(corpo),
      });
      dados = await resposta.json().catch(() => ({}));
    } catch {
      resposta = null;
    }
    ocupar(null);

    if (!resposta || resposta.status >= 500) {
      // Servidor fora do ar ou banco sem a migração: as respostas não podem se perder.
      mostrarErro(
        dados?.error?.message ?? "Não consegui guardar agora. Tente de novo em instantes ou mande as respostas pelo WhatsApp.",
      );
      planoB.hidden = false;
      return;
    }
    if (!resposta.ok || dados?.success === false) {
      mostrarErro(dados?.error?.message ?? "Não deu certo. Confira os campos e tente de novo.");
      if (resposta.status === 409) {
        // Outra casa pegou o horário enquanto a pessoa preenchia: mostra a agenda atualizada.
        await carregarAgenda();
        document.getElementById("mp-rot-dia")?.scrollIntoView({ block: "center" });
      }
      return;
    }

    const criado = dados?.data ?? {};
    envio.casa = t("casa");
    envio.pasta = criado.pasta ?? "";
    envio.call = criado.call ?? "";
    envio.subiram = 0;
    // O servidor devolve os endereços na mesma ordem em que os arquivos foram.
    envio.fila = fila.map((item, indice) => ({ ...item, url: criado.envios?.[indice]?.url ?? null, ok: false }));

    await subirFila();
    esquecerRascunho();
    mostrarFim();
  });

  deNovo.addEventListener("click", async () => {
    deNovo.disabled = true;
    await subirFila();
    deNovo.disabled = false;
    mostrarFim();
  });

  planoB.addEventListener("click", () => {
    window.open(enderecoDoWhatsApp(mensagemCompleta()), "_blank", "noopener");
  });

  // ============================================================
  // Partida
  // ============================================================
  // Os dias precisam existir antes de o rascunho voltar, senão a escolha do
  // dia não tem onde pousar.
  montarDias();
  restaurarRascunho();
  atualizarAgenda();
  caixaDias?.addEventListener("change", atualizarAgenda);
  carregarAgenda().then(gravarRascunho);

  form.addEventListener("input", gravarRascunho);
  form.addEventListener("change", gravarRascunho);
  // O aviso de "falta preencher" some assim que a pessoa mexe em algo: aviso
  // velho ao lado de campo já corrigido só confunde.
  form.addEventListener("input", limparErro);
  form.addEventListener("change", limparErro);
}
