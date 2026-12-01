const mockQuery = jest.fn();
jest.mock('../db', () => ({ query: (...args) => mockQuery(...args) }));

const mockListarArquivos = jest.fn();
const mockBaixarArquivo = jest.fn();
jest.mock('../lib/googleDrive', () => ({
  ativo: () => true,
  listarArquivos: (...args) => mockListarArquivos(...args),
  baixarArquivo: (...args) => mockBaixarArquivo(...args),
}));

const mockExtrairDados = jest.fn();
jest.mock('../lib/ocrDocumento', () => ({
  extrairDadosDocumento: (...args) => mockExtrairDados(...args),
  composerEndereco: jest.requireActual('../lib/ocrDocumento').composerEndereco,
}));

const {
  decidirDadosPrincipais,
  aplicarContratoNoCliente,
  processarPastaCliente,
} = require('../lib/cadastroAutomaticoDrive');

function extracao(dados) { return { arquivo: 'teste.jpg', dados }; }

describe('decidirDadosPrincipais', () => {
  test('nome/RNM/CPF vêm do documento RNM mesmo com outros documentos presentes', () => {
    const extracoes = [
      extracao({ tipo_doc: 'rnm', nome: 'joao da silva', numero_doc: 'G123456-7', cpf: '111.111.111-11', nacionalidade: 'Haiti' }),
      extracao({ tipo_doc: 'comprovante_endereco', nome: 'OUTRA PESSOA PROPRIETARIA', endereco_logradouro: 'Rua X', endereco_numero: '10', endereco_cep: '01000-000' }),
    ];
    const r = decidirDadosPrincipais(extracoes);
    expect(r.nome).toBe('JOAO DA SILVA'); // maiúsculas
    expect(r.rnmNum).toBe('G123456-7');
    expect(r.cpf).toBe('111.111.111-11');
    expect(r.nacionalidade).toBe('Haiti');
  });

  test('endereço vem do comprovante, nunca usa o nome de quem está nele', () => {
    const extracoes = [
      extracao({ tipo_doc: 'rnm', nome: 'JOAO DA SILVA', numero_doc: 'G1' }),
      extracao({ tipo_doc: 'comprovante_endereco', nome: 'DONO DO IMOVEL', endereco_logradouro: 'Av. Brasil', endereco_numero: '500', endereco_bairro: 'Centro', endereco_cidade: 'SP', endereco_uf: 'sp', endereco_cep: '01000-000' }),
    ];
    const r = decidirDadosPrincipais(extracoes);
    expect(r.nome).toBe('JOAO DA SILVA');
    expect(r.endereco).toBe('Av. Brasil, 500, Centro, SP - SP, CEP 01000-000');
  });

  test('sem nenhum documento com nome, retorna nome null', () => {
    const extracoes = [extracao({ tipo_doc: 'comprovante_endereco', endereco_cep: '01000-000' })];
    const r = decidirDadosPrincipais(extracoes);
    expect(r.nome).toBeNull();
  });

  test('sem RNM, usa nome/cpf do contrato', () => {
    const extracoes = [
      extracao({ tipo_doc: 'contrato', nome: 'MARIA SOUZA', cpf: '222.222.222-22', valor_total: 2000, parcelas: [] }),
    ];
    const r = decidirDadosPrincipais(extracoes);
    expect(r.nome).toBe('MARIA SOUZA');
    expect(r.cpf).toBe('222.222.222-22');
    expect(r.doContrato.dados.valor_total).toBe(2000);
  });

  test('identifica doContrato mesmo quando RNM também está presente', () => {
    const extracoes = [
      extracao({ tipo_doc: 'rnm', nome: 'JOAO', numero_doc: 'G1' }),
      extracao({ tipo_doc: 'contrato', nome: 'JOAO', valor_total: 2500, forma_pagamento: 'PIX', parcelas: [{ numero: 1, valor: 2500, vencimento: '2026-01-10' }] }),
    ];
    const r = decidirDadosPrincipais(extracoes);
    expect(r.doContrato).toBeDefined();
    expect(r.doContrato.dados.valor_total).toBe(2500);
  });
});

