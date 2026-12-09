require('dotenv').config();
const express   = require('express');
const cors      = require('cors');
const path      = require('path');
const cron      = require('node-cron');
const db        = require('./db');

// "ADD/DROP COLUMN IF [NOT] EXISTS" é sintaxe do MariaDB — MySQL real (o que
// roda em produção) não suporta e falha com erro de sintaxe silenciosamente
// (capturado pelo catch). Por isso checamos INFORMATION_SCHEMA antes.
async function columnExists(table, column) {
  const [[row]] = await db.query(
    'SELECT COUNT(*) AS c FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?',
    [table, column]
  );
  return row.c > 0;
}
async function addColumnIfNotExists(table, column, definition) {
  try {
    if (await columnExists(table, column)) return;
    await db.query(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  } catch (e) { console.warn('[migration] skipped:', e.message.slice(0, 80)); }
}
async function dropColumnIfExists(table, column) {
  try {
    if (!(await columnExists(table, column))) return;
    await db.query(`ALTER TABLE ${table} DROP COLUMN ${column}`);
  } catch (e) { console.warn('[migration] skipped:', e.message.slice(0, 80)); }
}

async function runMigrations() {
  const alterCols = [
    ['clientes', 'processo_fase',          "VARCHAR(100)  DEFAULT NULL"],
    ['clientes', 'processo_protocolo',     "VARCHAR(200)  DEFAULT NULL"],
    ['clientes', 'processo_data_inicio',   "DATE          DEFAULT NULL"],
    ['clientes', 'proficiencia_status',    "VARCHAR(50)   DEFAULT 'pendente'"],
    ['clientes', 'proficiencia_obs',       "TEXT          DEFAULT NULL"],
    ['clientes', 'gov_login',              "VARCHAR(200)  DEFAULT NULL"],
    ['clientes', 'gov_senha',              "VARCHAR(200)  DEFAULT NULL"],
    ['clientes', 'doc_rnm',                "TINYINT(1)    DEFAULT 0"],
    ['clientes', 'doc_cpf',                "TINYINT(1)    DEFAULT 0"],
    ['clientes', 'doc_comprovante_end',    "TINYINT(1)    DEFAULT 0"],
    ['clientes', 'doc_passaporte',         "TINYINT(1)    DEFAULT 0"],
    ['clientes', 'doc_comprovante_4anos',  "TINYINT(1)    DEFAULT 0"],
    ['clientes', 'doc_antecedente',        "TINYINT(1)    DEFAULT 0"],
    ['clientes', 'doc_antecedente_val',    "DATE          DEFAULT NULL"],
    ['clientes', 'doc_lingua',             "TINYINT(1)    DEFAULT 0"],
    ['clientes', 'doc_prova_presencial',   "TINYINT(1)    DEFAULT 0"],
    ['clientes', 'doc_senha_gov',          "TINYINT(1)    DEFAULT 0"],
    ['clientes', 'doc_cert_nascimento',    "TINYINT(1)    DEFAULT 0"],
    ['clientes', 'doc_cert_casamento',     "TINYINT(1)    DEFAULT 0"],
    ['clientes', 'doc_carteira_trabalho',  "TINYINT(1)    DEFAULT 0"],
    // Autorização de Residência (CPLP / Reagrupamento)
    ['clientes', 'doc_requerimento',       "TINYINT(1)    DEFAULT 0"],
    ['clientes', 'doc_agendamento_pf',     "TINYINT(1)    DEFAULT 0"],
    ['clientes', 'doc_taxas_gov',          "TINYINT(1)    DEFAULT 0"],
    ['clientes', 'doc_biometria',          "TINYINT(1)    DEFAULT 0"],
    ['clientes', 'doc_rnm_req',            "TINYINT(1)    DEFAULT 0"],
    // Visto de Turismo (E.U.A)
    ['clientes', 'doc_ds160',              "TINYINT(1)    DEFAULT 0"],
    ['clientes', 'doc_foto_americana',     "TINYINT(1)    DEFAULT 0"],
    ['clientes', 'doc_taxa_mrv',           "TINYINT(1)    DEFAULT 0"],
    ['clientes', 'doc_comprovante_renda',  "TINYINT(1)    DEFAULT 0"],
    ['clientes', 'doc_extrato_bancario',   "TINYINT(1)    DEFAULT 0"],
    ['clientes', 'doc_vinculo_brasil',     "TINYINT(1)    DEFAULT 0"],
    // Aniversariantes
    ['clientes', 'data_nascimento',        "DATE DEFAULT NULL"],
    // Validade de documentos extras
    ['clientes', 'doc_passaporte_val',     "DATE          DEFAULT NULL"],
    ['clientes', 'doc_rnm_val',            "DATE          DEFAULT NULL"],
    ['clientes', 'doc_visto_val',          "DATE          DEFAULT NULL"],
    ['clientes', 'data_validade_ar',       "DATE          DEFAULT NULL"],
    // Acompanhamento do antecedente criminal — data em que o cliente disse
    // que já solicitou (antes de existir uma data de validade emitida)
    ['clientes', 'doc_antecedente_solicitado_em', "DATE DEFAULT NULL"],
    ['leads', 'pais',           "VARCHAR(100) DEFAULT NULL"],
    ['leads', 'rnm_tipo',       "VARCHAR(50)  DEFAULT NULL"],
    ['leads', 'tempo_no_pais',  "VARCHAR(50)  DEFAULT NULL"],
    ['leads', 'cidade',         "VARCHAR(100) DEFAULT NULL"],
    ['leads', 'estado',         "VARCHAR(10)  DEFAULT NULL"],
    ['leads', 'responsavel',    "VARCHAR(200) DEFAULT NULL"],
    ['leads', 'valor_estimado', "DECIMAL(10,2) DEFAULT 0"],
    ['leads', 'criado_por',     "VARCHAR(200) DEFAULT NULL"],
    ['lancamentos_bancarios', 'parcela_id',         "INT DEFAULT NULL"],
    ['lancamentos_bancarios', 'nome',               "VARCHAR(200) DEFAULT NULL"],
    ['lancamentos_bancarios', 'classificado_como',  "VARCHAR(20)  DEFAULT NULL"],
    ['lancamentos_bancarios', 'classificado_ref_id',"INT DEFAULT NULL"],
    // Assinatura eletrônica de documentos gerados
    ['documentos_cliente', 'assinatura_token', "VARCHAR(64)  DEFAULT NULL"],
    ['documentos_cliente', 'assinado_em',      "DATETIME     DEFAULT NULL"],
    ['documentos_cliente', 'assinado_nome',    "VARCHAR(200) DEFAULT NULL"],
    ['documentos_cliente', 'assinado_ip',      "VARCHAR(45)  DEFAULT NULL"],
    // Contas a Pagar — vínculo com o lançamento bancário que a quitou +
    // CNPJ detectado no texto do extrato (quando presente), pra ajudar a
    // identificar o fornecedor automaticamente na conciliação
    ['lancamentos_bancarios', 'conta_pagar_id', "INT DEFAULT NULL"],
    ['lancamentos_bancarios', 'cnpj_detectado', "VARCHAR(20) DEFAULT NULL"],
    // Custos de cliente (separado do parcelamento do contrato) — um
    // lançamento pode financiar um custo inteiro (custo_recebimento_id /
    // custo_realizacao_id) ou ser dividido em partes quando o valor do banco
    // mistura contrato + custo (lancamento_pai_id aponta pro lançamento
    // original "dividido=1", que fica só de registro/auditoria).
    ['lancamentos_bancarios', 'custo_recebimento_id', "INT DEFAULT NULL"],
    ['lancamentos_bancarios', 'custo_realizacao_id',  "INT DEFAULT NULL"],
    ['lancamentos_bancarios', 'lancamento_pai_id',    "INT DEFAULT NULL"],
    ['lancamentos_bancarios', 'dividido',             "TINYINT(1) DEFAULT 0"],
    // FITID do OFX — identificador único do banco, evita importar a mesma
    // transação duas vezes se o arquivo for importado de novo
    ['lancamentos_bancarios', 'fitid', "VARCHAR(100) DEFAULT NULL"],
    // Agenda pública (landing page) + confirmação de presença. Os que já
    // existiam ficam 'confirmado' (DEFAULT); novos entram como 'pendente'.
    ['agendamentos', 'status',        "VARCHAR(20)  DEFAULT 'confirmado'"],
    ['agendamentos', 'token',         "VARCHAR(64)  DEFAULT NULL"],
    ['agendamentos', 'lead_id',       "INT          DEFAULT NULL"],
    ['agendamentos', 'email',         "VARCHAR(200) DEFAULT NULL"],
    ['agendamentos', 'tel',           "VARCHAR(30)  DEFAULT NULL"],
    ['agendamentos', 'origem',        "VARCHAR(50)  DEFAULT NULL"],
    ['agendamentos', 'confirmado_em', "DATETIME     DEFAULT NULL"],
    ['agendamentos', 'cancelado_em',  "DATETIME     DEFAULT NULL"],
    ['agendamentos', 'google_event_id', "VARCHAR(255) DEFAULT NULL"],
    // Idioma em que a pessoa preencheu (pt/es/en/fr) — e-mails saem nele
    ['agendamentos', 'idioma',        "VARCHAR(5)   DEFAULT 'pt'"],
    // Compareceu/faltou — registrado pela equipe depois do horário
    ['agendamentos', 'presenca',      "VARCHAR(15)  DEFAULT NULL"],
    ['agendamentos', 'presenca_em',   "DATETIME     DEFAULT NULL"],
    // Quem pediu: 1 = já é cliente da WB, 0 = novo contato, NULL = marcado pela equipe
    ['agendamentos', 'ja_cliente',    "TINYINT(1)   DEFAULT NULL"],
    // Lead x cadastro de cliente: cliente_id liga ao cadastro; ja_era_cliente = 1
    // tira o lead da prospecção (era cliente antes de virar "lead")
    ['leads', 'cliente_id',     "INT        DEFAULT NULL"],
    ['leads', 'ja_era_cliente', "TINYINT(1) DEFAULT 0"],
    // Cliente que quer contratar outro serviço (venda nova pra quem já é cliente)
    ['leads', 'upsell',         "TINYINT(1) DEFAULT 0"],
  ];
  for (const [table, column, definition] of alterCols) {
    await addColumnIfNotExists(table, column, definition);
  }
  // Remoção do Portal do Cliente — roda uma vez, idempotente
  try { await db.query("DROP TABLE IF EXISTS mensagens_portal"); } catch (e) { console.warn('[migration] skipped:', e.message.slice(0, 80)); }
  try { await db.query("DROP TABLE IF EXISTS documentos_portal"); } catch (e) { console.warn('[migration] skipped:', e.message.slice(0, 80)); }
  await dropColumnIfExists('clientes', 'portal_login');
  await dropColumnIfExists('clientes', 'portal_senha');
  const createTables = [
    `CREATE TABLE IF NOT EXISTS historico_fases (
      id           INT AUTO_INCREMENT PRIMARY KEY,
      cliente_id   INT          NOT NULL,
      fase_id      VARCHAR(50)  NOT NULL,
      fase_label   VARCHAR(100) NOT NULL,
      usuario_nome VARCHAR(100) DEFAULT NULL,
      created_at   TIMESTAMP    DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_cliente (cliente_id)
    )`,
    `CREATE TABLE IF NOT EXISTS notas_clientes (
      id         INT AUTO_INCREMENT PRIMARY KEY,
      cliente_id INT NOT NULL,
      texto      TEXT NOT NULL,
      autor      VARCHAR(200),
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_cliente (cliente_id)
    )`,
    `CREATE TABLE IF NOT EXISTS leads (
      id           INT AUTO_INCREMENT PRIMARY KEY,
      nome         VARCHAR(200) NOT NULL,
      email        VARCHAR(200),
      tel          VARCHAR(50),
      pais         VARCHAR(100),
      servico      VARCHAR(200),
      rnm_tipo     VARCHAR(50),
      tempo_no_pais VARCHAR(50),
      cidade       VARCHAR(100),
      estado       VARCHAR(10),
      status       VARCHAR(50) DEFAULT 'novo',
      obs          TEXT,
      origem       VARCHAR(100),
      responsavel  VARCHAR(200),
      valor_estimado DECIMAL(10,2) DEFAULT 0,
      criado_por   VARCHAR(200),
      created_at   DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS despesas (
      id         INT AUTO_INCREMENT PRIMARY KEY,
      data       DATE,
      categoria  VARCHAR(100),
      descricao  VARCHAR(300),
      valor      DECIMAL(10,2) DEFAULT 0.00,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS prolabore (
      id         INT AUTO_INCREMENT PRIMARY KEY,
      mes        VARCHAR(7) NOT NULL,
      nome       VARCHAR(200),
      cargo      VARCHAR(200),
      valor      DECIMAL(10,2) DEFAULT 0.00,
      data_pgto  DATE,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS lancamentos_bancarios (
      id         INT AUTO_INCREMENT PRIMARY KEY,
      data       DATE,
      tipo       VARCHAR(20),
      descricao  VARCHAR(300),
      valor      DECIMAL(10,2) DEFAULT 0.00,
      categoria  VARCHAR(100),
      conciliado TINYINT(1) DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS metas_mensais (
      id              INT AUTO_INCREMENT PRIMARY KEY,
      mes             VARCHAR(7) UNIQUE NOT NULL,
      meta_receita    DECIMAL(10,2) DEFAULT 0.00,
      meta_contratos  INT DEFAULT 0,
      obs             TEXT,
      criado_por      VARCHAR(200),
      created_at      DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at      DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS alertas_dou (
      id          INT AUTO_INCREMENT PRIMARY KEY,
      cliente_id  INT NOT NULL,
      data_pub    VARCHAR(20),
      titulo      VARCHAR(500),
      conteudo    TEXT,
      link        TEXT,
      classPK     VARCHAR(200),
      created_at  DATETIME DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_cliente (cliente_id),
      UNIQUE KEY uq_cliente_pk (cliente_id, classPK(100))
    )`,
    `CREATE TABLE IF NOT EXISTS config_sistema (
      chave      VARCHAR(50) PRIMARY KEY,
      valor      VARCHAR(500),
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS fase_prazos (
      fase_id       VARCHAR(50) PRIMARY KEY,
      servico_grupo VARCHAR(20) NOT NULL,
      prazo_dias    INT NOT NULL DEFAULT 30,
      updated_at    DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS pedidos_cliente (
      id             INT AUTO_INCREMENT PRIMARY KEY,
      cliente_id     INT DEFAULT NULL,
      nome           VARCHAR(200),
      email          VARCHAR(200),
      tel            VARCHAR(30),
      motivo         VARCHAR(30),
      servico        VARCHAR(200),
      assunto        TEXT,
      agendamento_id INT DEFAULT NULL,
      lead_id        INT DEFAULT NULL,
      tarefa_id      INT DEFAULT NULL,
      idioma         VARCHAR(5) DEFAULT 'pt',
      status         VARCHAR(20) DEFAULT 'aberto',
      respondido_em  DATETIME DEFAULT NULL,
      respondido_por VARCHAR(200) DEFAULT NULL,
      created_at     DATETIME DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_cliente (cliente_id),
      INDEX idx_status (status)
    )`,
    `CREATE TABLE IF NOT EXISTS tarefas_cliente (
      id          INT AUTO_INCREMENT PRIMARY KEY,
      cliente_id  INT NOT NULL,
      fase_id     VARCHAR(50),
      descricao   VARCHAR(300) NOT NULL,
      prazo_data  DATE,
      concluida   TINYINT(1) DEFAULT 0,
      created_at  DATETIME DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_cliente (cliente_id),
      INDEX idx_prazo (prazo_data)
    )`,
    `CREATE TABLE IF NOT EXISTS modelos_documentos (
      id             INT AUTO_INCREMENT PRIMARY KEY,
      nome           VARCHAR(200) NOT NULL,
      tipo           VARCHAR(50) DEFAULT 'outro',
      conteudo_html  LONGTEXT NOT NULL,
      ativo          TINYINT(1) DEFAULT 1,
      created_at     DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at     DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS documentos_cliente (
      id          INT AUTO_INCREMENT PRIMARY KEY,
      cliente_id  INT NOT NULL,
      modelo_id   INT,
      nome        VARCHAR(300) NOT NULL,
      pdf_base64  LONGTEXT NOT NULL,
      gerado_em   DATETIME DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_cliente (cliente_id)
    )`,
    `CREATE TABLE IF NOT EXISTS contas_pagar (
      id              INT AUTO_INCREMENT PRIMARY KEY,
      fornecedor_nome VARCHAR(200) NOT NULL,
      fornecedor_cnpj VARCHAR(20)  DEFAULT NULL,
      descricao       VARCHAR(300),
      categoria       VARCHAR(100) DEFAULT 'Outros',
      valor           DECIMAL(10,2) NOT NULL,
      vencimento      DATE NOT NULL,
      forma_pgto      VARCHAR(20) DEFAULT 'PIX',
      paga            TINYINT(1) DEFAULT 0,
      data_pgto       DATE DEFAULT NULL,
      obs             VARCHAR(500),
      lancado_por     VARCHAR(100),
      created_at      DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at      DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX idx_vencimento (vencimento),
      INDEX idx_paga (paga)
    )`,
    `CREATE TABLE IF NOT EXISTS drive_scan_tentativas (
      pasta_id         VARCHAR(100) PRIMARY KEY,
      tentativas       INT DEFAULT 0,
      ultimo_status    VARCHAR(50),
      ultima_tentativa DATETIME,
      updated_at       DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )`,
    // Lembretes da aba "Notas & Lembretes" — pedido do usuário em 2026-12-03:
    // toda negociação/combinado com cliente precisa poder gerar um lembrete
    // que manda e-mail pra equipe (sempre) e pra Cristiane (quando configurada).
    `CREATE TABLE IF NOT EXISTS lembretes_cliente (
      id          INT AUTO_INCREMENT PRIMARY KEY,
      cliente_id  INT NOT NULL,
      texto       TEXT NOT NULL,
      data_hora   DATETIME NOT NULL,
      concluido   TINYINT(1) DEFAULT 0,
      enviado     TINYINT(1) DEFAULT 0,
      enviado_em  DATETIME,
      autor       VARCHAR(200),
      created_at  DATETIME DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_cliente (cliente_id),
      INDEX idx_data_hora (data_hora)
    )`,
    // Controla quais arquivos da pasta "Extratos Bancários" do Drive já
    // foram lidos — pedido do usuário em 2026-12-09: ele solta os extratos
    // dos 4 bancos (Infinity, Cora, Nubank, Mercado Pago) nessa pasta todo
    // dia 15 e 30, e o sistema lê e lança em lancamentos_bancarios.
    `CREATE TABLE IF NOT EXISTS extratos_bancarios_processados (
      drive_file_id       VARCHAR(100) PRIMARY KEY,
      nome_arquivo        VARCHAR(300),
      banco_detectado     VARCHAR(50),
      total_importado     INT DEFAULT 0,
      duplicados_ignorados INT DEFAULT 0,
      erro                VARCHAR(500),
      processado_em       DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS custos_cliente (
      id              INT AUTO_INCREMENT PRIMARY KEY,
      cliente_id      INT NOT NULL,
      descricao       VARCHAR(300) NOT NULL,
      categoria       VARCHAR(100) DEFAULT 'Outros',
      valor_recebido  DECIMAL(10,2) NOT NULL DEFAULT 0,
      valor_realizado DECIMAL(10,2) NOT NULL DEFAULT 0,
      status          VARCHAR(20) NOT NULL DEFAULT 'pendente',
      obs             VARCHAR(500),
      criado_por      VARCHAR(100),
      created_at      DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at      DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX idx_cliente (cliente_id),
      INDEX idx_status (status)
    )`,
    `CREATE TABLE IF NOT EXISTS controle_documentos (
      id             INT AUTO_INCREMENT PRIMARY KEY,
      cliente_id     INT NOT NULL UNIQUE,
      processo_n     VARCHAR(200) DEFAULT NULL,
      protocolo      VARCHAR(200) DEFAULT NULL,
      data_controle  DATE DEFAULT NULL,
      itens_json     LONGTEXT,
      situacao_atual TEXT,
      pendencias     TEXT,
      proximo_passo  TEXT,
      created_at     DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at     DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )`,
  ];
  for (const sql of createTables) {
    try { await db.query(sql); } catch(e) { console.warn('[migration] table:', e.message.slice(0,80)); }
  }
  // Leads de quem já era cliente saem da prospecção (não apaga nada)
  try {
    const r = await require('./lib/leadsClientes').reconciliarLeads(db);
    if (r.ja_eram_clientes || r.viraram_clientes) console.log('[migration] leads x clientes:', JSON.stringify(r));
  } catch (e) { console.warn('[migration] leads x clientes:', e.message.slice(0, 80)); }

  // Seed de configurações padrão (não sobrescreve se já existir)
  try {
    await db.query(
      "INSERT IGNORE INTO config_sistema (chave, valor) VALUES ('dias_cliente_parado', '50')"
    );
    const { CONFIG_PADRAO } = require('./lib/agendaPublica');
    for (const [chave, valor] of Object.entries(CONFIG_PADRAO)) {
      await db.query('INSERT IGNORE INTO config_sistema (chave, valor) VALUES (?, ?)', [chave, valor]);
    }
  } catch(e) { console.warn('[migration] seed config_sistema:', e.message.slice(0,80)); }
  // Seed dos prazos padrão por fase (acertados com o cliente; editáveis depois em Configurações)
  const prazosSeed = [
    ['pre_protocolo',       'naturalizacao', 15],
    ['pf_anexo',            'naturalizacao', 15],
    ['pf_analise',          'naturalizacao', 180],
    ['pf_biometria',        'naturalizacao', 30],
    ['mjsp_analise',        'naturalizacao', 60],
    ['dou_publicado',       'naturalizacao', 30],
    ['requerimento',        'residencia',    15],
    ['agendamento_pf',      'residencia',    30],
    ['rnm_emissao',         'residencia',    45],
    ['elegibilidade',       'visto_eua',     15],
    ['ds160',               'visto_eua',     15],
    ['pagamento_taxas_eua', 'visto_eua',     15],
    ['agendamento_consulado','visto_eua',    15],
    ['entrevista_consulado','visto_eua',     30],
    ['visto_emitido',       'visto_eua',     15],
  ];
  for (const [fase_id, servico_grupo, prazo_dias] of prazosSeed) {
    try {
      await db.query(
        'INSERT IGNORE INTO fase_prazos (fase_id, servico_grupo, prazo_dias) VALUES (?,?,?)',
        [fase_id, servico_grupo, prazo_dias]
      );
    } catch(e) { console.warn('[migration] seed fase_prazos:', e.message.slice(0,80)); }
  }
  console.log('✅ Migrations OK');
}

const app = express();

// Railway roda o app atrás de um proxy reverso (1 hop) — sem isso o
// express-rate-limit não confia no X-Forwarded-For e não identifica IPs corretamente.
app.set('trust proxy', 1);

// ── LOGGING DE REQUISIÇÕES ────────────────────────
app.use((req, res, next) => {
  const inicio = Date.now();
  res.on('finish', () => {
    const ms      = Date.now() - inicio;
    const status  = res.statusCode;
    const cor     = status >= 500 ? '❌' : status >= 400 ? '⚠️ ' : '✅';
    const usuario = req.user ? `[${req.user.email}]` : '';
    console.log(`${cor} ${req.method} ${req.path} ${status} ${ms}ms ${usuario}`);
  });
  next();
});

// ── CORS ──────────────────────────────────────────
app.use(cors({
  origin: true,
  methods:        ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
  credentials:    true,
}));

app.use(express.json({ limit: '10mb' })); // 10mb para suportar base64 de imagens
app.use(express.urlencoded({ extended: true }));

// Removido o rate limit geral (bloqueava atualizações em massa de dados —
// polling de sincronização do front + uso normal já passava de qualquer
// limite razoável). Continua existindo proteção específica contra força
// bruta de senha em routes/auth.js (loginLimiter, 10 tentativas/15min).

// ── ROTAS ─────────────────────────────────────────
app.use('/api/auth',         require('./routes/auth'));
app.use('/api/clientes',     require('./routes/clientes'));
app.use('/api/parcelas',     require('./routes/parcelas'));
app.use('/api/agendamentos', require('./routes/agendamentos'));
app.use('/api/lembretes',    require('./routes/lembretes'));
app.use('/api/pedidos',      require('./routes/pedidos'));
app.use('/api/prints',       require('./routes/prints'));
app.use('/api/dashboard',    require('./routes/dashboard'));
app.use('/api/n8n',          require('./routes/n8n'));
app.use('/api/financeiro',   require('./routes/financeiro'));
app.use('/api/agente',      require('./routes/agente'));
app.use('/api/robo',        require('./routes/robo'));
app.use('/api/leads',       require('./routes/leads'));
app.use('/api/exportar',    require('./routes/exportar'));
app.use('/api/metas',       require('./routes/metas'));
app.use('/api/notificar',   require('./routes/notificar'));
app.use('/api/dou',           require('./routes/dou'));
app.use('/api/comunicacoes',  require('./routes/comunicacoes'));
app.use('/api/ocr-documento', require('./routes/ocr-documento'));
app.use('/api/config',        require('./routes/config'));
app.use('/api/tarefas',       require('./routes/tarefas'));
app.use('/api/documentos-cliente', require('./routes/documentos-cliente'));
app.use('/api/controle-documentos', require('./routes/controle-documentos'));

// ── HEALTH CHECK ──────────────────────────────────
app.get('/api/health', (_req, res) => {
  res.json({
    ok:      true,
    versao:  '5.1',
    env:     process.env.NODE_ENV || 'development',
    uptime:  Math.floor(process.uptime()) + 's',
    horario: new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }),
  });
});

