// Cancela (apaga) as 8 parcelas pendentes da cliente arquivada Kamila
// Valentina Leon Aldana (id=76, parcelas id=386..393) — pedido do usuário
// em 2026-12-09, caso encerrado/arquivado, parcelas não serão cobradas.
// Só apaga se todas ainda estiverem sem pagamento (paga=0), por segurança.
const db = require('../db');

const CLIENTE_ID = 76;
const PARCELA_IDS = [386, 387, 388, 389, 390, 391, 392, 393];

async function cancelarParcelasKamila() {
  const [rows] = await db.query(
    `SELECT id, cliente_id, paga, valor FROM parcelas WHERE id IN (${PARCELA_IDS.map(() => '?').join(',')})`,
    PARCELA_IDS
  );

  if (rows.length !== PARCELA_IDS.length) {
    console.log(`[cancelar-parcelas-kamila] Abortado: esperava ${PARCELA_IDS.length} parcelas, encontrou ${rows.length}.`);
    return { apagado: 0 };
  }
  const foraDoEsperado = rows.find(r => r.cliente_id !== CLIENTE_ID || r.paga);
  if (foraDoEsperado) {
    console.log(`[cancelar-parcelas-kamila] Abortado: parcela id=${foraDoEsperado.id} não bate com o esperado (cliente_id=${foraDoEsperado.cliente_id}, paga=${foraDoEsperado.paga}).`);
    return { apagado: 0 };
  }

  await db.query(
    `DELETE FROM parcelas WHERE id IN (${PARCELA_IDS.map(() => '?').join(',')})`,
    PARCELA_IDS
  );
  console.log(`[cancelar-parcelas-kamila] Apagadas ${PARCELA_IDS.length} parcelas (ids ${PARCELA_IDS.join(',')}) da cliente_id=${CLIENTE_ID}.`);
  return { apagado: PARCELA_IDS.length };
}

module.exports = { cancelarParcelasKamila };
