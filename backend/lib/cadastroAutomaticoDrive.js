// Cadastro automático de cliente a partir de pasta nova no Drive — pedido do
// usuário em 2026-12-01 (ver docs/CADASTRO-AUTOMATICO-DRIVE.md). Varre as
// subpastas de NOVOS_CLIENTES_FOLDER_ID, lê os documentos com OCR/IA e
// cria/atualiza o cadastro em clientes. NUNCA inventa dado: campo que o OCR
// não leu com segurança fica vazio e listado em dados_json.conferir.
const db = require('../db');
const googleDrive = require('./googleDrive');
const { extrairDadosDocumento, composerEndereco } = require('./ocrDocumento');
const { pdfParaImagensPng } = require('./pdfToImages');

const NOVOS_CLIENTES_FOLDER_ID = '1oxLqnNfKB-zm6-nZAadRmDe3dHsV5oEw';
const CLIENTES_NATURALIZACAO_FOLDER_ID = '1iyc-FG9FT8WyQ5ngvdoG5hug72vbLXUZ';

const MIME_IMAGEM = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/heic']);

async function arquivoParaPaginas(arquivo) {
  const buf = await googleDrive.baixarArquivo(arquivo.id);
  if (arquivo.mimeType === 'application/pdf') {
    return (await pdfParaImagensPng(buf, 2)).map(b => ({ buf: b, mime: 'image/png' }));
  }
  if (MIME_IMAGEM.has(arquivo.mimeType)) {
    return [{ buf, mime: arquivo.mimeType }];
  }
  return null; // tipo não suportado (.docx, planilha etc.) — ignora
}

const limparCPF = (v) => (v ? v.replace(/\D/g, '') : null);

async function buscarClienteExistente({ cpf, rnm, folderId }) {
  const condicoes = [];
  const params = [];
  if (folderId) { condicoes.push('drive_folder_id = ?'); params.push(folderId); }
  if (cpf) { condicoes.push("REPLACE(REPLACE(cpf,'.',''),'-','') = ?"); params.push(limparCPF(cpf)); }
  if (rnm) { condicoes.push('UPPER(rnm) = UPPER(?)'); params.push(rnm); }
  if (!condicoes.length) return null;
  const [rows] = await db.query(
    `SELECT * FROM clientes WHERE arquivado = 0 AND (${condicoes.join(' OR ')}) LIMIT 1`,
    params
  );
  return rows[0] || null;
}

