// Diagnóstico (só leitura): lista parcelas cujo cliente_id não aponta para
// nenhum cliente existente, ou aponta para um cliente arquivado — essas
// aparecem como "—" na coluna Cliente da tela de Financeiro.
const db = require('../db');

async function relatorioParcelasOrfas() {
  const [parcelas] = await db.query(
    'SELECT id, cliente_id, descricao, valor, vencimento FROM parcelas ORDER BY cliente_id, vencimento'
  );
  const [clientes] = await db.query('SELECT id, nome, arquivado FROM clientes');
  const porId = new Map(clientes.map(c => [c.id, c]));

  const semCliente = [];
  const clienteArquivado = [];
  for (const p of parcelas) {
    const c = porId.get(p.cliente_id);
    if (!c) semCliente.push(p);
    else if (c.arquivado) clienteArquivado.push({ ...p, cliente_nome: c.nome });
  }

  console.log(`\n[parcelas-orfas] Total de parcelas: ${parcelas.length}`);
  console.log(`[parcelas-orfas] Parcelas com cliente_id inexistente: ${semCliente.length}`);
  for (const p of semCliente.slice(0, 50)) {
    console.log(`[parcelas-orfas] SEM CLIENTE  id=${p.id} cliente_id=${p.cliente_id} desc="${p.descricao}" valor=${p.valor} venc=${p.vencimento}`);
  }
  console.log(`[parcelas-orfas] Parcelas de cliente arquivado: ${clienteArquivado.length}`);
  for (const p of clienteArquivado.slice(0, 50)) {
    console.log(`[parcelas-orfas] ARQUIVADO  id=${p.id} cliente_id=${p.cliente_id} cliente="${p.cliente_nome}" desc="${p.descricao}" valor=${p.valor} venc=${p.vencimento}`);
  }

  return { total: parcelas.length, semCliente: semCliente.length, clienteArquivado: clienteArquivado.length };
}

module.exports = { relatorioParcelasOrfas };
