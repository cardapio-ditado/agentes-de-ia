/**
 * Conta uma visita na página (Marca Pronta).
 *
 * Avisa o servidor uma vez por visita, dizendo só a página e de onde a pessoa
 * veio. O servidor soma num contador por dia. Não usa cookie e não manda nada
 * que identifique quem visita; a origem fica guardada só na aba (sessionStorage),
 * para a página de pagamento saber que a pessoa chegou pelo botão do direct.
 */

const CHAVE_DA_ORIGEM = "marca-pronta:origem";

function descobrirOrigem() {
  // ?o=dm é o que os botões da mensagem automática do Instagram carregam.
  if (new URLSearchParams(location.search).get("o") === "dm") return "direct";
  const agente = navigator.userAgent || "";
  let de = "";
  try {
    de = document.referrer ? new URL(document.referrer).hostname : "";
  } catch {
    // referência que não é um endereço: fica sem origem
  }
  if (/instagram/i.test(de) || /Instagram/.test(agente)) return "instagram";
  if (/facebook\.|fb\.me|fb\.com/i.test(de) || /FBAN|FBAV/.test(agente)) return "facebook";
  if (/whatsapp\.|wa\.me/i.test(de)) return "whatsapp";
  if (/google\.|bing\.|duckduckgo\.|yahoo\./i.test(de)) return "busca";
  if (!de || de === location.hostname) return "direto";
  return "outro";
}

function origem() {
  try {
    const guardada = sessionStorage.getItem(CHAVE_DA_ORIGEM);
    if (guardada) return guardada;
    const nova = descobrirOrigem();
    sessionStorage.setItem(CHAVE_DA_ORIGEM, nova);
    return nova;
  } catch {
    return descobrirOrigem();
  }
}

/** `pagina`: "marca", "pagar" ou "briefing". Nunca lança: contador não pode atrapalhar a página. */
export function contarVisita(pagina) {
  try {
    const chave = `marca-pronta:visita:${pagina}`;
    if (sessionStorage.getItem(chave)) return;
    sessionStorage.setItem(chave, "1");
  } catch {
    // sem sessionStorage (navegação privada antiga): conta mesmo assim
  }
  try {
    fetch("/v1/marca-pronta/visita", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pagina, origem: origem() }),
      keepalive: true,
    }).catch(() => {});
  } catch {
    // navegador sem fetch: fica sem contar
  }
}
