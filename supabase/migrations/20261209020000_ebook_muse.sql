-- Ebook "Muse no Balcão": pedidos da venda pelo site e a chave dos arquivos.
-- O CPF/CNPJ não é gravado (vai direto para o Asaas). Acesso só do servidor:
-- RLS ligado, sem política.

create table if not exists public.ebook_pedidos (
  id             uuid primary key default gen_random_uuid(),
  token          text not null unique check (token ~ '^[0-9a-f]{40}$'),
  criado_em      timestamptz not null default now(),
  nome           text not null,
  email          text not null,
  whatsapp       text,
  itens          text[] not null,
  valor          numeric(10,2) not null check (valor > 0),
  forma          text not null check (forma in ('pix', 'cartao')),
  status         text not null default 'pendente' check (status in ('pendente', 'pago', 'cancelado', 'estornado')),
  cobranca_id    text,
  pix_copia_cola text,
  link_cartao    text,
  pago_em        timestamptz,
  downloads      integer not null default 0,
  origem         text
);
create index if not exists ebook_pedidos_criado_em on public.ebook_pedidos (criado_em desc);
alter table public.ebook_pedidos enable row level security;

-- Configuração do ebook: por ora só a chave que decifra os arquivos de entregaveis/ebook-muse.
create table if not exists public.ebook_config (
  chave text primary key,
  valor text not null
);
alter table public.ebook_config enable row level security;

create or replace function public.ebook_contar_download(p_token text)
returns void
language sql
security invoker
set search_path to 'public'
as $$
  update public.ebook_pedidos set downloads = downloads + 1 where token = p_token and status = 'pago';
$$;
revoke all on function public.ebook_contar_download(text) from public, anon, authenticated;
grant execute on function public.ebook_contar_download(text) to service_role;

-- A página /ebook entra no contador de visitas.
alter table public.marca_pronta_visitas drop constraint if exists marca_pronta_visitas_pagina_check;
alter table public.marca_pronta_visitas add constraint marca_pronta_visitas_pagina_check
  check (pagina in ('marca', 'arte', 'pagar', 'briefing', 'ebook'));
