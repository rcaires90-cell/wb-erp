const router          = require('express').Router();
const multer           = require('multer');
const auth             = require('../middleware/auth');
const { extrairDadosDocumento } = require('../lib/ocrDocumento');

router.use(auth);

const upload = multer({
  storage: multer.memoryStorage(),
  limits:  { fileSize: 15 * 1024 * 1024 }, // 15 MB
  fileFilter: (_, file, cb) => {
    if (!file.mimetype.startsWith('image/') && file.mimetype !== 'application/pdf') {
      return cb(new Error('Apenas imagens ou PDF'));
    }
    cb(null, true);
  },
});

router.post('/', upload.single('imagem'), async (req, res) => {
  if (!req.file) return res.status(400).json({ erro: 'Arquivo obrigatório (imagem ou PDF)' });
  if (!process.env.ANTHROPIC_API_KEY) return res.status(500).json({ erro: 'ANTHROPIC_API_KEY não configurada' });

  try {
    // Claude lê PDF nativamente — não precisa mais converter página em
    // imagem antes (era necessário só na Groq).
    const dados = await extrairDadosDocumento([{ buf: req.file.buffer, mime: req.file.mimetype }]);
    res.json({ ok: true, dados });
  } catch (e) {
    console.error('[ocr-documento]', e.message);
    if (e.raw) return res.status(422).json({ erro: e.message, raw: e.raw });
    if (e.status === 429) {
      return res.status(429).json({ erro: 'Limite de uso da IA atingido no momento. Aguarde alguns minutos e tente novamente.' });
    }
    res.status(500).json({ erro: e.message });
  }
});

module.exports = router;
