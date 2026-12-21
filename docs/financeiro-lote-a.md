# Financeiro — Lote A (confiabilidade): relatório para revisão

Branch `financeiro-lote-a`, criada a partir de `ba58b15` (a referência do documento).
**Sem merge, sem deploy de produção, sem mudança no banco.** No banco, só foram feitas leituras (esquema e contagens). A branch está no GitHub só para revisão; o envio gera apenas uma prévia da Vercel, protegida por login.

O **lote A.1** (correções da revisão independente) e o **lote A.2** (data operacional e saldo inicial) estão no fim deste relatório.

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

---

# Lote A.1 — correções complementares da revisão independente

Mesma branch, commits em cima de `0e54c49`. Cada correção tem o próprio commit. Em todas, o teste que mostra o defeito foi escrito **antes** da correção e falhou com o código antigo.

| Commit | Tema |
|---|---|
| `33bf833` | C1: sem venda identificada, nada vira base dos percentuais (inclui o ajuste 6) |
| `f37e1e9` | C2: venda lançada à mão ao lado do PDV conciliado fica "a conferir" |
| `c596352` | C3: o saldo inicial de cada conta vale a partir da data dele |
| `ed852a0` | Ajuste 5: alerta do caixa da tela Hoje com teste próprio |
| `119a5dd` | Ajustes 1 a 3: "Compras de mercadoria", prime cost estimado, pior dia no gráfico |
| `d6f5d0f` | Ajuste 4: renomear categoria de receita não muda sem aviso se ela é venda |

Diff do A.1: 11 arquivos, +460 / −60. Nenhuma migração e nenhum dado alterado.

## Verificação, commit por commit

Cada commit foi testado sozinho, numa cópia limpa da branch:

| Commit | `npm test` | typecheck | lint |
|---|---|---|---|
| `0e54c49` (fim do lote A) | 1014, 0 falhas | 0 erros | 0 erros |
| `33bf833` | 1016, 0 falhas | 0 erros | 0 erros |
| `f37e1e9` | 1020, 0 falhas | 0 erros | 0 erros |
| `c596352` | 1028, 0 falhas | 0 erros | 0 erros |
| `ed852a0` | 1032, 0 falhas | 0 erros | 0 erros |
| `119a5dd` | 1032, 0 falhas | 0 erros | 0 erros |
| `d6f5d0f` | 1033, 0 falhas | 0 erros | 0 erros (230 avisos; eram 228) |

`npm run build` também passou. Nenhum teste foi removido nem mudou de expectativa no A.1.

## Antes e depois

| Cenário (testes em `src/financeiroFluxo.test.ts`, blocos "A.1") | Antes | Depois |
|---|---|---|
| **C1.** R$ 500 de patrocínio, R$ 35.000 de mercadoria, nenhuma venda | `completo`; base dos percentuais R$ 500; compras = **7.000%** | resultado −R$ 34.500 (o valor continua); base `null`; **todos** os percentuais, prime cost, margem de contribuição e ponto de equilíbrio `null`; aviso "nenhuma receita do mês está classificada como venda" |
| **C2.** PDV conciliado R$ 100.000 (igual às vendas registradas) + R$ 100.000 de venda lançada à mão | `completo`; receita R$ 200.000; compras 17,5%; resultado R$ 165.000 | `a_conferir`; receita R$ 200.000 continua aparecendo; resultado e percentuais `null`; aviso "…há mais R$ 100.000 em vendas lançadas à mão…" |
| C2. Delivery lançado à mão + PDV conciliado | `completo` | `a_conferir` (não dá para saber se é outro canal ou a mesma venda) |
| C2. PDV conciliado + patrocínio | `completo` | `completo`; patrocínio fora da base; compras 35% |
| C2. PDV vinculado R$ 80.000, vendas registradas R$ 100.000 | `a_conferir` | `a_conferir`, e o aviso mostra os dois totais |
| **C3.** Conta A com R$ 2.000 desde 01/12; conta B com R$ 10.000 em 23/12; hoje 20/12; R$ 4.000 a pagar em 21/12 | saldo realizado hoje **R$ 12.000**; nenhum dia negativo | saldo hoje **R$ 2.000**; negativo em 21/12 (−R$ 2.000); os R$ 10.000 entram em 23/12 como ajuste, e não como receita |
| C3. Período histórico (05 a 10/12) | abertura R$ 12.000 | abertura R$ 2.000 (sem a conta B) |
| C3. Período futuro (24 a 26/12) | — | abertura R$ 8.000 (a conta B entra uma vez) |
| C3. Só a conta B | saldo hoje R$ 10.000 | saldo hoje R$ 0 |
| C3. Transferência de R$ 500 de A para B em 21/12 | contada como movimento entre contas abertas | consolidado: −R$ 500 em 21/12, como ajuste (o dinheiro já está no saldo inicial de B); só A: saída normal; só B: a transferência anterior à abertura não conta |
| `saldosDasContas` (cadastros, saldo de cada conta) | somava o saldo inicial futuro | soma só o que já vale hoje |

