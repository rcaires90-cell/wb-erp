// Teste de regressão do bug achado em produção em 2026-12-01: sem ordenar
// por "menos tentado primeiro", pastas vazias/sem contrato ficavam travadas
// na frente da fila pra sempre, impedindo as outras pastas atrás delas de
// serem alcançadas. Ver docs/CADASTRO-AUTOMATICO-DRIVE.md.
const mockQuery = jest.fn();
jest.mock('../db', () => ({ query: (...args) => mockQuery(...args) }));

jest.mock('../lib/googleDrive', () => ({
  ativo: () => true,
  listarSubpastas: jest.fn(),
  listarArquivos: jest.fn(async () => []), // toda pasta "vazia" nesse teste — não importa o conteúdo, só a ordem de seleção
  baixarArquivo: jest.fn(),
}));

const googleDrive = require('../lib/googleDrive');
const { escanearNovosClientes } = require('../lib/cadastroAutomaticoDrive');

describe('escanearNovosClientes — fila prioriza pasta nunca tentada', () => {
  beforeEach(() => mockQuery.mockReset());

  test('não repete as mesmas pastas já tentadas enquanto houver pasta nunca tentada', async () => {
    googleDrive.listarSubpastas.mockResolvedValue([
      { id: 'A', name: 'PASTA A (já tentada 5x)' },
      { id: 'B', name: 'PASTA B (já tentada 3x)' },
      { id: 'C', name: 'PASTA C (nunca tentada)' },
    ]);

    mockQuery
      .mockResolvedValueOnce([[]])                                                    // SELECT clientes com drive_folder_id — nenhum ainda
      .mockResolvedValueOnce([[{ pasta_id: 'A', tentativas: 5 }, { pasta_id: 'B', tentativas: 3 }]]) // SELECT drive_scan_tentativas
      .mockResolvedValueOnce([{}]);                                                   // INSERT/UPDATE drive_scan_tentativas (registrarTentativa da pasta processada)

    const r = await escanearNovosClientes({ limite: 1 });

    // Com limite=1, a ÚNICA pasta processada tem que ser a C (nunca
    // tentada), não A nem B (que já foram tentadas várias vezes e ainda
    // apareceriam primeiro numa ordenação ingênua por ordem da lista).
    expect(r.resultados).toHaveLength(1);
    expect(r.resultados[0].pasta_id).toBe('C');
  });

  test('entre duas pastas nunca tentadas, mantém a ordem original (estável)', async () => {
    googleDrive.listarSubpastas.mockResolvedValue([
      { id: 'X', name: 'PASTA X' },
      { id: 'Y', name: 'PASTA Y' },
    ]);
    mockQuery
      .mockResolvedValueOnce([[]])   // clientes com pasta
      .mockResolvedValueOnce([[]])   // drive_scan_tentativas — nenhuma tentativa registrada ainda
      .mockResolvedValueOnce([{}]);  // registra tentativa da 1ª processada

    const r = await escanearNovosClientes({ limite: 1 });
    expect(r.resultados[0].pasta_id).toBe('X'); // primeira da lista original, não embaralhado
  });
});
