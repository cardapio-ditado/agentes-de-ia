# Resumo da infraestrutura — Brasa Food

Escrito em 30/11/2026 a pedido do Kadu, para servir de base a um "assessor
pessoal" no WhatsApp. **Não contém** senha, token, chave nem IP. Os segredos
ficam nas variáveis de ambiente da Vercel e no `.env` da VPS, nunca no
repositório.

## 1. Servidor que roda o Baileys

- **Uma VPS da Hostinger, com Linux (Ubuntu ou Debian).** Não é uma máquina
  própria. O host aparece como `srv1910780`.
- **Acesso:** SSH como root, ou pelo terminal web do painel da Hostinger.
- **O que roda ali:** só os conectores de WhatsApp (Baileys). O painel e a
  API ficam na **Vercel**, em brasafood.app. O banco é o **Supabase**
  (Postgres).
- **Nenhuma porta fica aberta para a internet.** A VPS não tem domínio,
  HTTPS nem nginx. O conector conversa com o painel só pelo Supabase (veja
  a seção 2).
- **Código na VPS:** `/opt/brasa-food`, como cópia (clone) do repositório.
  Roda com o usuário de sistema `brasa`.
- **Serviços:** são do systemd, um por número. O padrão de nome é
  `brasa-food-<slug>` para o agente e `brasa-food-<slug>-admin` para o
  administrativo. Existem também os nomes antigos `brasa-food` e
  `brasa-food-admin`. Hoje rodam 4 serviços.
- **Como atualizar:**
  1. `git pull --ff-only`
  2. `npx tsc -p tsconfig.build.json`
  3. `systemctl restart 'brasa-food*'`
- **Instaladores** em `scripts/`:
  - `instalar-casa.sh <slug>` sobe os dois números de uma casa;
  - `instalar-vps.sh` é o antigo, que sobe só o agente;
  - `instalar-vps-administrativo.sh` sobe só o administrativo.

## 2. Como o Baileys está implementado

- **Código próprio.** Não usa Evolution API nem nenhum outro serviço
  intermediário.
- **Biblioteca:** `@whiskeysockets/baileys` na versão **7.0.0-rc14**.
- **Linguagem:** TypeScript, em ES modules, com **Node 22 ou mais novo**
  (`engines.node >= 22`).
- **Código principal:**
  - `src/channels/whatsapp.ts`: conexão, recebimento e envio;
  - `src/ponteWhatsapp.ts`: ponte com o painel;
  - `src/server.ts`: processo e ciclos.
- **Como recebe mensagens:** pelo evento `messages.upsert` do socket. A
  mensagem chama `runAgent()` (`src/agent.ts`) **no mesmo processo**, sem
  webhook nem fila no meio. A resposta volta pelo mesmo socket.
- **Como envia o que nasce fora da conversa** (link de checklist, aviso ao
  gestor, confirmação de reserva):
  1. O painel ou a API grava na tabela `notifications` do Supabase.
  2. O conector lê essa tabela a cada ciclo e envia.
  3. Cada processo só envia as notificações da sua casa e do seu papel.
- **Ponte com o painel, também pelo banco:**
  - o conector grava em `venues.settings.whatsapp_ponte` o status, o QR, o
    telefone e a versão, a cada ~5 segundos;
  - o painel grava os comandos (conectar e desconectar) em
    `venues.settings.whatsapp_comando`.
- **Ciclos do `server.ts`:** um a cada ~5 segundos (ponte), um a cada
  minuto (checklists, lembretes, rodadas) e um a cada hora.
- **Variáveis de cada processo:**
  - `WHATSAPP_VENUE` = slug da casa;
  - `WHATSAPP_PAPEL` = `agente` ou `administrativo`;
  - `PORT`.
- **Sessões:** ficam em arquivos (`useMultiFileAuthState`), em
  `/opt/brasa-food/.whatsapp/casas/<slug>/<papel>/`.
- **Dois papéis por casa, cada um com seu número e seu processo:**
  - `agente`: atende o cliente com IA;
  - `administrativo`: **só envia**, nunca responde. Assim o funcionário que
    responde "ok" ao link do checklist não é atendido pela IA como se fosse
    cliente.
- **Canais oficiais**, que não passam pela VPS: WhatsApp Cloud API
  (`src/channels/whatsappCloud.ts`) e Instagram
  (`src/channels/instagram.ts`). Os dois recebem por webhook da Meta na
  Vercel.

## 3. Números e instâncias em uso

O status abaixo foi lido no banco em 30/11/2026. Os telefones foram
omitidos.

