const { detectarCategoria, extrairNomeDescricao, extrairCnpjDescricao } = require('../lib/lancamentos');

describe('detectarCategoria', () => {
  test('reconhece aluguel', () => {
    expect(detectarCategoria('PAGAMENTO ALUGUEL SALA')).toBe('Aluguel');
  });
  test('reconhece receita de cliente via pix recebido', () => {
    expect(detectarCategoria('PIX RECEBIDO JOAO DA SILVA')).toBe('Receita Clientes');
  });
  test('sem palavra reconhecida, cai em Outros', () => {
    expect(detectarCategoria('ALGO SEM CATEGORIA XYZ')).toBe('Outros');
  });
});

describe('extrairNomeDescricao', () => {
  test('remove prefixo de PIX recebido', () => {
    expect(extrairNomeDescricao('PIX RECEBIDO DE JOAO DA SILVA')).toBe('JOAO DA SILVA');
  });
  test('remove sufixo de CPF mascarado', () => {
    expect(extrairNomeDescricao('TED ENVIADO PARA MARIA SOUZA - 123.***.***-11')).toBe('MARIA SOUZA');
  });
  test('descrição vazia retorna null', () => {
    expect(extrairNomeDescricao('')).toBeNull();
  });
});

describe('extrairCnpjDescricao', () => {
  test('acha CNPJ formatado na descrição', () => {
    expect(extrairCnpjDescricao('BOLETO PAGO FORNECEDOR XYZ 12.345.678/0001-99')).toBe('12345678000199');
  });
  test('sem CNPJ, retorna null', () => {
    expect(extrairCnpjDescricao('PIX RECEBIDO JOAO DA SILVA')).toBeNull();
  });
});
