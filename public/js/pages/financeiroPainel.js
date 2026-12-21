import { get } from "../api.js";
import { ICONES, comIcone, dinheiro, el, esqueleto, estadoDeErro, etiqueta, faixaDeAviso, hojeNaCasa, indicador, preencher, tabelaDeDados, vazio } from "../ui.js";
import { botaoDePdf, dataBr, imprimirRelatorio } from "../relatorio.js";
import { graficoDeResultado, graficoDeSaldo, reaisCurtos } from "./financeiroGraficos.js";
import { periodosComMovimento, rotuloDoAjuste } from "../financeiroRegras.js";

/**
 * Financeiro — o painel (sobrou quanto este mês?) e o fluxo de caixa (vai
 * faltar dinheiro?).
 */

const hojeIso = () => hojeNaCasa();
const MESES = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
const nomeDoMes = (iso) => `${MESES[Number(iso.slice(5, 7)) - 1]}/${iso.slice(2, 4)}`;
const pctBr = (v) => (v === null || v === undefined ? "—" : `${String(v).replace(".", ",")}%`);
const larguraUtil = (no) => Math.max(300, Math.min(1100, (no.clientWidth || 720) - 34));

const SITUACAO_CURTA = { incompleto: "incompleto", a_conferir: "vendas a conferir", indisponivel: "indisponível" };

/**
 * O resultado que não dá para concluir: os dois totais lado a lado e o
 * caminho para conferir. Consulta que falhou ganha "Tentar de novo".
 */
function avisoDoResultado(r, tentarDeNovo) {
  const indisponivel = r.situacao === "indisponivel";
  return faixaDeAviso({
    tom: "alerta",
    titulo: indisponivel ? "Vendas do mês indisponíveis agora" : r.situacao === "incompleto" ? "Resultado incompleto" : "Vendas a conferir",
    detalhe: r.aviso,
    acao: indisponivel
      ? el("button", { classe: "btn btn-peq", type: "button", texto: "Tentar de novo", onclick: tentarDeNovo })
      : el("div", { classe: "linha-campos", style: "gap:6px;flex-wrap:wrap" }, [
          el("a", { classe: "btn btn-peq", href: "#fin-receber", texto: "Receitas do Financeiro" }),
          el("a", { classe: "btn btn-peq", href: "#cmv-painel", texto: "Vendas registradas" }),
        ]),
  });
}

/** Prime cost (CMV + pessoal sobre a venda): até 60% é saudável; passou de 65%, aperta. */
function seloDoPrimeCost(v) {
  if (v === null) return null;
  if (v <= 60) return etiqueta("saudável", "etiqueta-ok");
  if (v <= 65) return etiqueta("no limite", "etiqueta-alerta");
  return etiqueta("alto", "etiqueta-perigo");
}

/**
 * O aviso do caixa vem pronto do servidor (avisoDoCaixa): "já está negativo"
 * é fato; "podem faltar" é previsão. Os atalhos levam às contas envolvidas.
 */
function avisoDoCaixa(aviso, { noPainel = false } = {}) {
  if (!aviso) return null;
  const atalhos = el("div", { classe: "linha-campos", style: "gap:6px;flex-wrap:wrap" }, [
    noPainel ? el("a", { classe: "btn btn-peq", href: "#fin-fluxo", texto: "Ver o fluxo de caixa" }) : null,
    el("a", { classe: "btn btn-peq", href: "#fin-pagar", texto: "Contas a pagar" }),
    aviso.a_cobrar > 0 ? el("a", { classe: "btn btn-peq", href: "#fin-receber", texto: "O que cobrar" }) : null,
  ]);
  return faixaDeAviso({
    tom: aviso.tipo === "ja_negativo" ? "perigo" : "alerta",
    titulo: aviso.titulo,
    detalhe: aviso.tipo === "previsao" ? `${aviso.detalhe} Dá tempo de antecipar um recebimento, segurar uma compra ou negociar a data com o fornecedor.` : aviso.detalhe,
    acao: atalhos,
  });
}