// ── SUBDOMÍNIOS ────────────────────────────────────────────────────────────────
app.use((req, res, next) => {
  const host = req.hostname || '';
  // atendimento.wbassessoriamigratoria.com.br → landing page de leads
  if (host.startsWith('atendimento.')) {
    return res.sendFile(path.join(__dirname, 'public/leads.html'));
  }
  next();
});

// ── SERVIR FRONTEND ──
app.use(express.static(path.join(__dirname, 'public')));
app.get('/leads', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public/leads.html'));
});
app.get('/', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public/index.html'));
});

// ── ERRO 404 ──────────────────────────────────────
app.use((req, res) => {
  res.status(404).json({ erro: `Rota não encontrada: ${req.method} ${req.path}` });
});

// ── ERRO GLOBAL ───────────────────────────────────
app.use((err, _req, res, _next) => {
  // Erro de CORS
  if (err.message && err.message.startsWith('CORS bloqueado')) {
    return res.status(403).json({ erro: err.message });
  }
  console.error('❌ Erro não tratado:', err);
  res.status(500).json({ erro: err.message || 'Erro interno do servidor' });
});

// ── CRON: Verificação diária às 8h horário de Brasília (11h UTC) ──────────────
async function verificarAntecedenteCron() {
  console.log('[cron/antecedente] Verificando antecedentes a vencer...');
  try {
    const { sendEmail } = require('./lib/email');
    const { deveAlertar } = require('./public/lib/antecedente');
    const EQUIPE_EMAIL = process.env.EQUIPE_EMAIL || 'wbassessoria.contato@gmail.com';

    // Janela de 30 dias filtrada no SQL (usa índice/é barato); a regra de
    // supressão (legalizado + protocolado) mora só em public/lib/antecedente.js,
    // reaproveitada tal e qual pelo toast de login no frontend — ver esse
    // arquivo pro histórico da regra.
    const [candidatos] = await db.query(`
      SELECT id, nome, doc_antecedente, doc_antecedente_val, processo_fase
      FROM clientes
      WHERE arquivado = 0
        AND doc_antecedente_val IS NOT NULL
        AND doc_antecedente_val <= DATE_ADD(CURDATE(), INTERVAL 30 DAY)
      ORDER BY doc_antecedente_val ASC
    `);
    const clientes = candidatos.filter(c => deveAlertar(c, { janelaDias: 30 }));

    if (!clientes.length) {
      console.log('[cron/antecedente] Nenhum antecedente a vencer nos próximos 30 dias.');
      return;
    }

    const hoje = new Date();
    const linhas = clientes.map(c => {
      const val  = new Date(String(c.doc_antecedente_val).slice(0, 10) + 'T12:00');
      const dias = Math.ceil((val - hoje) / 864e5);
      const cor  = dias <= 0 ? '#e53e3e' : dias <= 7 ? '#e53e3e' : '#d97706';
      const txt  = dias <= 0 ? `VENCIDO há ${Math.abs(dias)} dia(s)` : `vence em ${dias} dia(s)`;
      const dtFmt = val.toLocaleDateString('pt-BR');
      return `<tr>
        <td style="padding:8px 12px;border-bottom:1px solid #eee;font-weight:700">${c.nome}</td>
        <td style="padding:8px 12px;border-bottom:1px solid #eee">${dtFmt}</td>
        <td style="padding:8px 12px;border-bottom:1px solid #eee;font-weight:700;color:${cor}">${txt}</td>
      </tr>`;
    }).join('');

    await sendEmail(
      EQUIPE_EMAIL,
      `⚠️ Antecedentes criminais a vencer — ${clientes.length} cliente(s)`,
      `<div style="font-family:Arial,sans-serif;max-width:650px;padding:24px;background:#f9f9f9;border-radius:8px">
        <h2 style="color:#c9a84c">WB Assessoria Migratória</h2>
        <p>Os seguintes clientes possuem antecedente criminal <b>vencido ou a vencer nos próximos 30 dias</b>:</p>
        <table style="width:100%;border-collapse:collapse;background:#fff;border:1px solid #ddd;border-radius:6px;overflow:hidden">
          <thead><tr style="background:#c9a84c;color:#fff">
            <th style="padding:10px 12px;text-align:left">Cliente</th>
            <th style="padding:10px 12px;text-align:left">Validade</th>
            <th style="padding:10px 12px;text-align:left">Situação</th>
          </tr></thead>
          <tbody>${linhas}</tbody>
        </table>
        <p style="margin-top:16px;color:#666;font-size:0.9rem">Acesse o sistema para atualizar os documentos.</p>
      </div>`
    );
    console.log(`[cron/antecedente] E-mail enviado para ${EQUIPE_EMAIL} com ${clientes.length} cliente(s).`);
  } catch (e) {
    console.error('[cron/antecedente] Erro:', e.message);
  }
}

