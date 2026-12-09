import { del, ErroApi, esquecerChave, get, patch, post, put, salvarSessao } from "./api.js";

/**
 * Administração da Marca Pronta (/marca/admin).
 *
 * Três telas numa página só, trocadas pelo que vem depois do "#":
 *   #/               agenda das calls + lista de clientes
 *   #/cliente/<id>   um cliente: respostas, call, etapa, arquivos e anotações
 *   (sem sessão)     entrar
 *
 * A sessão é a mesma do painel (/js/api.js guarda e renova o token). Quem
 * decide se a pessoa pode ver é o servidor: 401 → tela de entrar; 403 → a
 * conta existe mas não é da equipe.
 *
 * TUDO o que vem do cliente (nome da casa, respostas, nome de arquivo) entra
 * na tela por `textContent`, nunca por innerHTML: é texto que um estranho
 * digitou num formulário público.
 */

const BASE = "/v1/admin/marca-pronta";
const FUSO = "America/Cuiaba";
const HORARIOS = { T10: "10h às 12h", T16: "16h às 18h" };
const DIAS_NA_AGENDA = 21;
const UM_DIA = 86_400_000;
const NOME_DA_GAVETA = { raiz: "Briefing", logo: "Logo", fotos: "Fotos", cardapio: "Cardápio", artes: "Artes já postadas" };

const telaCarregando = document.getElementById("adm-carregando");
const telaEntrar = document.getElementById("adm-entrar");
const telaPainel = document.getElementById("adm-painel");
const telaCliente = document.getElementById("adm-cliente");
const caixaAgenda = document.getElementById("adm-agenda");
const caixaClientes = document.getElementById("adm-clientes");
const avisoGeral = document.getElementById("adm-erro");
const botaoSair = document.getElementById("adm-sair");
const formLogin = document.getElementById("adm-login");
const erroLogin = document.getElementById("adm-login-erro");

/** As etapas chegam do servidor junto com o painel: uma lista só para o banco e para a tela. */
let etapas = {};

// ============================================================
// Ajudantes de tela
// ============================================================
function el(tag, props = {}, filhos = []) {
  const no = document.createElement(tag);
  for (const [chave, valor] of Object.entries(props)) {
    if (valor === null || valor === undefined || valor === false) continue;
    if (chave === "texto") no.textContent = valor;
    else if (chave === "classe") no.className = valor;
    else if (chave.startsWith("on")) no.addEventListener(chave.slice(2), valor);
    else no.setAttribute(chave, valor === true ? "" : String(valor));
  }
  for (const filho of [].concat(filhos)) if (filho) no.append(filho);
  return no;
}

const mostrar = (tela) => {
  for (const outra of [telaCarregando, telaEntrar, telaPainel, telaCliente]) outra.hidden = outra !== tela;
  botaoSair.hidden = tela === telaEntrar || tela === telaCarregando;
  avisoGeral.hidden = true;
};
const avisar = (texto) => {
  avisoGeral.textContent = texto;
  avisoGeral.hidden = false;
  avisoGeral.scrollIntoView({ block: "center" });
};

const dataHora = (iso) =>
  new Intl.DateTimeFormat("pt-BR", { timeZone: FUSO, day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).format(
    new Date(iso),
  );
const semPonto = (texto) => texto.replace(".", "");
const diaCurto = (ms) => ({
  semana: semPonto(new Intl.DateTimeFormat("pt-BR", { timeZone: "UTC", weekday: "short" }).format(ms)),
  data: semPonto(new Intl.DateTimeFormat("pt-BR", { timeZone: "UTC", day: "numeric", month: "short" }).format(ms)).replace(" de ", " "),
});
const tamanhoLegivel = (bytes) =>
  bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1).replace(".", ",")} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;
const dinheiro = (valor) => new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(Number(valor) || 0);

/**
 * Toda chamada passa por aqui: sessão vencida volta para o login em vez de
 * deixar a tela pela metade.
 */
