/*
 * Pixel da Meta (conjunto de dados "brasafood.app"), só nas páginas de venda
 * (/marca e /ebook). Mede visita, início de compra e compra para os anúncios
 * da Brasa Food. Não manda nome, e-mail nem documento: só o valor e a moeda.
 */
const PIXEL = "1909976750446487";

(function (f, b, e, v) {
  if (f.fbq) return;
  const n = (f.fbq = function () {
    n.callMethod ? n.callMethod.apply(n, arguments) : n.queue.push(arguments);
  });
  if (!f._fbq) f._fbq = n;
  n.push = n;
  n.loaded = true;
  n.version = "2.0";
  n.queue = [];
  const t = b.createElement(e);
  t.async = true;
  t.src = v;
  const s = b.getElementsByTagName(e)[0];
  s.parentNode.insertBefore(t, s);
})(window, document, "script", "https://connect.facebook.net/en_US/fbevents.js");

window.fbq("init", PIXEL);
window.fbq("track", "PageView");

/**
 * Manda um evento padrão. Com `uma_vez`, o mesmo id não sai de novo neste
 * navegador (recarregar a tela do pedido pago não conta outra compra), e o id
 * também vai como eventID para a Meta descartar repetidos.
 */
export function eventoDaMeta(nome, dados = {}, uma_vez = "") {
  try {
    if (uma_vez) {
      const chave = `meta-pixel:${uma_vez}`;
      if (localStorage.getItem(chave)) return;
      localStorage.setItem(chave, "1");
      window.fbq("track", nome, dados, { eventID: uma_vez });
      return;
    }
    window.fbq("track", nome, dados);
  } catch {
    // Pixel bloqueado ou armazenamento indisponível: a venda segue igual.
  }
}