### C1 — Receitas sem vendas
- `montarResultado`: a base dos percentuais é a receita de **vendas**, e só quando o mês é conclusivo. Não há mais troca para a receita total quando faltam vendas.
- "Outras receitas" (patrocínio, rendimento) nunca viram base.
- Os valores em reais continuam todos na tela, no PDF e no gráfico. Ficam indisponíveis só os indicadores que dependem de venda.
- O painel mostra "Indisponível: nenhuma venda identificada no mês" no prime cost e a mensagem no fim do DRE.

### C2 — Possível faturamento em dobro
- Com PDV vinculado, o mês só fica `completo` se:
  - o PDV vinculado é igual às vendas registradas;
  - **e** a receita de vendas no Financeiro é igual ao PDV vinculado.
- Qualquer venda a mais, de qualquer canal, deixa o mês "a conferir".
- Nada é apagado, juntado ou escondido. O aviso mostra quanto foi conciliado e quanto foi lançado à mão.
- Patrocínio e outras receitas não deixam o mês pendente.

### C3 — Saldo inicial com data futura
- `montarFluxo`: o saldo inicial de cada conta entra **no dia do saldo** como `ajuste`.
  - Não entra antes dessa data, nem como entrada ou receita.
  - Os períodos ganharam o campo `ajustes`. A tabela, a dica do gráfico e o PDF mostram "saldo inicial / transferência".
- O retorno tem `contas_com_saldo_futuro`. Com isso, o fluxo mostra a faixa "Banco B: saldo inicial de R$ 10.000,00 em 23/12, depois de hoje", com o botão "Corrigir".
- Vale nas quatro visões: histórico, futuro, consolidado e uma conta só.
- **Transferência** envolvendo uma conta que ainda não abriu: no consolidado, só a parte da conta já aberta conta, como ajuste. Com as duas contas abertas, o consolidado não muda, como antes.
- `saldosDasContas` recebe `hoje` e ignora saldo inicial, pagamentos e transferências com data depois de hoje.
- **Trava para dados novos:**
  - o servidor recusa saldo inicial com data depois de hoje (no fuso da casa);
  - a mensagem é "O dia do saldo inicial não pode ser depois de hoje (…)";
  - o campo de data tem `max` = hoje.
  - Conta antiga com data futura **continua salvando** enquanto a data não for trocada (`dataDoSaldoAceita`). Nenhum dado antigo foi alterado.
  - **Evidência no banco (só leitura, 21/12):** de 2 contas, 1 tem data futura. É "Caixa da casa", do Miguelzin: saldo R$ 0,00, dia 21/12, criada em 20/12 às 21h25 no horário de Cuiabá. Como o valor é zero, não muda nenhum número, e ela continua editável.

### Ajustes
1. **"Compras de mercadoria"**: o rótulo ficou sem "(CMV)" no DRE, no PDF e no gráfico. A nota explica que é o que foi comprado no mês, não o consumo.
2. **Prime cost estimado**:
   - o card, o PDF e a coluna dos 6 meses passaram a dizer "estimado";
   - o texto explica: "compras + pessoal sobre as vendas, não o prime cost real, que usa o consumo apurado pelo estoque";
   - o selo de saúde continua, mas só quando o mês é conclusivo.
3. **Pior dia no gráfico agrupado**:
   - quando o menor saldo dentro da semana ou do mês fica abaixo do saldo de fechamento e é negativo, aparece um ponto vermelho com haste tracejada;
   - a escala do gráfico inclui esse ponto.
4. **Renomear categoria de receita**:
   - se o novo nome muda a natureza (passa a começar com "Venda", ou deixa de começar), o servidor responde 409;
   - a mensagem é "…passa a contar como VENDA… Confirme para salvar.";
   - a tela pede confirmação e só reenvia com `confirmar_natureza`.
   - Sem mudança de natureza, salva como antes.
   - A solução estrutural fica proposta para o lote C (abaixo).