describe('processarPastaCliente — pasta com mais de uma pessoa (casal)', () => {
  // Achado em produção em 2026-12-01: uma pasta conjunta de casal (RNM de
  // duas pessoas diferentes na mesma pasta) causava leitura não-determinística
  // — cada varredura pegava o PRIMEIRO RNM encontrado, ora uma pessoa ora
  // outra, criando/atualizando clientes errados de ida e volta.
  beforeEach(() => {
    mockQuery.mockReset();
    mockListarArquivos.mockReset();
    mockBaixarArquivo.mockReset();
    mockExtrairDados.mockReset();
  });

  test('marca multiplas_pessoas e NÃO cria/atualiza nada quando há 2 RNMs com nomes diferentes', async () => {
    mockListarArquivos.mockResolvedValue([
      { id: 'f1', name: 'RNM - PESSOA A.pdf', mimeType: 'application/pdf' },
      { id: 'f2', name: 'RNM - PESSOA B.pdf', mimeType: 'application/pdf' },
    ]);
    mockBaixarArquivo.mockResolvedValue(Buffer.from('%PDF-fake'));
    mockExtrairDados
      .mockResolvedValueOnce({ tipo_doc: 'rnm', nome: 'PESSOA A', numero_doc: 'G1' })
      .mockResolvedValueOnce({ tipo_doc: 'rnm', nome: 'PESSOA B', numero_doc: 'G2' });

    const r = await processarPastaCliente({ id: 'pastaCasal', name: 'PESSOA A E PESSOA B' });

    expect(r.status).toBe('multiplas_pessoas');
    expect(r.nomes).toEqual(expect.arrayContaining(['PESSOA A', 'PESSOA B']));
    expect(mockQuery).not.toHaveBeenCalled(); // não tentou criar/atualizar nada
  });

  test('não marca multiplas_pessoas quando só tem 1 RNM (mesmo com outros documentos)', async () => {
    mockListarArquivos.mockResolvedValue([{ id: 'f1', name: 'RNM.pdf', mimeType: 'application/pdf' }]);
    mockBaixarArquivo.mockResolvedValue(Buffer.from('%PDF-fake'));
    mockExtrairDados.mockResolvedValue({ tipo_doc: 'rnm', nome: 'PESSOA UNICA', numero_doc: 'G1', cpf: '555.555.555-55' });
    mockQuery
      .mockResolvedValueOnce([[]])                 // buscarClienteExistente
      .mockResolvedValueOnce([[]])                 // buscarPossivelDuplicataPorNome
      .mockResolvedValueOnce([{ insertId: 1 }]);   // INSERT

    const r = await processarPastaCliente({ id: 'pastaNormal', name: 'PESSOA UNICA' });
    expect(r.status).toBe('criado');
  });
});

describe('processarPastaCliente — aviso de possível duplicata por nome', () => {
  // Achado em produção em 2026-12-01: duas duplicatas reais criadas porque o
  // OCR errou 1-2 dígitos do CPF/RNM, então o match exato não pegou mesmo
  // sendo a mesma pessoa com nome idêntico. Esse aviso NUNCA bloqueia nem
  // mescla sozinho (duas pessoas diferentes podem ter o mesmo nome de
  // verdade — caso real já existente no sistema), só marca pra conferência.
  beforeEach(() => {
    mockQuery.mockReset();
    mockListarArquivos.mockReset();
    mockBaixarArquivo.mockReset();
    mockExtrairDados.mockReset();
  });

  test('marca possivel_duplicata quando já existe cliente ativo com o mesmo nome, mas AINDA ASSIM cria/atualiza normalmente', async () => {
    mockListarArquivos.mockResolvedValue([{ id: 'f1', name: 'RNM.pdf', mimeType: 'application/pdf' }]);
    mockBaixarArquivo.mockResolvedValue(Buffer.from('%PDF-fake'));
    mockExtrairDados.mockResolvedValue({ tipo_doc: 'rnm', nome: 'JOAO DA SILVA', numero_doc: 'G999999-X', cpf: '333.333.333-33' });

    mockQuery
      .mockResolvedValueOnce([[]])                                     // buscarClienteExistente — nenhum por cpf/rnm/pasta
      .mockResolvedValueOnce([[{ id: 999, nome: 'JOAO DA SILVA' }]])    // buscarPossivelDuplicataPorNome — ACHOU por nome
      .mockResolvedValueOnce([{ insertId: 123 }]);                      // INSERT INTO clientes

    const r = await processarPastaCliente({ id: 'pastaX', name: 'JOAO DA SILVA' });

    expect(r.status).toBe('criado'); // não bloqueou, só avisou
    expect(r.possivel_duplicata_id).toBe(999);
    expect(r.conferir).toContain('possivel_duplicata');
  });

  test('não marca nada quando o nome é único no sistema', async () => {
    mockListarArquivos.mockResolvedValue([{ id: 'f1', name: 'RNM.pdf', mimeType: 'application/pdf' }]);
    mockBaixarArquivo.mockResolvedValue(Buffer.from('%PDF-fake'));
    mockExtrairDados.mockResolvedValue({ tipo_doc: 'rnm', nome: 'PESSOA UNICA', numero_doc: 'G1', cpf: '444.444.444-44' });

    mockQuery
      .mockResolvedValueOnce([[]])                 // buscarClienteExistente
      .mockResolvedValueOnce([[]])                 // buscarPossivelDuplicataPorNome — nada encontrado
      .mockResolvedValueOnce([{ insertId: 456 }]); // INSERT

    const r = await processarPastaCliente({ id: 'pastaY', name: 'PESSOA UNICA' });
    expect(r.possivel_duplicata_id).toBeUndefined();
    expect(r.conferir).not.toContain('possivel_duplicata');
  });
});

