// Lembretes da aba "Notas & Lembretes" do cliente (pedido do usuário em
// 2026-12-03): todo lembrete manda e-mail pra equipe (sempre, mesmo sem a
// Cristiane configurada) e pra Cristiane também, quando o e-mail dela
// estiver salvo em config_sistema (chave 'email_cristiane').
const db = require('../db');
const { sendEmail } = require('./email');

const EQUIPE_EMAIL = process.env.EQUIPE_EMAIL || 'wbassessoria.contato@gmail.com';

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
}

async function emailCristiane() {
  const [[row]] = await db.query("SELECT valor FROM config_sistema WHERE chave = 'email_cristiane'");
  return row?.valor?.trim() || null;
}

// Roda no cron (a cada 15min) e também pode ser chamado manualmente. Nunca
// lança erro — um e-mail falho não pode travar o cron nem deixar os outros
// lembretes pendentes sem serem processados.
async function enviarLembretesPendentes() {
  const [pendentes] = await db.query(
    `SELECT l.id, l.texto, l.data_hora, c.nome AS cliente_nome
     FROM lembretes_cliente l JOIN clientes c ON c.id = l.cliente_id
     WHERE l.enviado = 0 AND l.concluido = 0 AND l.data_hora <= NOW()`
  );
  if (!pendentes.length) return { enviados: 0 };

  const cristiane = await emailCristiane();
  const destinatarios = [EQUIPE_EMAIL, cristiane].filter(Boolean);

  for (const l of pendentes) {
    const html = `<div style="font-family:Arial,sans-serif;max-width:520px;padding:24px;background:#f9f9f9;border-radius:8px">
      <h2 style="color:#c9a84c;margin-top:0">WB Assessoria — Lembrete</h2>
      <p><b>Cliente:</b> ${esc(l.cliente_nome)}</p>
      <div style="background:#fff;border:1px solid #ddd;border-radius:6px;padding:14px;margin:14px 0;white-space:pre-wrap;font-size:0.95rem">${esc(l.texto)}</div>
    </div>`;
    for (const dest of destinatarios) {
      await sendEmail(dest, `⏰ Lembrete — ${l.cliente_nome}`, html)
        .catch(e => console.error('[lembretes] e-mail:', e.message));
    }
    await db.query('UPDATE lembretes_cliente SET enviado = 1, enviado_em = NOW() WHERE id = ?', [l.id]);
  }
  return { enviados: pendentes.length };
}

module.exports = { enviarLembretesPendentes, emailCristiane, EQUIPE_EMAIL };