5. **Alerta da tela Hoje**: `pendenciaDoCaixa` foi exportada e tem 4 testes (`src/hoje.caixa.test.ts`):
   - título, frase com valor e data, destino `fin-fluxo` e urgência (até 7 dias);
   - déficit distante, que não é urgente;
   - caixa já negativo;
   - sem déficit.
6. **Mesma base para todos os percentuais**: com vendas e outras receitas, tudo é sobre as vendas. Exemplo: vendas 100%, outras receitas 20%, receitas 120%, receita líquida 114%, compras 30%.
   - O DRE mostra as linhas "Vendas" e "Outras receitas" separadas quando há outras receitas.
   - A coluna se chama "% da venda".

## Proposta para o lote C (não implementada)

- **Natureza da receita como dado, não como nome.** Hoje, "é venda" é deduzido do nome da categoria de cima (começa com "Venda"). Proposta:
  - coluna `natureza` (`vendas` | `outras_receitas`) em `fin_categorias`;
  - preencher a partir do nome atual;
  - escolha explícita na tela ao criar a categoria;
  - renomear passa a não mudar nada.
  - É uma mudança de banco, então depende de autorização.
- **Fonte única das vendas.** Hoje nada cria receita a partir do PDV (`origem = 'pdv'` não aparece em nenhum lançamento do banco). Enquanto não existir esse vínculo, casa com Zig **e** receita lançada à mão fica "a conferir", como já estava no lote A.

## Onde discordo ou fiz diferente no A.1 (para decidir)

1. **Saldo inicial futuro: aviso e trava, sem apagar.** O documento sugeria considerar bloquear. Bloqueei só o que é novo. O dado antigo entra no dia dele e gera a faixa de aviso, porque reescrever a data seria mexer em dado histórico.
2. **Prime cost: mantive o selo de saúde** (quando o mês é conclusivo), mas com o nome "estimado" em todos os lugares. Alternativa: tirar o selo até existir o prime cost pelo consumo.
3. **Casa sem categoria "Venda…"** perde os percentuais e o ponto de equilíbrio (fica "indisponível") até classificar as receitas. É a consequência direta da C1. A mensagem diz o que fazer.
   - Hoje, no banco, nenhuma casa tem receita lançada no Financeiro, então ninguém perde nada que já via.
4. **Transferência para conta que ainda não abriu**, no consolidado, entra como ajuste. A alternativa seria recusar a transferência, mas isso mexeria em regra de gravação.

## Verificação de tela do A.1 (dados sintéticos)

- Telas conferidas no computador (1366 px), no celular (390 px) e nos PDFs, sem erros no console:
  - painel com mês só de patrocínio;
  - fluxo por semana com a conta B abrindo em 23/12;
  - fluxo de período futuro;
  - formulário de conta.
- Nas fotos aparecem:
  - a faixa do saldo futuro;
  - o ponto vermelho do pior dia na semana de 21 a 27/12;
  - "Prime cost estimado — Indisponível";
  - a linha "Outras receitas" no DRE.

**Pendente (sem ambiente):**
- banco real, de ponta a ponta;
- impressão real em PDF;
- navegadores diferentes do Chromium.

## Como reverter o A.1

Basta não juntar a branch. Depois de juntar, dá para desfazer com `git revert` na ordem `d6f5d0f`, `119a5dd`, `ed852a0`, `c596352`, `f37e1e9`, `33bf833`. Não há migração.

---

# Lote A.2 — data operacional e saldo inicial

Mesma branch, commits em cima de `5c28476`, um por item. Em cada item, o teste que mostra o defeito foi escrito antes e falhou com o código antigo.

| Commit | Item |
|---|---|
| `3cf803c` | 1 — caixa automático e conta nova levam o dia da casa |
| `3b6a0d0` | 2 — movimento antes do início da conta pede decisão, antes de gravar |
| `a7a289d` | 3 — conta que começa depois de hoje é avisada mesmo com saldo zero |
| `79f98e4` | 4 — PDF do fluxo diário mostra os dias que só têm ajuste |
| `76d8b76` | 5 — selos do prime cost estimado falam em referência |

Nenhuma migração. Nenhum dado alterado; o registro do Miguelzin continua como está.

## Verificação, commit por commit (cópia limpa da branch)

