-- Marca Pronta: de qual site vieram as visitas de origem "outro".
--
-- O contador de visitas agrupa a origem em poucos nomes (Instagram, WhatsApp,
-- busca...). O que não cabe em nenhum cai em "outro", e aí não dava para
-- saber de onde era. Esta tabela soma, por dia, o endereço do site de origem
-- dessas visitas (só o nome do site, sem caminho), e nada sobre quem visitou.
--
-- O acesso é só do servidor (service role): RLS ligado, sem política.

create table if not exists public.marca_pronta_sites (
  dia    date    not null,
  site   text    not null check (site ~ '^[a-z0-9][a-z0-9.-]{0,59}$'),
  total  integer not null default 0,
  primary key (dia, site)
);

alter table public.marca_pronta_sites enable row level security;

create or replace function public.marca_pronta_contar_site(p_site text)
returns void
language sql
security invoker
set search_path to 'public'
as $$
  insert into public.marca_pronta_sites (dia, site, total)
  values ((now() at time zone 'America/Cuiaba')::date, p_site, 1)
  on conflict (dia, site)
  do update set total = public.marca_pronta_sites.total + 1;
$$;

revoke all on function public.marca_pronta_contar_site(text) from public, anon, authenticated;
grant execute on function public.marca_pronta_contar_site(text) to service_role;