async function verificarClientesParadosCron() {
  console.log('[cron/parados] Verificando clientes sem movimentação de fase...');
  try {
    const { sendEmail } = require('./lib/email');
    const EQUIPE_EMAIL = process.env.EQUIPE_EMAIL || 'wbassessoria.contato@gmail.com';

    const [[cfg]] = await db.query("SELECT valor FROM config_sistema WHERE chave = 'dias_cliente_parado'");
    const limiar = parseInt(cfg?.valor) || 50;

    const [clientes] = await db.query(`
      SELECT c.id, c.nome, c.servico, c.processo_fase, c.responsavel,
             DATEDIFF(CURDATE(), COALESCE(hf.ultima_mudanca, c.processo_data_inicio, c.created_at)) AS dias_parado
      FROM clientes c
      LEFT JOIN (
        SELECT cliente_id, MAX(created_at) AS ultima_mudanca
        FROM historico_fases
        WHERE fase_id != 'status_change'
        GROUP BY cliente_id
      ) hf ON hf.cliente_id = c.id
      WHERE c.arquivado = 0
        AND c.status NOT IN ('Concluído', 'Cancelado')
      HAVING dias_parado >= ?
      ORDER BY dias_parado DESC
    `, [limiar]);

    if (!clientes.length) {
      console.log(`[cron/parados] Nenhum cliente parado há mais de ${limiar} dias.`);
      return;
    }

    const linhas = clientes.map(c => `<tr>
      <td style="padding:8px 12px;border-bottom:1px solid #eee;font-weight:700">${c.nome}</td>
      <td style="padding:8px 12px;border-bottom:1px solid #eee">${c.servico || '—'}</td>
      <td style="padding:8px 12px;border-bottom:1px solid #eee">${c.processo_fase || '—'}</td>
      <td style="padding:8px 12px;border-bottom:1px solid #eee">${c.responsavel || '—'}</td>
      <td style="padding:8px 12px;border-bottom:1px solid #eee;font-weight:700;color:#e53e3e">${c.dias_parado} dia(s)</td>
    </tr>`).join('');

    await sendEmail(
      EQUIPE_EMAIL,
      `⏳ Clientes parados — ${clientes.length} processo(s) sem movimentação`,
      `<div style="font-family:Arial,sans-serif;max-width:700px;padding:24px;background:#f9f9f9;border-radius:8px">
        <h2 style="color:#c9a84c">WB Assessoria Migratória</h2>
        <p>Os seguintes clientes estão há mais de <b>${limiar} dias</b> sem mudança de fase no processo:</p>
        <table style="width:100%;border-collapse:collapse;background:#fff;border:1px solid #ddd;border-radius:6px;overflow:hidden">
          <thead><tr style="background:#c9a84c;color:#fff">
            <th style="padding:10px 12px;text-align:left">Cliente</th>
            <th style="padding:10px 12px;text-align:left">Serviço</th>
            <th style="padding:10px 12px;text-align:left">Fase Atual</th>
            <th style="padding:10px 12px;text-align:left">Responsável</th>
            <th style="padding:10px 12px;text-align:left">Parado há</th>
          </tr></thead>
          <tbody>${linhas}</tbody>
        </table>
        <p style="margin-top:16px;color:#666;font-size:0.9rem">Acesse o sistema para verificar o andamento desses processos.</p>
      </div>`
    );
    console.log(`[cron/parados] E-mail enviado para ${EQUIPE_EMAIL} com ${clientes.length} cliente(s).`);
  } catch (e) {
    console.error('[cron/parados] Erro:', e.message);
  }
}