async function chamar(acao) {
  try {
    return await acao();
  } catch (e) {
    if (e instanceof ErroApi && e.status === 401) {
      mostrar(telaEntrar);
      return null;
    }
    if (e instanceof ErroApi && e.status === 403) {
      mostrar(telaEntrar);
      erroLogin.textContent = "Esta conta não é da equipe Brasa Food. Entre com outra.";
      erroLogin.hidden = false;
      return null;
    }
    avisar(e?.message ?? "Não deu certo. Tente de novo.");
    return null;
  }
}

// ============================================================
// Agenda
// ============================================================
function desenharAgenda(painel) {
  const reservas = new Map();
  for (const cliente of painel.clientes) {
    if (cliente.call) reservas.set(`${cliente.call.dia}${cliente.call.horario}`, cliente);
  }
  const fechados = new Set(painel.bloqueios.map((b) => `${b.dia}${b.horario}`));
  const inicio = Date.parse(`${painel.hoje}T00:00:00Z`);

  const mudar = async (dia, horario, fechado) => {
    if ((await chamar(() => put(`${BASE}/agenda`, { dia, horario, fechado }))) !== null) await abrirPainel();
  };

  caixaAgenda.replaceChildren(
    ...Array.from({ length: DIAS_NA_AGENDA }, (_, i) => {
      const ms = inicio + i * UM_DIA;
      const dia = new Date(ms).toISOString().slice(0, 10);
      const { semana, data } = diaCurto(ms);
      const diaFechado = fechados.has(dia);

      const vagas = Object.entries(HORARIOS).map(([horario, rotulo]) => {
        const cliente = reservas.get(`${dia}${horario}`);
        if (cliente) {
          return el("a", { classe: "mp-adm-vaga mp-adm-vaga-call", href: `#/cliente/${cliente.id}` }, [
            el("small", { texto: rotulo }),
            el("b", { texto: cliente.casa }),
          ]);
        }
        const fechado = diaFechado || fechados.has(`${dia}${horario}`);
        return el(
          "button",
          {
            type: "button",
            classe: `mp-adm-vaga ${fechado ? "mp-adm-vaga-fechada" : ""}`,
            // Com o dia inteiro fechado, o horário sozinho não abre: abre-se o dia.
            disabled: diaFechado,
            "aria-pressed": String(fechado),
            onclick: () => mudar(dia, horario, !fechado),
          },
          [el("small", { texto: rotulo }), el("b", { texto: fechado ? "Fechado" : "Livre" })],
        );
      });

      return el("div", { classe: "mp-adm-dia" }, [
        el("div", { classe: "mp-adm-dia-nome" }, [el("small", { texto: semana }), el("b", { texto: data })]),
        ...vagas,
        el("button", {
          type: "button",
          classe: "mp-elo mp-botao-texto mp-adm-dia-fechar",
          texto: diaFechado ? "Abrir o dia" : "Fechar o dia",
          onclick: () => mudar(dia, "", !diaFechado),
        }),
      ]);
    }),
  );
}

