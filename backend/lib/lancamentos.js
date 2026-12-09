// Helpers de lançamentos bancários (categorização automática + extração de
// nome/CNPJ da descrição crua). Extraído de routes/financeiro.js pra poder
// ser reaproveitado também pelo escaneamento automático de extratos no Drive
// (lib/extratosBancariosDrive.js) — fonte única, nunca diverge entre os dois
// fluxos de importação (upload manual vs. Drive).

const REGRAS_CATEGORIA = [
  { cat: 'Aluguel',             palavras: ['aluguel','locacao','locação','imovel','imóvel','condominio','condomínio'] },
  { cat: 'Energia Elétrica',    palavras: ['cpfl','enel','eletropaulo','energia','eletricidade','luz '] },
  { cat: 'Internet',            palavras: ['vivo','claro','tim','oi ','net ','internet','fibra','telecom','band'] },
  { cat: 'Água',                palavras: ['sabesp','saneamento','agua','água','sanepar'] },
  { cat: 'Tradução',            palavras: ['traducao','tradução','tradutor','juramentada','apostila'] },
  { cat: 'Mantimentos Escritório', palavras: ['papelaria','material','escritorio','escritório','copa','cafe','café','limpeza','suprimento'] },
  { cat: 'Serviços Contábeis',  palavras: ['contabilidade','contabil','contábil','contador','contadora'] },
  { cat: 'Impostos e Taxas',    palavras: ['darf','simples','imposto','taxa','tributo','recolhimento','fgts','inss'] },
  { cat: 'Marketing',           palavras: ['google','meta ','facebook','instagram','anuncio','anúncio','marketing','publicidade'] },
  { cat: 'Software / Sistemas', palavras: ['software','sistema','assinatura','plano','cloud','hosting','servidor'] },
  { cat: 'Pessoal / Salário',   palavras: ['salario','salário','folha','pagamento func','colaborador','pro-labore','prolabore'] },
  { cat: 'Receita Clientes',    palavras: ['pix recebido','ted recebido','deposito','depósito','transferencia recebida'] },
];

function detectarCategoria(descricao) {
  const d = (descricao || '').toLowerCase();
  for (const r of REGRAS_CATEGORIA) {
    if (r.palavras.some(p => d.includes(p))) return r.cat;
  }
  return 'Outros';
}

// Tenta extrair só o nome da pessoa/empresa a partir da descrição crua do
// extrato (ex: "PIX RECEBIDO JOAO DA SILVA" -> "JOAO DA SILVA"). É um
// palpite best-effort — fica sempre editável na tela pra Cristiane corrigir.
const PREFIXOS_EXTRATO = [
  /^pix\s+(recebido|enviado|transferido)?\s*(de|para)?\s*/i,
  /^ted\s+(recebid[ao]|enviad[ao])?\s*(de|para)?\s*/i,
  /^doc\s+(recebid[ao]|enviad[ao])?\s*(de|para)?\s*/i,
  /^transfer[êe]ncia\s+(recebida|enviada)?\s*(de|para)?\s*/i,
  /^dep[óo]sito\s*(de)?\s*/i,
  /^pagamento\s+(de|para)?\s*/i,
  /^compra\s+(no\s+d[ée]bito|no\s+cr[ée]dito)?\s*(em|-)?\s*/i,
  /^boleto\s*(pago)?\s*(para)?\s*/i,
];
function extrairNomeDescricao(descricao) {
  let s = (descricao || '').trim();
  for (const re of PREFIXOS_EXTRATO) {
    if (re.test(s)) { s = s.replace(re, '').trim(); break; }
  }
  // Remove sufixos comuns de identificação bancária (CPF/CNPJ mascarado, código da transação)
  s = s.replace(/\s*-?\s*\d{3}\.?\*{3}\.?\*{3}-?\d{2}\s*$/, '').trim();
  s = s.replace(/\s*\d{6,}\s*$/, '').trim();
  return s || null;
}

// Alguns extratos (principalmente boleto) trazem o CNPJ do fornecedor junto
// na descrição — tenta achar e normaliza só os dígitos, pra comparar depois
// com o CNPJ cadastrado em Contas a Pagar. Retorna null se não achar nada
// no formato certo (14 dígitos, com ou sem pontuação).
function extrairCnpjDescricao(descricao) {
  const s = descricao || '';
  const m = s.match(/\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}/);
  if (!m) return null;
  const digitos = m[0].replace(/\D/g, '');
  return digitos.length === 14 ? digitos : null;
}

module.exports = { detectarCategoria, extrairNomeDescricao, extrairCnpjDescricao };