async function verificarParcelasAlertaCron() {
  console.log('[cron/parcelas-alerta] Verificando parcelas a vencer/atrasadas...');
  try {
    const { sendEmail } = require('./lib/email');
    const EQUIPE_EMAIL = process.env.EQUIPE_EMAIL || 'wbassessoria.contato@gmail.com';

    const [rows] = await db.query(`
      SELECT p.descricao, p.valor, p.vencimento, c.nome AS cliente_nome,
             DATEDIFF(p.vencimento, CURDATE()) AS dias_para_vencer
      FROM parcelas p
      JOIN clientes c ON c.id = p.cliente_id
      WHERE p.paga = 0
        AND c.arquivado = 0
        AND p.vencimento <= DATE_ADD(CURDATE(), INTERVAL 5 DAY)
      ORDER BY p.vencimento ASC
    `);

    if (!rows.length) {
      console.log('[cron/parcelas-alerta] Nenhuma parcela a vencer/atrasada.');
      return;
    }

    const fmtVal = v => `R$ ${(parseFloat(v)||0).toLocaleString('pt-BR',{minimumFractionDigits:2})}`;
    const linhas = rows.map(p => {
      const atrasada = p.dias_para_vencer < 0;
      const txt = atrasada ? `Atrasada há ${Math.abs(p.dias_para_vencer)}d` : p.dias_para_vencer === 0 ? 'Vence hoje' : `Vence em ${p.dias_para_vencer}d`;
      const cor = atrasada ? '#e53e3e' : p.dias_para_vencer <= 1 ? '#e53e3e' : '#d97706';
      return `<tr>
        <td style="padding:8px 12px;border-bottom:1px solid #eee;font-weight:700">${p.cliente_nome}</td>
        <td style="padding:8px 12px;border-bottom:1px solid #eee">${p.descricao || 'Parcela'}</td>
        <td style="padding:8px 12px;border-bottom:1px solid #eee">${fmtVal(p.valor)}</td>
        <td style="padding:8px 12px;border-bottom:1px solid #eee;font-weight:700;color:${cor}">${txt}</td>
      </tr>`;
    }).join('');

    const atrasadas = rows.filter(r => r.dias_para_vencer < 0).length;
    await sendEmail(
      EQUIPE_EMAIL,
      `💰 Parcelas a vencer/atrasadas — ${rows.length} parcela(s)${atrasadas ? `, ${atrasadas} atrasada(s)` : ''}`,
      `<div style="font-family:Arial,sans-serif;max-width:650px;padding:24px;background:#f9f9f9;border-radius:8px">
        <h2 style="color:#c9a84c">WB Assessoria Migratória</h2>
        <p>Resumo interno de parcelas vencendo nos próximos 5 dias ou já atrasadas:</p>
        <table style="width:100%;border-collapse:collapse;background:#fff;border:1px solid #ddd;border-radius:6px;overflow:hidden">
          <thead><tr style="background:#c9a84c;color:#fff">
            <th style="padding:10px 12px;text-align:left">Cliente</th>
            <th style="padding:10px 12px;text-align:left">Descrição</th>
            <th style="padding:10px 12px;text-align:left">Valor</th>
            <th style="padding:10px 12px;text-align:left">Situação</th>
          </tr></thead>
          <tbody>${linhas}</tbody>
        </table>
        <p style="margin-top:16px;color:#666;font-size:0.9rem">Este é um alerta interno — não é enviado ao cliente.</p>
      </div>`
    );
    console.log(`[cron/parcelas-alerta] E-mail enviado para ${EQUIPE_EMAIL} com ${rows.length} parcela(s).`);
  } catch (e) {
    console.error('[cron/parcelas-alerta] Erro:', e.message);
  }
}