// ============================================================
// Lista de clientes
// ============================================================
function desenharClientes(painel) {
  // Briefings que vieram de um pedido pago pelo site.
  const pagos = new Set((painel.pedidos ?? []).filter((p) => p.status === "pago" && p.briefing_id).map((p) => p.briefing_id));
  if (painel.clientes.length === 0) {
    caixaClientes.replaceChildren(
      el("p", { classe: "mp-lide", texto: "Nenhum briefing ainda. Quando um cliente enviar o formulário, ele aparece aqui." }),
    );
    return;
  }
  caixaClientes.replaceChildren(
    ...painel.clientes.map((cliente) =>
      el("a", { classe: "mp-adm-cliente", href: `#/cliente/${cliente.id}` }, [
        el("div", {}, [
          el("b", { classe: "mp-adm-cliente-casa", texto: cliente.casa }),
          el("span", { texto: [cliente.responsavel, cliente.cidade].filter(Boolean).join(", ") }),
          el("span", { texto: cliente.call ? `Call: ${cliente.call.texto}` : "Sem call marcada" }),
          el("small", {
            texto: [
              `Recebido em ${dataHora(cliente.criado_em)}`,
              plural(cliente.arquivos_previstos, "arquivo", "arquivos"),
              plural(cliente.anotacoes, "anotação", "anotações"),
              pagos.has(cliente.id) ? "Pago pelo site" : null,
            ]
              .filter(Boolean)
              .join(" · "),
          }),
        ]),
        el("span", { classe: `mp-adm-etapa mp-adm-etapa-${cliente.etapa}`, texto: etapas[cliente.etapa] ?? cliente.etapa }),
      ]),
    ),
  );
}

// ============================================================
// Pagamentos que ainda não viraram briefing
// ============================================================
const ROTULO_DO_PAGAMENTO = { pago: "Pago", pendente: "Não pagou", estornado: "Devolvido" };

function desenharPagamentos(painel) {
  const bloco = document.getElementById("adm-pagamentos-bloco");
  const soltos = (painel.pedidos ?? []).filter((p) => !p.briefing_id);
  bloco.hidden = soltos.length === 0;
  document.getElementById("adm-pagamentos").replaceChildren(
    ...soltos.map((pedido) => {
      const numero = String(pedido.whatsapp ?? "").replace(/\D/g, "");
      const acoes = [];
      if (numero.length >= 10) {
        acoes.push(
          el("a", {
            classe: "mp-elo",
            href: `https://wa.me/${numero.startsWith("55") ? numero : `55${numero}`}`,
            target: "_blank",
            rel: "noopener",
            texto: "Chamar no WhatsApp",
          }),
        );
      }
      if (pedido.link_do_briefing) {
        const copiar = el("button", { type: "button", classe: "mp-elo mp-botao-texto", texto: "Copiar o link do formulário" });
        copiar.addEventListener("click", async () => {
          try {
            await navigator.clipboard.writeText(new URL(pedido.link_do_briefing, location.origin).href);
            copiar.textContent = "Link copiado";
          } catch {
            copiar.textContent = new URL(pedido.link_do_briefing, location.origin).href;
          }
        });
        acoes.push(copiar);
      }
      return el("div", { classe: "mp-adm-cliente mp-adm-pagamento" }, [
        el("div", {}, [
          el("b", { classe: "mp-adm-cliente-casa", texto: pedido.nome }),
          el("span", { texto: `${dinheiro(pedido.valor)} no ${pedido.forma === "pix" ? "Pix" : "cartão"}` }),
          el("small", {
            texto: pedido.pago_em ? `Pago em ${dataHora(pedido.pago_em)}` : `Cobrança gerada em ${dataHora(pedido.criado_em)}`,
          }),
          el("span", { classe: "mp-adm-pagamento-acoes" }, acoes),
        ]),
        el("span", {
          classe: `mp-adm-etapa mp-adm-etapa-${pedido.status === "pago" ? "entregue" : "recebido"}`,
          texto: ROTULO_DO_PAGAMENTO[pedido.status] ?? pedido.status,
        }),
      ]);
    }),
  );
}

// ============================================================
// Movimento (funil)
// ============================================================
const ETAPAS_DO_FUNIL = [
  ["pagina", "Entraram na página"],
  ["arte", "Pediram a arte grátis"],
  ["pagamento", "Abriram o pagamento"],
  ["cobrancas", "Geraram cobrança"],
  ["pagos", "Pagaram"],
  ["formularios", "Enviaram o formulário"],
];
const NOME_DA_ORIGEM = {
  direct: "botão do direct",
  instagram: "Instagram",
  facebook: "Facebook",
  whatsapp: "WhatsApp",
  busca: "busca",
  direto: "link direto",
  outro: "outros sites",
};