// ============================================================
// Painel
// ============================================================
export async function painelFinanceiro(raiz, ctx) {
  const corpo = el("div", { classe: "pilha" });
  raiz.append(corpo);
  let mes = sessionStorage.getItem("brasa.fin.painel.mes") || hojeIso().slice(0, 7);
  await carregar();

  async function carregar() {
    try {
      sessionStorage.setItem("brasa.fin.painel.mes", mes);
    } catch {
      /* navegação privada */
    }
    preencher(corpo, esqueleto({ cartoes: 4, linhas: 8 }));
    let p;
    try {
      p = await get(`/v1/venues/${ctx.venue}/financeiro/painel?mes=${mes}`);
    } catch (e) {
      preencher(corpo, estadoDeErro("Não foi possível calcular o painel", e.message, carregar));
      return;
    }
    desenhar(p);
  }

  function desenhar(p) {
    const r = p.resultado;
    const seletorMes = el("input", { classe: "input", type: "month", value: mes, style: "max-width:190px", "aria-label": "Mês do resultado" });
    seletorMes.addEventListener("change", () => { if (seletorMes.value) { mes = seletorMes.value; carregar(); } });
    const semDados = !r.receita && !r.linhas.some((l) => l.valor) && !p.saldo_hoje && !r.vendas_externas?.total;
    // Sem conclusão (vendas de fora sem vínculo, consulta que falhou), o que
    // não dá para afirmar aparece como "a conferir" — nunca como zero.
    const conclusivo = r.conclusivo !== false;

    const linhaDre = (rotulo, valor, pct, { forte = false, menos = false } = {}) =>
      el("div", { classe: `dre-linha${forte ? " dre-forte" : ""}` }, [
        el("span", { texto: `${menos ? "(−) " : forte ? "= " : ""}${rotulo}` }),
        el("span", { classe: `dre-valor${forte && valor !== null && valor < 0 ? " texto-perigo" : ""}${valor === null ? " muted" : ""}`, texto: valor === null ? "a conferir" : dinheiro(valor) }),
        el("span", { classe: "dre-pct muted", texto: pctBr(pct) }),
      ]);
    const L = Object.fromEntries(r.linhas.map((l) => [l.grupo, l]));
    const dre = el("div", { classe: "dre" }, [
      // Com outras receitas (patrocínio), vendas e o resto aparecem
      // separados; todos os % são sobre as vendas, a mesma base das despesas.
      ...(r.outras_receitas
        ? [linhaDre("Vendas", r.receita_de_vendas, r.pct.vendas), linhaDre("Outras receitas (patrocínio, rendimento…)", r.outras_receitas, r.pct.outras_receitas)]
        : []),
      linhaDre("Receitas", r.receita, r.pct.receita, { forte: Boolean(r.outras_receitas) }),
      L.deducao.valor ? linhaDre(L.deducao.nome, L.deducao.valor, L.deducao.pct, { menos: true }) : null,
      linhaDre("Receita líquida", r.receita_liquida, r.pct.receita_liquida, { forte: true }),
      linhaDre("Compras de mercadoria", L.cmv.valor, L.cmv.pct, { menos: true }),
      linhaDre("Margem bruta", r.margem_bruta, null, { forte: true }),
      ...["pessoal", "ocupacao", "operacao", "administrativo", "marketing"].map((g) => linhaDre(L[g].nome, L[g].valor, L[g].pct, { menos: true })),
      linhaDre("Resultado operacional", r.resultado_operacional, r.pct.resultado_operacional, { forte: true }),
      ...["financeiro", "outros", "investimento", "retirada"].filter((g) => L[g].valor).map((g) => linhaDre(L[g].nome, L[g].valor, L[g].pct, { menos: true })),
      linhaDre("Resultado do mês", r.resultado_final, r.pct.resultado_final, { forte: true }),
    ]);

    const despesas = r.categorias.filter((c) => c.grupo !== "receita" && c.valor > 0).slice(0, 6);
    const maior = Math.max(1, ...despesas.map((d) => d.valor));

    // O mês e o PDF ficam no cabeçalho da tela, ao lado do título.
    ctx.definirAcoes(seletorMes, botaoDePdf(() => relatorio(p), "PDF do mês"));
    const pagar7 = p.a_vencer.pagar.hoje + p.a_vencer.pagar.proximos_7;
    preencher(corpo,
      semDados
        ? vazio("O painel acende quando a casa lança as contas", "Cadastre os bancos com o saldo de hoje e lance as contas do mês em Contas a pagar e a receber.")
        : null,
      avisoDoCaixa(p.aviso_do_caixa, { noPainel: true }),
      avisoDeSaldoFuturo(p.contas_com_saldo_futuro),
      el("div", { classe: "grade" }, [
        indicador({ rotulo: "Saldo hoje", valor: dinheiro(p.saldo_hoje), nota: "realizado, somando bancos e caixas", iconePath: ICONES.banco, cor: "areia", tom: p.saldo_hoje < 0 ? "perigo" : undefined }),
        indicador({ rotulo: "Previsão em 30 dias", valor: dinheiro(p.saldo_em_30_dias), nota: p.menor_saldo_30_dias ? `pior dia: ${dataBr(p.menor_saldo_30_dias.dia).slice(0, 5)} (${reaisCurtos(p.menor_saldo_30_dias.saldo)})` : "pelos vencimentos", iconePath: ICONES.calendario, cor: "musgo", tom: p.saldo_em_30_dias < 0 ? "perigo" : undefined }),
        indicador({ rotulo: "A pagar em 7 dias", valor: dinheiro(pagar7), nota: p.a_vencer.pagar.atrasado ? `+ ${dinheiro(p.a_vencer.pagar.atrasado)} atrasado` : "nada atrasado", iconePath: ICONES.saida_dinheiro, cor: "marca", tom: p.a_vencer.pagar.atrasado > 0 ? "alerta" : undefined }),
        indicador({ rotulo: "A receber em 7 dias", valor: dinheiro(p.a_vencer.receber.hoje + p.a_vencer.receber.proximos_7), nota: p.a_vencer.receber.atrasado ? `${dinheiro(p.a_vencer.receber.atrasado)} atrasado para cobrar, fora da previsão` : "previsto, não garantido", iconePath: ICONES.entrada_dinheiro, cor: "pinho" }),
      ]),
      // O resultado sem conclusão avisa em largura inteira, antes das colunas:
      // espremido dentro do cartão, o aviso virava uma coluna de palavras.
      conclusivo ? null : avisoDoResultado(r, () => carregar()),
      el("div", { classe: "grade grade-2 fin-colunas" }, [
        el("section", { classe: "cartao pilha" }, [
          el("div", {}, [
            el("h2", { texto: `Resultado de ${nomeDoMes(p.mes)}` }),
            el("p", { classe: "muted", style: "margin:0", texto: "Pelo mês de cada conta (competência), paga ou não." }),
          ]),
          dre,
          conclusivo && r.outras_receitas > 0 && r.base_dos_percentuais === "vendas"
            ? el("p", { classe: "muted", style: "margin:0", texto: `Percentuais sobre as vendas (${dinheiro(r.receita_de_vendas)}); outras receitas, como patrocínio (${dinheiro(r.outras_receitas)}), entram no resultado mas não na base.` })
            : null,
          r.aviso_dos_indicadores ? el("p", { classe: "texto-alerta", style: "margin:0", texto: r.aviso_dos_indicadores }) : null,
          r.sem_categoria.quantidade ? el("p", { classe: "texto-alerta", style: "margin:0", texto: `${r.sem_categoria.quantidade} conta(s) sem categoria (${dinheiro(r.sem_categoria.valor)}): estão em "Outros".` }) : null,
        ]),
        el("div", { classe: "pilha" }, [
          el("section", { classe: "cartao pilha" }, [
            el("div", { classe: "cabecalho-secao" }, [el("h2", { texto: "Prime cost estimado" }), conclusivo ? seloDoPrimeCost(r.pct.prime_cost) : null]),
            el("div", { classe: "numero-grande", texto: conclusivo ? pctBr(r.pct.prime_cost) : "—" }),
            el("p", {
              classe: "muted",
              style: "margin:0",
              // Ainda não há consumo do estoque aqui: o custo de mercadoria é o
              // que foi COMPRADO no mês, e o rótulo diz isso.
              texto: !conclusivo
                ? "Sem conclusão enquanto as vendas do mês estiverem a conferir."
                : !r.indicadores_de_vendas
                  ? "Indisponível: nenhuma venda identificada no mês."
                  : `Estimativa: compras sobre vendas ${pctBr(r.pct.compras_sobre_vendas)} + pessoal ${pctBr(r.pct.pessoal)}. Não é o prime cost real, que usa o consumo da mercadoria apurado pelo estoque — compra grande num mês e estoque parado distorcem este número. Como referência, até 60% costuma ser saudável.`,
            }),
          ]),
          el("section", { classe: "cartao pilha" }, [
            el("h2", { texto: "Ponto de equilíbrio" }),
            r.ponto_de_equilibrio !== null
              ? el("div", { classe: "pilha", style: "gap:4px" }, [
                  el("div", { classe: "numero-grande", texto: dinheiro(p.ponto_de_equilibrio_por_dia) }),
                  el("p", { classe: "muted", style: "margin:0", texto: `por dia (${dinheiro(r.ponto_de_equilibrio)} no mês) para pagar ${dinheiro(r.custos_fixos)} de custo fixo. De cada R$ 100 vendidos sobram R$ ${String(r.margem_de_contribuicao).replace(".", ",")} depois de imposto, taxa e mercadoria.` }),
                ])
              : el("p", { classe: "muted", style: "margin:0", texto: conclusivo ? "Aparece quando o mês tiver venda e custo lançados." : "Sem conclusão enquanto as vendas do mês estiverem a conferir." }),
          ]),
          el("section", { classe: "cartao pilha" }, [
            el("h2", { texto: "Caixa do mês" }),
            el("div", { classe: "dre" }, [
              linhaDre("Entrou", p.caixa_do_mes.entradas, null),
              linhaDre("Saiu", p.caixa_do_mes.saidas, null, { menos: true }),
              linhaDre("Sobrou no caixa", p.caixa_do_mes.saldo, null, { forte: true }),
            ]),
            el("p", { classe: "muted", style: "margin:0", texto: "Pelo dia do pagamento: é o que mexeu no banco." }),
          ]),
        ]),
      ]),
      el("section", { classe: "cartao pilha", id: "fin-grafico-meses" }, [
        el("h2", { texto: "Resultado dos últimos 6 meses" }),
      ]),
      despesas.length
        ? el("section", { classe: "cartao pilha" }, [
            el("h2", { texto: `Para onde foi o dinheiro em ${nomeDoMes(p.mes)}` }),
            el("div", { classe: "pilha", style: "gap:10px" }, despesas.map((d) =>
              el("div", { classe: "barra-categoria" }, [
                el("div", { classe: "barra-categoria-topo" }, [el("span", { texto: d.nome }), el("strong", { texto: `${dinheiro(d.valor)}${d.pct !== null ? ` · ${pctBr(d.pct)}` : ""}` })]),
                el("div", { classe: "barra-categoria-trilho" }, [el("div", { classe: "barra-categoria-cheia", style: `width:${Math.max(2, (d.valor / maior) * 100)}%` })]),
              ]))),
          ])
        : null,
    );
    const caixaGrafico = corpo.querySelector("#fin-grafico-meses");
    caixaGrafico.append(
      graficoDeResultado(
        p.meses.map((m) => ({
          rotulo: nomeDoMes(m.mes),
          valor: m.resultado,
          detalhe: [
            [nomeDoMes(m.mes), true],
            [`Receita no Financeiro: ${dinheiro(m.receita || 0)}`],
            m.vendas ? [`Vendas registradas: ${dinheiro(m.vendas)}`] : m.vendas === null ? ["Vendas registradas: indisponível"] : null,
            [`Despesas: ${dinheiro(m.despesas)}`],
            [m.resultado === null ? `Resultado: ${SITUACAO_CURTA[m.situacao] ?? "a conferir"}` : `Resultado: ${dinheiro(m.resultado)}`, true],
            m.prime_cost !== null ? [`Prime cost estimado (compras + pessoal): ${pctBr(m.prime_cost)}`] : null,
          ].filter(Boolean),
        })),
        { largura: larguraUtil(caixaGrafico), titulo: "Resultado por mês" },
      ),
    );
  }

  function relatorio(p) {
    const r = p.resultado;
    const L = Object.fromEntries(r.linhas.map((l) => [l.grupo, l]));
    const conclusivo = r.conclusivo !== false;
    const valorOu = (v) => (v === null || v === undefined ? "a conferir" : dinheiro(v));
    const linha = (rot, v, pct, forte) => ({ destaque: forte && v !== null && v < 0, celulas: [rot, valorOu(v), pctBr(pct)] });
    imprimirRelatorio({
      tipo: "Financeiro",
      titulo: `Resultado de ${nomeDoMes(p.mes)}`,
      periodo: `${dataBr(p.mes)} a ${dataBr(new Date(Date.UTC(Number(p.mes.slice(0, 4)), Number(p.mes.slice(5, 7)), 0)).toISOString().slice(0, 10))}`,
      selos: [
        { valor: valorOu(r.resultado_final), rotulo: conclusivo ? "resultado do mês" : "resultado: sem conclusão", ruim: r.resultado_final !== null && r.resultado_final < 0 },
        { valor: pctBr(r.pct.prime_cost), rotulo: "prime cost estimado", ruim: r.pct.prime_cost !== null && r.pct.prime_cost > 65 },
        { valor: dinheiro(p.saldo_hoje), rotulo: "saldo hoje", ruim: p.saldo_hoje < 0 },
        { valor: p.ponto_de_equilibrio_por_dia !== null ? dinheiro(p.ponto_de_equilibrio_por_dia) : "—", rotulo: "venda mínima por dia" },
      ],
      secoes: [
        {
          titulo: "Resultado (competência)",
          colunas: [{ rotulo: "" }, { rotulo: "Valor", num: true }, { rotulo: "% da venda", num: true }],
          linhas: [
            ...(r.outras_receitas ? [linha("Vendas", r.receita_de_vendas, r.pct.vendas), linha("Outras receitas", r.outras_receitas, r.pct.outras_receitas)] : []),
            linha("Receitas", r.receita, r.pct.receita),
            linha(`(−) ${L.deducao.nome}`, L.deducao.valor, L.deducao.pct),
            linha("= Receita líquida", r.receita_liquida, r.pct.receita_liquida, true),
            linha("(−) Compras de mercadoria", L.cmv.valor, L.cmv.pct),
            linha("= Margem bruta", r.margem_bruta, null, true),
            ...["pessoal", "ocupacao", "operacao", "administrativo", "marketing"].map((g) => linha(`(−) ${L[g].nome}`, L[g].valor, L[g].pct)),
            linha("= Resultado operacional", r.resultado_operacional, r.pct.resultado_operacional, true),
            ...["financeiro", "outros", "investimento", "retirada"].map((g) => linha(`(−) ${L[g].nome}`, L[g].valor, L[g].pct)),
            linha("= Resultado do mês", r.resultado_final, r.pct.resultado_final, true),
          ],
          nota: [
            r.aviso,
            r.aviso_dos_indicadores,
            conclusivo && r.base_dos_percentuais === "vendas" && r.outras_receitas > 0 ? `Percentuais sobre as vendas (${dinheiro(r.receita_de_vendas)}); outras receitas fora da base.` : null,
            "Mercadoria = compras do mês, não o consumo real. O prime cost aqui é uma ESTIMATIVA (compras + pessoal sobre as vendas), não o prime cost real, que usa o consumo apurado pelo estoque.",
          ].filter(Boolean).join(" "),
        },
        {
          titulo: "Últimos 6 meses",
          colunas: [{ rotulo: "Mês" }, { rotulo: "Receita (Financeiro)", num: true }, { rotulo: "Vendas registradas", num: true }, { rotulo: "Despesas", num: true }, { rotulo: "Resultado", num: true }, { rotulo: "Prime cost estimado", num: true }],
          linhas: p.meses.map((m) => ({
            destaque: m.resultado !== null && m.resultado < 0,
            celulas: [nomeDoMes(m.mes), dinheiro(m.receita), m.vendas === null ? "indisponível" : m.vendas ? dinheiro(m.vendas) : "—", dinheiro(m.despesas), m.resultado === null ? SITUACAO_CURTA[m.situacao] ?? "a conferir" : dinheiro(m.resultado), pctBr(m.prime_cost)],
          })),
        },
        {
          titulo: "Caixa",
          pares: [
            ["Saldo hoje (realizado)", dinheiro(p.saldo_hoje)],
            ["Saldo previsto em 30 dias", dinheiro(p.saldo_em_30_dias)],
            ["A pagar atrasado (contado para hoje na previsão)", dinheiro(p.a_vencer.pagar.atrasado)],
            ["A receber atrasado (fora da previsão, a cobrar)", dinheiro(p.a_vencer.receber.atrasado)],
            ["A pagar nos próximos 30 dias", dinheiro(p.a_vencer.pagar.hoje + p.a_vencer.pagar.proximos_30)],
            ["A receber nos próximos 30 dias", dinheiro(p.a_vencer.receber.hoje + p.a_vencer.receber.proximos_30)],
          ],
        },
      ],
      arquivo: `resultado-${p.mes.slice(0, 7)}`,
    });
  }
}

