# Financeiro — Lote A (confiabilidade): relatório para revisão

Branch local `financeiro-lote-a`, criada a partir de `ba58b15` (a referência do documento).
**Sem push, sem deploy, sem mudança no banco.** Só leitura do esquema e contagens, para confirmar os formatos.

| Commit | Tema |
|---|---|
| `1d451dd` | A1 — dinheiro em pt-BR, igual na tela e no servidor |
| `d929284` | A2 — previsão conservadora, abertura projetada, pior dia no agrupado |
| `e9c7916` | A3 — resultado sem conclusão quando as vendas de fora não batem |
| `4667c0f` | Ajustes de tela vistos nas fotos (celular e PDF) |

Diff total: 16 arquivos, +942 / −140.

## Linha de base e resultado

| Verificação | Antes (`ba58b15`) | Depois (`4667c0f`) |
|---|---|---|
| `npm test` | 990 testes, 0 falhas | 1014 testes, 0 falhas |
| `npm run typecheck` | sem erros | sem erros |
| `npm run lint` | 0 erros, 227 avisos (já existiam) | 0 erros, 228 avisos (+1 aviso de complexidade em `montarResultado`) |
| `npm run build` | ok | ok |

Nenhum teste foi removido. Um teste mudou de expectativa, de propósito (ver A3).

## A1 — Dinheiro digitado em pt-BR

**Problema confirmado:** `lerValor("1.200")` devolvia `1.2`. Na tela e no servidor, "1.200" virava R$ 1,20. `"1e3"` era aceito como 1000.

**Correção**
- A mesma regra está em dois arquivos:
  - `src/dinheiro.ts` (servidor);
  - `public/js/dinheiro.js` (navegador).
- Os dois são testados pela **mesma tabela**, `src/dinheiro.casos.json`, no teste `src/dinheiro.test.ts`. Esse teste importa o módulo do navegador.
- Regra:
  - ponto seguido de três dígitos agrupa o milhar;
  - ponto com uma ou duas casas é decimal;
  - vírgula é sempre decimal;
  - "R$" e espaços são ignorados;
  - sinal negativo é aceito (para saldo inicial);
  - qualquer outro formato é recusado (NaN).
- Número JSON passa como está, arredondado em centavos.
- `lerTaxa` lê percentual separado do dinheiro ("2,5", "2.5", "2,5%"). É usada na taxa da forma de pagamento.
- `lerNumeroDeMaquina` vale para o OFX, cujo formato declara ponto como decimal: ali "1.200" é R$ 1,20. Usada na conciliação bancária.
- Servidor:
  - `valorOuErro` recusa com a mensagem "Confira o valor. Exemplo de mil e duzentos reais — R$ 1.200,00", com prefixo do campo ("Parcela 2:", "Saldo inicial:", "Juros:"…);
  - parcela zero ou negativa continua recusada.
- Tela (`financeiroConta.js` e `financeiroCadastros.js`):
  - `campoDeDinheiro` formata ao sair do campo ("1.200,00") e não mexe no texto enquanto se digita;
  - o erro aparece embaixo do campo, que fica marcado com `aria-invalid`;
  - `primeiroValorInvalido` bloqueia a gravação antes de enviar, e os outros campos continuam preenchidos.
- Campos cobertos:
  - valor à vista e total;
  - cada parcela;
  - valor ao editar;
  - juros, desconto e valor parcial da baixa;
  - saldo inicial;
  - transferência.
- Dados já gravados não foram tocados.

**Tabela do documento:** todos os casos estão nos testes, em `dinheiro.casos.json` e no teste "A1" de `src/financeiro.test.ts`.

## A2 — Previsão conservadora e períodos futuros

**Problemas confirmados:**
1. O recebimento vencido entrava **hoje** na previsão, então a previsão contava com dinheiro que talvez nunca chegue.
2. Num período que começa depois de hoje, a abertura ignorava o que vence entre hoje e a véspera.
3. Ao agrupar por semana ou mês, o pior dia de dentro do período só aparecia como valor.

