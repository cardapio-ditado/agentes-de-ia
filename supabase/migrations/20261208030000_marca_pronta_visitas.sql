-- Marca Pronta: contador de visitas das páginas (/marca, /marca/pagar,
-- /marca/briefing).
--
-- Guarda só a SOMA por dia, por página e por origem (botão do direct,
-- Instagram, WhatsApp...). Não guarda cookie, IP, navegador nem nada que
-- identifique quem visitou: é o bastante para ver o funil na administração
-- (entrou na página -> abriu o pagamento -> pagou) e nada além disso.
--
-- O acesso é só do servidor (service role): RLS ligado, sem política.

create table if not exists public.marca_pronta_visitas (
  dia     date    not null,
  pagina  text    not null check (pagina in ('marca', 'pagar', 'briefing')),
  origem  text    not null check (origem in ('direct', 'instagram', 'facebook', 'whatsapp', 'busca', 'direto', 'outro')),
  total   integer not null default 0,
  primary key (dia, pagina, origem)
);

alter table public.marca_pronta_visitas enable row level security;

-- Soma uma visita no dia de hoje (no fuso de Cuiabá). Uma instrução só, para
-- duas visitas ao mesmo tempo não se atropelarem.
create or replace function public.marca_pronta_contar_visita(p_pagina text, p_origem text)
returns void
language sql
security invoker
set search_path to 'public'
as $$
  insert into public.marca_pronta_visitas (dia, pagina, origem, total)
  values ((now() at time zone 'America/Cuiaba')::date, p_pagina, p_origem, 1)
  on conflict (dia, pagina, origem)
  do update set total = public.marca_pronta_visitas.total + 1;
$$;

revoke all on function public.marca_pronta_contar_visita(text, text) from public, anon, authenticated;
grant execute on function public.marca_pronta_contar_visita(text, text) to service_role;
