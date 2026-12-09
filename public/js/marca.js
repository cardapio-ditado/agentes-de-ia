import { contarVisita } from "./marca-visita.js";
import { eventoDaMeta } from "./meta-pixel.js";

contarVisita("marca");

/**
 * Página /marca: o comparador de artes do herói.
 *
 * Duas artes do mesmo tamanho, uma por cima da outra. A variável --pos (0 a
 * 100%) diz onde a de cima é cortada; o CSS faz o resto. Sem este script a
 * página continua inteira: o corte fica parado no meio.
 *
 * Sem framework e sem dependência, como o resto das páginas públicas.
 */

const comparador = document.querySelector("[data-comparar]");

if (comparador) {
  const controle = comparador.querySelector("input[type=range]");
  let mexeu = false;

  const posicionar = (valor) => {
    const v = Math.min(100, Math.max(0, valor));
    comparador.style.setProperty("--pos", `${v}%`);
    if (controle) controle.value = String(Math.round(v));
  };

  // ---------- Teclado e leitor de tela ----------
  // O <input type="range"> é invisível, mas recebe foco: setas movem o corte.
  controle?.addEventListener("input", () => {
    mexeu = true;
    comparador.style.setProperty("--pos", `${controle.value}%`);
  });

  // ---------- Dedo e mouse ----------
  // touch-action: pan-y (no CSS) deixa a página rolar na vertical; aqui só
  // entra o movimento de lado.
  const daPosicaoDoPonteiro = (evento) => {
    const caixa = comparador.getBoundingClientRect();
    posicionar(((evento.clientX - caixa.left) / caixa.width) * 100);
  };

  let arrastando = false;
  comparador.addEventListener("pointerdown", (evento) => {
    if (evento.button !== 0 && evento.pointerType === "mouse") return;
    arrastando = true;
    mexeu = true;
    comparador.setPointerCapture?.(evento.pointerId);
    daPosicaoDoPonteiro(evento);
  });
  comparador.addEventListener("pointermove", (evento) => {
    if (arrastando) daPosicaoDoPonteiro(evento);
  });
  const soltar = () => {
    arrastando = false;
  };
  comparador.addEventListener("pointerup", soltar);
  comparador.addEventListener("pointercancel", soltar);

  // ---------- Abertura ----------
  // Uma vez só, ao carregar: o corte vai para a direita (mostra a arte sem
  // padrão) e volta revelando a arte no padrão. Serve para a pessoa entender
  // que dá para arrastar. Para na hora se ela tocar, e não roda para quem
  // pediu menos movimento.
  const semMovimento = matchMedia("(prefers-reduced-motion: reduce)").matches;

  if (!semMovimento) {
    const TRECHOS = [
      { de: 50, ate: 80, duracao: 700 },
      { de: 80, ate: 34, duracao: 1300 },
    ];
    const suave = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

    const rodar = (indice) => {
      const trecho = TRECHOS[indice];
      if (!trecho || mexeu) return;
      const inicio = performance.now();
      const quadro = (agora) => {
        if (mexeu) return;
        const t = Math.min(1, (agora - inicio) / trecho.duracao);
        posicionar(trecho.de + (trecho.ate - trecho.de) * suave(t));
        if (t < 1) requestAnimationFrame(quadro);
        else rodar(indice + 1);
      };
      requestAnimationFrame(quadro);
    };

    // Só começa com as duas artes na tela: animar um corte sobre imagem que
    // ainda não chegou não mostra nada.
    const imagens = [...comparador.querySelectorAll("img")];
    Promise.all(
      imagens.map((img) =>
        img.complete ? Promise.resolve() : new Promise((ok) => img.addEventListener("load", ok, { once: true })),
      ),
    ).then(() => setTimeout(() => rodar(0), 600));
  }
}

// ---------- Arte grátis ----------
// Os botões principais abrem o WhatsApp pedindo a arte de amostra. O clique
// entra no contador como a etapa "arte", para a administração ver quantos
// pediram (a conversa em si fica no WhatsApp do Kadu).
for (const botao of document.querySelectorAll("[data-arte-gratis]")) {
  botao.addEventListener("click", () => {
    contarVisita("arte");
    eventoDaMeta("Contact", { content_name: "Arte grátis" });
  });
}

// ---------- Pagar pelo site ----------
// Com o pagamento ligado no servidor (chave do Asaas de produção), a seção de
// preço mostra o botão de pagar e o WhatsApp vira a segunda opção. Sem
// resposta ou com o pagamento desligado, a página fica como sempre foi.
const pagar = document.querySelector("[data-pagar]");
if (pagar) {
  fetch("/v1/marca-pronta/pagamento")
    .then((r) => (r.ok ? r.json() : null))
    .then((corpo) => {
      // Em modo de teste (chave de sandbox) o botão não aparece para o público.
      if (!corpo?.data?.ativo || corpo.data.teste) return;
      pagar.hidden = false;
      for (const no of document.querySelectorAll("[data-sem-pagamento]")) no.hidden = true;
      for (const no of document.querySelectorAll("[data-com-pagamento]")) no.hidden = false;
      const whats = document.querySelector("[data-whats-do-preco]");
      if (whats) {
        whats.classList.remove("mp-botao", "mp-botao-claro");
        whats.classList.add("mp-preco-whats");
        whats.textContent = "ou combinar pelo WhatsApp";
      }
    })
    .catch(() => {});
}