function desenharFunil(painel) {
  const bloco = document.getElementById("adm-funil-bloco");
  bloco.hidden = !painel.funil;
  if (!painel.funil) return;
  const { hoje, semana, origens, sites = [] } = painel.funil;
  document.getElementById("adm-funil").replaceChildren(
    ...ETAPAS_DO_FUNIL.map(([chave, rotulo]) =>
      el("tr", {}, [el("th", { scope: "row", texto: rotulo }), el("td", { texto: String(hoje[chave] ?? 0) }), el("td", { texto: String(semana[chave] ?? 0) })]),
    ),
  );
  document.getElementById("adm-origens").textContent = origens.length
    ? `De onde vieram as visitas da página nos 7 dias: ${origens.map((o) => `${NOME_DA_ORIGEM[o.origem] ?? o.origem} (${o.total})`).join(", ")}.`
    : "Ainda sem visita contada. O contador começou em 8 de dezembro.";
  const linhaDosSites = document.getElementById("adm-sites");
  linhaDosSites.hidden = !sites.length;
  linhaDosSites.textContent = sites.length ? `Os "outros sites" são: ${sites.map((s) => `${s.site} (${s.total})`).join(", ")}.` : "";
}

async function abrirPainel() {
  const painel = await chamar(() => get(BASE));
  if (!painel) return;
  etapas = painel.etapas ?? {};
  desenharAgenda(painel);
  desenharClientes(painel);
  desenharPagamentos(painel);
  desenharFunil(painel);
  mostrar(telaPainel);
}

// ============================================================
// Um cliente
// ============================================================
function blocoDeArquivos(arquivos) {
  if (arquivos.length === 0) {
    return [el("p", { classe: "mp-lide", texto: "A pasta está vazia: nenhum arquivo chegou pelo formulário." })];
  }
  const porGaveta = new Map();
  for (const arquivo of arquivos) {
    if (!porGaveta.has(arquivo.gaveta)) porGaveta.set(arquivo.gaveta, []);
    porGaveta.get(arquivo.gaveta).push(arquivo);
  }
  // O endereço assinado abre o arquivo; com &download= ele baixa com o nome certo.
  const baixar = (arquivo) => (arquivo.url ? `${arquivo.url}&download=${encodeURIComponent(arquivo.nome)}` : null);
  // HEIC é imagem, mas quase nenhum navegador mostra: fica como arquivo para baixar.
  const ehFoto = (arquivo) => /^image\/(jpeg|png|webp|svg\+xml)$/.test(arquivo.tipo);

  return [...porGaveta.entries()].map(([gaveta, itens]) =>
    el("div", { classe: "mp-adm-gaveta" }, [
      el("h3", { texto: `${NOME_DA_GAVETA[gaveta] ?? gaveta} (${itens.length})` }),
      el(
        "div",
        { classe: "mp-adm-arquivos" },
        itens.map((arquivo) =>
          el("figure", { classe: "mp-adm-arquivo" }, [
            ehFoto(arquivo) && arquivo.url
              ? el("a", { href: arquivo.url, target: "_blank", rel: "noopener" }, [
                  el("img", { src: arquivo.url, alt: arquivo.nome, loading: "lazy", referrerpolicy: "no-referrer" }),
                ])
              : el("a", { classe: "mp-adm-arquivo-papel", href: arquivo.url, target: "_blank", rel: "noopener" }, [
                  el("span", { texto: (arquivo.nome.split(".").pop() ?? "").toUpperCase() }),
                ]),
            el("figcaption", {}, [
              el("span", { texto: arquivo.nome }),
              el("small", { texto: tamanhoLegivel(arquivo.tamanho) }),
              arquivo.url
                ? el("a", { classe: "mp-elo", href: baixar(arquivo), texto: "Baixar" })
                : el("small", { texto: "Sem endereço: recarregue a página" }),
            ]),
          ]),
        ),
      ),
    ]),
  );
}

