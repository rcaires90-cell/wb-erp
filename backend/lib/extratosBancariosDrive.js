// Lê a pasta "Extratos Bancários" do Drive (dentro de Financeiro) e lança
// as movimentações em `lancamentos_bancarios` — pedido do usuário em
// 2026-12-09: ele usa 4 bancos (Infinity, Cora, Nubank, Mercado Pago) e, em
// vez de pagar por uma API/agregador de Open Finance (orçamento pesquisado:
// mínimo R$3.000/mês e nenhum dos dois cobre os 4 bancos com certeza), vai
// soltar os extratos (PDF ou OFX) nessa pasta do Drive todo dia 15 e 30, e
// manda o sistema ler um por um sob demanda.
//
// Mesmo padrão de auth do cadastro automático de clientes (lib/
// cadastroAutomaticoDrive.js): reaproveita a conta de serviço do Google
// Agenda/Drive já configurada (GOOGLE_SERVICE_ACCOUNT_JSON).
const Anthropic = require('@anthropic-ai/sdk');
const db = require('../db');
const drive = require('./googleDrive');
const { parseOFX } = require('./ofx');
const { detectarCategoria, extrairNomeDescricao, extrairCnpjDescricao } = require('./lancamentos');

const ANTHROPIC_MODEL = 'claude-haiku-4-5-20251001';

// Pasta "Financeiro" → "Extratos Bancários", criada em 2026-12-09.
const EXTRATOS_FOLDER_ID = '12um4z18YJoo9xx6StA_r_y9diFnooRMu';

const BANCOS_CONHECIDOS = ['Infinity', 'Cora', 'Nubank', 'Mercado Pago'];

