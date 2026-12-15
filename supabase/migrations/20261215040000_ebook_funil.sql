-- Funil do /ebook: etapas contadas no mesmo contador de visitas (só soma por
-- dia, sem nada que identifique a pessoa).
alter table public.marca_pronta_visitas drop constraint if exists marca_pronta_visitas_pagina_check;
alter table public.marca_pronta_visitas add constraint marca_pronta_visitas_pagina_check
  check (pagina in ('marca', 'arte', 'pagar', 'briefing', 'ebook', 'ebook-form', 'ebook-amostra', 'ebook-dados', 'ebook-cpf'));