**Correção** (em `montarFluxo` e `avisoDoCaixa`, no arquivo `src/financeiroFluxo.ts`):
- **A receber vencido** sai da previsão e passa a ser `a_cobrar`. O campo `atrasado_receber` continua existindo, com o mesmo número, mas agora significa "fora da previsão". O vencimento original não muda. O valor só volta a contar depois da baixa.
- **A pagar vencido** continua saindo hoje na previsão.
- **`saldo_realizado_hoje`** conta só o que foi pago ou recebido. O "Saldo hoje" do painel passou a usar esse valor.
- **Período futuro:** a previsão entre hoje e a véspera do início entra na abertura uma única vez. O retorno traz `abertura_prevista` e `previsto_na_abertura`, e a tela escreve "previsto · hoje, realizado: …".
- **Cada período agrupado** traz `menor_saldo_dia` e `primeiro_negativo`. Isso aparece na tabela, na dica do gráfico e no PDF.
- **`avisoDoCaixa`** gera uma frase única, usada no painel, no fluxo e na tela Hoje. Ela diferencia `ja_negativo` (fato) de `previsao` ("podem faltar"). O aviso tem atalhos para Contas a pagar e para "O que cobrar".
- **Textos e PDF:** o PDF do fluxo explica o que foi e o que não foi incluído na previsão. O PDF do painel separa o a pagar atrasado (contado hoje) do a receber atrasado (fora da previsão).

**Cenário do documento:** todos os casos estão em testes, em `src/financeiroFluxo.test.ts`, nos blocos "A2":

| Verificação | Esperado | Obtido |
|---|---|---|
| Saldo realizado em 20/12 | R$ 2.000 | 2000 |
| A cobrar | R$ 5.000 | 5000 |
| Primeiro negativo | 21/12, −R$ 2.000 | `{dia: 2026-12-21, saldo: -2000}` |
| Período de 22 a 24/12 | abertura e encerramento −R$ 2.000 | −2000 / −2000 |
| Baixa de R$ 5.000 em 20/12 | R$ 7.000 hoje; R$ 3.000 depois de pagar | 7000 / 3000 |
| Com R$ 300 atrasados a pagar | R$ 1.700 hoje; −R$ 2.300 amanhã | 1700 / −2300 |
| Mensagem | "Amanhã podem faltar R$ 2.000. Há R$ 5.000 em atraso para cobrar." | idêntica |

Também foram testados:
- período encerrado (só o realizado);
- agrupamento por semana que esconde o déficit de um dia;
- conta já negativa;
- filtro por banco com transferência.

## A3 — Resultado incompleto e vendas de fora

**Problema confirmado:**
- Com vendas registradas fora do Financeiro (Zig ou digitadas no Custos e estoque, tabela `faturamento_diario`) e sem receita no Financeiro, o resultado saía com prejuízo do tamanho das despesas, e os percentuais usavam as vendas de fora.
- Com R$ 500 de patrocínio no Financeiro, a base virava R$ 500 e a mercadoria aparecia como 7.000%.
- Quando a consulta das vendas falhava, o valor virava zero.

**Correção** (em `montarResultado` e no painel):
- **Situação do mês**:
  - `completo`: só Financeiro, ou vendas de fora com vínculo e total igual;
  - `incompleto`: há vendas de fora e nenhuma receita no Financeiro;
  - `a_conferir`: há os dois sem vínculo, ou com vínculo e total diferente;
  - `indisponivel`: a consulta falhou.
- **Tabela ausente** (casa sem o módulo, migração pendente) é tratada como "sem dados", não como falha.
- **Fora de `completo`:** receita líquida, margem, resultados, todos os percentuais, prime cost e ponto de equilíbrio vêm como `null`, nunca como zero.
  - Na tela e no PDF aparece "a conferir".
  - No gráfico de 6 meses aparece um marcador "a conferir" no lugar da barra.
  - O selo de saúde do prime cost não aparece.
