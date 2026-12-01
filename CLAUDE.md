# wb-erp

## Geração de documentos de cliente (contratos de naturalização)

Regra fixa: toda vez que chegarem os documentos e os valores de um cliente, gerar direto os 4 documentos (Contrato de Naturalização, Checklist, Adaptação de Nome, Termo de Imagem) sem precisar pedir de novo.

Procedimento completo, fonte de cada dado, formatação exata e checklist de entrega: ver [`docs/CONTRATOS.md`](docs/CONTRATOS.md).

## Cadastro automático de cliente a partir do Drive

Pasta nova em "NOVOS CLIENTES" no Drive → sistema cadastra o cliente sozinho a partir do OCR dos documentos (nome/RNM sempre do RNM, endereço sempre do comprovante, nunca inventa dado). Implementado em `backend/lib/cadastroAutomaticoDrive.js` + `backend/lib/googleDrive.js`, disparado por `POST /api/clientes/escanear-drive`.

Detalhe completo, o que falta pra virar cron automático, e a credencial usada: ver [`docs/CADASTRO-AUTOMATICO-DRIVE.md`](docs/CADASTRO-AUTOMATICO-DRIVE.md).
