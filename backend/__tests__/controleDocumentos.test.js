const mockQuery = jest.fn();
jest.mock('../db', () => ({ query: (...args) => mockQuery(...args) }));

const mockSincronizarGoogle = jest.fn();
const mockNovoToken = jest.fn(() => 'token123');
jest.mock('../lib/agendaServico', () => ({
  sincronizarGoogle: (...args) => mockSincronizarGoogle(...args),
  novoToken: (...args) => mockNovoToken(...args),
}));

const { itensPadraoDoServico, sincronizarAgendamentoDoItem } = require('../routes/controle-documentos');

beforeEach(() => {
  mockQuery.mockReset();
  mockSincronizarGoogle.mockReset();
});

describe('itensPadraoDoServico', () => {
  test('Naturalização (ou sem serviço) usa a lista grande', () => {
    expect(itensPadraoDoServico('Naturalização Brasileira').length).toBe(15);
    expect(itensPadraoDoServico(undefined).length).toBe(15);
  });

  test('Certificado de Língua Portuguesa usa a lista de 3 itens', () => {
    const itens = itensPadraoDoServico('Certificado de Língua Portuguesa');
    expect(itens.map(i => i.documento)).toEqual(['RNM', 'CPF', 'Comprovante de Endereço']);
  });

  test('qualquer serviço de Autorização de Residência usa a lista de RNM', () => {
    for (const servico of [
      'Autorização de Residência (CPLP / Reunião Familiar / Mercosul)',
      'Renovação de Autorização de Residência',
      'Agendamento de Autorização de Residência',
    ]) {
      const itens = itensPadraoDoServico(servico);
      expect(itens.some(i => /^RNM/.test(i.documento))).toBe(true);
      expect(itens.some(i => /^Agendamento/.test(i.documento))).toBe(true);
    }
  });

  test('Visto Americano continua sem lista padrão', () => {
    expect(itensPadraoDoServico('Visto Americano de Turismo')).toEqual([]);
  });
});

describe('sincronizarAgendamentoDoItem', () => {
  test('item que não é "Agendamento" passa direto, sem tocar no banco', async () => {
    const item = { documento: 'CPF', ok: true, data: '', observacao: '' };
    const r = await sincronizarAgendamentoDoItem(5, item);
    expect(r).toBe(item);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  test('preenche a data do item "Agendamento" sem agendamento_id: cria um compromisso novo', async () => {
    mockQuery
      .mockResolvedValueOnce([[{ nome: 'JOAO DA SILVA' }]]) // SELECT nome do cliente
      .mockResolvedValueOnce([{ insertId: 42 }]); // INSERT em agendamentos

    const item = { documento: 'Agendamento (quando tiver)', ok: false, data: '2026-12-10', observacao: '', agendamento_id: null };
    const r = await sincronizarAgendamentoDoItem(5, item);

    expect(r.agendamento_id).toBe(42);
    expect(mockQuery.mock.calls[1][0]).toMatch(/INSERT INTO agendamentos/);
    expect(mockQuery.mock.calls[1][1]).toEqual([5, 'JOAO DA SILVA', '2026-12-10', 'Agendamento (quando tiver)', 'Via Controle de Documentos', 'token123']);
    expect(mockSincronizarGoogle).toHaveBeenCalledWith(expect.anything(), 42);
  });

  test('item "Agendamento" com agendamento_id já existente: só atualiza a data', async () => {
    mockQuery.mockResolvedValueOnce([{}]); // UPDATE

    const item = { documento: 'Agendamento (quando tiver)', data: '2026-12-15', agendamento_id: 42 };
    const r = await sincronizarAgendamentoDoItem(5, item);

    expect(r.agendamento_id).toBe(42);
    expect(mockQuery).toHaveBeenCalledTimes(1);
    expect(mockQuery.mock.calls[0][0]).toMatch(/UPDATE agendamentos SET data/);
    expect(mockQuery.mock.calls[0][1]).toEqual(['2026-12-15', 42]);
    expect(mockSincronizarGoogle).toHaveBeenCalledWith(expect.anything(), 42);
  });

  test('data apagada do item "Agendamento": cancela o compromisso ligado', async () => {
    mockQuery.mockResolvedValueOnce([{}]); // UPDATE status cancelado

    const item = { documento: 'Agendamento (quando tiver)', data: '', agendamento_id: 42 };
    const r = await sincronizarAgendamentoDoItem(5, item);

    expect(r.agendamento_id).toBeNull();
    expect(mockQuery.mock.calls[0][0]).toMatch(/status = 'cancelado'/);
    expect(mockQuery.mock.calls[0][1]).toEqual([42]);
    expect(mockSincronizarGoogle).toHaveBeenCalledWith(expect.anything(), 42);
  });

  test('item "Agendamento" sem data e sem agendamento_id: não faz nada', async () => {
    const item = { documento: 'Agendamento (quando tiver)', data: '', agendamento_id: null };
    const r = await sincronizarAgendamentoDoItem(5, item);
    expect(r.agendamento_id).toBeNull();
    expect(mockQuery).not.toHaveBeenCalled();
  });
});
