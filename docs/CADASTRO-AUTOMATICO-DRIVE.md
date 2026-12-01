# Nova pasta de cliente no Drive → cadastro automático no sistema

Regra: quando o Renato cria uma pasta nova de cliente no Drive, o sistema (WB ERP) já cadastra o cliente com os dados dos documentos, sem ninguém digitar nada.

## 1. Onde fica a pasta

Drive compartilhado da WB → CLIENTES - NATURALIZAÇÃO → NOVOS CLIENTES → uma pasta por cliente

- ID da pasta NOVOS CLIENTES: `1oxLqnNfKB-zm6-nZAadRmDe3dHsV5oEw`
- ID da pasta CLIENTES - NATURALIZAÇÃO: `1iyc-FG9FT8WyQ5ngvdoG5hug72vbLXUZ`
- O nome da pasta é o nome do cliente (ex.: NOME SOBRENOME; às vezes vem com o país, ex.: NOME - HAITI).
- Outras subpastas de CLIENTES - NATURALIZAÇÃO (PROCESSO EM ANDAMENTO, NATURALIZADOS, PROCESSOS NEGADOS) mostram em que fase o cliente está — mover a pasta pode virar mudança de status no sistema (**não implementado ainda**, ver seção 4).

## 2. O que o sistema faz hoje

Implementado em `backend/lib/googleDrive.js` + `backend/lib/cadastroAutomaticoDrive.js`, via `POST /api/clientes/escanear-drive`:

1. Lista as subpastas de NOVOS CLIENTES.
2. Pula só a pasta cujo cliente ligado a ela **já tem valor preenchido** (`clientes.valor > 0`) — sinal de que o contrato já foi lido e o cadastro está completo. Pasta nova (sem cliente ainda) ou pasta cujo cliente ainda está com valor 0 (contrato ainda não chegou) continuam sendo reavaliadas a cada varredura.
3. Pra cada pasta a processar, lê os arquivos (imagem/PDF — outros tipos como .docx são ignorados) e manda cada um pro OCR/IA (`lib/ocrDocumento.js`, reaproveitado da leitura manual de documento já existente no sistema).
4. Extrai: nome completo (**sempre do RNM**, nunca do comprovante de endereço), RNM, CPF, data de nascimento, nacionalidade (do RNM) e endereço+CEP (**sempre do comprovante** — se o comprovante estiver em nome de outra pessoa, usa só o endereço, ignora o nome dele).
5. Cria o cliente (serviço = Naturalização Brasileira, status = Pendente Documentação) ou, se já existir um cliente com o mesmo CPF, RNM ou ID de pasta, **atualiza** o cadastro existente em vez de duplicar. **Limitação conhecida**: esse match é por valor EXATO — se o OCR errar 1-2 dígitos do CPF/RNM entre duas leituras da mesma pessoa (já aconteceu na prática), o match falha e cria uma duplicata. Por isso existe uma segunda checagem **só por nome idêntico**: se encontrar um cliente ativo com o nome exatamente igual (mas CPF/RNM diferentes), marca `possivel_duplicata` em `conferir` e `dados_json.possivel_duplicata_id` — **nunca mescla nem bloqueia sozinho**, só avisa, porque duas pessoas diferentes podem genuinamente ter o mesmo nome (já existe um caso real no sistema de dois clientes com o mesmo nome e CPFs diferentes, cadastrados juntos há meses, que não são duplicata um do outro).
6. **Assim que a pasta tiver o CONTRATO** (`tipo_doc: contrato`, mesmo documento usado na leitura manual de contrato já existente no sistema): usa o valor total e a lista de parcelas extraídos dele pra completar o cadastro — grava `clientes.valor` (só se ainda estiver 0, nunca sobrescreve um valor já informado manualmente) e cria as parcelas em `parcelas` (só se o cliente ainda não tiver nenhuma — mesma cautela contra duplicidade já usada nos fluxos manuais de OCR de contrato). Pedido explícito do usuário: "a partir do momento que abrir a pasta e tiver o contrato, já pode preencher o sistema".
7. Campo que o OCR não conseguiu ler com segurança fica vazio — nunca inventa dado — e é listado em `clientes.dados_json.conferir` (ex.: `["cpf","endereco"]`) pra alguém da equipe conferir depois.
8. Se a pasta ainda não tem nenhum documento com nome legível, a pasta é pulada (sem criar nada) e será reavaliada automaticamente na próxima varredura.
9. **Pasta com RNM de mais de uma pessoa (pasta conjunta de casal) nunca é processada sozinha** — status `multiplas_pessoas`, não cria nem atualiza nada. Achado em produção em 2026-12-01: uma pasta compartilhada por um casal tem RNM das duas pessoas dentro; como a ordem dos arquivos no Drive não é garantida, cada varredura pegava o primeiro RNM encontrado — ora de uma pessoa, ora da outra — criando/atualizando o cliente errado de ida e volta. Fica pra alguém da equipe separar manualmente (ou criar os 2 cadastros manualmente, ou usar a convenção já existente de nome combinado tipo "FULANA - CICLANO" quando é mesmo um cadastro conjunto).
10. **Ao ATUALIZAR um cliente já existente, só preenche campo vazio — nunca sobrescreve um valor já preenchido** (mesma regra já usada pra `valor`/`parcelas`, agora também pra nome/CPF/RNM/país/endereço/data de nascimento). Achado em produção: sem essa proteção, reprocessar a mesma pasta várias vezes podia reverter um campo já correto (inclusive corrigido manualmente por alguém) de volta pro que o OCR leu dessa vez — a leitura não é 100% consistente entre tentativas da mesma imagem.