describe('aplicarContratoNoCliente', () => {
  beforeEach(() => mockQuery.mockReset());

  test('não faz nada sem valor_total no contrato', async () => {
    const r = await aplicarContratoNoCliente(1, { valor_total: null, parcelas: [] });
    expect(r).toEqual({ valor_aplicado: false, parcelas_criadas: 0 });
    expect(mockQuery).not.toHaveBeenCalled();
  });

  test('aplica valor quando cliente ainda está com valor 0', async () => {
    mockQuery
      .mockResolvedValueOnce([[{ valor: 0 }]])  // SELECT valor
      .mockResolvedValueOnce([{}])              // UPDATE valor
      .mockResolvedValueOnce([[]]);              // SELECT parcelas existentes (nenhuma)
    const r = await aplicarContratoNoCliente(5, { valor_total: 2000, parcelas: [] });
    expect(r.valor_aplicado).toBe(true);
    expect(mockQuery).toHaveBeenCalledWith('UPDATE clientes SET valor = ? WHERE id = ?', [2000, 5]);
  });

  test('NÃO sobrescreve valor já preenchido manualmente', async () => {
    mockQuery
      .mockResolvedValueOnce([[{ valor: 1990 }]]) // já tem valor
      .mockResolvedValueOnce([[{ id: 1 }]]);       // já tem parcela também
    const r = await aplicarContratoNoCliente(5, { valor_total: 2000, parcelas: [{ numero: 1, valor: 2000 }] });
    expect(r.valor_aplicado).toBe(false);
    expect(r.parcelas_criadas).toBe(0);
    expect(mockQuery).not.toHaveBeenCalledWith(expect.stringContaining('UPDATE clientes'), expect.anything());
  });

  test('cria parcelas só quando o cliente ainda não tem nenhuma', async () => {
    mockQuery
      .mockResolvedValueOnce([[{ valor: 1990 }]]) // valor já setado
      .mockResolvedValueOnce([[]])                 // sem parcelas ainda
      .mockResolvedValueOnce([{}])                 // insert parcela 1
      .mockResolvedValueOnce([{}]);                // insert parcela 2
    const r = await aplicarContratoNoCliente(5, {
      valor_total: 1990, forma_pagamento: 'PIX',
      parcelas: [{ numero: 1, valor: 995, vencimento: '2026-01-10' }, { numero: 2, valor: 995, vencimento: '2026-02-10' }],
    });
    expect(r.parcelas_criadas).toBe(2);
  });

  test('não cria parcelas se o cliente já tiver alguma (evita duplicar)', async () => {
    mockQuery
      .mockResolvedValueOnce([[{ valor: 1990 }]])
      .mockResolvedValueOnce([[{ id: 99 }]]); // já existe 1 parcela
    const r = await aplicarContratoNoCliente(5, { valor_total: 1990, parcelas: [{ numero: 1, valor: 995 }] });
    expect(r.parcelas_criadas).toBe(0);
  });

  test('ignora parcela com valor inválido/zero', async () => {
    mockQuery
      .mockResolvedValueOnce([[{ valor: 0 }]])
      .mockResolvedValueOnce([{}])
      .mockResolvedValueOnce([[]])
      .mockResolvedValueOnce([{}]); // só a parcela válida é inserida
    const r = await aplicarContratoNoCliente(5, {
      valor_total: 500, parcelas: [{ numero: 1, valor: 0 }, { numero: 2, valor: 500 }],
    });
    expect(r.parcelas_criadas).toBe(1);
  });
});