function desenharCliente(cliente) {
  const id = cliente.id;
  const recarregar = () => abrirCliente(id);

  // ---- Etapa
  const etapa = el(
    "div",
    { classe: "mp-opcoes", role: "radiogroup", "aria-label": "Etapa" },
    Object.entries(etapas).map(([valor, rotulo]) =>
      el("label", { classe: "mp-opcao" }, [
        el("input", {
          type: "radio",
          name: "etapa",
          value: valor,
          checked: valor === cliente.etapa,
          onchange: async () => {
            if ((await chamar(() => patch(`${BASE}/${id}`, { etapa: valor }))) === null) recarregar();
          },
        }),
        el("span", { texto: rotulo }),
      ]),
    ),
  );

  // ---- Call
  const dia = el("input", { type: "date", value: cliente.call?.dia ?? "", "aria-label": "Dia da call" });
  const horario = el(
    "select",
    { "aria-label": "Horário da call" },
    Object.entries(HORARIOS).map(([valor, rotulo]) => el("option", { value: valor, texto: rotulo, selected: valor === cliente.call?.horario })),
  );
  const call = el("div", { classe: "mp-adm-call" }, [
    el("p", { classe: "mp-adm-call-atual", texto: cliente.call ? cliente.call.texto : "Sem call marcada." }),
    el("div", { classe: "mp-adm-call-mudar" }, [
      dia,
      horario,
      el("button", {
        type: "button",
        classe: "mp-botao mp-botao-contorno mp-botao-p",
        texto: cliente.call ? "Remarcar" : "Marcar",
        onclick: async () => {
          if (!dia.value) return avisar("Escolha o dia da call.");
          if ((await chamar(() => patch(`${BASE}/${id}`, { call: { dia: dia.value, horario: horario.value } }))) !== null) recarregar();
        },
      }),
      cliente.call &&
        el("button", {
          type: "button",
          classe: "mp-elo mp-botao-texto",
          texto: "Liberar o horário",
          onclick: async () => {
            if ((await chamar(() => patch(`${BASE}/${id}`, { call: null }))) !== null) recarregar();
          },
        }),
    ]),
  ]);

  // ---- Anotações
  const campo = el("textarea", { rows: 4, maxlength: 4000, placeholder: "O que foi feito, o que ficou combinado, o que falta." });
  const anotacoes = el("div", { classe: "mp-adm-anotacoes" }, [
    el("label", { classe: "mp-campo" }, [el("span", { texto: "Nova anotação" }), campo]),
    el("button", {
      type: "button",
      classe: "mp-botao mp-botao-p",
      texto: "Salvar anotação",
      onclick: async () => {
        if (!campo.value.trim()) return campo.focus();
        if ((await chamar(() => post(`${BASE}/${id}/anotacoes`, { texto: campo.value }))) !== null) recarregar();
      },
    }),
    cliente.anotacoes.length === 0
      ? el("p", { classe: "mp-form-nota", texto: "Nenhuma anotação ainda." })
      : el(
          "ul",
          { classe: "mp-adm-notas" },
          cliente.anotacoes.map((nota) =>
            el("li", {}, [
              el("small", { texto: [dataHora(nota.criado_em), nota.autor].filter(Boolean).join(" · ") }),
              el("p", { texto: nota.texto }),
              el("button", {
                type: "button",
                classe: "mp-elo mp-botao-texto",
                texto: "Apagar",
                onclick: async () => {
                  if (!confirm("Apagar esta anotação?")) return;
                  if ((await chamar(() => del(`${BASE}/${id}/anotacoes/${nota.id}`))) !== null) recarregar();
                },
              }),
            ]),
          ),
        ),
  ]);

  const whatsapp = cliente.respostas.find((r) => r.rotulo === "WhatsApp")?.valor.replace(/\D/g, "") ?? "";

  telaCliente.replaceChildren(
    el("a", { classe: "mp-elo", href: "#/", texto: "Voltar para a agenda" }),
    el("h1", { classe: "mp-h2 mp-adm-titulo", texto: cliente.casa }),
    el("p", { classe: "mp-form-nota", texto: `Recebido em ${dataHora(cliente.criado_em)} · pasta ${cliente.pasta}` }),
    whatsapp.length >= 10 &&
      el("p", {}, [
        el("a", {
          classe: "mp-botao mp-botao-p",
          href: `https://wa.me/${whatsapp.startsWith("55") ? whatsapp : `55${whatsapp}`}`,
          target: "_blank",
          rel: "noopener",
          texto: "Chamar no WhatsApp",
        }),
      ]),

    el("h2", { classe: "mp-adm-sub", texto: "Etapa" }),
    etapa,
    el("h2", { classe: "mp-adm-sub", texto: "Call" }),
    call,
    el("h2", { classe: "mp-adm-sub", texto: "Anotações" }),
    anotacoes,
    el("h2", { classe: "mp-adm-sub", texto: "Arquivos da pasta" }),
    ...blocoDeArquivos(cliente.arquivos),
    el("h2", { classe: "mp-adm-sub", texto: "Respostas" }),
    el(
      "dl",
      { classe: "mp-itens" },
      cliente.respostas.map((r) => el("div", { classe: "mp-item" }, [el("dt", { texto: r.rotulo }), el("dd", { texto: r.valor })])),
    ),

    el("div", { classe: "mp-adm-perigo" }, [
      el("button", {
        type: "button",
        classe: "mp-elo mp-botao-texto",
        texto: "Apagar este cliente e todos os arquivos",
        onclick: async () => {
          if (!confirm(`Apagar ${cliente.casa}? Os arquivos, as anotações e as respostas somem de vez. Não dá para desfazer.`)) return;
          if ((await chamar(() => del(`${BASE}/${id}`))) !== null) location.hash = "#/";
        },
      }),
    ]),
  );
  mostrar(telaCliente);
  scrollTo(0, 0);
}

