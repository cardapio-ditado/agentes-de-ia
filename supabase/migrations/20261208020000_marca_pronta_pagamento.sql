-- MARCA PRONTA: O PEDIDO E O PAGAMENTO (ASAAS).
--
-- O mesmo método do Vale Ditado: a página cria um pedido, o servidor abre a
-- cobrança no Asaas (Pix com copia-e-cola ou o link do cartão) e o webhook
-- do Asaas confirma. Só depois de pago a pessoa segue para o briefing.
--
-- O QUE NÃO ESTÁ AQUI, DE PROPÓSITO: o CPF/CNPJ. O Asaas exige o documento
-- para emitir a cobrança; ele passa pelo servidor a caminho do Asaas e não
-- é gravado. O que fica é o id da cobrança de lá.
--
-- Como nas outras tabelas da Marca Pronta: RLS ligado, nenhuma policy — só
-- o servidor (service_role) lê e escreve.

create table if not exists public.marca_pronta_pedidos (
  id uuid primary key default gen_random_uuid(),
  -- O que vai no endereço da página de pagamento. Aleatório e longo: quem
  -- tem o token vê o próprio pedido, e só ele.
  token text not null unique,
  criado_em timestamptz not null default now(),
  nome text not null,
  whatsapp text not null,
  email text,
  valor numeric(10, 2) not null check (valor > 0),
  forma text not null check (forma in ('pix', 'cartao')),
  status text not null default 'pendente' check (status in ('pendente', 'pago', 'cancelado', 'estornado')),
  -- A cobrança no Asaas e o que a página precisa para a pessoa pagar.
  cobranca_id text,
  pix_copia_cola text,
  link_cartao text,
  pago_em timestamptz,
  -- O briefing que este pedido pagou (preenchido quando a pessoa envia o formulário).
  briefing_id uuid references public.marca_pronta_briefings (id) on delete set null
);

comment on table public.marca_pronta_pedidos is
  'Pedidos da call Marca Pronta e a cobrança de cada um no Asaas. Sem CPF/CNPJ: o documento vai direto para o Asaas e não é gravado.';

create index if not exists marca_pronta_pedidos_recentes on public.marca_pronta_pedidos (criado_em desc);
create index if not exists marca_pronta_pedidos_cobranca on public.marca_pronta_pedidos (cobranca_id);

alter table public.marca_pronta_pedidos enable row level security;

-- Cada aviso do Asaas entra uma vez só: aviso repetido não confirma de novo.
create table if not exists public.marca_pronta_avisos (
  evento_id text primary key,
  tipo text,
  cobranca_id text,
  recebido_em timestamptz not null default now(),
  resultado text
);

comment on table public.marca_pronta_avisos is
  'Avisos (webhooks) do Asaas já recebidos pela Marca Pronta, para não processar o mesmo duas vezes.';

alter table public.marca_pronta_avisos enable row level security;

notify pgrst, 'reload schema';
