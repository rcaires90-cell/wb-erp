const router = require('express').Router();
const db     = require('../db');
const auth   = require('../middleware/auth');
const { enviarLembretesPendentes } = require('../lib/lembretes');

router.use(auth);

// ── GET /api/lembretes/:clienteId ─────────────────
router.get('/:clienteId', async (req, res) => {
  try {
    const cid = parseInt(req.params.clienteId);
    if (isNaN(cid)) return res.status(400).json({ erro: 'clienteId inválido' });
    const [rows] = await db.query(
      'SELECT * FROM lembretes_cliente WHERE cliente_id = ? ORDER BY concluido ASC, data_hora ASC',
      [cid]
    );
    res.json(rows);
  } catch (e) {
    res.status(500).json({ erro: e.message });
  }
});

// ── POST /api/lembretes ───────────────────────────
router.post('/', async (req, res) => {
  try {
    const { cliente_id, texto, data_hora } = req.body;
    if (!cliente_id || !texto?.trim() || !data_hora) {
      return res.status(400).json({ erro: 'cliente_id, texto e data_hora são obrigatórios' });
    }
    const [r] = await db.query(
      'INSERT INTO lembretes_cliente (cliente_id, texto, data_hora, autor) VALUES (?,?,?,?)',
      [parseInt(cliente_id), texto.trim(), data_hora, req.user.nome]
    );
    const [[novo]] = await db.query('SELECT * FROM lembretes_cliente WHERE id = ?', [r.insertId]);
    res.status(201).json(novo);
  } catch (e) {
    res.status(500).json({ erro: e.message });
  }
});

// ── PATCH /api/lembretes/:id ──────────────────────
router.patch('/:id', async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    if (isNaN(id)) return res.status(400).json({ erro: 'ID inválido' });
    const { texto, data_hora, concluido } = req.body;
    const sets = []; const params = [];
    if (texto !== undefined)     { sets.push('texto=?');     params.push(texto); }
    if (data_hora !== undefined) { sets.push('data_hora=?'); params.push(data_hora); }
    if (concluido !== undefined) { sets.push('concluido=?'); params.push(concluido ? 1 : 0); }
    if (!sets.length) return res.status(400).json({ erro: 'Nada para atualizar' });
    params.push(id);
    await db.query(`UPDATE lembretes_cliente SET ${sets.join(', ')} WHERE id = ?`, params);
    const [[up]] = await db.query('SELECT * FROM lembretes_cliente WHERE id = ?', [id]);
    if (!up) return res.status(404).json({ erro: 'Lembrete não encontrado' });
    res.json(up);
  } catch (e) {
    res.status(500).json({ erro: e.message });
  }
});

// ── DELETE /api/lembretes/:id ─────────────────────
router.delete('/:id', async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    if (isNaN(id)) return res.status(400).json({ erro: 'ID inválido' });
    await db.query('DELETE FROM lembretes_cliente WHERE id = ?', [id]);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ erro: e.message });
  }
});

// ── POST /api/lembretes/disparar-agora — manual, igual às outras notificações
router.post('/disparar-agora', async (_req, res) => {
  try {
    const r = await enviarLembretesPendentes();
    res.json({ ok: true, ...r });
  } catch (e) {
    res.status(500).json({ erro: e.message });
  }
});

module.exports = router;
