const { composerEndereco } = require('../lib/ocrDocumento');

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