/**
 * Conta que começa depois de hoje — com saldo ou com R$ 0. O fluxo só a conta
 * a partir desse dia, e o que for pago nela antes fica fora do saldo. Quase
 * sempre é data digitada (ou criada) adiante; o dono precisa saber por que o
 * saldo de hoje não bate. Usado no fluxo e no painel.
 */
function avisoDeSaldoFuturo(futuras = []) {
  if (!futuras.length) return null;
  const frase = (f) => {
    const nome = f.nome ?? "Uma conta";
    const quando = dataBr(f.dia).slice(0, 5);
    const base = f.valor ? `${nome}: saldo inicial de ${dinheiro(f.valor)} em ${quando}, depois de hoje.` : `${nome} começa em ${quando}, depois de hoje.`;
    const fora = f.antes_da_abertura?.quantidade
      ? ` ${f.antes_da_abertura.quantidade === 1 ? "Já há 1 movimento" : `Já há ${f.antes_da_abertura.quantidade} movimentos`} antes desse dia (${dinheiro(f.antes_da_abertura.valor)}) fora do saldo.`
      : "";
    return base + fora;
  };
  return faixaDeAviso({
    tom: futuras.some((f) => f.antes_da_abertura?.quantidade) ? "alerta" : "info",
    titulo: futuras.map(frase).join(" "),
    detalhe: `${futuras.some((f) => f.valor) ? "O saldo inicial só entra no dia marcado: hoje ele não conta. " : ""}O que for pago ou recebido na conta antes desse dia não entra no saldo. Se a data foi digitada errada, corrija em Cadastros do financeiro.`,
    acao: el("a", { classe: "btn btn-peq", href: "#fin-cadastros", texto: "Corrigir" }),
  });
}