async function lembreteAgendamentoCron() {
  const { sendEmail } = require('./lib/email');
  const { agoraSP, somaDias, escHtml } = require('./lib/agendaPublica');
  const { blocoDataHora, botoesConfirmacao, rodape, novoToken, tx, dirAttr } = require('./lib/agendaServico');
  const amanhaISO = somaDias(agoraSP().data, 1);
  try {
    // Inclui quem marcou pela landing page (sem cliente_id, e-mail no próprio
    // agendamento). Cancelados não recebem lembrete.
    const [ags] = await db.query(
      `SELECT a.id, a.hora, a.tipo, a.status, a.token, a.cliente_nome, a.idioma,
              COALESCE(c.nome, a.cliente_nome) AS nome, COALESCE(NULLIF(c.email, ''), a.email) AS email_dest
       FROM agendamentos a
       LEFT JOIN clientes c ON a.cliente_id = c.id
       WHERE a.data = ? AND (a.status IS NULL OR a.status <> 'cancelado')`, [amanhaISO]
    );
    for (const ag of ags) {
      if (!ag.email_dest) continue;
      // Ainda não confirmou → o lembrete leva os botões de confirmar/reagendar
      let botoes = '';
      if (ag.status === 'pendente' && ag.hora) {
        let token = ag.token;
        if (!token) {
          token = novoToken();
          await db.query('UPDATE agendamentos SET token = ? WHERE id = ?', [token, ag.id]);
        }
        botoes = `<p>${tx('porFavorConfirme', ag.idioma)}</p>${botoesConfirmacao(token, ag.idioma)}`;
      }
      await sendEmail(ag.email_dest, tx('assuntoLembrete', ag.idioma),
        `<div${dirAttr(ag.idioma)} style="font-family:Arial,sans-serif;max-width:500px;padding:24px;background:#f9f9f9;border-radius:8px">
          <h2 style="color:#c9a84c;margin-top:0">WB Assessoria Migratória</h2>
          <p>${tx('ola', ag.idioma)}, <b>${escHtml(ag.nome)}</b>! ${tx('lembrete', ag.idioma)}</p>
          ${blocoDataHora(amanhaISO, ag.hora, ag.tipo, ag.idioma)}
          ${botoes}
          ${rodape(ag.idioma)}
        </div>`
      ).catch(e => console.error('[email] lembrete agendamento:', e.message));
    }
    if (ags.length) console.log(`[cron/lembretes] ${ags.length} lembrete(s) enviado(s) para ${amanhaISO}`);
  } catch (e) { console.error('[cron/lembretes]', e.message); }
}

