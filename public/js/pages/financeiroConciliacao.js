import { del, get, post, postArquivo } from "../api.js";
import { avisar, campoDeFormulario, comIcone, dinheiro, el, esqueleto, estadoDeErro, etiqueta, ICONES, indicador, limpar, plural, vazio } from "../ui.js";
import { nomeDaCategoria, seletorDeCategoria } from "./financeiroConta.js";

/**
 * Conciliação bancária: o extrato do banco conferido com o Financeiro.
 *
 * O dono manda o extrato (OFX, CSV, PDF ou foto) e cada linha volta de um
 * de três jeitos: já está no Financeiro; casou com uma conta em aberto (um
 * clique dá a baixa); ou é nova (vira lançamento já pago, com categoria e
 * fornecedor sugeridos). O que ele escolhe hoje fica na memória: o mesmo
 * nome no próximo extrato já vem preenchido.
 */

const SITUACAO = {
  conciliado: ["Já está no financeiro", "etiqueta-ok"],
  casou: ["Achei a conta", "etiqueta-info"],
  novo: ["Não está no financeiro", "etiqueta-alerta"],
};

const FILTROS = [
  ["todas", "Todas"],
  ["casou", "Achei a conta"],
  ["novo", "Novas"],
  ["conciliado", "Já conciliadas"],
];

const dataCurta = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;

