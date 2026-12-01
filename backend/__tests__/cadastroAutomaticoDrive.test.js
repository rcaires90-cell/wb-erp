const mockQuery = jest.fn();
jest.mock('../db', () => ({ query: (...args) => mockQuery(...args) }));

const {
  decidirDadosPrincipais,
  aplicarContratoNoCliente,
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