| Commit | `npm test` | typecheck | lint |
|---|---|---|---|
| `5c28476` (fim do A.1) | 1033, 0 falhas | 0 erros | 0 erros, 230 avisos |
| `3cf803c` | 1037, 0 falhas | 0 erros | 0 erros, 231 avisos |
| `3b6a0d0` | 1050, 0 falhas | 0 erros | 0 erros, 232 avisos |
| `a7a289d` | 1052, 0 falhas | 0 erros | 0 erros, 232 avisos |
| `79f98e4` | 1054, 0 falhas | 0 erros | 0 erros, 232 avisos |
| `76d8b76` | 1055, 0 falhas | 0 erros | 0 erros, 232 avisos |

`npm run build`: ok. Os dois avisos novos de lint são de complexidade (o PostgREST falso dos testes e a montagem do aviso no fluxo).

**Teste com expectativa alterada:** um só. No A.1, "o saldo futuro entra no seu dia…" comparava o aviso campo a campo. Agora o aviso traz o campo novo `antes_da_abertura` (zerado nesse cenário). Os valores antigos são os mesmos.

**Testes no "banco":** `src/postgrestFalso.ts` é um PostgREST de mentira, no próprio computador e só para testes. Com ele, `src/financeiro.loteA2.banco.test.ts` prova o que é gravado e o que **não** é, sem tocar em banco nenhum.

## 1 — Data da criação automática do caixa

**Confirmado (leitura no banco):**
- o banco roda em UTC (`TimeZone = UTC`);
- o padrão de `fin_contas.saldo_inicial_em` é `CURRENT_DATE`;
- o "Caixa da casa" do Miguelzin foi criado em `2026-12-21 01:25:17 UTC`, que são **20/12 às 21h25 em Cuiabá**;
- `garantirPadroes` não informava o dia, então a conta nasceu com saldo de "amanhã" (21/12).

O mesmo acontece com qualquer casa que abra o Financeiro pela primeira vez depois das 20h no horário de Cuiabá.

**Correção:**
- `contaPadraoDoCaixa(fuso, agora)` grava o dia explícito, no fuso da casa;
- `garantirPadroes` recebe o fuso;
- em `salvarCadastro`, conta **nova** sem dia do saldo recebe hoje na casa (`comDataDoSaldo`). A tela já mandava o dia; a regra protege as outras entradas.

| Teste | Antes | Depois |
|---|---|---|
| Criação às 01h25 UTC de 21/12 (Cuiabá) | sem dia: o banco põe 21/12 | 20/12 |
| Mesma hora em São Paulo / Lisboa | — | 20/12 / 21/12 |
| Caixa criado sozinho, no PostgREST falso | dia ausente no insert | dia da casa no insert |
| Conta nova sem dia, no PostgREST falso | dia ausente no insert | dia da casa no insert |

## 2 — Movimento antes do início da conta

Cenário da revisão: hoje é 20/12; o caixa tem R$ 0 a partir de 21/12; foi feito um pagamento de R$ 350 em 20/12.
- **Antes:** era gravado e ficava fora do saldo, sem aviso.
- **Depois:** o servidor recusa **antes de gravar**, com status 409 e o código `antes_da_abertura`. A mensagem é: "O movimento é de 20/12, mas a conta Caixa da casa começa em 21/12 (dia do saldo inicial): ele não entra no saldo dela. Corrija o dia do saldo inicial em Cadastros do financeiro ou escolha outra conta. Se o saldo inicial já inclui esse movimento, confirme para gravar assim mesmo."
- Com `confirmar_antes_da_abertura`, grava. O fluxo continua deixando de fora o que vem antes da abertura. Assim, o saldo inicial histórico que já inclui movimentos anteriores continua certo, e há teste para isso.

| Caminho (testado no PostgREST falso) | Antes | Depois |
|---|---|---|
| Baixa | gravava | 409 e **nenhuma** gravação; confirmada, grava |
| Pagamento na hora (`ja_pago`) | gravava | 409 **antes do insert**: nenhuma conta fica em aberto |
| Pagamento na hora **sem conta** | criava a conta em aberto e depois falhava a baixa | recusado antes do insert |
| Transferência (confere as duas contas) | gravava | 409 sem gravar; no dia da abertura, grava |
| Trocar a conta de um pagamento já feito | gravava | 409 sem gravar |
| Conciliação (linha criar ou baixar) | gravava | volta como problema, sem gravar, sugerindo corrigir o dia ou marcar "Ignorar" |