async function abrirCliente(id) {
  // As etapas vêm com o painel; quem cai direto no cliente (link salvo) busca primeiro.
  if (Object.keys(etapas).length === 0) {
    const painel = await chamar(() => get(BASE));
    if (!painel) return;
    etapas = painel.etapas ?? {};
  }
  const cliente = await chamar(() => get(`${BASE}/${encodeURIComponent(id)}`));
  if (cliente) desenharCliente(cliente);
  else if (telaEntrar.hidden) {
    // Cliente que não existe mais: volta para a lista, com o aviso na tela.
    const aviso = avisoGeral.textContent;
    await abrirPainel();
    if (aviso) avisar(aviso);
  }
}

// ============================================================
// Entrar, sair e o roteador
// ============================================================
const rotear = () => {
  const [, tela, id] = location.hash.split("/");
  if (tela === "cliente" && id) return abrirCliente(id);
  return abrirPainel();
};

formLogin.addEventListener("submit", async (evento) => {
  evento.preventDefault();
  erroLogin.hidden = true;
  const dados = new FormData(formLogin);
  try {
    const sessao = await post("/v1/auth/login", { email: String(dados.get("email") ?? "").trim(), senha: String(dados.get("senha") ?? "") });
    salvarSessao(sessao);
    formLogin.reset();
    mostrar(telaCarregando);
    await rotear();
  } catch (e) {
    erroLogin.textContent = e?.message ?? "Não deu para entrar. Confira o e-mail e a senha.";
    erroLogin.hidden = false;
  }
});

botaoSair.addEventListener("click", () => {
  esquecerChave();
  telaCliente.replaceChildren();
  caixaClientes.replaceChildren();
  caixaAgenda.replaceChildren();
  mostrar(telaEntrar);
});

addEventListener("hashchange", rotear);
rotear();
