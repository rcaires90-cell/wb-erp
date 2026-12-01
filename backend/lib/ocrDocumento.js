// Extração de dados de documentos (RNM/passaporte/identidade/contrato/
// comprovante de endereço) via Claude (Anthropic) — usado tanto pela rota de
// upload manual (routes/ocr-documento.js) quanto pelo cadastro automático a
// partir do Drive (lib/cadastroAutomaticoDrive.js). Mantido num só lugar pra
// nunca divergir o prompt/schema entre os dois fluxos.
//
// Era Groq (qwen) até 2026-12-01 — trocado de volta pra Claude (já tinha
// sido usado em 2026-07-30, mas foi pra Groq quando a conta Anthropic ficou
// sem crédito) depois de achar a cota diária de tokens da Groq praticamente
// esgotada (TPD compartilhado com o VistosWB, outro projeto) ao rodar o
// cadastro automático em lote. Vantagem de quebra: Claude lê PDF nativamente
// (content block "document"), então não precisa mais converter página em
// imagem antes — isso tirou uma fonte real de uso de memória/CPU que
// contribuiu pro container cair durante os testes em lote.
const Anthropic = require('@anthropic-ai/sdk');
const ANTHROPIC_MODEL = 'claude-haiku-4-5-20251001';

const PROMPT = `Você é um sistema de OCR especializado em documentos de imigração e contratos brasileiros.
Analise o(s) documento(s) anexado(s) (imagem ou PDF) — pode ser passaporte, RNM, CRNM, visto, carteira de
identidade, comprovante de endereço (conta de luz/água/internet, extrato bancário com endereço, contrato de
aluguel), OU um contrato de prestação de serviços (nesse caso os dados costumam estar na "qualificação das
partes", ex: "NOME, nacionalidade, portador do CPF nº X, RNM nº Y, residente e domiciliado em Z") — e extraia
os dados.

Se for um contrato, procure também a cláusula de pagamento (geralmente "CLÁUSULA 2 — DO PAGAMENTO" ou similar),
que costuma trazer o valor total, a forma de pagamento (PIX/Boleto/Cartão/Transferência/Dinheiro) e o
detalhamento de cada parcela com valor e data de vencimento (ex: "1ª parcela de R$520,00 na data de 26/05/2026").
Extraia CADA parcela individualmente, na ordem em que aparecem.

Se for um comprovante de endereço, o nome que aparece pode ser de outra pessoa (proprietário, familiar,
empresa) — extraia o endereço normalmente, mas não assuma que esse nome é o do cliente.

Retorne APENAS um objeto JSON válido, sem texto adicional, markdown ou formatação:
{
  "tipo_doc": "passaporte" | "rnm" | "visto" | "identidade" | "comprovante_endereco" | "contrato" | "outro",
  "nome": "nome completo da pessoa (do cliente/contratado, não do contratante WB Assessoria, e não do titular do comprovante de endereço se for de outra pessoa), em maiúsculas normais",
  "numero_doc": "número exato do documento (RNM/passaporte/identidade), se houver",
  "cpf": "CPF no formato 000.000.000-00, ou null se não houver",
  "endereco_logradouro": "nome da rua/avenida/alameda SEM o número, ex: 'Rua Tupaciguar', ou null",
  "endereco_numero": "apenas o número do imóvel, ex: '161', ou null",
  "endereco_complemento": "complemento (apto, bloco, casa, sala etc), ou null",
  "endereco_bairro": "bairro, ou null",
  "endereco_cidade": "cidade, ou null",
  "endereco_uf": "sigla do estado com 2 letras maiúsculas, ex: 'SP', ou null",
  "endereco_cep": "CEP no formato 00000-000, ou null",
  "data_nascimento": "YYYY-MM-DD ou null se ilegível",
  "data_validade": "YYYY-MM-DD ou null se ilegível",
  "nacionalidade": "país de origem por extenso em português, ex: Haiti, Venezuela, Angola",
  "genero": "M" ou "F" ou null,
  "valor_total": número (ex: 2600.00) com o valor total do contrato, ou null se não for contrato ou não tiver valor,
  "forma_pagamento": "PIX" | "Boleto" | "Cartão" | "Transferência" | "Dinheiro" | null,
  "parcelas": [ { "numero": 1, "valor": 520.00, "vencimento": "2026-05-26" } ] — uma entrada por parcela encontrada na cláusula de pagamento, ou [] se não houver parcelamento
}

Se um campo não estiver visível, ilegível ou não existir no documento, use null.
Datas devem estar em formato YYYY-MM-DD. Converta formatos DD/MM/YYYY, MM/YY ou similares.
IMPORTANTE: nunca junte o endereço inteiro em um só campo — separe SEMPRE rua, número, complemento, bairro,
cidade, UF e CEP cada um no seu próprio campo (endereco_logradouro, endereco_numero, etc), mesmo que no
documento original apareçam juntos numa única linha de texto.`;

