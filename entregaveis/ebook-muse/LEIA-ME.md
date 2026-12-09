Arquivos do ebook "Muse no Balcão", cifrados com AES-256-GCM (12 bytes de IV, 16 de tag, o resto é o conteúdo).
A chave fica na tabela `ebook_config` do banco, que só o servidor lê. Sem ela, estes arquivos não abrem.
Quem entrega é `src/ebookMuse.ts`, só para pedido pago.