## 3. O que falta pra ficar 100% automático

- **Hoje é sob demanda** (`POST /api/clientes/escanear-drive?limite=5`), não roda sozinho ainda. Só vira cron (ex.: a cada X horas, `node-cron` já usado em outros lugares do `server.js`) depois de verificado funcionando de ponta a ponta em produção — lição de uma rotina anterior que foi dada como funcionando sem ter sido testada de verdade (ver `project_wb_erp.md`).
- **`limite` (default 1, máx 10) é obrigatório na prática**: numa varredura de teste em produção (2026-12-01), processar várias pastas de uma vez derrubou o container. Com `limite` pequeno, cada chamada processa só algumas pastas e sai limpo; pastas já completas (`valor > 0`) são puladas automaticamente, então chamar várias vezes seguidas é seguro e cobre todo o backlog aos poucos. Vale tentar subir o `limite` de novo depois de rodar estável por um tempo com a Claude (o OCR em lote ficou bem mais leve sem a conversão de PDF em imagem).
- **Fila ordenada por "menos tentado primeiro"** (tabela `drive_scan_tentativas`) — sem isso, uma pasta vazia ou sem contrato ainda nunca sai da frente da fila (nunca atinge `valor > 0`) e bloqueia pra sempre as pastas atrás dela no lote. Achado em produção: com a ordenação ingênua, as mesmas 3 pastas problemáticas se repetiam infinitamente e 13 pastas atrás delas nunca eram alcançadas. Corrigido registrando uma tentativa (sucesso ou não) toda vez que uma pasta é processada, e priorizando sempre quem nunca foi tentado.
- **Mover pasta = mudar status** (seção 1, PROCESSO EM ANDAMENTO / NATURALIZADOS / PROCESSOS NEGADOS) — não implementado. Exigiria ficar de olho na localização atual de cada pasta vinculada, não só na pasta de origem.
- **Geração automática dos 4 documentos quando o valor chegar** — esse pedaço já está coberto por `docs/CONTRATOS.md` (regra separada, mesma data), falta integrar as duas pontas (o cadastro automático cria o cliente; quando o Renato informar valor/parcelas, aí sim dispara a geração dos 4 PDFs na própria pasta do cliente).

## 4. Credenciais usadas

**Reaproveita a mesma conta de serviço do Google Agenda** (`GOOGLE_SERVICE_ACCOUNT_JSON`, já configurada no Railway) — não foi criada nenhuma credencial nova. A pasta `NOVOS CLIENTES` (e o restante de `CLIENTES - NATURALIZAÇÃO`, pra cobrir a geração de documentos na própria pasta do cliente) precisa estar compartilhada com o e-mail dessa conta de serviço, nível Editor.

**OCR/IA: Claude (Anthropic), não Groq.** Tentativa inicial usou Groq (`qwen/qwen3.8-27b`) por já estar configurada no projeto, mas a cota diária de tokens é **compartilhada com o VistosWB** (outro sistema) e esgotou no meio dos testes em produção. Trocado pra Claude (`claude-haiku-4-5-20251001`, via `ANTHROPIC_API_KEY`) em `lib/ocrDocumento.js` — já tinha sido usado antes (2026-07-30) até a conta ficar sem crédito, trocado de volta agora. Vantagem de quebra: Claude lê PDF nativamente (content block `document`), então não precisa mais converter página em imagem antes de mandar pra IA — um passo a menos de CPU/memória, que ajudava a derrubar o container nos testes em lote.

Banco de dados: **MySQL real no Railway** (tabela `clientes`), não Supabase — correção em relação ao texto original do pedido, que citava Supabase por engano (confusão com um protótipo antigo e separado, ver `project_wb_assessoria.md`).