| Casa (slug) | Papel | Status agora | Para quê |
|---|---|---|---|
| ditado-popular (Ditado Brasa & Bar) | agente | **conectado** | Atendimento com IA: reservas, cardápio, programação, delivery |
| ditado-popular | administrativo | desconectado | Links de checklist, avisos e confirmações. Enquanto está desconectado, o número do agente envia no lugar dele |
| the-20 | agente | desconectado (casa desligada de propósito) | — |
| the-20 | administrativo | desconectado | — |
| ditado-sorriso | — | sem conector na VPS | Tem agente cadastrado, mas não tem número conectado |

- **Gorjeta:** não roda nesta VPS. O "Gorjeta Pro" é outro sistema,
  `cardapio-ditado/gorjetapro2` (feito no Bolt, com React e Supabase). Este
  repositório só copiou regras dele (veja `docs/gorjeta-para-brasa.md`).
- **"Dell Iris":** não existe nada com esse nome neste repositório nem no
  banco. Se for outro número ou projeto, ele não está aqui.

## 4. Onde está o código

- **Repositório:** `cardapio-ditado/cardapiodigital`. O nome do projeto na
  Vercel é `agentes-de-ia`.
- **Branch em uso:** `claude/ia-agents-github-supabase-jpt5ok`. É ela que a
  Vercel publica em produção (brasafood.app) e que a VPS acompanha.
- **Testes:** `npm test`, com cerca de 926 testes. **Build:** `npm run build`.

## 5. O que já existe de agente de IA

- **Modelo:** Claude, pelo `@anthropic-ai/sdk`. Os agentes cadastrados na
  tabela `agents` usam `claude-sonnet-5`. São eles:
  - `recepcionista` (Ditado);
  - `recepcionista-the-20`;
  - `recepcionista-ditado-sorriso`;
  - `fernanda`.
- **Raciocínio adaptativo:** é ligado nos modelos que aceitam.
- **Trava de segurança:** no máximo 12 chamadas de ferramenta por resposta.
- **Ferramentas** (`src/tools/`):
  - Restaurante: `hora_atual`, `consultar_programacao`,
    `informacoes_do_restaurante`, `registrar_reserva`,
    `consultar_reserva`, `minhas_reservas`, `consultar_cardapio`,
    `buscar_no_cardapio`, `promocoes_de_hoje`.
  - Delivery: `delivery_informacoes`, `delivery_enviar_cardapio`,
    adicionar e remover item, ver a sacola, calcular o total, finalizar,
    meus pedidos, cancelar.
- **Memória:**
  - Cada conversa fica no Supabase, nas tabelas `conversations` e
    `messages`. O histórico recente vai no contexto, cortado por
    `freioDoAgente.ts`.
  - Junto vai um "contexto extra" com o que o sistema sabe do cliente
    (CRM, reservas) e a data e hora da casa.
  - Não existe memória de longo prazo além do CRM e do histórico.
- **Freio:** detecta loop (por exemplo, dois robôs conversando) e passa a
  conversa para um humano (`freioDoAgente.ts`).
- **Atendimento humano:** a equipe pode assumir a conversa. Enquanto isso, o
  agente fica calado, mas a mensagem continua sendo gravada.
- **Agenda:**
  - **Não há integração com Google Calendar** nem com outra agenda externa.
  - A única "agenda" é interna: reservas, programação da casa e o calendário
    de férias do RH.
- **Pendente, à espera de autorização do Kadu:**
  - **Conector único:** um processo atendendo todas as casas. A ideia é
    testar primeiro no the-20.
  - **Ajuste do heartbeat:** corrigir uma condição de corrida.
  - **Meta:** virar Tech Provider ou parceiro e usar o Embedded Signup, para
    a casa conectar com login do Facebook. A versão 2 do Embedded Signup
    acaba em 15/10/2026.
  - **Devolver ao agente** 35 conversas antigas que foram assumidas por
    humanos, e criar a volta automática ao agente.
  - **Calibrar o freio.**

## Para um "assessor pessoal" no WhatsApp

- **Dá para reaproveitar:**
  - o padrão de conector Baileys;
  - a ponte pelo Supabase, que não precisa de porta aberta;
  - o `runAgent` com ferramentas;
  - o systemd na mesma VPS.
- **É preciso criar:**
  - um número e um papel novos, ou uma instância separada, que não se
    misture com as casas;
  - as ferramentas pessoais: agenda (Google Calendar), lembretes, e-mail;
  - uma memória de longo prazo por usuário, que hoje não existe.
