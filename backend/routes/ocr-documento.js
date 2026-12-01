const router          = require('express').Router();
const multer           = require('multer');
const auth             = require('../middleware/auth');
const { pdfParaImagensPng } = require('../lib/pdfToImages');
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
  if (!process.env.GROQ_API_KEY) return res.status(500).json({ erro: 'GROQ_API_KEY não configurada' });

  try {
    const isPdf = req.file.mimetype === 'application/pdf';
    // Máx. 2 páginas — a "qualificação das partes" e a cláusula de pagamento
    // de um contrato quase sempre estão nas 2 primeiras páginas, e cada
    // página soma bastante no limite de tokens/minuto da Groq (8000 TPM).
    const paginas = isPdf
      ? (await pdfParaImagensPng(req.file.buffer, 2)).map(buf => ({ buf, mime: 'image/png' }))
      : [{ buf: req.file.buffer, mime: req.file.mimetype }];

    const dados = await extrairDadosDocumento(paginas);
    res.json({ ok: true, dados });
  } catch (e) {
    console.error('[ocr-documento]', e.message);
    if (e.raw) return res.status(422).json({ erro: e.message, raw: e.raw });
    if (e.status === 413 || e.status === 429) {
      return res.status(429).json({ erro: 'Limite de uso da IA atingido no momento. Aguarde alguns minutos e tente novamente.' });
    }
    res.status(500).json({ erro: e.message });
  }
});

module.exports = router;