- **Receita de vendas** (categoria-mãe que começa com "Venda", ou origem `pdv`) fica separada das **outras receitas** (patrocínio). A base dos percentuais é a venda.
- **Mercadoria** foi renomeada para "Compras de mercadoria (CMV)", com a nota "é o que foi comprado no mês, não o consumo real". O campo `pct.compras_sobre_vendas` foi criado.
- **Aviso** com os dois totais, por exemplo: "Há R$ 100.000 em vendas registradas e R$ 500 em receitas no Financeiro (nenhuma como venda). Confira a diferença…".
  - Tem atalhos para as receitas e para o Painel do CMV.
  - Na consulta que falhou, aparece o botão "Tentar de novo".

**Tabela do documento:** os cinco casos estão nos testes, nos blocos "A3" de `src/financeiroFluxo.test.ts`. Há também testes para "totais iguais sem vínculo" e "patrocínio fora da base".

**Teste com expectativa alterada:** "sem receita lançada, os percentuais usam as vendas da Zig". Ele afirmava o comportamento que o documento manda corrigir (percentual sobre as vendas de fora). Agora afirma que a situação é `incompleto`, com percentuais e resultado nulos.

## Onde discordo ou fiz diferente (para decidir)

1. **Vínculo entre vendas e Financeiro.** Hoje não existe nenhum vínculo. Nada cria lançamento de receita a partir das vendas do PDV.
   - Usei `origem = "pdv"` no lançamento como prova explícita de que é a mesma venda.
   - Na prática, toda casa que tenha vendas da Zig **e** receitas lançadas à mão vai ver "Vendas a conferir" até o lote C definir a fonte das vendas.
   - Esse é o comportamento que o documento pede ("totais iguais não provam"), mas é uma mudança visível.
2. **Percentual de "compras sobre vendas" no caso incompleto.** O documento só exige não mostrar prejuízo conclusivo. Escolhi esconder **todos** os percentuais, inclusive compras sobre as vendas de fora, porque as despesas também podem estar incompletas.
   - Alternativa: mostrar "Compras sobre vendas registradas" como dado informativo, com o rótulo dizendo de onde veio.
3. **"Mostre o último estado confiável apenas se identificado":** não implementei, porque não há cache de vendas. A falha mostra "indisponível" e o botão de tentar de novo.
4. **Gráfico agrupado:** a linha continua mostrando o saldo do fim de cada período. O pior dia aparece na dica, na tabela e no PDF.
   - Alternativa, se preferirem: desenhar o menor saldo como um ponto vermelho na linha.
5. **Teste do recebimento vencido:** o documento pede para ajustar o teste anterior que pressupunha o recebimento vencido contado hoje. Esse teste não existia. O teste antigo só cobria **pagamento** vencido contado hoje, e continua igual.
6. **Casos fora da tabela:**
   - "1 200,00" (espaço como separador de milhar) é aceito;
   - como taxa, "1.200" é lido como 1,2%.

## Verificação de tela (dados sintéticos)

- Telas conferidas no computador (1366 px) e no celular (390 px), com as respostas da API montadas pelas próprias funções corrigidas:
  - painel (cenário A2 + A3 caso 2);
  - fluxo de 60 dias;
  - fluxo de período futuro (22 a 24/12);
  - formulário de conta, com "1.200" virando "1.200,00" e "1.2.00" recusado sem apagar a descrição;
  - PDF do painel e PDF do fluxo, em modo de impressão.
- Nenhum erro no console.
- As fotos mostraram dois defeitos, que já foram corrigidos no commit `4667c0f`:
  - aviso espremido no celular, com a página mais larga que a tela;
  - "100%" na receita do PDF.

**Pendente (sem ambiente):**
- banco real, de ponta a ponta;
- impressão real em PDF pelo navegador;
- alerta da tela Hoje em funcionamento (a frase é a mesma do painel, mas a pendência não tem teste próprio);
- conferência em navegadores diferentes do Chromium.

## Como reverter

- A branch de produção (`claude/ia-agents-github-supabase-jpt5ok`) não foi alterada. Basta não juntar `financeiro-lote-a`.
- Depois de juntar, dá para desfazer por tema com `git revert <commit>`. A ordem segura é: `4667c0f`, `e9c7916`, `d929284`, `1d451dd`.
- Não há migração nem dado para desfazer.
