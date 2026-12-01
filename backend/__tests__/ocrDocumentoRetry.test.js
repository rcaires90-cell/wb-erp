const mockCreate = jest.fn();
jest.mock('@anthropic-ai/sdk', () => {
  return jest.fn().mockImplementation(() => ({
    messages: { create: (...args) => mockCreate(...args) },
  }));
});

const { extrairDadosDocumento } = require('../lib/ocrDocumento');

function erroAnthropic(status, mensagem) {
  const e = new Error(mensagem);
  e.status = status;
  e.error = { error: { message: mensagem } };
  return e;
}

describe('extrairDadosDocumento — retry não insiste em erro de crédito esgotado', () => {
  const OLD_KEY = process.env.ANTHROPIC_API_KEY;
  beforeEach(() => { mockCreate.mockReset(); process.env.ANTHROPIC_API_KEY = 'fake'; });
  afterAll(() => { process.env.ANTHROPIC_API_KEY = OLD_KEY; });

  test('falha imediatamente (sem esperar) quando é crédito esgotado na conta', async () => {
    mockCreate.mockRejectedValue(erroAnthropic(400, 'Your credit balance is too low to access the Claude API. Please go to Plans & Billing to upgrade or purchase credits.'));
    const inicio = Date.now();
    await expect(extrairDadosDocumento([{ buf: Buffer.from('x'), mime: 'image/png' }])).rejects.toThrow();
    expect(Date.now() - inicio).toBeLessThan(2000); // não esperou nenhum retry
    expect(mockCreate).toHaveBeenCalledTimes(1); // nunca tentou de novo
  });

  test('ainda tenta de novo em 429 (rate limit normal, se resolve esperando)', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick'] });
    try {
      mockCreate
        .mockRejectedValueOnce(erroAnthropic(429, 'Rate limit exceeded, please retry after a few seconds.'))
        .mockResolvedValueOnce({ content: [{ type: 'text', text: '{"tipo_doc":"rnm","nome":"TESTE"}' }] });
      const promessa = extrairDadosDocumento([{ buf: Buffer.from('x'), mime: 'image/png' }]);
      await jest.advanceTimersByTimeAsync(20000); // passa do sleep de ~15s do retry
      const resultado = await promessa;
      expect(resultado.nome).toBe('TESTE');
      expect(mockCreate).toHaveBeenCalledTimes(2); // tentou de novo e funcionou
    } finally {
      jest.useRealTimers();
    }
  });

  test('sucesso de primeira sem nenhum erro', async () => {
    mockCreate.mockResolvedValue({ content: [{ type: 'text', text: '{"tipo_doc":"contrato","nome":"OK"}' }] });
    const resultado = await extrairDadosDocumento([{ buf: Buffer.from('x'), mime: 'image/png' }]);
    expect(resultado.nome).toBe('OK');
    expect(mockCreate).toHaveBeenCalledTimes(1);
  });

  test('envia PDF como content block "document", não "image"', async () => {
    mockCreate.mockResolvedValue({ content: [{ type: 'text', text: '{"tipo_doc":"contrato","nome":"X"}' }] });
    await extrairDadosDocumento([{ buf: Buffer.from('%PDF-1.4'), mime: 'application/pdf' }]);
    const chamada = mockCreate.mock.calls[0][0];
    const blocoArquivo = chamada.messages[0].content[1];
    expect(blocoArquivo.type).toBe('document');
    expect(blocoArquivo.source.media_type).toBe('application/pdf');
  });

  test('extrai JSON mesmo com texto extra antes/depois (sem modo JSON forçado como na Groq)', async () => {
    mockCreate.mockResolvedValue({ content: [{ type: 'text', text: 'Aqui está o resultado:\n{"tipo_doc":"rnm","nome":"COM TEXTO"}\nEspero ter ajudado!' }] });
    const resultado = await extrairDadosDocumento([{ buf: Buffer.from('x'), mime: 'image/png' }]);
    expect(resultado.nome).toBe('COM TEXTO');
  });
});
