// Relatório (só leitura) de parcelas duplicadas — pedido do usuário em
// 2026-12-09: achar parcelas duplicadas (mesmo cliente+valor+vencimento+
// descrição) e remover as cópias extras, sem alterar nada além disso.
// Roda uma vez no startup, só imprime no log — não apaga nada ainda.
const db = require('../db');

async function relatorioDuplicadosParcelas() {
  const [grupos] = await db.query(`
    SELECT p.cliente_id, c.nome AS cliente_nome, p.valor, p.vencimento, p.descricao,
           GROUP_CONCAT(p.id ORDER BY p.id) AS ids,
           GROUP_CONCAT(p.paga ORDER BY p.id) AS pagas,
           COUNT(*) AS qtd
    FROM parcelas p
    LEFT JOIN clientes c ON c.id = p.cliente_id
    GROUP BY p.cliente_id, p.valor, p.vencimento, p.descricao
    HAVING COUNT(*) > 1
    ORDER BY p.cliente_id, p.vencimento
  `);

  if (!grupos.length) {
    console.log('[relatorio-duplicados] Nenhuma parcela duplicada encontrada.');
    return;
  }

  const todosIds = grupos.flatMap(g => g.ids.split(',').map(Number));
  const [referenciados] = await db.query(
    `SELECT DISTINCT parcela_id FROM lancamentos_bancarios WHERE parcela_id IN (${todosIds.map(() => '?').join(',')})`,
    todosIds
  );
  const idsReferenciados = new Set(referenciados.map(r => r.parcela_id));

  console.log(`\n[relatorio-duplicados] ${grupos.length} grupo(s) de parcelas duplicadas encontrados:`);
  for (const g of grupos) {
    const ids = g.ids.split(',').map(Number);
    const pagas = g.pagas.split(',');
    console.log(
      `  cliente_id=${g.cliente_id} (${g.cliente_nome || '???'}) | valor=${g.valor} | vencimento=${g.vencimento} | descricao="${g.descricao}" | qtd=${g.qtd} | ids=[${ids.join(',')}] | paga=[${pagas.join(',')}] | referenciados_em_lancamentos=[${ids.filter(id => idsReferenciados.has(id)).join(',') || '-'}]`
    );
  }
  console.log(`[relatorio-duplicados] Total de linhas duplicadas (candidatas a remover, mantendo 1 por grupo): ${grupos.reduce((s, g) => s + (g.qtd - 1), 0)}`);

  // Mesmo cliente+valor+vencimento mas descrição diferente — não é duplicata
  // óbvia (pode ser coincidência: duas cobranças diferentes no mesmo dia e
  // valor), só reporta pra revisão manual, não entra na lista de remoção.
  const [parecidos] = await db.query(`
    SELECT p.cliente_id, c.nome AS cliente_nome, p.valor, p.vencimento,
           GROUP_CONCAT(p.id ORDER BY p.id) AS ids,
           GROUP_CONCAT(p.descricao SEPARATOR ' | ') AS descricoes,
           COUNT(*) AS qtd
    FROM parcelas p
    LEFT JOIN clientes c ON c.id = p.cliente_id
    GROUP BY p.cliente_id, p.valor, p.vencimento
    HAVING COUNT(DISTINCT p.descricao) > 1
    ORDER BY p.cliente_id, p.vencimento
  `);
  if (parecidos.length) {
    console.log(`\n[relatorio-duplicados] ${parecidos.length} grupo(s) parecido(s) (mesmo cliente+valor+vencimento, descrição diferente) — NÃO entram na remoção automática, só revisão manual:`);
    for (const g of parecidos) {
      console.log(`  cliente_id=${g.cliente_id} (${g.cliente_nome || '???'}) | valor=${g.valor} | vencimento=${g.vencimento} | ids=[${g.ids}] | descricoes="${g.descricoes}"`);
    }
  }
}

async function relatorioDuplicadosClientes() {
  const [grupos] = await db.query(`
    SELECT LOWER(TRIM(nome)) AS nome_norm, GROUP_CONCAT(id ORDER BY id) AS ids, COUNT(*) AS qtd
    FROM clientes
    WHERE arquivado = 0
    GROUP BY LOWER(TRIM(nome))
    HAVING COUNT(*) > 1
  `);
  if (!grupos.length) {
    console.log('[relatorio-duplicados] Nenhum cliente com nome duplicado (ativo).');
    return;
  }
  console.log(`\n[relatorio-duplicados] ${grupos.length} nome(s) de cliente duplicado(s) — revisão manual (clientes têm parcelas/documentos/tarefas vinculados, não removo automático):`);
  for (const g of grupos) {
    console.log(`  nome="${g.nome_norm}" | ids=[${g.ids}] | qtd=${g.qtd}`);
  }
}

module.exports = { relatorioDuplicadosParcelas, relatorioDuplicadosClientes };
