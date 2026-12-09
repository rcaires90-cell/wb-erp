const mockQuery = jest.fn();
jest.mock('../db', () => ({ query: (...args) => mockQuery(...args) }));

const { removerDuplicadosLancamentos } = require('../scripts/remover_duplicados_lancamentos');

beforeEach(() => mockQuery.mockReset());

function linha(over) {
  return { id: 1, conta: 'Nubank', data: '2026-07-30', valor: 100, tipo: 'debito', descricao: 'X', conciliado: 0, parcela_id: null, classificado_como: null, ...over };
}

describe('removerDuplicadosLancamentos', () => {
  test('sem duplicatas, nao apaga nada', async () => {
    mockQuery.mockResolvedValueOnce([[linha({ id: 1 }), linha({ id: 2, descricao: 'Y' })]]);
    const r = await removerDuplicadosLancamentos();
    expect(r).toEqual({ totalGrupos: 0, totalApagado: 0 });
    expect(mockQuery).toHaveBeenCalledTimes(1); // só o SELECT, nenhum DELETE
  });

  test('duplicata sem nenhum vinculo, mantem o de menor id', async () => {
    mockQuery
      .mockResolvedValueOnce([[linha({ id: 5 }), linha({ id: 9 })]])
      .mockResolvedValueOnce([{}]); // DELETE
    const r = await removerDuplicadosLancamentos();
    expect(r).toEqual({ totalGrupos: 1, totalApagado: 1 });
    expect(mockQuery.mock.calls[1][0]).toMatch(/DELETE FROM lancamentos_bancarios/);
    expect(mockQuery.mock.calls[1][1]).toEqual([9]);
  });

  test('duplicata com uma linha ligada a parcela, mantem essa mesmo se id maior', async () => {
    mockQuery
      .mockResolvedValueOnce([[linha({ id: 10 }), linha({ id: 3, parcela_id: 42 })]])
      .mockResolvedValueOnce([{}]);
    const r = await removerDuplicadosLancamentos();
    expect(mockQuery.mock.calls[1][1]).toEqual([10]);
    expect(r).toEqual({ totalGrupos: 1, totalApagado: 1 });
  });

  test('duplicata com uma linha classificada (despesa/prolabore), mantem essa', async () => {
    mockQuery
      .mockResolvedValueOnce([[linha({ id: 1, classificado_como: 'prolabore', conciliado: 1 }), linha({ id: 2 })]])
      .mockResolvedValueOnce([{}]);
    const r = await removerDuplicadosLancamentos();
    expect(mockQuery.mock.calls[1][1]).toEqual([2]);
    expect(r).toEqual({ totalGrupos: 1, totalApagado: 1 });
  });

  test('duplicata so conciliada (sem classificacao/parcela), mantem a conciliada', async () => {
    mockQuery
      .mockResolvedValueOnce([[linha({ id: 1 }), linha({ id: 2, conciliado: 1 })]])
      .mockResolvedValueOnce([{}]);
    const r = await removerDuplicadosLancamentos();
    expect(mockQuery.mock.calls[1][1]).toEqual([1]);
    expect(r).toEqual({ totalGrupos: 1, totalApagado: 1 });
  });

  test('grupo com 4 copias e so uma com parcela_id, apaga as outras 3', async () => {
    mockQuery
      .mockResolvedValueOnce([[linha({ id: 1 }), linha({ id: 2 }), linha({ id: 3, parcela_id: 7 }), linha({ id: 4 })]])
      .mockResolvedValueOnce([{}]);
    const r = await removerDuplicadosLancamentos();
    expect(mockQuery.mock.calls[1][1]).toEqual([1, 2, 4]);
    expect(r).toEqual({ totalGrupos: 1, totalApagado: 3 });
  });

  test('dois grupos distintos sao tratados separadamente', async () => {
    mockQuery
      .mockResolvedValueOnce([[linha({ id: 1, conta: 'A' }), linha({ id: 2, conta: 'A' }), linha({ id: 3, conta: 'B' }), linha({ id: 4, conta: 'B' })]])
      .mockResolvedValueOnce([{}])
      .mockResolvedValueOnce([{}]);
    const r = await removerDuplicadosLancamentos();
    expect(r).toEqual({ totalGrupos: 2, totalApagado: 2 });
  });
});