async function verificarDocumentosVencendoCron() {
  const { sendEmail } = require('./lib/email');
  const EQUIPE = process.env.EQUIPE_EMAIL || 'wbassessoria.contato@gmail.com';
  try {
    const [rows] = await db.query(`
      SELECT nome, email,
        doc_passaporte_val, doc_rnm_val, doc_visto_val, data_validade_ar
      FROM clientes WHERE arquivado = 0
        AND (
          (doc_passaporte_val IS NOT NULL AND doc_passaporte_val <= DATE_ADD(CURDATE(), INTERVAL 60 DAY)) OR
          (doc_rnm_val        IS NOT NULL AND doc_rnm_val        <= DATE_ADD(CURDATE(), INTERVAL 60 DAY)) OR
          (doc_visto_val      IS NOT NULL AND doc_visto_val      <= DATE_ADD(CURDATE(), INTERVAL 60 DAY)) OR
          (data_validade_ar   IS NOT NULL AND data_validade_ar   <= DATE_ADD(CURDATE(), INTERVAL 60 DAY))
        ) ORDER BY nome ASC`);
    if (!rows.length) return;
    const hoje = new Date();
    const fmtDias = (val) => {
      if (!val) return null;
      const d = Math.ceil((new Date(String(val).slice(0,10)+'T12:00') - hoje) / 864e5);
      return d < 0 ? `<span style="color:#e53e3e">VENCIDO (${Math.abs(d)}d)</span>` : `<span style="color:#d97706">${d}d restantes</span>`;
    };
    const linhas = rows.map(c => `<tr style="border-bottom:1px solid #eee">
      <td style="padding:8px 12px;font-weight:700">${c.nome}</td>
      <td style="padding:8px 12px">${c.doc_passaporte_val ? fmtDias(c.doc_passaporte_val) : '—'}</td>
      <td style="padding:8px 12px">${c.doc_rnm_val ? fmtDias(c.doc_rnm_val) : '—'}</td>
      <td style="padding:8px 12px">${c.data_validade_ar ? fmtDias(c.data_validade_ar) : '—'}</td>
      <td style="padding:8px 12px">${c.doc_visto_val ? fmtDias(c.doc_visto_val) : '—'}</td>
    </tr>`).join('');
    await sendEmail(EQUIPE, `⚠️ Documentos a vencer — ${rows.length} cliente(s)`,
      `<div style="font-family:Arial;max-width:700px;padding:24px;background:#f9f9f9;border-radius:8px">
        <h2 style="color:#c9a84c">WB Assessoria — Documentos a Vencer</h2>
        <table style="width:100%;border-collapse:collapse;background:#fff;border:1px solid #ddd;border-radius:6px">
          <thead><tr style="background:#c9a84c;color:#fff">
            <th style="padding:10px 12px;text-align:left">Cliente</th>
            <th style="padding:10px 12px">Passaporte</th>
            <th style="padding:10px 12px">RNM</th>
            <th style="padding:10px 12px">Aut. Residência</th>
            <th style="padding:10px 12px">Visto EUA</th>
          </tr></thead><tbody>${linhas}</tbody>
        </table>
      </div>`);
    console.log(`[cron/documentos] Email enviado — ${rows.length} cliente(s) com documentos vencendo`);
  } catch (e) { console.error('[cron/documentos]', e.message); }
}

