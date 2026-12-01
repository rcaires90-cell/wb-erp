// Extração de dados de documentos (RNM/passaporte/identidade/contrato/
// comprovante de endereço) via Groq Vision — usado tanto pela rota de upload
// manual (routes/ocr-documento.js) quanto pelo cadastro automático a partir
// do Drive (lib/cadastroAutomaticoDrive.js). Mantido num só lugar pra nunca
// divergir o prompt/schema entre os dois fluxos.
const Groq = require('groq-sdk');

// qwen3.6-27b foi descontinuado pela Groq (passou a dar 404 model_not_found
// em 2026-12-01, achado ao rodar o cadastro automático do Drive em escala —
// até então ninguém tinha notado porque o OCR manual é usado 1 documento por
// vez e o erro não tinha aparecido). qwen3.8-27b é o sucessor direto.
const VISION_MODEL = 'qwen/qwen3.8-27b';

const PROMPT = `Você é um sistema de OCR especializado em documentos de imigração e contratos brasileiros.
Analise esta(s) imagem(ns) — pode ser passaporte, RNM, CRNM, visto, carteira de identidade, comprovante de
endereço (conta de luz/água/internet, extrato bancário com endereço, contrato de aluguel), OU um contrato de
prestação de serviços (nesse caso os dados costumam estar na "qualificação das partes", ex: "NOME, nacionalidade,
portador do CPF nº X, RNM nº Y, residente e domiciliado em Z") — e extraia os dados.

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
  return dados;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// paginas: [{ buf: Buffer, mime: 'image/png'|'image/jpeg'|... }]
async function extrairDadosDocumento(paginas) {
  if (!process.env.GROQ_API_KEY) throw new Error('GROQ_API_KEY não configurada');
  const client = new Groq({ apiKey: process.env.GROQ_API_KEY });

  const content = [{ type: 'text', text: PROMPT }];
  for (const { buf, mime } of paginas) {
    content.push({ type: 'image_url', image_url: { url: `data:${mime};base64,${buf.toString('base64')}` } });
  }

  const chamar = () => client.chat.completions.create({
    model: VISION_MODEL,
    messages: [{ role: 'user', content }],
    response_format: { type: 'json_object' },
    reasoning_effort: 'none',
    temperature: 0,
    max_tokens: 1200,
  });

  let completion;
  let tentativa = 0;
  for (;;) {
    try {
      completion = await chamar();
      break;
    } catch (e) {
      tentativa++;
      // Limite "por dia" (TPD) não se resolve esperando alguns segundos —
      // só reseta depois de um dia inteiro. Tentar de novo nesse caso só
      // trava a chamada até estourar o timeout do proxy, sem nenhuma chance
      // real de dar certo (achado em produção em 2026-12-01, processando o
      // cadastro automático do Drive em lote — ver docs/CADASTRO-
      // AUTOMATICO-DRIVE.md). Falha rápido nesse caso específico.
      const mensagem = [e.message, e.error?.message, e.error?.error?.message].filter(Boolean).join(' | ');
      const limiteDiario = /per day|tokens per day|\bTPD\b/i.test(mensagem);
      if (e.status === 429 && limiteDiario) {
        throw e;
      }
      if ((e.status === 413 || e.status === 429) && tentativa < 3) {
        const retryAfterHeader = typeof e.headers?.get === 'function' ? e.headers.get('retry-after') : e.headers?.['retry-after'];
        const retryAfterSeg = Number(retryAfterHeader);
        const esperaMs = (Number.isFinite(retryAfterSeg) && retryAfterSeg > 0 ? Math.min(retryAfterSeg, 90) + 2 : 20) * 1000;
        await sleep(esperaMs);
      } else {
        throw e;
      }
    }
  }

  let texto = (completion.choices[0]?.message?.content || '').trim();
  texto = texto.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();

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