export async function conciliacaoBancaria(raiz, ctx) {
  const corpo = el("div", { classe: "pilha" });
  raiz.append(corpo);
  const base = `/v1/venues/${encodeURIComponent(ctx.venue)}/financeiro`;

  let cad;
  let memoria = [];
  let lido = null; // a resposta do servidor
  let decisoes = new Map(); // id → { acao, lancamento_id, descricao, categoria_id, fornecedor_id, fonteIA }
  let filtro = "todas";
  let arquivo = null;
  let contaId = "";

  corpo.append(esqueleto({ cartoes: 1, linhas: 4 }));
  try {
    [cad, memoria] = await Promise.all([get(`${base}/cadastros`), get(`${base}/conciliacao/memoria`).catch(() => [])]);
  } catch (e) {
    limpar(corpo).append(estadoDeErro("Não deu para abrir a conciliação", e.message, () => location.reload()));
    return;
  }
  const contas = cad.contas.filter((c) => c.ativo !== false);
  contaId = contas.find((c) => c.tipo !== "caixa")?.id ?? contas[0]?.id ?? "";
  desenhar();

  // ============================================================

  function desenhar() {
    limpar(corpo);
    if (contas.length === 0) {
      corpo.append(vazio("Cadastre o banco primeiro", "A conciliação confere o extrato de uma conta. Cadastre a conta do banco em Cadastros do financeiro.", el("a", { classe: "btn btn-primario", href: "#fin-cadastros", texto: "Cadastrar banco" })));
      return;
    }
    corpo.append(cartaoDoArquivo());
    if (lido) corpo.append(...resultado());
    corpo.append(cartaoDaMemoria());
  }

  function cartaoDoArquivo() {
    const seletorConta = el(
      "select",
      { classe: "select" },
      contas.map((c) => el("option", { value: c.id, texto: [c.nome, c.banco].filter(Boolean).join(" · "), selected: c.id === contaId })),
    );
    seletorConta.onchange = () => {
      contaId = seletorConta.value;
    };
    const entrada = el("input", { type: "file", accept: ".ofx,.qfx,.csv,.txt,.pdf,image/*", classe: "input" });
    const botao = el("button", { classe: "btn btn-primario", type: "button" }, comIcone(ICONES.busca, "Ler extrato"));
    const situacao = el("p", { classe: "muted", style: "margin:0", "aria-live": "polite" });

    botao.onclick = async () => {
      const escolhido = entrada.files?.[0] ?? arquivo;
      if (!escolhido) {
        avisar("Escolha o arquivo do extrato.", "erro");
        return;
      }
      arquivo = escolhido;
      botao.disabled = true;
      const ehIA = /\.pdf$/i.test(arquivo.name) || arquivo.type === "application/pdf" || arquivo.type.startsWith("image/");
      situacao.textContent = ehIA ? "A IA está lendo o extrato. Pode levar até um minuto…" : "Lendo o extrato…";
      try {
        const busca = new URLSearchParams({ conta: contaId, nome: arquivo.name, media_type: arquivo.type || "" });
        lido = await postArquivo(`${base}/conciliacao/ler?${busca}`, arquivo);
        decisoes = new Map(lido.conferidas.map((l) => [l.id, decisaoInicial(l)]));
        filtro = lido.conferidas.some((l) => l.situacao !== "conciliado") ? "todas" : "conciliado";
        desenhar();
      } catch (e) {
        avisar(e.message, "erro");
        situacao.textContent = "";
        botao.disabled = false;
      }
    };

    return el("section", { classe: "cartao formulario" }, [
      el("h2", { texto: "Conferir o extrato do banco" }),
      el("p", { classe: "muted", texto: "Mande o extrato e eu mostro o que já está no financeiro, o que bate com uma conta em aberto e o que falta lançar." }),
      el("div", { classe: "grade", style: "margin-top:12px" }, [
        campoDeFormulario("De qual conta é o extrato", seletorConta),
        campoDeFormulario("Arquivo do extrato", entrada, { ajuda: "OFX é o mais certeiro (no app do banco: Extrato → Exportar → OFX). CSV também serve. PDF ou foto: a IA lê." }),
      ]),
      el("div", { classe: "linha-campos", style: "margin-top:12px;align-items:center" }, [botao, situacao]),
    ]);
  }

  function decisaoInicial(l) {
    if (l.situacao === "conciliado") return { acao: "ignorar" };
    if (l.situacao === "casou") return { acao: "baixar", lancamento_id: l.lancamento.id };
    return {
      acao: "criar",
      descricao: l.sugestao.descricao,
      categoria_id: l.sugestao.categoria_id,
      fornecedor_id: l.sugestao.fornecedor_id,
    };
  }

  // ============================================================
  // O resultado da leitura
  // ============================================================

  function resultado() {
    const linhas = lido.conferidas;
    const conta = (s) => linhas.filter((l) => l.situacao === s).length;
    const entradas = linhas.filter((l) => l.valor > 0).reduce((t, l) => t + l.valor, 0);
    const saidas = linhas.filter((l) => l.valor < 0).reduce((t, l) => t + l.valor, 0);
    const pendentes = linhas.filter((l) => l.situacao !== "conciliado");
    const semCategoria = pendentes.filter((l) => decisoes.get(l.id)?.acao === "criar" && !decisoes.get(l.id)?.categoria_id);

    const partes = [];
    partes.push(
      el("div", { classe: "grade" }, [
        indicador({ rotulo: "Movimentos", valor: linhas.length, nota: `${lido.periodo ? `${dataCurta(lido.periodo.de)} a ${dataCurta(lido.periodo.ate)} · ` : ""}entrou ${dinheiro(entradas)} · saiu ${dinheiro(Math.abs(saidas))}`, iconePath: ICONES.banco, cor: "areia" }),
        indicador({ rotulo: "Já no financeiro", valor: conta("conciliado"), nota: "nada a fazer", iconePath: ICONES.checklist, cor: "musgo" }),
        indicador({ rotulo: "Achei a conta", valor: conta("casou"), nota: conta("casou") ? "é só confirmar a baixa" : "nenhuma conta em aberto bateu", iconePath: ICONES.recibo, cor: "pinho" }),
        indicador({ rotulo: "Faltam lançar", valor: conta("novo"), nota: conta("novo") ? "o banco tem e o financeiro não" : "nada faltando", iconePath: ICONES.alerta, cor: "marca", tom: conta("novo") ? "alerta" : undefined }),
      ]),
    );
    if (lido.avisos?.length) {
      partes.push(el("div", { classe: "aviso aviso-alerta" }, [el("strong", { texto: "Atenção na leitura" }), el("ul", { style: "margin:6px 0 0;padding-left:18px" }, lido.avisos.map((a) => el("li", { texto: a })))]));
    }
    if (linhas.length === 0) {
      partes.push(vazio("Nenhum movimento neste arquivo", "Confira se é o extrato certo, ou tente outro formato."));
      return partes;
    }

    const botoesFiltro = FILTROS.map(([id, rotulo]) => {
      const n = id === "todas" ? linhas.length : conta(id);
      return el("button", { classe: "fila-botao", type: "button", "aria-pressed": String(filtro === id), onclick: () => { filtro = id; desenhar(); } }, [
        el("span", { texto: rotulo }),
        n ? el("span", { classe: "fila-numero", texto: String(n) }) : null,
      ]);
    });
    const botaoIA = semCategoria.length
      ? el("button", { classe: "btn", type: "button", onclick: (e) => sugerirComIA(e.currentTarget, semCategoria) }, comIcone(ICONES.sugestao, `Sugerir categoria com IA (${semCategoria.length})`))
      : null;

    const visiveis = linhas.filter((l) => filtro === "todas" || l.situacao === filtro);
    partes.push(
      el("section", { classe: "cartao pilha" }, [
        el("div", { classe: "conc-topo" }, [el("div", { classe: "inbox-filas", role: "group", "aria-label": "Quais linhas mostrar" }, botoesFiltro), botaoIA]),
        el("datalist", { id: "conc-nomes" }, memoria.map((m) => el("option", { value: m.descricao }))),
        el("ul", { classe: "conc-lista" }, visiveis.map(linhaDoExtrato)),
      ]),
      rodapeDeConfirmar(pendentes),
    );
    return partes;
  }

  function linhaDoExtrato(l) {
    const d = decisoes.get(l.id);
    const [rotulo, variante] = SITUACAO[l.situacao];
    const valor = el("strong", { classe: `conc-valor ${l.valor < 0 ? "conc-saida" : "conc-entrada"}`, texto: `${l.valor < 0 ? "−" : "+"} ${dinheiro(Math.abs(l.valor))}` });

    const cabecalho = el("div", { classe: "conc-linha-topo" }, [
      el("span", { classe: "conc-data", texto: dataCurta(l.data) }),
      el("span", { classe: "conc-desc", texto: l.descricao }),
      valor,
      etiqueta(rotulo, variante),
    ]);

    if (l.situacao === "conciliado") {
      return el("li", { classe: "conc-linha conc-feita" }, [
        cabecalho,
        el("p", { classe: "muted conc-detalhe", texto: `${l.lancamento.descricao} · ${l.lancamento.situacao === "pago" ? "pago" : "lançado"}` }),
      ]);
    }

    // O que fazer com a linha: dar baixa numa conta, lançar como nova, ignorar.
    const opcoes = [
      ...(l.lancamento ? [l.lancamento] : []),
      ...l.alternativas,
    ];
    const escolha = el("select", { classe: "select", "aria-label": `O que fazer com ${l.descricao}` }, [
      ...opcoes.map((o) =>
        el("option", {
          value: `baixar:${o.id}`,
          texto: `Dar baixa: ${o.descricao}${o.pessoa ? ` (${o.pessoa})` : ""} · venc. ${dataCurta(o.vencimento)} · ${dinheiro(o.valor)}`,
          selected: d.acao === "baixar" && d.lancamento_id === o.id,
        }),
      ),
      el("option", { value: "criar", texto: l.tipo === "pagar" ? "Lançar como despesa nova (já paga)" : "Lançar como receita nova (já recebida)", selected: d.acao === "criar" }),
      el("option", { value: "ignorar", texto: "Ignorar esta linha", selected: d.acao === "ignorar" }),
    ]);

    const detalhe = el("div", { classe: "conc-acao" });
    const desenharDetalhe = () => {
      limpar(detalhe);
      if (d.acao === "baixar") {
        const alvo = opcoes.find((o) => o.id === d.lancamento_id);
        const dif = alvo ? Math.round((Math.abs(l.valor) - alvo.valor) * 100) / 100 : 0;
        if (dif) detalhe.append(el("p", { classe: "muted conc-detalhe", texto: dif > 0 ? `O banco mostra ${dinheiro(dif)} a mais: entra como juros.` : `O banco mostra ${dinheiro(-dif)} a menos: entra como desconto.` }));
        return;
      }
      if (d.acao !== "criar") return;
      if (!d.descricao) d.descricao = l.sugestao.descricao;
      const descricao = el("input", { classe: "input", value: d.descricao ?? "", list: "conc-nomes", "aria-label": "Descrição" });
      descricao.oninput = () => {
        d.descricao = descricao.value;
      };
      // Escolher um nome que o sistema já conhece traz junto a categoria e o
      // fornecedor de antes.
      descricao.onchange = () => {
        const conhecido = memoria.find((m) => m.descricao === descricao.value && m.tipo === l.tipo);
        if (conhecido) {
          d.categoria_id = conhecido.categoria_id;
          d.fornecedor_id = conhecido.fornecedor_id;
          desenharDetalhe();
        }
      };
      const categoria = seletorDeCategoria(cad, l.tipo, d.categoria_id);
      categoria.setAttribute("aria-label", "Categoria");
      categoria.onchange = () => {
        d.categoria_id = categoria.value || null;
        d.fonteIA = false;
      };
      const fornecedor = el("select", { classe: "select", "aria-label": l.tipo === "pagar" ? "Fornecedor" : "Cliente" }, [
        el("option", { value: "", texto: l.tipo === "pagar" ? "Sem fornecedor" : "Sem cliente" }),
        ...cad.fornecedores.filter((f) => f.ativo !== false || f.id === d.fornecedor_id).map((f) => el("option", { value: f.id, texto: f.nome, selected: f.id === d.fornecedor_id })),
      ]);
      fornecedor.onchange = () => {
        d.fornecedor_id = fornecedor.value || null;
      };
      const fonte =
        d.fonteIA
          ? etiqueta("sugestão da IA", "etiqueta-info")
          : l.sugestao.fonte === "memoria" && d.categoria_id === l.sugestao.categoria_id
            ? etiqueta(`lembrado · ${plural(l.sugestao.usos, "vez", "vezes")}`, "etiqueta-ok")
            : l.sugestao.fonte === "fornecedor"
              ? etiqueta("fornecedor cadastrado", "etiqueta-ok")
              : null;
      detalhe.append(el("div", { classe: "conc-campos" }, [descricao, categoria, fornecedor]), fonte ? el("div", { classe: "conc-fonte" }, [fonte]) : null);
    };
    escolha.onchange = () => {
      const [acao, id] = escolha.value.split(":");
      d.acao = acao;
      d.lancamento_id = acao === "baixar" ? id : null;
      desenharDetalhe();
      atualizarRodape();
    };
    desenharDetalhe();

    return el("li", { classe: `conc-linha conc-${l.situacao}` }, [cabecalho, el("div", { classe: "conc-escolha" }, [escolha]), detalhe]);
  }

  async function sugerirComIA(botao, linhas) {
    botao.disabled = true;
    botao.textContent = "A IA está pensando…";
    try {
      const r = await post(`${base}/conciliacao/sugerir`, { itens: linhas.map((l) => ({ id: l.id, descricao: l.descricao, tipo: l.tipo })) });
      let n = 0;
      for (const s of r) {
        const d = decisoes.get(s.id);
        if (!d || d.acao !== "criar") continue;
        if (s.categoria_id) {
          d.categoria_id = s.categoria_id;
          d.fonteIA = true;
          n += 1;
        }
        if (s.fornecedor_id && !d.fornecedor_id) d.fornecedor_id = s.fornecedor_id;
        const original = lido.conferidas.find((l) => l.id === s.id);
        if (s.descricao && (!d.descricao || d.descricao === original?.descricao)) d.descricao = s.descricao;
      }
      avisar(n ? `A IA sugeriu a categoria de ${plural(n, "linha", "linhas")}. Confira antes de conciliar.` : "A IA não teve certeza de nenhuma. Escolha a categoria à mão.", n ? "ok" : "info");
      desenhar();
    } catch (e) {
      avisar(e.message, "erro");
      botao.disabled = false;
    }
  }

  // ============================================================
  // Confirmar
  // ============================================================

  let atualizarRodape = () => {};

  function rodapeDeConfirmar(pendentes) {
    const texto = el("span", { classe: "muted" });
    const botao = el("button", { classe: "btn btn-primario", type: "button" });
    atualizarRodape = () => {
      const fazer = pendentes.filter((l) => decisoes.get(l.id)?.acao !== "ignorar");
      const baixas = fazer.filter((l) => decisoes.get(l.id).acao === "baixar").length;
      const novas = fazer.length - baixas;
      texto.textContent = fazer.length ? `${plural(baixas, "baixa", "baixas")} e ${plural(novas, "lançamento novo", "lançamentos novos")}` : "Nada para conciliar.";
      botao.textContent = `Conciliar ${plural(fazer.length, "linha", "linhas")}`;
      botao.disabled = fazer.length === 0;
    };
    atualizarRodape();
    botao.onclick = async () => {
      const semCategoria = pendentes.filter((l) => decisoes.get(l.id).acao === "criar" && !decisoes.get(l.id).categoria_id).length;
      if (semCategoria && !confirm(`${plural(semCategoria, "lançamento novo vai", "lançamentos novos vão")} sem categoria e não ${semCategoria === 1 ? "entra" : "entram"} no resultado do mês por categoria. Conciliar assim mesmo?`)) return;
      botao.disabled = true;
      botao.textContent = "Conciliando…";
      try {
        const r = await post(`${base}/conciliacao/confirmar`, {
          conta_id: contaId,
          decisoes: pendentes.map((l) => {
            const d = decisoes.get(l.id);
            return {
              id: l.id,
              data: l.data,
              valor: l.valor,
              descricao_banco: l.descricao,
              acao: d.acao,
              lancamento_id: d.lancamento_id ?? null,
              descricao: d.descricao ?? null,
              categoria_id: d.categoria_id ?? null,
              fornecedor_id: d.fornecedor_id ?? null,
            };
          }),
        });
        const feitos = r.baixados + r.criados;
        avisar(`${plural(r.baixados, "baixa feita", "baixas feitas")} e ${plural(r.criados, "lançamento criado", "lançamentos criados")}.${r.problemas.length ? ` ${plural(r.problemas.length, "linha não foi", "linhas não foram")}.` : ""}`, r.problemas.length ? "alerta" : "ok");
        if (r.problemas.length) alert(`Estas não foram conciliadas:\n\n${r.problemas.join("\n")}`);
        memoria = await get(`${base}/conciliacao/memoria`).catch(() => memoria);
        // Confere de novo o mesmo arquivo: o que foi feito agora aparece como
        // "já está no financeiro" — é a prova de que entrou.
        if (feitos && arquivo && !/\.pdf$/i.test(arquivo.name) && !arquivo.type.startsWith("image/")) {
          const busca = new URLSearchParams({ conta: contaId, nome: arquivo.name, media_type: arquivo.type || "" });
          lido = await postArquivo(`${base}/conciliacao/ler?${busca}`, arquivo);
          decisoes = new Map(lido.conferidas.map((l) => [l.id, decisaoInicial(l)]));
        } else {
          lido = null;
        }
        desenhar();
      } catch (e) {
        avisar(e.message, "erro");
        atualizarRodape();
      }
    };
    return el("div", { classe: "conc-rodape cartao" }, [texto, botao]);
  }

  // ============================================================
  // A memória
  // ============================================================

  function cartaoDaMemoria() {
    const lista = memoria.slice(0, 200);
    return el("details", { classe: "cartao conc-memoria" }, [
      el("summary", { texto: memoria.length ? `O que o sistema já aprendeu (${plural(memoria.length, "nome", "nomes")})` : "O que o sistema já aprendeu" }),
      el("p", { classe: "muted", texto: "Cada nome do banco que você concilia fica guardado com a descrição, a categoria e o fornecedor que você escolheu. No próximo extrato, o mesmo nome já vem preenchido." }),
      lista.length
        ? el(
            "ul",
            { classe: "conc-memoria-lista" },
            lista.map((m) =>
              el("li", {}, [
                el("div", {}, [
                  el("strong", { texto: m.descricao }),
                  el("span", { classe: "muted", texto: ` · ${nomeDaCategoria(cad, m.categoria_id)} · ${m.tipo === "pagar" ? "saída" : "entrada"} · ${plural(m.usos, "vez", "vezes")}` }),
                  el("div", { classe: "muted conc-chave", texto: `no banco: "${m.chave}"` }),
                ]),
                el("button", {
                  classe: "btn btn-peq",
                  type: "button",
                  texto: "Esquecer",
                  onclick: async (e) => {
                    e.currentTarget.disabled = true;
                    try {
                      await del(`${base}/conciliacao/memoria?chave=${encodeURIComponent(m.chave)}`);
                      memoria = memoria.filter((x) => x.chave !== m.chave);
                      avisar(`"${m.descricao}" esquecido. Na próxima vez ele vem sem sugestão.`, "ok");
                      desenhar();
                    } catch (err) {
                      avisar(err.message, "erro");
                    }
                  },
                }),
              ]),
            ),
          )
        : el("p", { classe: "muted", texto: "Ainda nada: concilie o primeiro extrato e ele começa a aprender." }),
    ]);
  }
}
