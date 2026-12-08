-- MARCA PRONTA: O BRIEFING DA CALL E A PASTA DE CADA CLIENTE.
--
-- A página /marca/briefing mandava as respostas pelo WhatsApp, e os arquivos
-- (logo, fotos, cardápio) seguiam na conversa. Agora as respostas ficam numa
-- tabela e os arquivos num balde, cada cliente na sua pasta:
--
--   marca-pronta/2026-12-10-bar-do-ze-1a2b3c4d/
--     briefing.txt        ← as respostas, legíveis
--     logo/01-logo.png
--     fotos/01-salao.jpg …
--     cardapio/01-cardapio.pdf
--     artes/01-promo.jpg …
--
-- QUEM ESCREVE: só o servidor (service_role). O navegador não tem chave do
-- banco: ele manda as respostas para /v1/marca-pronta/briefing e recebe, para
-- cada arquivo, um endereço assinado que vale por um envio (createSignedUploadUrl).
-- Por isso a tabela não tem policy nenhuma e o balde não tem policy de leitura.
--
-- A AGENDA: a call tem dia e horário (10h ou 16h, relógio de Cuiabá). O índice
-- único abaixo é o que impede duas casas no mesmo horário — a reserva é a
-- própria linha, e o segundo que chegar recebe um 409.
--
-- O servidor funciona SEM esta migração: a rota responde 503 com a frase
-- certa e a página cai no envio pelo WhatsApp.

create table if not exists public.marca_pronta_briefings (
  id uuid primary key default gen_random_uuid(),
  criado_em timestamptz not null default now(),
  -- O nome da pasta no balde: data + nome da casa + começo do id.
  pasta text not null unique,
  casa text not null,
  responsavel text not null,
  -- Tudo o que a pessoa respondeu, como chegou (ver src/marcaPronta.ts).
  respostas jsonb not null default '{}'::jsonb,
  -- A call escolhida. Os dois vazios = "nenhum horário serviu" (a pessoa
  -- sugeriu outro em respostas.agenda).
  call_dia date,
  call_horario text check (call_horario in ('T10', 'T16')),
  -- O que a pessoa DISSE que ia mandar. O que chegou de verdade é o que está
  -- na pasta: um envio pode falhar no 4G depois de a linha já existir.
  arquivos_previstos jsonb not null default '[]'::jsonb,
  -- Guardar dado de gente pede consentimento: a hora em que ela marcou a caixa.
  consentiu_em timestamptz not null,
  constraint marca_pronta_call_inteira check ((call_dia is null) = (call_horario is null))
);

comment on table public.marca_pronta_briefings is
  'Briefings da call Marca Pronta (/marca/briefing): respostas, call escolhida e a pasta do cliente no balde marca-pronta. Só o servidor (service_role) lê e escreve.';

-- Um horário, uma casa. Para liberar um horário (cliente desmarcou), basta
-- esvaziar call_dia e call_horario da linha.
create unique index if not exists marca_pronta_um_por_horario
  on public.marca_pronta_briefings (call_dia, call_horario)
  where call_dia is not null;

create index if not exists marca_pronta_briefings_recentes
  on public.marca_pronta_briefings (criado_em desc);

alter table public.marca_pronta_briefings enable row level security;

-- ============================================================
-- Onde ficam os arquivos — balde PRIVADO
-- ============================================================
--
-- Logo e foto de cliente não são para o mundo: `public = false` e nenhuma
-- policy em storage.objects. Quem sobe é o navegador, mas só pelo endereço
-- assinado que o servidor entrega; quem lê é o painel do Supabase.
--
-- 25 MB: cardápio em PDF com foto passa fácil de 10 MB. HEIC/HEIF é a foto
-- que o iPhone manda; SVG é logo; text/plain é o briefing.txt.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'marca-pronta', 'marca-pronta', false, 26214400,
  array['image/png', 'image/jpeg', 'image/webp', 'image/heic', 'image/heif', 'image/svg+xml', 'application/pdf', 'text/plain']
)
on conflict (id) do update
  set public = false,
      file_size_limit = 26214400,
      allowed_mime_types = array['image/png', 'image/jpeg', 'image/webp', 'image/heic', 'image/heif', 'image/svg+xml', 'application/pdf', 'text/plain'];

notify pgrst, 'reload schema';
