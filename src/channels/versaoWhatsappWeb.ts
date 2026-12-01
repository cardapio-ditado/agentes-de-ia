import { fetchLatestWaWebVersion, type WAVersion } from "@whiskeysockets/baileys";

/**
 * Qual versão do WhatsApp Web o conector diz ser ao conectar.
 *
 * O Baileys traz uma versão fixa dentro do pacote, a do dia em que saiu. Quando
 * o WhatsApp deixa de aceitar essa versão, toda conexão é recusada com 405
 * ("Connection Failure") — antes de qualquer QR, com a sessão intacta. Foi o
 * que derrubou o número do agente do Ditado em 30/11/2026: a versão do pacote
 * era de julho, e o conector ficou horas reconectando a cada 3 segundos sem
 * nunca entrar.
 *
 * Por isso a versão é perguntada ao próprio WhatsApp Web ao conectar. Se a
 * pergunta falhar (rede, mudança no site), vale a última versão conhecida
 * aqui — nunca a do pacote, que é a que envelhece calada. E, se um dia nada
 * disso servir, `WHATSAPP_WEB_VERSAO=2.3000.NNNN` no .env resolve sem esperar
 * código novo.
 */

/** Última versão conhecida boa: a do Baileys 7.0.0, de 01/12/2026. */
export const VERSAO_DE_RESERVA: WAVersion = [2, 3000, 1056491763];

/** Quanto tempo a versão perguntada vale antes de perguntar de novo. */
const VALIDADE_MS = 30 * 60_000;

let guardada: { versao: WAVersion; em: number } | null = null;

/** "2.3000.1056491763" → [2, 3000, 1056491763]; qualquer outra coisa → null. */
export function lerVersao(texto: string | undefined | null): WAVersion | null {
  const partes = (texto ?? "").trim().split(".");
  if (partes.length !== 3) return null;
  const numeros = partes.map((p) => (/^\d+$/.test(p) ? Number(p) : NaN));
  if (numeros.some((n) => !Number.isSafeInteger(n))) return null;
  return numeros as WAVersion;
}

/**
 * A versão para esta conexão. `forcarNova` ignora a guardada — é o que se
 * quer logo depois de um 405, quando a guardada pode ser justamente a recusada.
 */
export async function versaoDoWhatsappWeb(
  opcoes: { forcarNova?: boolean; agora?: number; perguntar?: typeof fetchLatestWaWebVersion } = {},
): Promise<WAVersion> {
  const fixada = lerVersao(process.env.WHATSAPP_WEB_VERSAO);
  if (fixada) return fixada;

  const agora = opcoes.agora ?? Date.now();
  if (!opcoes.forcarNova && guardada && agora - guardada.em < VALIDADE_MS) return guardada.versao;

  const perguntar = opcoes.perguntar ?? fetchLatestWaWebVersion;
  try {
    const resposta = await perguntar({ signal: AbortSignal.timeout(8000) });
    // Sem `isLatest`, o Baileys devolveu a versão do pacote: é a velha, não serve.
    if (resposta.isLatest && Array.isArray(resposta.version)) {
      guardada = { versao: resposta.version as WAVersion, em: agora };
      return guardada.versao;
    }
  } catch {
    // Cai na reserva abaixo.
  }
  return guardada?.versao ?? VERSAO_DE_RESERVA;
}

/** Só para os testes. */
export function esquecerVersaoGuardada(): void {
  guardada = null;
}
