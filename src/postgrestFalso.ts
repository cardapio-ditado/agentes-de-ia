/**
 * Um PostgREST de mentira, só para testes: responde no localhost às rotas
 * /rest/v1/<tabela> que o supabase-js chama e anota cada pedido. Serve para
 * provar coisas como "a conta não foi gravada antes de a baixa ser
 * recusada" sem tocar em banco nenhum.
 *
 * Use ANTES do primeiro db(): o cliente lê SUPABASE_URL uma vez só.
 */
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";

export type Pedido = { metodo: string; tabela: string; filtros: Record<string, string>; corpo: unknown };
type Linha = Record<string, unknown>;

/** Aplica os filtros simples (eq. e in.) que o código do Financeiro usa. */
function filtrar(linhas: Linha[], filtros: Record<string, string>): Linha[] {
  return linhas.filter((l) =>
    Object.entries(filtros).every(([campo, regra]) => {
      if (["select", "limit", "order", "offset", "columns"].includes(campo)) return true;
      if (regra.startsWith("eq.")) return String(l[campo]) === regra.slice(3);
      if (regra.startsWith("in.(")) return regra.slice(4, -1).split(",").map((x) => x.replace(/^"|"$/g, "")).includes(String(l[campo]));
      return true;
    }),
  );
}

async function lerCorpo(req: IncomingMessage): Promise<unknown> {
  const partes: Buffer[] = [];
  for await (const p of req) partes.push(p as Buffer);
  const texto = Buffer.concat(partes).toString("utf8");
  return texto ? JSON.parse(texto) : null;
}

export async function postgrestFalso(tabelas: Record<string, Linha[]>) {
  const pedidos: Pedido[] = [];
  let seq = 0;
  const servidor = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const tabela = url.pathname.replace(/^\/rest\/v1\//, "");
    const filtros = Object.fromEntries(url.searchParams.entries());
    const corpo = await lerCorpo(req);
    const metodo = req.method ?? "GET";
    pedidos.push({ metodo, tabela, filtros, corpo });
    const dados = (tabelas[tabela] ??= []);
    const umSo = String(req.headers.accept ?? "").includes("vnd.pgrst.object");
    let saida: Linha[] = [];
    if (metodo === "GET" || metodo === "HEAD") saida = filtrar(dados, filtros);
    else if (metodo === "POST") {
      saida = (Array.isArray(corpo) ? corpo : [corpo]).map((l) => ({ id: `novo-${++seq}`, ...(l as Linha) }));
      dados.push(...saida);
    } else if (metodo === "PATCH") {
      saida = filtrar(dados, filtros);
      for (const l of saida) Object.assign(l, corpo);
    } else if (metodo === "DELETE") {
      saida = filtrar(dados, filtros);
      tabelas[tabela] = dados.filter((l) => !saida.includes(l));
    }
    res.setHeader("content-type", "application/json");
    res.setHeader("content-range", `0-${Math.max(saida.length - 1, 0)}/${saida.length}`);
    if (umSo && saida.length !== 1) {
      res.statusCode = 406;
      res.end(JSON.stringify({ code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned" }));
      return;
    }
    res.end(metodo === "HEAD" ? undefined : JSON.stringify(umSo ? saida[0] : saida));
  });
  await new Promise<void>((ok) => servidor.listen(0, "127.0.0.1", ok));
  const { port } = servidor.address() as AddressInfo;
  process.env.SUPABASE_URL = `http://127.0.0.1:${port}`;
  process.env.SUPABASE_SERVICE_ROLE_KEY = "chave-de-teste";
  return {
    pedidos,
    tabelas,
    /** O que foi gravado (POST/PATCH/DELETE) numa tabela. */
    gravacoes: (tabela: string) => pedidos.filter((p) => p.tabela === tabela && p.metodo !== "GET" && p.metodo !== "HEAD"),
    fechar: () => new Promise<void>((ok) => servidor.close(() => ok())),
  };
}
