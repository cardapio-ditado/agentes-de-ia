-- Marca Pronta: o clique no botão "arte grátis" (abre o WhatsApp) entra no
-- contador como a página "arte", entre a página de venda e o pagamento.
alter table public.marca_pronta_visitas drop constraint if exists marca_pronta_visitas_pagina_check;
alter table public.marca_pronta_visitas add constraint marca_pronta_visitas_pagina_check
  check (pagina in ('marca', 'arte', 'pagar', 'briefing'));