// Blindagem: normaliza data para YYYY-MM-DD mesmo se a IA devolver DD/MM/YYYY
// ou DD-MM-YYYY (evita gravar data inválida por causa de má formatação)
function normalizarData(str) {
  if (!str || typeof str !== 'string') return str;
  const iso = str.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (iso) return str;
  const br = str.match(/^(\d{2})[\/\-](\d{2})[\/\-](\d{4})$/);
  if (br) return `${br[3]}-${br[2]}-${br[1]}`;
  return str;
}

function normalizarDatasDados(dados) {
  if (dados.data_nascimento) dados.data_nascimento = normalizarData(dados.data_nascimento);
  if (dados.data_validade)   dados.data_validade   = normalizarData(dados.data_validade);
  if (Array.isArray(dados.parcelas)) {
    dados.parcelas.forEach(p => { if (p.vencimento) p.vencimento = normalizarData(p.vencimento); });
  }
  // Blindagem: o prompt pede nome em maiúsculas, mas nem todo modelo obedece
  // à risca (visto na prática: Claude às vezes devolve em minúsculas/Title
  // Case) — força em código em vez de confiar que o modelo sempre vai seguir
  // a instrução.
  if (dados.nome) dados.nome = dados.nome.toUpperCase();
  return dados;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// arquivos: [{ buf: Buffer, mime: 'application/pdf'|'image/png'|'image/jpeg'|... }]
// PDF vai inteiro (content block "document"), sem converter página em
// imagem — Claude lê PDF nativamente.
async function extrairDadosDocumento(arquivos) {
  if (!process.env.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY não configurada');
  const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

  const content = [{ type: 'text', text: PROMPT }];
  for (const { buf, mime } of arquivos) {
    if (mime === 'application/pdf') {
      content.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: buf.toString('base64') } });
    } else {
      content.push({ type: 'image', source: { type: 'base64', media_type: mime, data: buf.toString('base64') } });
    }
  }

  const chamar = () => client.messages.create({
    model: ANTHROPIC_MODEL,
    max_tokens: 1200,
    messages: [{ role: 'user', content }],
  });

  let resposta;
  let tentativa = 0;
  for (;;) {
    try {
      resposta = await chamar();
      break;
    } catch (e) {
      tentativa++;
      // "Your credit balance is too low" vem como invalid_request_error —
      // não adianta tentar de novo nunca (só resolve adicionando crédito na
      // conta). Mesma lição de 2026-07-30: não insistir num erro que não se
      // resolve esperando.
      const mensagem = [e.message, e.error?.message, e.error?.error?.message].filter(Boolean).join(' | ');
      if (/credit balance/i.test(mensagem)) throw e;
      if (e.status === 429 && tentativa < 3) {
        const retryAfterHeader = typeof e.headers?.get === 'function' ? e.headers.get('retry-after') : e.headers?.['retry-after'];
        const retryAfterSeg = Number(retryAfterHeader);
        const esperaMs = (Number.isFinite(retryAfterSeg) && retryAfterSeg > 0 ? Math.min(retryAfterSeg, 60) + 2 : 15) * 1000;
        await sleep(esperaMs);
      } else {
        throw e;
      }
    }
  }

  let texto = (resposta.content || []).map(b => b.text || '').join('').trim();
  texto = texto.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  // Blindagem extra: Claude (diferente da Groq) não tem um "modo JSON"
  // forçado via parâmetro — se vier algum texto antes/depois do objeto
  // apesar do prompt pedir só JSON, pega só o trecho entre a primeira
  // { e a última }.
  if (!texto.startsWith('{')) {
    const inicio = texto.indexOf('{');
    const fim = texto.lastIndexOf('}');
    if (inicio !== -1 && fim > inicio) texto = texto.slice(inicio, fim + 1);
  }

  let dados;
  try {
    dados = JSON.parse(texto);
  } catch {
    const e = new Error('IA não conseguiu extrair dados estruturados');
    e.raw = texto;
    throw e;
  }
  return normalizarDatasDados(dados);
}

// Monta o texto de endereço no MESMO formato usado pelo frontend
// (composerEndereco() em index.html) — fonte única do formato pra nunca
// divergir entre o que o usuário digita na tela e o que o cadastro
// automático grava.
function composerEndereco({ logradouro, numero, complemento, bairro, cidade, uf, cep }) {
  const partes = [];
  if (logradouro) partes.push(numero ? `${logradouro}, ${numero}` : logradouro);
  else if (numero) partes.push(numero);
  if (complemento) partes.push(complemento);
  if (bairro) partes.push(bairro);
  const cidUF = [cidade, uf ? uf.toUpperCase() : null].filter(Boolean).join(' - ');
  if (cidUF) partes.push(cidUF);
  if (cep) partes.push(`CEP ${cep}`);
  return partes.join(', ');
}

module.exports = { extrairDadosDocumento, normalizarDatasDados, composerEndereco };
