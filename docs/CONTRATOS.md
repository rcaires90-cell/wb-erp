# Documentos de clientes da WB Assessoria (contratos de naturalização)

Regras para gerar os documentos de um cliente a partir dos modelos da WB. Use este arquivo como referência no projeto (ex.: docs/CONTRATOS.md ou dentro do CLAUDE.md do wb-erp).

## 1. Onde ficam os modelos
Pasta no Google Drive: https://drive.google.com/drive/u/0/folders/1hrluxupPYrsc0ZE1Daoa-HaHSQU3MST4

São 4 modelos em Word (.docx) — confirmado acesso via conector do Google Drive em 2026-12-01, IDs anotados pra não precisar buscar de novo:
- Contrato de Naturalização (contrato de prestação de serviços) — `15NZnspfp0s-TnzePLAl67IAawPc3B52N`
- Checklist de Naturalização — `17CooknmN1y9mY3g_Fj0vVdxtAGKIwaNA`
- Adaptação de Nome (Declaração de interesse em traduzir ou adaptar o nome) — `1c7oZI9saNUvqtSH3mp7qRynMdWvFsLjS`
- Termo de Imagem (autorização de uso de imagem) — `1HhVqonE7PpdV7_9dwhTDKVZAQIXF6bJH`

Esses 4 arquivos estão como somente-leitura pelo conector do Drive (`canEdit: false`) — pra gerar os documentos de um cliente, baixar/copiar o conteúdo e editar a cópia local, nunca editar o modelo original.

## 2. Regra fixa

Toda vez que chegarem os documentos e os valores de um cliente, gerar direto os 4 documentos, sem precisar pedir de novo.

## 3. Regra de ouro: não mexer no texto

Trocar só os dados do cliente. Todo o resto do texto, cláusulas, formatação, fontes, negrito, espaçamento e layout fica exatamente como no modelo.

Não "melhorar", não reescrever, não corrigir cláusulas por conta própria. Se achar erro no modelo, avisar e não alterar.

## 4. De onde vem cada dado

| Dado | Fonte |
|---|---|
| Nome completo | RNM (sempre do RNM, nunca do comprovante de endereço) |
| RNM | RNM |
| CPF | CPF / RNM |
| Endereço + CEP | Comprovante de endereço |
| Valor total, entrada e parcelas | Informado pelo Renato |
| Data de assinatura | Data de hoje, salvo se o Renato disser outra |

Comprovante de endereço em nome de outra pessoa (proprietário, familiar, empresa): usar só o endereço e o CEP. Ignorar o nome que aparece no comprovante.

## 5. Contrato de Naturalização — campos a preencher

### 5.1 Qualificação (parágrafo que começa com "EU, ...")
- Nome completo (em MAIÚSCULAS)
- CPF (formato 000.000.000-00)
- RNM (formato do documento, ex.: X000000-X)
- Endereço completo + CEP (formato: Rua X, Nº 000 - Bairro - Cidade - UF, CEP: 00000-000)

### 5.2 Cláusula 2 (pagamento — parágrafo com "ficará por obrigação do CONTRATANTE")
- Valor total com valor por extenso entre parênteses: R$1.990,00 (Mil Novecentos e Noventa Reais)
- Entrada: valor + por extenso + forma de pagamento + data
  - Forma padrão do modelo: Pix (trocar só se o Renato disser outra forma)
- Parcelas: cada uma com valor + por extenso + data
  - Padrão de escrita: "a primeira parcela de ... na data de ...", "a segunda parcela de ...", "a terceira e última parcela de ..."
  - Formato do valor: R$497,50 (Quatrocentos e Noventa e Sete Reais e Cinquenta Centavos)
  - Datas no formato dd/mm/aaaa
- Número de parcelas variável: o modelo tem 2 parcelas. Se o cliente tiver mais, duplicar o trecho da parcela com a mesma escrita e a mesma formatação. Se tiver menos, remover o trecho que sobra. A última parcela sempre leva "e última".
- Atenção à virada de ano: parcelas que caem depois de dezembro vão para o ano seguinte (ex.: contrato em nov/2026 → parcela de janeiro = 20/01/2027).
- Conferir que entrada + parcelas = valor total.

