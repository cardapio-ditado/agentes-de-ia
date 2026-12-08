-- MARCA PRONTA: O QUE A PÁGINA DE ADMINISTRAÇÃO PRECISA (/marca/admin).
--
-- A primeira migração guardava o briefing e a pasta. Para acompanhar cada
-- cliente sem abrir o painel do Supabase faltavam três coisas:
--
--   1. a ETAPA de cada cliente (recebido → confirmado → call feita → entregue);
--   2. as ANOTAÇÕES — o que foi feito com o cliente, uma por vez, com data;
--   3. os BLOQUEIOS da agenda — fechar um horário ou um dia inteiro (feriado,
--      compromisso), o que antes era um arquivo JSON editado à mão.
--
-- Como na primeira: só o servidor (service_role) lê e escreve. RLS ligado e
-- nenhuma policy em nenhuma das tabelas.

alter table public.marca_pronta_briefings
  add column if not exists etapa text not null default 'recebido';

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'marca_pronta_etapa_conhecida'
  ) then
    alter table public.marca_pronta_briefings
      add constraint marca_pronta_etapa_conhecida
      check (etapa in ('recebido', 'confirmado', 'call_feita', 'entregue'));
  end if;
end $$;

-- Uma linha por anotação: "o que fiz com este cliente" é um histórico, e um
-- campo de texto só perderia a data de cada coisa.
create table if not exists public.marca_pronta_anotacoes (
  id uuid primary key default gen_random_uuid(),
  briefing_id uuid not null references public.marca_pronta_briefings (id) on delete cascade,
  criado_em timestamptz not null default now(),
  texto text not null check (char_length(texto) between 1 and 4000),
  -- Quem anotou (o nome da sessão do painel). Só para o histórico.
  autor text
);

comment on table public.marca_pronta_anotacoes is
  'Anotações da administração sobre cada cliente da Marca Pronta. Some junto com o briefing (on delete cascade).';

create index if not exists marca_pronta_anotacoes_do_cliente
  on public.marca_pronta_anotacoes (briefing_id, criado_em desc);

alter table public.marca_pronta_anotacoes enable row level security;

-- Horário fechado à mão. `horario` vazio = o dia inteiro. Vazio em vez de
-- NULL porque NULL não entra em chave primária, e o par (dia, horário) é
-- exatamente o que não pode repetir.
create table if not exists public.marca_pronta_bloqueios (
  dia date not null,
  horario text not null default '' check (horario in ('', 'T10', 'T16')),
  motivo text,
  criado_em timestamptz not null default now(),
  primary key (dia, horario)
);

comment on table public.marca_pronta_bloqueios is
  'Horários da call Marca Pronta fechados à mão pela administração. horario vazio = o dia inteiro.';

alter table public.marca_pronta_bloqueios enable row level security;

notify pgrst, 'reload schema';
