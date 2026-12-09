const mockQuery = jest.fn();
jest.mock('../db', () => ({ query: (...args) => mockQuery(...args) }));

const mockListarArquivos = jest.fn();
const mockBaixarArquivo = jest.fn();
jest.mock('../lib/googleDrive', () => ({
  ativo: () => true,
  listarArquivos: (...args) => mockListarArquivos(...args),
  baixarArquivo: (...args) => mockBaixarArquivo(...args),
}));

const mockCreate = jest.fn();
jest.mock('@anthropic-ai/sdk', () => {
  return jest.fn().mockImplementation(() => ({
    messages: { create: (...args) => mockCreate(...args) },
  }));
});

const {
  escanearNovosExtratos,
  detectarBancoPeloNome,
} = require('../lib/extratosBancariosDrive');

const OLD_KEY = process.env.ANTHROPIC_API_KEY;
beforeEach(() => {
  mockQuery.mockReset();
  mockListarArquivos.mockReset();
  mockBaixarArquivo.mockReset();
  mockCreate.mockReset();
  process.env.ANTHROPIC_API_KEY = 'fake';
});
afterAll(() => { process.env.ANTHROPIC_API_KEY = OLD_KEY; });

describe('detectarBancoPeloNome', () => {
  test('reconhece os 4 bancos pelo nome do arquivo', () => {
    expect(detectarBancoPeloNome('extrato_infinity_nov.ofx')).toBe('Infinity');
    expect(detectarBancoPeloNome('Cora-Novembro.pdf')).toBe('Cora');
    expect(detectarBancoPeloNome('Nubank_2026-11.pdf')).toBe('Nubank');
    expect(detectarBancoPeloNome('extrato mercado pago.pdf')).toBe('Mercado Pago');
  });
  test('não reconhece, retorna null', () => {
    expect(detectarBancoPeloNome('extrato.pdf')).toBeNull();
  });
});