### 5.3 Assinatura
- Data: São Paulo, DD de Mês de AAAA (mês com inicial maiúscula, ex.: "30 de Novembro de 2026")
- Embaixo da linha do CONTRATANTE: nome completo (MAIÚSCULAS) e CPF: 000.000.000-00

## 6. Os outros 3 documentos — só nome (e o que acompanha o nome)

| Documento | O que trocar |
|---|---|
| Checklist de Naturalização | Nome do cliente e data |
| Adaptação de Nome | Nome no texto e na assinatura + CPF (para não sair o nome de um cliente com o CPF de outro) |
| Termo de Imagem | Nome na assinatura e data. As linhas em branco "Eu, ____, portador(a) do CPF ____" ficam em branco, como no modelo |

Adaptação de Nome: o título "DECLARAÇÃO DE INTERESSE EM TRADUZIR OU ADAPTAR O NOME À LÍNGUA PORTUGUESA" tem que ficar centralizado dentro do quadro, igual ao papel. Conferir isso no PDF final.

## 7. Dados de exemplo que estão nos modelos (o que procurar e substituir)

Os modelos foram feitos a partir de um cliente anterior. Estes são os textos que devem ser trocados:
- Nome: ESPERENCE RESIDOR
- CPF: [CPF real do cliente-modelo — não commitado aqui por ser dado real de cliente; conferir diretamente no .docx, formato 000.000.000-00]
- Data: 27 de Novembro / 27 DE NOVEMBRO
- RNM, endereço, CEP, valores e datas das parcelas do mesmo cliente

Depois de gerar, verificar que nenhum desses textos sobrou em nenhum dos 4 documentos.

## 8. Entrega

- Todos os documentos em PDF.
- Nome do cliente no nome do arquivo. Padrão:
  - `WB ASSESSORIA MIGRATORIA- CONTRATO DE NATURALIZAÇÃO - NOME DO CLIENTE.pdf`
  - `WB - CHECKLIST NATURALIZAÇÃO - NOME DO CLIENTE.pdf`
  - `WB - ADAPTAÇÃO DE NOME - NOME DO CLIENTE.pdf`
  - `WB - TERMO DE IMAGEM - NOME DO CLIENTE.pdf`
- Documentos somente em português (sem versão bilíngue).

## 9. Como implementar (técnico)

- Editar o .docx no nível dos runs (python-docx ou docx em JS), trocando só o texto do run e mantendo o estilo. Nunca recriar o parágrafo inteiro, senão a formatação se perde.
- Os dados ficam espalhados em vários runs do mesmo parágrafo: localizar o parágrafo pelo texto fixo ("EU,", "ficará por obrigação do CONTRATANTE", "São Paulo,") e depois os runs.
- Para parcela extra: clonar os runs da parcela anterior (deepcopy do elemento w:r) e inserir logo depois, com `xml:space="preserve"`.
- Procurar texto também em tabelas, cabeçalho e rodapé, não só nos parágrafos do corpo.
- Converter para PDF com LibreOffice (`soffice --headless --convert-to pdf`) e olhar o resultado (página 1 e a página da assinatura) antes de entregar.
- Valor por extenso: gerar em português, com "Reais" e "Centavos", iniciais maiúsculas, como no modelo.

## 10. Problemas conhecidos no modelo (avisar, não corrigir sozinho)

- Cláusula 7, §3º: o texto diz "prazo de no mínimo … dias" sem o número. Fica como está até o Renato definir o prazo.
- O modelo original tinha a 2ª parcela com ano errado (20/01/2026 num contrato de nov/2026). Sempre usar as datas informadas e conferir a virada de ano.

## 11. Checklist antes de entregar

- [ ] Nome igual ao RNM, em maiúsculas, em todos os documentos
- [ ] CPF e RNM corretos e formatados
- [ ] Endereço e CEP do comprovante
- [ ] Entrada + parcelas = valor total; valores por extenso corretos
- [ ] Datas das parcelas certas (incluindo virada de ano)
- [ ] Data de assinatura correta
- [ ] Nenhum dado do modelo antigo sobrando
- [ ] Título da Adaptação de Nome centralizado no quadro
- [ ] 4 PDFs, com o nome do cliente no nome do arquivo