// Processa UMA pasta de cliente: baixa e faz OCR dos arquivos, extrai os
// dados (nome/RNM sempre do documento RNM, endereço sempre do comprovante),
// e cria ou atualiza o cadastro. Retorna um resumo do que aconteceu.
async function processarPastaCliente(pasta) {
  const arquivos = await googleDrive.listarArquivos(pasta.id);
  if (!arquivos.length) return { pasta: pasta.name, pasta_id: pasta.id, status: 'vazia' };

  const extracoes = [];
  for (const arq of arquivos.slice(0, 8)) { // limite de segurança por pasta
    try {
      const paginas = await arquivoParaPaginas(arq);
      if (!paginas) continue;
      const dados = await extrairDadosDocumento(paginas);
      extracoes.push({ arquivo: arq.name, dados });
    } catch (e) {
      console.error(`[cadastroAutomaticoDrive] OCR falhou em "${arq.name}" (pasta ${pasta.name}):`, e.message);
    }
  }

  if (!extracoes.length) return { pasta: pasta.name, pasta_id: pasta.id, status: 'sem_documentos_legiveis' };

  // Nome/RNM sempre do documento RNM — nunca do comprovante de endereço
  // (regra explícita do usuário).
  const doRNM = extracoes.find(e => e.dados.tipo_doc === 'rnm');
  const principal = doRNM || extracoes.find(e => e.dados.nome);
  const nome = principal?.dados?.nome?.trim()?.toUpperCase() || null;
  if (!nome) return { pasta: pasta.name, pasta_id: pasta.id, status: 'sem_nome_ainda', arquivos_lidos: extracoes.map(e => e.arquivo) };

  const cpf = principal?.dados?.cpf || extracoes.find(e => e.dados.cpf)?.dados?.cpf || null;
  const rnmNum = doRNM?.dados?.numero_doc || null;
  const dataNasc = principal?.dados?.data_nascimento || null;
  const nacionalidade = principal?.dados?.nacionalidade || null;

  // Endereço sempre do comprovante — se o comprovante estiver em nome de
  // outra pessoa, o prompt de OCR já instrui a IA a não usar aquele nome
  // como nome do cliente, só o endereço mesmo.
  const doComprovante = extracoes.find(e => e.dados.tipo_doc === 'comprovante_endereco')
    || extracoes.find(e => e.dados.endereco_logradouro || e.dados.endereco_cep);
  const end = doComprovante?.dados || {};
  const endereco = (end.endereco_logradouro || end.endereco_cep)
    ? composerEndereco({
        logradouro: end.endereco_logradouro, numero: end.endereco_numero,
        complemento: end.endereco_complemento, bairro: end.endereco_bairro,
        cidade: end.endereco_cidade, uf: end.endereco_uf, cep: end.endereco_cep,
      })
    : null;

  const camposConferir = [];
  if (!cpf) camposConferir.push('cpf');
  if (!rnmNum) camposConferir.push('rnm');
  if (!endereco) camposConferir.push('endereco');
  if (!dataNasc) camposConferir.push('data_nascimento');

  const existente = await buscarClienteExistente({ cpf, rnm: rnmNum, folderId: pasta.id });
  const driveUrl = `https://drive.google.com/drive/folders/${pasta.id}`;
  const dadosJson = JSON.stringify({
    origem: 'cadastro_automatico_drive',
    conferir: camposConferir,
    processado_em: new Date().toISOString(),
  });

  if (existente) {
    await db.query(
      `UPDATE clientes SET
        nome = COALESCE(NULLIF(?,''), nome),
        cpf = COALESCE(NULLIF(?,''), cpf),
        rnm = COALESCE(NULLIF(?,''), rnm),
        pais = COALESCE(NULLIF(?,''), pais),
        endereco = COALESCE(NULLIF(?,''), endereco),
        data_nascimento = COALESCE(?, data_nascimento),
        drive_folder_id = ?, drive_folder_url = ?,
        dados_json = ?
       WHERE id = ?`,
      [nome, cpf || '', rnmNum || '', nacionalidade || '', endereco || '', dataNasc, pasta.id, driveUrl, dadosJson, existente.id]
    );
    return { pasta: pasta.name, pasta_id: pasta.id, status: 'atualizado', cliente_id: existente.id, conferir: camposConferir };
  }

  const [result] = await db.query(
    `INSERT INTO clientes
      (nome, cpf, rnm, pais, endereco, data_nascimento, servico, status,
       responsavel, data_cadastro, drive_folder_id, drive_folder_url, dados_json)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [
      nome, cpf || null, rnmNum || null, nacionalidade || null, endereco || null, dataNasc || null,
      'Naturalização Brasileira', 'Pendente Documentação', 'Renato Caires',
      new Date().toLocaleDateString('pt-BR'), pasta.id, driveUrl, dadosJson,
    ]
  );
  return { pasta: pasta.name, pasta_id: pasta.id, status: 'criado', cliente_id: result.insertId, conferir: camposConferir };
}

// Varre NOVOS_CLIENTES_FOLDER_ID e processa só as pastas que ainda não têm
// nenhum cliente com esse drive_folder_id (evita reprocessar e duplicar).
async function escanearNovosClientes() {
  if (!googleDrive.ativo()) {
    return { ok: false, erro: 'Google Drive não configurado (GOOGLE_SERVICE_ACCOUNT_JSON ausente)' };
  }
  const pastas = await googleDrive.listarSubpastas(NOVOS_CLIENTES_FOLDER_ID);
  const [jaTem] = await db.query('SELECT drive_folder_id FROM clientes WHERE drive_folder_id IS NOT NULL');
  const idsExistentes = new Set(jaTem.map(r => r.drive_folder_id));

  const resultados = [];
  for (const pasta of pastas) {
    if (idsExistentes.has(pasta.id)) continue;
    try {
      resultados.push(await processarPastaCliente(pasta));
    } catch (e) {
      console.error(`[cadastroAutomaticoDrive] erro processando pasta "${pasta.name}":`, e.message);
      resultados.push({ pasta: pasta.name, pasta_id: pasta.id, status: 'erro', erro: e.message });
    }
  }
  return { ok: true, total_pastas_na_origem: pastas.length, pastas_novas_analisadas: resultados.length, resultados };
}

module.exports = {
  escanearNovosClientes,
  processarPastaCliente,
  NOVOS_CLIENTES_FOLDER_ID,
  CLIENTES_NATURALIZACAO_FOLDER_ID,
};
