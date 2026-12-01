// Cadastro automático de cliente a partir de pasta nova no Drive — pedido do
// usuário em 2026-12-01 (ver docs/CADASTRO-AUTOMATICO-DRIVE.md). Varre as
// subpastas de NOVOS_CLIENTES_FOLDER_ID, lê os documentos com OCR/IA e
// cria/atualiza o cadastro em clientes. NUNCA inventa dado: campo que o OCR
// não leu com segurança fica vazio e listado em dados_json.conferir.
//
// Regra adicional do usuário: assim que a pasta tiver o CONTRATO (que já traz
// valor total e parcelas), o cadastro fica completo — não só nome/RNM/
// endereço básicos. Por isso uma pasta só é ignorada numa próxima varredura
// quando o cliente ligado a ela JÁ tem valor preenchido (indício de que o
// contrato já foi lido); antes disso, continua sendo reavaliada.
const db = require('../db');
const googleDrive = require('./googleDrive');
const { extrairDadosDocumento, composerEndereco } = require('./ocrDocumento');

const NOVOS_CLIENTES_FOLDER_ID = '1oxLqnNfKB-zm6-nZAadRmDe3dHsV5oEw';
const CLIENTES_NATURALIZACAO_FOLDER_ID = '1iyc-FG9FT8WyQ5ngvdoG5hug72vbLXUZ';

const MIME_SUPORTADO = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'application/pdf']);

