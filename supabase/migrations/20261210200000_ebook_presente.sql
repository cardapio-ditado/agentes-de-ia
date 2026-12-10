-- Ebook de presente: pedido sem cobrança, criado pela administração, já pago e com valor zero.
alter table public.ebook_pedidos drop constraint if exists ebook_pedidos_valor_check;
alter table public.ebook_pedidos add constraint ebook_pedidos_valor_check check (valor >= 0);
alter table public.ebook_pedidos drop constraint if exists ebook_pedidos_forma_check;
alter table public.ebook_pedidos add constraint ebook_pedidos_forma_check check (forma in ('pix', 'cartao', 'presente'));
alter table public.ebook_pedidos add constraint ebook_pedidos_presente_gratis check (forma <> 'presente' or valor = 0);
