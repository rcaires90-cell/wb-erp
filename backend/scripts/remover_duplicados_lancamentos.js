// Remove as cópias extras de lançamentos bancários duplicados (mesmo
// conta+data+valor+tipo+descricao) — pedido do usuário em 2026-12-09.
// Dentro de cada grupo duplicado, mantém 1 linha e apaga as outras, na
// seguinte prioridade pra nunca perder um vínculo já usado em outro lugar
// do sistema:
//   1) a linha que tem parcela_id (já baixou uma parcela de cliente)
//   2) senão, a que tem classificado_como (despesa/prolabore/receita/...)
//   3) senão, a que está conciliado=1
//   4) senão (nenhuma usada ainda), mantém a de menor id
// Roda uma vez no startup, loga o que manteve/apagou, não toca em nada
// fora de lancamentos_bancarios.
const db = require('../db');

function escolherParaManter(linhas) {
  const comParcela = linhas.filter(l => l.parcela_id);
  if (comParcela.length) return comParcela.sort((a, b) => a.id - b.id)[0];
  const comClassificacao = linhas.filter(l => l.classificado_como);
  if (comClassificacao.length) return comClassificacao.sort((a, b) => a.id - b.id)[0];
  const conciliadas = linhas.filter(l => l.conciliado);
  if (conciliadas.length) return conciliadas.sort((a, b) => a.id - b.id)[0];
  return linhas.sort((a, b) => a.id - b.id)[0];
}

async function removerDuplicadosLancamentos() {
  const [linhas] = await db.query(`
    SELECT id, conta, data, valor, tipo, descricao, conciliado, parcela_id, classificado_como
    FROM lancamentos_bancarios
    ORDER BY conta, data, valor, tipo, descricao, id
  `);

  const grupos = new Map();
  for (const l of linhas) {
    const chave = `${l.conta}|${l.data}|${l.valor}|${l.tipo}|${l.descricao}`;
    if (!grupos.has(chave)) grupos.set(chave, []);
    grupos.get(chave).push(l);
  }

  let totalApagado = 0;
  let totalGrupos = 0;
  for (const [, grupo] of grupos) {
    if (grupo.length < 2) continue;
    totalGrupos++;
    const manter = escolherParaManter(grupo);
    const apagar = grupo.filter(l => l.id !== manter.id);
    await db.query(
      `DELETE FROM lancamentos_bancarios WHERE id IN (${apagar.map(() => '?').join(',')})`,
      apagar.map(l => l.id)
    );
    totalApagado += apagar.length;
    console.log(
      `[remover-duplicados] conta="${manter.conta}" valor=${manter.valor} descricao="${manter.descricao}" -> manteve id=${manter.id}, apagou ids=[${apagar.map(l => l.id).join(',')}]`
    );
  }

  console.log(`\n[remover-duplicados] Concluído: ${totalGrupos} grupo(s) duplicado(s), ${totalApagado} linha(s) apagada(s) de lancamentos_bancarios.`);
  return { totalGrupos, totalApagado };
}

module.exports = { removerDuplicadosLancamentos };