// Claude lê PDF nativamente (content block "document") — não precisa mais
// converter página em imagem antes. Isso também tirou uma fonte real de uso
// de memória/CPU que contribuiu pro container cair durante os testes em
// lote com a Groq (ver docs/CADASTRO-AUTOMATICO-DRIVE.md).
async function arquivoParaPaginas(arquivo) {
  if (!MIME_SUPORTADO.has(arquivo.mimeType)) return null; // .docx, planilha etc. — ignora
  const buf = await googleDrive.baixarArquivo(arquivo.id);
  return [{ buf, mime: arquivo.mimeType }];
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

// Achado em produção em 2026-12-01: duas duplicatas reais foram criadas
// porque o OCR errou 1-2 dígitos do CPF/RNM entre leituras (ex: uma pasta
// lida certo no RNM mas errado no CPF, outra pasta da mesma pessoa certo no
// CPF mas errado no RNM) — o match exato por cpf/rnm não pegou, mesmo sendo
// a mesma pessoa com o nome idêntico. Isso aqui é uma segunda checagem, só
// por nome (normalizado) — NUNCA bloqueia nem mescla automaticamente (duas
// pessoas diferentes podem ter o mesmo nome de verdade, caso real já visto
// no sistema), só marca em dados_json.possivel_duplicata_id pra alguém da
// equipe conferir.
async function buscarPossivelDuplicataPorNome(nome, excluirId) {
  if (!nome) return null;
  const [rows] = await db.query(
    `SELECT id, nome FROM clientes WHERE arquivado = 0 AND UPPER(TRIM(nome)) = UPPER(TRIM(?)) AND id != ? LIMIT 1`,
    [nome, excluirId || 0]
  );
  return rows[0] || null;
}

// A partir das extrações de todos os arquivos da pasta, decide os dados
// principais do cliente — nome/RNM sempre do documento RNM, endereço sempre
// do comprovante (nunca do nome de quem aparece nele, se for outra pessoa).
function decidirDadosPrincipais(extracoes) {
  const doRNM = extracoes.find(e => e.dados.tipo_doc === 'rnm');
  const doContrato = extracoes.find(e => e.dados.tipo_doc === 'contrato');
  const principal = doRNM || doContrato || extracoes.find(e => e.dados.nome);

  const nome = principal?.dados?.nome?.trim()?.toUpperCase() || null;
  const cpf = doRNM?.dados?.cpf || doContrato?.dados?.cpf || extracoes.find(e => e.dados.cpf)?.dados?.cpf || null;
  const rnmNum = doRNM?.dados?.numero_doc || null;
  const dataNasc = principal?.dados?.data_nascimento || null;
  const nacionalidade = principal?.dados?.nacionalidade || null;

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

  return { nome, cpf, rnmNum, dataNasc, nacionalidade, endereco, doContrato };
}

// Aplica valor total + parcelas do contrato num cliente já criado — só se o
// cliente ainda não tiver valor preenchido (não sobrescreve algo já
// informado manualmente) e só cria parcelas se o cliente ainda não tiver
// NENHUMA (mesma cautela de "sempre checar antes de criar, nunca duplicar"
// já estabelecida nas sessões anteriores de criação manual de parcelas).
async function aplicarContratoNoCliente(clienteId, dadosContrato) {
  const resultado = { valor_aplicado: false, parcelas_criadas: 0 };
  if (!dadosContrato || !(parseFloat(dadosContrato.valor_total) > 0)) return resultado;

  const [[cliente]] = await db.query('SELECT valor FROM clientes WHERE id = ?', [clienteId]);
  if (cliente && !(parseFloat(cliente.valor) > 0)) {
    await db.query('UPDATE clientes SET valor = ? WHERE id = ?', [dadosContrato.valor_total, clienteId]);
    resultado.valor_aplicado = true;
  }

  if (Array.isArray(dadosContrato.parcelas) && dadosContrato.parcelas.length) {
    const [existentes] = await db.query('SELECT id FROM parcelas WHERE cliente_id = ?', [clienteId]);
    if (!existentes.length) {
      for (const p of dadosContrato.parcelas) {
        if (!(parseFloat(p.valor) > 0)) continue;
        await db.query(
          'INSERT INTO parcelas (cliente_id, descricao, valor, vencimento, forma_pgto) VALUES (?,?,?,?,?)',
          [clienteId, `${p.numero || resultado.parcelas_criadas + 1}ª parcela`, p.valor, p.vencimento || null, dadosContrato.forma_pagamento || 'PIX']
        );
        resultado.parcelas_criadas++;
      }
    }
  }
  return resultado;
}

// Processa UMA pasta de cliente: baixa e faz OCR dos arquivos, decide os
// dados principais, cria ou atualiza o cadastro e — se houver contrato —
// aplica valor/parcelas. Retorna um resumo do que aconteceu.
async function processarPastaCliente(pasta) {
  const arquivos = await googleDrive.listarArquivos(pasta.id);
  if (!arquivos.length) return { pasta: pasta.name, pasta_id: pasta.id, status: 'vazia' };

  const extracoes = [];
  for (const arq of arquivos.slice(0, 5)) { // limite de segurança por pasta (era 8 — reduzido junto com o limite de pastas por chamada)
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

  // Pasta com documento de RNM de mais de uma pessoa (nomes diferentes) —
  // pasta conjunta de casal, por exemplo. Achado em produção em 2026-12-01:
  // sem essa checagem, cada varredura pegava o PRIMEIRO RNM encontrado na
  // pasta de forma não-determinística (ordem dos arquivos no Drive não é
  // garantida), ora extraindo uma pessoa, ora a outra, da MESMA pasta —
  // criou duplicata indo e voltando entre os dois nomes. Nunca tenta
  // adivinhar qual das pessoas processar: marca a pasta pra separação manual.
  const nomesDistintosRNM = [...new Set(
    extracoes.filter(e => e.dados.tipo_doc === 'rnm' && e.dados.nome)
      .map(e => e.dados.nome.trim().toUpperCase())
  )];
  if (nomesDistintosRNM.length > 1) {
    return { pasta: pasta.name, pasta_id: pasta.id, status: 'multiplas_pessoas', nomes: nomesDistintosRNM };
  }

  const { nome, cpf, rnmNum, dataNasc, nacionalidade, endereco, doContrato } = decidirDadosPrincipais(extracoes);
  if (!nome) return { pasta: pasta.name, pasta_id: pasta.id, status: 'sem_nome_ainda', arquivos_lidos: extracoes.map(e => e.arquivo) };

  const camposConferir = [];
  if (!cpf) camposConferir.push('cpf');
  if (!rnmNum) camposConferir.push('rnm');
  if (!endereco) camposConferir.push('endereco');
  if (!dataNasc) camposConferir.push('data_nascimento');

  const existente = await buscarClienteExistente({ cpf, rnm: rnmNum, folderId: pasta.id });
  // Segunda checagem, só por nome — não decide nada sozinha, só marca pra
  // conferência humana (ver comentário na função pra entender por quê não
  // mescla automaticamente).
  const possivelDuplicata = await buscarPossivelDuplicataPorNome(nome, existente?.id);
  if (possivelDuplicata) camposConferir.push('possivel_duplicata');

  const driveUrl = `https://drive.google.com/drive/folders/${pasta.id}`;
  const dadosJson = JSON.stringify({
    origem: 'cadastro_automatico_drive',
    conferir: camposConferir,
    tem_contrato: !!doContrato,
    processado_em: new Date().toISOString(),
    ...(possivelDuplicata ? { possivel_duplicata_id: possivelDuplicata.id, possivel_duplicata_nome: possivelDuplicata.nome } : {}),
  });

  let clienteId;
  let status;
  if (existente) {
    // Só PREENCHE campo que ainda está vazio — nunca sobrescreve um valor já
    // existente com uma releitura nova de OCR. Achado em produção em
    // 2026-12-01: sem essa proteção, reprocessar a mesma pasta (ex: fila
    // revisitando pasta com contrato ainda não lido) podia reverter um CPF
    // já corrigido manualmente de volta pro valor errado que o OCR leu dessa
    // vez — OCR não é 100% consistente entre leituras da mesma imagem.
    await db.query(
      `UPDATE clientes SET
        nome = COALESCE(NULLIF(nome,''), ?),
        cpf = COALESCE(NULLIF(cpf,''), ?),
        rnm = COALESCE(NULLIF(rnm,''), ?),
        pais = COALESCE(NULLIF(pais,''), ?),
        endereco = COALESCE(NULLIF(endereco,''), ?),
        data_nascimento = COALESCE(data_nascimento, ?),
        drive_folder_id = ?, drive_folder_url = ?,
        dados_json = ?
       WHERE id = ?`,
      [nome, cpf || '', rnmNum || '', nacionalidade || '', endereco || '', dataNasc, pasta.id, driveUrl, dadosJson, existente.id]
    );
    clienteId = existente.id;
    status = 'atualizado';
  } else {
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
    clienteId = result.insertId;
    status = 'criado';
  }

  const contrato = doContrato ? await aplicarContratoNoCliente(clienteId, doContrato.dados) : { valor_aplicado: false, parcelas_criadas: 0 };

  return {
    pasta: pasta.name, pasta_id: pasta.id, status, cliente_id: clienteId, conferir: camposConferir,
    ...(possivelDuplicata ? { possivel_duplicata_id: possivelDuplicata.id, possivel_duplicata_nome: possivelDuplicata.nome } : {}),
    ...contrato,
  };
}

// Registra (incrementa) a tentativa de processar essa pasta — independe de
// ter criado/atualizado cliente ou não, cobre inclusive pasta vazia/sem
// documento legível. É o que permite a fila avançar em vez de ficar presa
// nas mesmas pastas problemáticas pra sempre (ver comentário em
// escanearNovosClientes abaixo pra entender por quê isso existe).
async function registrarTentativa(pastaId, status) {
  await db.query(
    `INSERT INTO drive_scan_tentativas (pasta_id, tentativas, ultimo_status, ultima_tentativa)
     VALUES (?, 1, ?, NOW())
     ON DUPLICATE KEY UPDATE tentativas = tentativas + 1, ultimo_status = VALUES(ultimo_status), ultima_tentativa = NOW()`,
    [pastaId, status]
  );
}

// Varre NOVOS_CLIENTES_FOLDER_ID. Reprocessa toda pasta nova, e também toda
// pasta cujo cliente já existe mas ainda não tem valor preenchido (ainda
// esperando o contrato aparecer) — só pula a pasta quando o cliente ligado a
// ela já está com valor > 0.
//
// `limite` corta quantas pastas são processadas NESTA chamada (default 1) —
// cada pasta pode ter vários PDFs grandes convertidos em imagem pra OCR, e
// processar dezenas de pastas numa chamada só já derrubou o container por
// uso de memória (achado em produção em 2026-12-01). Chamar de novo repete o
// processo pras pastas que sobraram — pastas já completas (valor>0) são
// puladas automaticamente, então repetir a chamada é seguro e idempotente.
//
// As pendentes são ordenadas por MENOS tentado primeiro (drive_scan_
// tentativas) — sem isso, uma pasta vazia ou sem contrato ainda nunca sai da
// frente da fila (sempre volta a aparecer, já que nunca atinge valor>0), e
// bloqueia pra sempre as outras pastas atrás dela no lote. Achado em
// produção em 2026-12-01: rodando várias vezes seguidas, as 3 primeiras
// pastas "travadas" (1 vazia + 2 sem contrato) se repetiam infinitamente e
// as 13 pastas atrás delas nunca eram alcançadas.
async function escanearNovosClientes({ limite = 1 } = {}) {
  if (!googleDrive.ativo()) {
    return { ok: false, erro: 'Google Drive não configurado (GOOGLE_SERVICE_ACCOUNT_JSON ausente)' };
  }
  const pastas = await googleDrive.listarSubpastas(NOVOS_CLIENTES_FOLDER_ID);
  const [clientesComPasta] = await db.query(
    'SELECT drive_folder_id, valor FROM clientes WHERE drive_folder_id IS NOT NULL'
  );
  const porPasta = new Map(clientesComPasta.map(c => [c.drive_folder_id, c]));

  const [tentativasRows] = await db.query('SELECT pasta_id, tentativas FROM drive_scan_tentativas');
  const tentativasPorPasta = new Map(tentativasRows.map(r => [r.pasta_id, r.tentativas]));

  const pendentes = pastas
    .filter(p => {
      const clienteLigado = porPasta.get(p.id);
      return !(clienteLigado && parseFloat(clienteLigado.valor) > 0);
    })
    .sort((a, b) => (tentativasPorPasta.get(a.id) || 0) - (tentativasPorPasta.get(b.id) || 0));
  const lote = pendentes.slice(0, limite);

  const resultados = [];
  for (const pasta of lote) {
    try {
      const resultado = await processarPastaCliente(pasta);
      await registrarTentativa(pasta.id, resultado.status);
      resultados.push(resultado);
    } catch (e) {
      console.error(`[cadastroAutomaticoDrive] erro processando pasta "${pasta.name}":`, e.message);
      await registrarTentativa(pasta.id, 'erro').catch(() => {});
      resultados.push({ pasta: pasta.name, pasta_id: pasta.id, status: 'erro', erro: e.message });
    }
  }
  return {
    ok: true,
    total_pastas_na_origem: pastas.length,
    total_pendentes: pendentes.length,
    pastas_reavaliadas: resultados.length,
    pastas_restantes: Math.max(0, pendentes.length - resultados.length),
    resultados,
  };
}

module.exports = {
  escanearNovosClientes,
  processarPastaCliente,
  decidirDadosPrincipais,
  aplicarContratoNoCliente,
  NOVOS_CLIENTES_FOLDER_ID,
  CLIENTES_NATURALIZACAO_FOLDER_ID,
};