// ============================================================
// Fluxo de caixa
// ============================================================
export async function fluxoDeCaixa(raiz, ctx) {
  const corpo = el("div", { classe: "pilha" });
  raiz.append(corpo);
  const hoje = hojeIso();
  const somar = (iso, d) => {
    const x = new Date(`${iso}T12:00:00Z`);
    x.setUTCDate(x.getUTCDate() + d);
    return x.toISOString().slice(0, 10);
  };
  let f = { periodo: "60", agrupar: "dia", conta: "", de: "", ate: "" };
  // As semanas que a pessoa abriu ou fechou na tabela, enquanto ela está na tela.
  const semanasAbertas = {};
  try {
    Object.assign(f, JSON.parse(sessionStorage.getItem("brasa.fin.fluxo") ?? "{}"));
  } catch {
    /* padrão */
  }
  await carregar();

  function intervalo() {
    if (f.periodo === "livre" && f.de && f.ate) return [f.de, f.ate];
    if (f.periodo === "mes") {
      const [a, m] = hoje.split("-").map(Number);
      return [`${hoje.slice(0, 7)}-01`, new Date(Date.UTC(a, m, 0)).toISOString().slice(0, 10)];
    }
    return [somar(hoje, -3), somar(hoje, Number(f.periodo) || 60)];
  }

  async function carregar() {
    try {
      sessionStorage.setItem("brasa.fin.fluxo", JSON.stringify(f));
    } catch {
      /* navegação privada */
    }
    preencher(corpo, esqueleto({ cartoes: 4, linhas: 8 }));
    const [de, ate] = intervalo();
    const agrupar = f.agrupar === "dia" && (Date.parse(ate) - Date.parse(de)) / 86_400_000 > 100 ? "semana" : f.agrupar;
    const q = new URLSearchParams({ de, ate, agrupar });
    if (f.conta) q.set("conta", f.conta);
    let x;
    try {
      x = await get(`/v1/venues/${ctx.venue}/financeiro/fluxo?${q}`);
    } catch (e) {
      preencher(corpo, estadoDeErro("Não foi possível calcular o fluxo de caixa", e.message, carregar));
      return;
    }
    desenhar(x);
  }

  function desenhar(x) {
    const chip = (chave, id, rotulo) =>
      el("button", {
        classe: `chip${f[chave] === id ? " chip-ativo" : ""}`,
        type: "button",
        texto: rotulo,
        onclick: () => {
          if (chave === "periodo" && id === "livre" && !(f.de && f.ate)) {
            f.de = x.de;
            f.ate = x.ate;
          }
          f[chave] = id;
          carregar();
        },
      });
    const conta = el("select", { classe: "select", style: "max-width:260px" }, [el("option", { value: "", texto: "Todas as contas" }), ...x.contas.map((c) => el("option", { value: c.id, texto: c.nome, selected: c.id === f.conta }))]);
    conta.addEventListener("change", () => { f.conta = conta.value; carregar(); });
    const deI = el("input", { classe: "input", type: "date", value: x.de });
    const ateI = el("input", { classe: "input", type: "date", value: x.ate });
    const livre = () => { f.periodo = "livre"; f.de = deI.value; f.ate = ateI.value; carregar(); };
    deI.addEventListener("change", livre);
    ateI.addEventListener("change", livre);

    const tot = x.periodos.reduce((a, p) => ({ e: a.e + p.entradas + p.entradas_previstas, s: a.s + p.saidas + p.saidas_previstas }), { e: 0, s: 0 });
    const rotuloDoPeriodo = (p) => (x.agrupar === "mes" ? nomeDoMes(p.inicio) : x.agrupar === "semana" ? `${dataBr(p.inicio).slice(0, 5)}–${dataBr(p.fim).slice(0, 5)}` : dataBr(p.inicio).slice(0, 5));
    const indiceHoje = x.periodos.findIndex((p) => p.inicio <= x.hoje && p.fim >= x.hoje);

    ctx.definirAcoes(botaoDePdf(() => relatorio(x, rotuloDoPeriodo), "PDF do fluxo"));
    preencher(corpo,
      el("section", { classe: "cartao pilha filtros-financeiro" }, [
        el("div", { classe: "chips" }, [chip("periodo", "30", "30 dias"), chip("periodo", "60", "60 dias"), chip("periodo", "90", "90 dias"), chip("periodo", "180", "6 meses"), chip("periodo", "mes", "Este mês"), chip("periodo", "livre", "Escolher datas")]),
        f.periodo === "livre" ? el("div", { classe: "linha-campos datas-livres" }, [deI, el("span", { classe: "muted", texto: "até" }), ateI]) : null,
        el("div", { classe: "linha-campos", style: "gap:10px;align-items:center;flex-wrap:wrap" }, [
          el("div", { classe: "chips" }, [chip("agrupar", "dia", "Por dia"), chip("agrupar", "semana", "Por semana"), chip("agrupar", "mes", "Por mês")]),
          conta,
        ]),
      ]),
      avisoDoCaixa(x.aviso),
      avisoDeSaldoFuturo(x.contas_com_saldo_futuro),
      el("div", { classe: "grade" }, [
        indicador({
          rotulo: `Saldo em ${dataBr(x.de).slice(0, 5)}`,
          valor: dinheiro(x.saldo_inicial),
          // Período que começa depois de hoje abre com previsão, não com o banco.
          nota: x.abertura_prevista ? `previsto · hoje, realizado: ${reaisCurtos(x.saldo_realizado_hoje)}` : "realizado, no começo do período",
          iconePath: ICONES.banco,
          cor: "areia",
          tom: x.saldo_inicial < 0 ? "perigo" : undefined,
        }),
        indicador({ rotulo: "Entradas", valor: dinheiro(Math.round(tot.e * 100) / 100), nota: x.a_cobrar ? `fora daqui: ${dinheiro(x.a_cobrar)} atrasado para cobrar` : "realizadas + previstas", iconePath: ICONES.entrada_dinheiro, cor: "pinho" }),
        indicador({ rotulo: "Saídas", valor: dinheiro(Math.round(tot.s * 100) / 100), nota: x.atrasado_pagar ? `inclui ${dinheiro(x.atrasado_pagar)} atrasado, contado para hoje` : "realizadas + previstas", iconePath: ICONES.saida_dinheiro, cor: "marca" }),
        indicador({ rotulo: `Saldo em ${dataBr(x.ate).slice(0, 5)}`, valor: dinheiro(x.saldo_final), nota: x.menor_saldo ? `pior dia: ${dataBr(x.menor_saldo.dia).slice(0, 5)} (${reaisCurtos(x.menor_saldo.saldo)})` : "no fim do período", iconePath: ICONES.calendario, cor: "musgo", tom: x.saldo_final < 0 ? "perigo" : undefined }),
      ]),
      el("section", { classe: "cartao pilha", id: "fin-grafico-saldo" }, [
        el("div", {}, [el("h2", { texto: "Saldo dia a dia" }), el("p", { classe: "muted", style: "margin:0", texto: "Até hoje, o que aconteceu; daqui para frente, o que vence e o que está para entrar." })]),
      ]),
      el("section", { classe: "pilha-fina" }, [
        el("h2", { texto: "Entradas e saídas" }),
        tabelaDoFluxo(),
      ]),
    );

    /**
     * Por dia, sessenta linhas soltas não se leem: os dias ficam dentro da
     * semana, com a semana de hoje aberta e o saldo do fim de cada semana do
     * lado de fora. Por semana ou por mês, a lista já é curta e vai direto.
     */
    function tabelaDoFluxo() {
      const comMovimento = periodosComMovimento(x);
      const ehHoje = (p) => p.inicio <= x.hoje && p.fim >= x.hoje;
      const ouTraco = (v) => (v ? dinheiro(v) : null);
      // Agrupado, o período mostra também o pior dia de dentro dele: o saldo
      // do fim da semana pode ser positivo e a terça ter ficado no vermelho.
      const piorDentro = (p) => (x.agrupar !== "dia" && p.menor_saldo < 0 ? ` · faltou em ${dataBr(p.primeiro_negativo).slice(0, 5)} (pior: ${reaisCurtos(p.menor_saldo)} em ${dataBr(p.menor_saldo_dia).slice(0, 5)})` : "");
      const linhaDo = (p) => ({
        classe: p.menor_saldo < 0 ? "linha-perigo" : ehHoje(p) ? "linha-atencao" : null,
        celulas: [
          `${rotuloDoPeriodo(p)}${ehHoje(p) ? " · hoje" : ""}${p.ajustes ? ` · ${rotuloDoAjuste(p.ajustes, dinheiro)}` : ""}${piorDentro(p)}`,
          ouTraco(p.entradas),
          ouTraco(p.entradas_previstas),
          ouTraco(p.saidas),
          ouTraco(p.saidas_previstas),
          el("span", { classe: p.saldo < 0 ? "erro" : "", style: "font-weight:600", texto: dinheiro(p.saldo) }),
        ],
      });
      const colunas = [
        { rotulo: "Período", principal: true },
        { rotulo: "Entrou", num: true, largura: "15%" },
        { rotulo: "Vai entrar", num: true, largura: "15%" },
        { rotulo: "Saiu", num: true, largura: "15%" },
        { rotulo: "Vai sair", num: true, largura: "15%" },
        { rotulo: "Saldo", num: true, largura: "17%" },
      ];
      if (comMovimento.length === 0) return vazio("Nada no período", "Sem contas pagas, recebidas ou a vencer nessas datas.");
      if (x.agrupar !== "dia" || comMovimento.length <= 10) return tabelaDeDados({ colunas, linhas: comMovimento.map(linhaDo) });

      const segundaDe = (iso) => {
        const d = new Date(`${iso}T12:00:00Z`);
        d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
        return d.toISOString().slice(0, 10);
      };
      const semanas = new Map();
      for (const p of comMovimento) {
        const s = segundaDe(p.inicio);
        if (!semanas.has(s)) semanas.set(s, []);
        semanas.get(s).push(p);
      }
      const semanaDeHoje = segundaDe(x.hoje);
      return tabelaDeDados({
        colunas,
        grupos: [...semanas].map(([segunda, dias]) => {
          const ultimo = dias[dias.length - 1];
          const negativa = dias.some((p) => p.saldo < 0);
          return {
            titulo: segunda === semanaDeHoje ? "Esta semana" : `Semana de ${dataBr(segunda).slice(0, 5)}`,
            quantidade: dias.length,
            resumo: `saldo ${dinheiro(ultimo.saldo)}`,
            tom: negativa ? "perigo" : "",
            aberto: semanasAbertas[segunda] ?? segunda === semanaDeHoje,
            aoAlternar: (aberto) => { semanasAbertas[segunda] = aberto; },
            linhas: dias.map(linhaDo),
          };
        }),
      });
    }

    const caixa = corpo.querySelector("#fin-grafico-saldo");
    caixa.append(
      graficoDeSaldo(
        x.periodos.map((p) => ({
          rotulo: rotuloDoPeriodo(p),
          valor: p.saldo,
          // Agrupado: o pior dia de dentro do período, marcado em vermelho.
          menor: x.agrupar !== "dia" ? p.menor_saldo : null,
          detalhe: [
            [rotuloDoPeriodo(p), true],
            [`Saldo: ${dinheiro(p.saldo)}`, true],
            x.agrupar !== "dia" && p.menor_saldo < p.saldo ? [`Pior dia: ${dataBr(p.menor_saldo_dia).slice(0, 5)} (${dinheiro(p.menor_saldo)})`] : null,
            p.entradas || p.entradas_previstas ? [`Entradas: ${dinheiro(p.entradas + p.entradas_previstas)}${p.entradas_previstas ? " (prevista)" : ""}`] : null,
            p.saidas || p.saidas_previstas ? [`Saídas: ${dinheiro(p.saidas + p.saidas_previstas)}${p.saidas_previstas ? " (prevista)" : ""}`] : null,
            p.ajustes ? [`Saldo inicial / transferência: ${dinheiro(p.ajustes)}`] : null,
          ].filter(Boolean),
        })),
        { largura: larguraUtil(caixa), marcaIndice: indiceHoje, titulo: "Saldo" },
      ),
    );
  }

  function relatorio(x, rotuloDoPeriodo) {
    imprimirRelatorio({
      tipo: "Financeiro",
      titulo: "Fluxo de caixa",
      periodo: `${dataBr(x.de)} a ${dataBr(x.ate)}`,
      selos: [
        { valor: dinheiro(x.saldo_inicial), rotulo: x.abertura_prevista ? "saldo previsto no início" : "saldo no início" },
        { valor: dinheiro(x.saldo_final), rotulo: "saldo no fim", ruim: x.saldo_final < 0 },
        { valor: x.menor_saldo ? dinheiro(x.menor_saldo.saldo) : "—", rotulo: x.menor_saldo ? `pior dia (${dataBr(x.menor_saldo.dia).slice(0, 5)})` : "pior dia", ruim: (x.menor_saldo?.saldo ?? 0) < 0 },
      ],
      secoes: [
        {
          colunas: [{ rotulo: "Período" }, { rotulo: "Entrou", num: true }, { rotulo: "Vai entrar", num: true }, { rotulo: "Saiu", num: true }, { rotulo: "Vai sair", num: true }, { rotulo: "Saldo", num: true }],
          // Mesmas linhas da tela: o dia que só tem ajuste (saldo inicial,
          // transferência para conta que ainda não começou) também sai.
          linhas: periodosComMovimento(x).map((p) => ({ destaque: p.menor_saldo < 0, celulas: [`${rotuloDoPeriodo(p)}${p.ajustes ? ` · ${rotuloDoAjuste(p.ajustes, dinheiro)}` : ""}${x.agrupar !== "dia" && p.menor_saldo < 0 ? ` (pior dia ${dataBr(p.menor_saldo_dia).slice(0, 5)}: ${dinheiro(p.menor_saldo)})` : ""}`, dinheiro(p.entradas), dinheiro(p.entradas_previstas), dinheiro(p.saidas), dinheiro(p.saidas_previstas), dinheiro(p.saldo)] })),
          nota: [
            x.atrasado_pagar ? `A pagar vencido (${dinheiro(x.atrasado_pagar)}) está contado para hoje.` : null,
            x.a_cobrar ? `A receber vencido (${dinheiro(x.a_cobrar)}) NÃO está na previsão: é o que há para cobrar.` : null,
            x.abertura_prevista ? `O saldo do início é previsto (hoje, realizado: ${dinheiro(x.saldo_realizado_hoje)}).` : null,
            x.periodos.some((p) => p.ajustes) ? "\"Saldo inicial / transferência\" é o saldo de uma conta entrando no dia em que ela começa (ou a transferência para uma conta que ainda não começou): muda o saldo, mas não é entrada nem saída." : null,
            "Recebimentos futuros estão na data combinada: são previsão, não garantia.",
          ].filter(Boolean).join(" "),
        },
      ],
      arquivo: "fluxo-de-caixa",
      paisagem: true,
    });
  }
}
