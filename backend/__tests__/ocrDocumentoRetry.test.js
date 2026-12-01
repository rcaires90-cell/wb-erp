const mockCreate = jest.fn();
jest.mock('groq-sdk', () => {
  return jest.fn().mockImplementation(() => ({
    chat: { completions: { create: (...args) => mockCreate(...args) } },
  }));
});

const { extrairDadosDocumento } = require('../lib/ocrDocumento');

function erroGroq(status, mensagem) {
  const e = new Error(`${status} status code (no body)`);
  e.status = status;
  e.error = { error: { message: mensagem } };
  return e;
}

describe('extrairDadosDocumento — retry não insiste em limite por DIA', () => {
  const OLD_KEY = process.env.GROQ_API_KEY;
  beforeEach(() => { mockCreate.mockReset(); process.env.GROQ_API_KEY = 'fake'; });
  afterAll(() => { process.env.GROQ_API_KEY = OLD_KEY; });

  test('falha imediatamente (sem esperar) quando o erro é de tokens POR DIA (TPD)', async () => {
    mockCreate.mockRejectedValue(erroGroq(429, 'Rate limit reached ... on tokens per day (TPD): Limit 200000, Used 196951, Requested 3230. Please try again in 1m18.192s.'));
    const inicio = Date.now();
    await expect(extrairDadosDocumento([{ buf: Buffer.from('x'), mime: 'image/png' }])).rejects.toThrow();
    expect(Date.now() - inicio).toBeLessThan(2000); // não esperou os ~20s do retry normal
    expect(mockCreate).toHaveBeenCalledTimes(1); // nunca tentou de novo
  });

  test('ainda tenta de novo em 429 que NÃO é de limite por dia (ex: por minuto)', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick'] });
    try {
      mockCreate
        .mockRejectedValueOnce(erroGroq(429, 'Rate limit reached ... on tokens per minute (TPM): Limit 8000, Used 7999, Requested 2000.'))
        .mockResolvedValueOnce({ choices: [{ message: { content: '{"tipo_doc":"rnm","nome":"TESTE"}' } }] });
      const promessa = extrairDadosDocumento([{ buf: Buffer.from('x'), mime: 'image/png' }]);
      await jest.advanceTimersByTimeAsync(25000); // passa do sleep de ~20s do retry
      const resultado = await promessa;
      expect(resultado.nome).toBe('TESTE');
      expect(mockCreate).toHaveBeenCalledTimes(2); // tentou de novo e funcionou
    } finally {
      jest.useRealTimers();
    }
  });

  test('sucesso de primeira sem nenhum erro', async () => {
    mockCreate.mockResolvedValue({ choices: [{ message: { content: '{"tipo_doc":"contrato","nome":"OK"}' } }] });
    const resultado = await extrairDadosDocumento([{ buf: Buffer.from('x'), mime: 'image/png' }]);
    expect(resultado.nome).toBe('OK');
    expect(mockCreate).toHaveBeenCalledTimes(1);
  });
});
