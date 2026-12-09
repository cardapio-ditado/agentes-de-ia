/**
 * Conta uma visita na página (Marca Pronta).
 *
 * Avisa o servidor uma vez por visita, dizendo só a página e de onde a pessoa
 * veio (e, quando não é um lugar conhecido, o nome do site de origem). O servidor soma num contador por dia. Não usa cookie e não manda nada
 * que identifique quem visita; a origem fica guardada só na aba (sessionStorage),
 * para a página de pagamento saber que a pessoa chegou pelo botão do direct.
 */

const CHAVE_DA_ORIGEM = "marca-pronta:origem";
const CHAVE_DO_SITE = "marca-pronta:site";

/** O site (ou aplicativo) de onde a pessoa clicou; "" quando o navegador não diz. */
function siteDeOrigem() {
  try {
    return document.referrer ? new URL(document.referrer).hostname.toLowerCase() : "";
  } catch {
    return ""; // referência que não é um endereço: fica sem origem
  }
}

function descobrirOrigem() {
  // ?o=dm é o que os botões da mensagem automática do Instagram carregam.
  if (new URLSearchParams(location.search).get("o") === "dm") return "direct";
  const agente = navigator.userAgent || "";
  const de = siteDeOrigem();
  // No Android o clique vindo de um aplicativo chega como "com.whatsapp",
  // "com.instagram.android" etc., sem o ponto depois do nome.
  if (/instagram/i.test(de) || /Instagram/.test(agente)) return "instagram";
  if (/facebook|fb\.me|fb\.com/i.test(de) || /FBAN|FBAV/.test(agente)) return "facebook";
  if (/whatsapp|wa\.me/i.test(de)) return "whatsapp";
  if (/google\.|bing\.|duckduckgo\.|yahoo\.|googlequicksearchbox/i.test(de)) return "busca";
  if (!de || de === location.hostname) return "direto";
  return "outro";
}

/** Só quando a origem é "outro": o nome do site, para a administração saber qual é. */
function siteDoOutro(daOrigem) {
  if (daOrigem !== "outro") return "";
  try {
    const guardado = sessionStorage.getItem(CHAVE_DO_SITE);
    if (guardado !== null) return guardado;
    const novo = siteDeOrigem();
    sessionStorage.setItem(CHAVE_DO_SITE, novo);
    return novo;
  } catch {
    return siteDeOrigem();
  }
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

function aviso(pagina) {
  const de = origem();
  const site = siteDoOutro(de);
  return site ? { pagina, origem: de, site } : { pagina, origem: de };
}

/** `pagina`: "marca", "arte" (clique no botão da arte grátis), "pagar" ou "briefing". Nunca lança: contador não pode atrapalhar a página. */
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
      body: JSON.stringify(aviso(pagina)),
      keepalive: true,
    }).catch(() => {});
  } catch {
    // navegador sem fetch: fica sem contar
  }
}