async function backupSemanalCron() {
  const { sendEmail } = require('./lib/email');
  const { rodarBackupSemanal } = require('./lib/backup');
  const EQUIPE = process.env.EQUIPE_EMAIL || 'wbassessoria.contato@gmail.com';
  try {
    const { resumo } = await rodarBackupSemanal(db, { sendEmail, equipeEmail: EQUIPE });
    console.log(`[cron/backup] Backup semanal enviado para ${EQUIPE} (${resumo.join(', ')})`);
  } catch (e) { console.error('[cron/backup]', e.message); }
}

// Alertas internos de prazo (antecedente, documentos, cliente parado, parcelas) —
// rodam 1x por semana a pedido do usuário; agendamento e DOU continuam diários (ver cronDiario).
async function cronSemanal() {
  await verificarAntecedenteCron();
  await verificarDocumentosVencendoCron();
  await verificarClientesParadosCron();
  await verificarParcelasAlertaCron();
}

async function cronDiario() {
  await lembreteAgendamentoCron();

  // Verificação do DOU: chama o endpoint interno
  try {
    const hoje = new Date().toLocaleDateString('pt-BR').replace(/\//g, '-');
    const https = require('https');
    const BASE  = process.env.RAILWAY_STATIC_URL
      ? `https://${process.env.RAILWAY_STATIC_URL}`
      : `http://localhost:${process.env.PORT || 3001}`;

    // Busca clientes de Naturalização
    const [clientes] = await db.query(
      `SELECT id, nome, email, servico, processo_protocolo FROM clientes
       WHERE arquivado = 0 AND servico LIKE '%Naturaliza%'
       ORDER BY nome ASC`
    );
    if (!clientes.length) return;

    const { sendEmail } = require('./lib/email');
    const EQUIPE_EMAIL  = process.env.EQUIPE_EMAIL || 'wbassessoria.contato@gmail.com';
    const PORTAL_URL    = 'https://wb-erp-production.up.railway.app';

    function buscarDOUInterno(termo, data) {
      const query = encodeURIComponent(termo);
      // data=null → histórico completo desde 2020
      const hojeISO = new Date().toISOString().slice(0, 10);
      const url = data
        ? `https://www.in.gov.br/consulta/-/buscar/dou?q=${query}&s=do1&exactDate=${data}&delta=20&start=0`
        : `https://www.in.gov.br/consulta/-/buscar/dou?q=${query}&s=do1&exactDate=personalizado&publishFrom=2020-01-01&publishTo=${hojeISO}&delta=20&start=0`;
      return new Promise((resolve) => {
        const req = https.get(url, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120',
            'Accept': 'text/html,application/xhtml+xml',
          },
          timeout: 30000,
        }, (res) => {
          let body = '';
          res.on('data', chunk => { body += chunk; });
          res.on('end', () => {
            try {
              const match = body.match(/"jsonArray":(\[[\s\S]*?\])(?=\s*[,}])/);
              resolve(match ? JSON.parse(match[1]) : []);
            } catch { resolve([]); }
          });
        });
        req.on('error', () => resolve([]));
        req.on('timeout', () => { req.destroy(); resolve([]); });
      });
    }

    const encontrados = [];
    for (const c of clientes) {
      // Busca somente pelo número do processo — sem fallback por nome
      if (!c.processo_protocolo || !c.processo_protocolo.trim()) continue;
      const termo = `"${c.processo_protocolo.trim()}"`;

      // Clientes sem nenhum alerta → busca histórico completo desde 2020
      // Clientes que já têm alertas → busca só o DOU de hoje
      const [[{ total }]] = await db.query(
        'SELECT COUNT(*) AS total FROM alertas_dou WHERE cliente_id=?', [c.id]
      );
      const dataConsulta = total > 0 ? hoje : null;

      let hits = [];
      try { hits = await buscarDOUInterno(termo, dataConsulta); } catch { continue; }

      for (const hit of hits) {
        if (!hit.title && !hit.content) continue;
        const [ja] = await db.query(
          'SELECT id FROM alertas_dou WHERE cliente_id=? AND classPK=?',
          [c.id, hit.classPK || hit.urlTitle || hit.title]
        );
        if (ja.length) continue;

        const link    = hit.urlTitle ? `https://www.in.gov.br/web/dou/-/${hit.urlTitle}` : null;
        const dataPub = hit.pubDate || hoje;
        await db.query(
          `INSERT INTO alertas_dou (cliente_id, data_pub, titulo, conteudo, link, classPK) VALUES (?,?,?,?,?,?)`,
          [c.id, dataPub, hit.title || '', (hit.content||'').replace(/<[^>]+>/g,'').slice(0,500), link, hit.classPK || hit.urlTitle || hit.title]
        );
        encontrados.push({ cliente_nome: c.nome, titulo: hit.title, link, trecho: (hit.content||'').replace(/<[^>]+>/g,'').slice(0,300) });
      }
    }

    if (encontrados.length > 0) {
      const linhas = encontrados.map(e => `
        <tr>
          <td style="padding:8px 12px;border-bottom:1px solid #eee;font-weight:700;color:#c9a84c">${e.cliente_nome}</td>
          <td style="padding:8px 12px;border-bottom:1px solid #eee">${e.titulo}</td>
          <td style="padding:8px 12px;border-bottom:1px solid #eee;font-size:0.85em;color:#555">${e.trecho}...</td>
          <td style="padding:8px 12px;border-bottom:1px solid #eee">${e.link ? `<a href="${e.link}" style="color:#c9a84c">Ver</a>` : '—'}</td>
        </tr>`).join('');
      await sendEmail(
        EQUIPE_EMAIL,
        `🗞️ Diário Oficial — ${encontrados.length} publicação(ões) encontrada(s) — ${hoje}`,
        `<div style="font-family:Arial,sans-serif;max-width:700px;padding:24px;background:#f9f9f9;border-radius:8px">
          <h2 style="color:#c9a84c">WB Assessoria Migratória</h2>
          <p>Foram encontradas <b>${encontrados.length}</b> publicação(ões) no Diário Oficial de <b>${hoje}</b>:</p>
          <table style="width:100%;border-collapse:collapse;background:#fff;border:1px solid #ddd;border-radius:6px;overflow:hidden">
            <thead><tr style="background:#c9a84c;color:#fff">
              <th style="padding:10px 12px;text-align:left">Cliente</th>
              <th style="padding:10px 12px;text-align:left">Título</th>
              <th style="padding:10px 12px;text-align:left">Trecho</th>
              <th style="padding:10px 12px;text-align:left">Link</th>
            </tr></thead>
            <tbody>${linhas}</tbody>
          </table>
          <a href="${PORTAL_URL}" style="display:inline-block;margin-top:16px;padding:12px 24px;background:#c9a84c;color:#fff;border-radius:6px;text-decoration:none;font-weight:bold">Abrir Sistema</a>
        </div>`
      );
      console.log(`[cron/dou] ${encontrados.length} publicação(ões) encontrada(s) e e-mail enviado.`);
    } else {
      console.log('[cron/dou] Nenhuma publicação nova encontrada hoje.');
    }
  } catch (e) {
    console.error('[cron/dou] Erro:', e.message);
  }
}