**Na tela:**
- a dica aparece no formulário assim que o dia cai antes do início da conta. Vale para a baixa, o "já está pago", a edição de conta paga e a transferência. Exemplo: "Caixa da casa começa em 21/12 (dia do saldo inicial). Um movimento em 20/12 não entra no saldo dela: troque a conta ou corrija o dia do saldo inicial…";
- se mesmo assim a pessoa salvar, ela escolhe entre "gravar assim mesmo" e voltar;
- o botão volta a funcionar quando ela desiste. Isso corrigiu também a confirmação de categoria do A.1, que deixava o botão travado.

## 3 — Aviso de conta futura, também com saldo zero

- **Antes:** só avisava com saldo diferente de zero, e só no fluxo.
- **Depois:**
  - `contas_com_saldo_futuro` inclui contas com R$ 0;
  - cada conta traz `antes_da_abertura { quantidade, valor }`: pagamentos e transferências com data anterior ao início, que estão fora do saldo;
  - a faixa aparece **no fluxo e no painel**. Exemplo: "Caixa da casa começa em 21/12, depois de hoje. Já há 1 movimento antes desse dia (−R$ 350,00) fora do saldo.";
  - a faixa fica em tom de alerta quando há movimento de fora e tem o botão Corrigir;
  - em Cadastros, a lista de contas mostra a etiqueta "começa depois de hoje".
- Nada é corrigido sozinho.
- **No banco (leitura, 21/12):** nenhum pagamento nem transferência tem data anterior ao início da sua conta. A conta do Miguelzin não esconde nada, e a partir de 21/12 já não é futura.

## 4 — PDF do fluxo

- **Antes:** o filtro do PDF ignorava `p.ajustes`. Exemplo: a conta B entrando em 23/12 e uma transferência para ela em 21/12, sem outros movimentos. A tela mostrava 21/12 e 23/12, e o PDF saía com a **tabela vazia**.
- **Depois:** a tela e o PDF usam a mesma regra (`periodosComMovimento`, em `public/js/financeiroRegras.js`, testada no servidor).
  - A linha diz "saldo inicial / transferência: R$ …".
  - A nota do PDF explica que o ajuste muda o saldo, mas não é entrada nem saída.

## 5 — Selos do prime cost estimado

| Faixa | Antes | Depois |
|---|---|---|
| até 60% | Saudável | Dentro da referência estimada |
| 60% a 65% | No limite | Atenção |
| acima de 65% | Alto | Acima da referência estimada |

O texto do card agora diz qual é a referência usada ("até 60%; entre 60% e 65%, atenção"), e não "costuma ser saudável".

## Decisões do A.2 (para validar)

1. **Confirmação, não proibição.** O movimento antes do início da conta pode ser gravado se a pessoa confirmar. Esse é o caso legítimo do saldo inicial que já inclui o movimento. Sem confirmação, nada é gravado. A pergunta usa a caixa de confirmação do navegador (OK e Cancelar), com o texto dizendo o que cada botão faz.
2. **Aviso de movimentos fora do saldo só para conta que começa depois de hoje.** Em conta antiga, um movimento anterior ao início costuma ser justamente o histórico que o saldo inicial já inclui, e avisar seria ruído. A trava do item 2 vale para tudo o que é novo.
3. **Mudar o dia do saldo inicial de uma conta existente para depois de movimentos já gravados** não é conferido neste lote. Pode esconder movimentos, como o item 2, e fica proposto como complemento: avisar quantos movimentos ficariam de fora antes de salvar.
4. **Prévia da conciliação:** a linha anterior ao início é barrada só na confirmação (volta como problema). Marcar essas linhas já na leitura do extrato fica como melhoria.

## Verificação de tela do A.2 (dados sintéticos)

- Telas conferidas no computador (1366 px) e no celular (390 px), sem erros no console:
  - painel com a faixa do caixa zerado e do banco B, mais o selo "Atenção" (prime cost de 63%);
  - fluxo diário de 20 a 31/12;
  - PDF do fluxo com 21/12 e 23/12;
  - formulário de baixa do "Gelo" no caixa que começa em 21/12, com a dica aparecendo;
  - lista de contas em Cadastros.

**Pendente (sem ambiente):** banco real de ponta a ponta e o "gravar assim mesmo" clicado de verdade. A confirmação é do navegador, e o envio com a confirmação está coberto pelos testes do servidor.

## Como reverter o A.2

Basta não juntar a branch. Depois de juntar, dá para desfazer com `git revert` na ordem `76d8b76`, `79f98e4`, `a7a289d`, `3b6a0d0`, `3cf803c`. Não há migração.
