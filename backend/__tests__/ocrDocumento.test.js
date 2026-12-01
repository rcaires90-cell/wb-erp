const { composerEndereco, normalizarDatasDados } = require('../lib/ocrDocumento');

describe('normalizarDatasDados', () => {
  test('força nome em maiúsculas mesmo se o modelo devolver minúsculas/misto', () => {
    // Achado testando com documento real: o modelo de IA devolveu o nome em
    // caixa mista (às vezes até com acento inventado) apesar do prompt pedir
    // maiúsculas normais explicitamente — garantir em código em vez de
    // confiar que o modelo sempre obedece a instrução.
    expect(normalizarDatasDados({ nome: 'João da Silva' }).nome).toBe('JOÃO DA SILVA');
    expect(normalizarDatasDados({ nome: 'maria souza' }).nome).toBe('MARIA SOUZA');
  });

  test('não quebra quando nome é null/ausente', () => {
    expect(normalizarDatasDados({ nome: null }).nome).toBeNull();
    expect(normalizarDatasDados({}).nome).toBeUndefined();
  });

  test('converte data_nascimento DD/MM/YYYY pra YYYY-MM-DD', () => {
    expect(normalizarDatasDados({ data_nascimento: '05/11/1990' }).data_nascimento).toBe('1990-11-05');
  });
});

describe('composerEndereco (mesmo formato do composerEndereco() do frontend)', () => {
  test('monta endereço completo com todos os campos', () => {
    expect(composerEndereco({
      logradouro: 'Rua Tupaciguar', numero: '161', complemento: 'Apto 42',
      bairro: 'Vila Abranches', cidade: 'Ribeirão Preto', uf: 'sp', cep: '14093-150',
    })).toBe('Rua Tupaciguar, 161, Apto 42, Vila Abranches, Ribeirão Preto - SP, CEP 14093-150');
  });

  test('omite partes ausentes sem deixar vírgulas soltas', () => {
    expect(composerEndereco({ logradouro: 'Rua X', cidade: 'São Paulo', uf: 'SP' }))
      .toBe('Rua X, São Paulo - SP');
  });

  test('só CEP', () => {
    expect(composerEndereco({ cep: '01000-000' })).toBe('CEP 01000-000');
  });

  test('objeto vazio retorna string vazia', () => {
    expect(composerEndereco({})).toBe('');
  });

  test('número sem logradouro ainda aparece', () => {
    expect(composerEndereco({ numero: '42', bairro: 'Centro' })).toBe('42, Centro');
  });
});