const PROMPT_EXTRATO = `Você é um sistema de extração de dados de extratos bancários brasileiros (PDF).
Identifique de qual banco é esse extrato — responda EXATAMENTE um destes nomes se reconhecer: "Infinity",
"Cora", "Nubank", "Mercado Pago" — ou, se não for nenhum desses, o nome do banco como aparecer no documento.

Extraia TODOS os lançamentos (movimentações) que aparecem no extrato. Para cada um: "data" (YYYY-MM-DD),
"descricao" (histórico exatamente como aparece no extrato), "valor" (número absoluto, sempre positivo, sem
sinal), "tipo" ("credito" para entrada/recebimento/depósito, "debito" para saída/pagamento/compra). Não
inclua saldo inicial, saldo final, nem linhas que não sejam movimentações reais. Retorne todos os
lançamentos, mesmo que sejam muitos.

Retorne APENAS um objeto JSON válido, sem texto adicional, markdown ou formatação:
{
  "banco": "nome do banco",
  "lancamentos": [ { "data": "YYYY-MM-DD", "descricao": "...", "valor": 0, "tipo": "credito"|"debito" } ]
}`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function extrairLancamentosPDF(buf) {
  if (!process.env.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY não configurada');
  const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

  const content = [
    { type: 'text', text: PROMPT_EXTRATO },
    { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: buf.toString('base64') } },
  ];

  const chamar = () => client.messages.create({
    model: ANTHROPIC_MODEL,
    max_tokens: 8000,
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
  if (!texto.startsWith('{')) {
    const inicio = texto.indexOf('{');
    const fim = texto.lastIndexOf('}');
    if (inicio !== -1 && fim > inicio) texto = texto.slice(inicio, fim + 1);
  }

  let dados;
  try {
    dados = JSON.parse(texto);
  } catch {
    const e = new Error('IA não conseguiu extrair lançamentos do extrato');
    e.raw = texto;
    throw e;
  }
  return {
    banco: dados.banco || 'Não identificado',
    lancamentos: Array.isArray(dados.lancamentos) ? dados.lancamentos : [],
  };
}

function detectarBancoPeloNome(nomeArquivo) {
  const n = (nomeArquivo || '').toLowerCase();
  if (n.includes('infinity') || n.includes('infinitepay')) return 'Infinity';
  if (n.includes('cora')) return 'Cora';
  if (n.includes('nubank') || n.includes('nu bank')) return 'Nubank';
  if (n.includes('mercado') || n.includes('mercadopago') || n.includes('mp ')) return 'Mercado Pago';
  return null;
}

// Grava um lançamento em lancamentos_bancarios. Dedup: OFX tem FITID único
// (mesma regra da importação manual); PDF não tem identificador único do
// banco, então o dedup é por conta+data+valor+descricao exatamente iguais
// (evita duplicar se o mesmo extrato for solto na pasta 2x, ou se os
// períodos de duas remessas mensais se sobrepuserem).
async function gravarLancamento(t, banco, fitid) {
  if (fitid) {
    const [[existente]] = await db.query('SELECT id FROM lancamentos_bancarios WHERE fitid = ?', [fitid]);
    if (existente) return { duplicado: true };
  } else {
    const [[existente]] = await db.query(
      'SELECT id FROM lancamentos_bancarios WHERE conta = ? AND data = ? AND valor = ? AND descricao = ?',
      [banco, t.data, t.valor, t.descricao]
    );
    if (existente) return { duplicado: true };
  }
  const categoria = detectarCategoria(t.descricao);
  const nome = t.nome || extrairNomeDescricao(t.descricao);
  const cnpj = extrairCnpjDescricao(t.descricao);
  await db.query(
    `INSERT INTO lancamentos_bancarios (data, descricao, valor, tipo, categoria, conta, conciliado, criado_por, nome, cnpj_detectado, fitid)
     VALUES (?,?,?,?,?,?,0,?,?,?,?)`,
    [t.data, t.descricao, t.valor, t.tipo, categoria, banco, 'Escaneamento automático (Drive)', nome, cnpj, fitid || null]
  );
  return { duplicado: false };
}

async function jaProcessado(driveFileId) {
  const [[row]] = await db.query('SELECT 1 FROM extratos_bancarios_processados WHERE drive_file_id = ?', [driveFileId]);
  return !!row;
}

async function registrarProcessado(arquivo, resultado) {
  await db.query(
    `INSERT INTO extratos_bancarios_processados (drive_file_id, nome_arquivo, banco_detectado, total_importado, duplicados_ignorados, erro)
     VALUES (?,?,?,?,?,?)
     ON DUPLICATE KEY UPDATE nome_arquivo=VALUES(nome_arquivo), banco_detectado=VALUES(banco_detectado),
       total_importado=VALUES(total_importado), duplicados_ignorados=VALUES(duplicados_ignorados),
       erro=VALUES(erro), processado_em=NOW()`,
    [arquivo.id, arquivo.name, resultado.banco || null, resultado.total_importado || 0, resultado.duplicados_ignorados || 0, resultado.erro || null]
  );
}

const MIME_OFX = new Set(['application/x-ofx', 'text/plain', 'application/octet-stream']);

async function processarArquivo(arquivo) {
  const buf = await drive.baixarArquivo(arquivo.id);
  const ehOfx = /\.ofx$/i.test(arquivo.name) || (MIME_OFX.has(arquivo.mimeType) && buf.slice(0, 2000).toString('utf-8').toUpperCase().includes('OFX'));

  let banco, transacoes;
  try {
    if (ehOfx) {
      const texto = buf.toString('utf-8');
      transacoes = parseOFX(texto).map(t => ({ ...t, nome: t.nome }));
      banco = detectarBancoPeloNome(arquivo.name) || 'Infinity'; // único banco com OFX confirmado hoje
    } else if (arquivo.mimeType === 'application/pdf') {
      const extraido = await extrairLancamentosPDF(buf);
      banco = BANCOS_CONHECIDOS.includes(extraido.banco) ? extraido.banco : (detectarBancoPeloNome(arquivo.name) || extraido.banco);
      transacoes = extraido.lancamentos;
    } else {
      const resultado = { banco: detectarBancoPeloNome(arquivo.name), total_importado: 0, duplicados_ignorados: 0, erro: `Tipo de arquivo não suportado: ${arquivo.mimeType}` };
      await registrarProcessado(arquivo, resultado);
      return resultado;
    }
  } catch (e) {
    const resultado = { banco: detectarBancoPeloNome(arquivo.name), total_importado: 0, duplicados_ignorados: 0, erro: e.message };
    await registrarProcessado(arquivo, resultado);
    return resultado;
  }

  let total_importado = 0, duplicados_ignorados = 0;
  for (const t of transacoes) {
    if (!t.data || t.valor === undefined || t.valor === null || !t.tipo) continue;
    const r = await gravarLancamento(t, banco, t.fitid);
    if (r.duplicado) duplicados_ignorados++; else total_importado++;
  }

  const resultado = { banco, total_importado, duplicados_ignorados, erro: null };
  await registrarProcessado(arquivo, resultado);
  return resultado;
}

// limite: quantos arquivos processar nessa chamada (igual ao padrão usado no
// cadastro automático de clientes — evita processar tudo de uma vez e
// estourar memória/tempo de resposta).
async function escanearNovosExtratos({ limite = 1 } = {}) {
  if (!drive.ativo()) return { processados: [], total_pendentes: 0, erro: 'Google Drive não configurado' };

  const todos = await drive.listarArquivos(EXTRATOS_FOLDER_ID);
  const pendentes = [];
  for (const a of todos) {
    if (!(await jaProcessado(a.id))) pendentes.push(a);
  }

  const lote = pendentes.slice(0, Math.max(1, Math.min(10, limite)));
  const processados = [];
  for (const arquivo of lote) {
    processados.push({ arquivo: arquivo.name, ...(await processarArquivo(arquivo)) });
  }

  return { processados, total_pendentes: pendentes.length - lote.length };
}

module.exports = { escanearNovosExtratos, processarArquivo, extrairLancamentosPDF, detectarBancoPeloNome, EXTRATOS_FOLDER_ID };