describe('escanearNovosExtratos', () => {
  test('sem arquivos novos na pasta, não processa nada', async () => {
    mockListarArquivos.mockResolvedValueOnce([]);
    const r = await escanearNovosExtratos();
    expect(r).toEqual({ processados: [], total_pendentes: 0 });
    expect(mockBaixarArquivo).not.toHaveBeenCalled();
  });

  test('ignora arquivo já processado antes (pelo drive_file_id)', async () => {
    mockListarArquivos.mockResolvedValueOnce([{ id: 'f1', name: 'extrato.ofx', mimeType: 'text/plain' }]);
    mockQuery.mockResolvedValueOnce([[{ 1: 1 }]]); // jaProcessado -> true
    const r = await escanearNovosExtratos({ limite: 1 });
    expect(r.processados).toEqual([]);
    expect(r.total_pendentes).toBe(0);
    expect(mockBaixarArquivo).not.toHaveBeenCalled();
  });

  test('processa um arquivo OFX novo, grava lançamento e marca como processado', async () => {
    const ofx = `<STMTTRN><DTPOSTED>20261201</DTPOSTED><TRNAMT>150.00</TRNAMT><NAME>PIX RECEBIDO JOAO</NAME><FITID>ABC123</FITID></STMTTRN>`;
    mockListarArquivos.mockResolvedValueOnce([{ id: 'f1', name: 'infinity_extrato.ofx', mimeType: 'text/plain' }]);
    mockQuery
      .mockResolvedValueOnce([[]]) // jaProcessado -> false
      .mockResolvedValueOnce([[]]) // gravarLancamento: SELECT por fitid -> não existe
      .mockResolvedValueOnce([{ insertId: 1 }]) // INSERT lancamentos_bancarios
      .mockResolvedValueOnce([{}]); // registrarProcessado
    mockBaixarArquivo.mockResolvedValueOnce(Buffer.from(ofx, 'utf-8'));

    const r = await escanearNovosExtratos({ limite: 1 });

    expect(r.total_pendentes).toBe(0);
    expect(r.processados).toEqual([{ arquivo: 'infinity_extrato.ofx', banco: 'Infinity', total_importado: 1, duplicados_ignorados: 0, erro: null }]);
    expect(mockQuery.mock.calls[2][0]).toMatch(/INSERT INTO lancamentos_bancarios/);
    expect(mockQuery.mock.calls[3][0]).toMatch(/INSERT INTO extratos_bancarios_processados/);
  });

  test('OFX com transação já importada antes (mesmo FITID) é ignorada como duplicada', async () => {
    const ofx = `<STMTTRN><DTPOSTED>20261201</DTPOSTED><TRNAMT>150.00</TRNAMT><NAME>PIX RECEBIDO JOAO</NAME><FITID>ABC123</FITID></STMTTRN>`;
    mockListarArquivos.mockResolvedValueOnce([{ id: 'f1', name: 'infinity_extrato.ofx', mimeType: 'text/plain' }]);
    mockQuery
      .mockResolvedValueOnce([[]]) // jaProcessado -> false
      .mockResolvedValueOnce([[{ id: 9 }]]) // gravarLancamento: já existe esse fitid
      .mockResolvedValueOnce([{}]); // registrarProcessado
    mockBaixarArquivo.mockResolvedValueOnce(Buffer.from(ofx, 'utf-8'));

    const r = await escanearNovosExtratos({ limite: 1 });

    expect(r.processados[0]).toEqual({ arquivo: 'infinity_extrato.ofx', banco: 'Infinity', total_importado: 0, duplicados_ignorados: 1, erro: null });
  });

  test('processa um PDF novo via Claude e identifica o banco pela resposta', async () => {
    mockListarArquivos.mockResolvedValueOnce([{ id: 'f2', name: 'extrato.pdf', mimeType: 'application/pdf' }]);
    mockQuery
      .mockResolvedValueOnce([[]]) // jaProcessado -> false
      .mockResolvedValueOnce([[]]) // gravarLancamento: SELECT por conta+data+valor+descricao -> não existe
      .mockResolvedValueOnce([{ insertId: 2 }]) // INSERT lancamentos_bancarios
      .mockResolvedValueOnce([{}]); // registrarProcessado
    mockBaixarArquivo.mockResolvedValueOnce(Buffer.from('%PDF-1.4 fake'));
    mockCreate.mockResolvedValueOnce({
      content: [{ type: 'text', text: '{"banco":"Cora","lancamentos":[{"data":"2026-12-01","descricao":"PAGAMENTO FORNECEDOR","valor":80.5,"tipo":"debito"}]}' }],
    });

    const r = await escanearNovosExtratos({ limite: 1 });

    expect(r.processados[0]).toEqual({ arquivo: 'extrato.pdf', banco: 'Cora', total_importado: 1, duplicados_ignorados: 0, erro: null });
    const chamada = mockCreate.mock.calls[0][0];
    expect(chamada.messages[0].content[1].type).toBe('document');
  });

  test('erro ao extrair do PDF (ex: falha da IA) é registrado em vez de travar o escaneamento', async () => {
    mockListarArquivos.mockResolvedValueOnce([{ id: 'f3', name: 'extrato_quebrado.pdf', mimeType: 'application/pdf' }]);
    mockQuery
      .mockResolvedValueOnce([[]]) // jaProcessado -> false
      .mockResolvedValueOnce([{}]); // registrarProcessado
    mockBaixarArquivo.mockResolvedValueOnce(Buffer.from('%PDF-1.4 fake'));
    mockCreate.mockResolvedValueOnce({ content: [{ type: 'text', text: 'não é json' }] });

    const r = await escanearNovosExtratos({ limite: 1 });

    expect(r.processados[0].erro).toMatch(/não conseguiu extrair/i);
    expect(r.processados[0].total_importado).toBe(0);
  });

  test('respeita o limite e informa quantos ainda ficaram pendentes', async () => {
    mockListarArquivos.mockResolvedValueOnce([
      { id: 'f1', name: 'a.pdf', mimeType: 'application/pdf' },
      { id: 'f2', name: 'b.pdf', mimeType: 'application/pdf' },
      { id: 'f3', name: 'c.pdf', mimeType: 'application/pdf' },
    ]);
    mockQuery.mockResolvedValue([[]]); // jaProcessado sempre false pra todos os checks seguintes
    const r = await escanearNovosExtratos({ limite: 1 });
    expect(r.total_pendentes).toBe(2);
  });
});