// ── INICIAR ───────────────────────────────────────
const PORT = process.env.PORT || 3001;
app.listen(PORT, async () => {
  console.log(`\n🚀 WB ERP Backend v5.1 — http://localhost:${PORT}`);
  console.log(`📊 Ambiente : ${process.env.NODE_ENV || 'development'}`);
  console.log(`🗄️  Banco    : ${process.env.DB_NAME}@${process.env.DB_HOST}`);
  console.log(`🌐 CORS     : all origins\n`);
  await runMigrations();

  (async () => {
    const r = require('./scripts/relatorio_duplicados');
    try { await r.relatorioDuplicadosParcelas(); } catch (e) { console.error('[relatorio-duplicados]', e.message); }
    try { await r.relatorioDuplicadosLancamentos(); } catch (e) { console.error('[relatorio-duplicados]', e.message); }
    try { await r.relatorioDuplicadosClientes(); } catch (e) { console.error('[relatorio-duplicados]', e.message); }
  })();

  // Cron diário às 8h de Brasília (11h UTC) — agendamento + DOU
  cron.schedule('0 11 * * *', () => {
    console.log('\n⏰ [cron] Rodando rotina diária — DOU + Agendamentos...');
    cronDiario().catch(e => console.error('[cron] Erro geral:', e.message));
  }, { timezone: 'America/Sao_Paulo' });
  console.log('⏰ Cron diário agendado — 08:00 Brasília (11:00 UTC)');

  // Cron semanal segunda às 8h de Brasília (11h UTC) — antecedente, documentos, cliente parado, parcelas
  cron.schedule('0 11 * * 1', () => {
    console.log('\n📅 [cron] Rodando rotina semanal — Antecedentes/Documentos/Parados/Parcelas...');
    cronSemanal().catch(e => console.error('[cron/semanal] Erro geral:', e.message));
  }, { timezone: 'America/Sao_Paulo' });
  console.log('📅 Cron semanal agendado — segunda-feira 08:00 Brasília (11:00 UTC)');

  // Cron semanal domingo às 9h de Brasília (12h UTC) — backup
  cron.schedule('0 12 * * 0', () => {
    console.log('\n💾 [cron] Backup semanal...');
    backupSemanalCron().catch(e => console.error('[cron/backup]', e.message));
  }, { timezone: 'America/Sao_Paulo' });
  console.log('💾 Cron de backup agendado — domingo 09:00 Brasília');

  // Cron a cada 15min — lembretes da aba "Notas & Lembretes" que chegaram na
  // hora (manda e-mail pra equipe + Cristiane). Mais frequente que os crons
  // diário/semanal porque lembrete pode ser marcado pra um horário específico.
  cron.schedule('*/15 * * * *', () => {
    require('./lib/lembretes').enviarLembretesPendentes()
      .then(r => { if (r.enviados) console.log(`\n⏰ [cron/lembretes] ${r.enviados} lembrete(s) enviado(s)`); })
      .catch(e => console.error('[cron/lembretes]', e.message));
  }, { timezone: 'America/Sao_Paulo' });
  console.log('⏰ Cron de lembretes agendado — a cada 15 minutos');
});
