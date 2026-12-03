const mockQuery = jest.fn();
jest.mock('../db', () => ({ query: (...args) => mockQuery(...args) }));

const mockSendEmail = jest.fn().mockResolvedValue({});
jest.mock('../lib/email', () => ({ sendEmail: (...args) => mockSendEmail(...args) }));

const { enviarLembretesPendentes, emailCristiane } = require('../lib/lembretes');

beforeEach(() => {
  mockQuery.mockReset();
  mockSendEmail.mockClear();
  mockSendEmail.mockResolvedValue({});
});

describe('emailCristiane', () => {
  test('retorna o e-mail salvo em config_sistema', async () => {
    mockQuery.mockResolvedValueOnce([[{ valor: 'cristiane@exemplo.com' }]]);
    await expect(emailCristiane()).resolves.toBe('cristiane@exemplo.com');
  });

  test('sem config salva, retorna null', async () => {
    mockQuery.mockResolvedValueOnce([[undefined]]);
    await expect(emailCristiane()).resolves.toBeNull();
  });
});

describe('enviarLembretesPendentes', () => {
  test('sem lembretes vencidos, não manda e-mail nenhum', async () => {
    mockQuery.mockResolvedValueOnce([[]]); // SELECT pendentes
    const r = await enviarLembretesPendentes();
    expect(r).toEqual({ enviados: 0 });
    expect(mockSendEmail).not.toHaveBeenCalled();
  });

  test('lembrete vencido sem Cristiane configurada: manda só pra equipe', async () => {
    mockQuery
      .mockResolvedValueOnce([[{ id: 1, texto: 'Ligar pro cliente', data_hora: '2026-12-03 10:00:00', cliente_nome: 'JOAO' }]]) // SELECT pendentes
      .mockResolvedValueOnce([[{ valor: null }]]) // emailCristiane: sem linha configurada
      .mockResolvedValueOnce([{}]); // UPDATE enviado=1

    const r = await enviarLembretesPendentes();

    expect(r).toEqual({ enviados: 1 });
    expect(mockSendEmail).toHaveBeenCalledTimes(1);
    expect(mockSendEmail.mock.calls[0][0]).toBe('wbassessoria.contato@gmail.com');
    expect(mockQuery.mock.calls[2][0]).toMatch(/UPDATE lembretes_cliente SET enviado = 1/);
    expect(mockQuery.mock.calls[2][1]).toEqual([1]);
  });

  test('lembrete vencido com Cristiane configurada: manda pra equipe E pra Cristiane', async () => {
    mockQuery
      .mockResolvedValueOnce([[{ id: 2, texto: 'Assinar contrato', data_hora: '2026-12-03 10:00:00', cliente_nome: 'MARIA' }]])
      .mockResolvedValueOnce([[{ valor: 'cristiane@exemplo.com' }]])
      .mockResolvedValueOnce([{}]);

    const r = await enviarLembretesPendentes();

    expect(r).toEqual({ enviados: 1 });
    expect(mockSendEmail).toHaveBeenCalledTimes(2);
    const destinos = mockSendEmail.mock.calls.map(c => c[0]);
    expect(destinos).toEqual(['wbassessoria.contato@gmail.com', 'cristiane@exemplo.com']);
  });

  test('falha ao mandar e-mail não impede marcar como enviado nem trava o processo', async () => {
    mockQuery
      .mockResolvedValueOnce([[{ id: 3, texto: 'X', data_hora: '2026-12-03 10:00:00', cliente_nome: 'PEDRO' }]])
      .mockResolvedValueOnce([[{ valor: null }]])
      .mockResolvedValueOnce([{}]);
    mockSendEmail.mockRejectedValueOnce(new Error('SMTP fora do ar'));

    await expect(enviarLembretesPendentes()).resolves.toEqual({ enviados: 1 });
  });
});
