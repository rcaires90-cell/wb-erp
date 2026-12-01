// Integração com o Google Drive via a MESMA conta de serviço já usada pelo
// Google Agenda (lib/googleCalendar.js) — mesmo padrão de auth (JWT assinado
// com crypto do Node, sem dependência extra), só muda o escopo e a API.
//
// Variável de ambiente (Railway): GOOGLE_SERVICE_ACCOUNT_JSON (já existe).
// As pastas do Drive que este módulo acessa precisam estar compartilhadas
// com o e-mail dessa conta de serviço (client_email do JSON) com permissão
// de Editor — ver docs/CADASTRO-AUTOMATICO-DRIVE.md.
// Sem a variável, tudo aqui vira no-op — o sistema funciona igual sem Google.
const crypto = require('crypto');
const https  = require('https');

let _cred = undefined;
function credenciais() {
  if (_cred !== undefined) return _cred;
  _cred = null;
  const raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  if (raw) {
    try {
      const j = JSON.parse(raw);
      if (j.client_email && j.private_key) _cred = { email: j.client_email, key: j.private_key.replace(/\\n/g, '\n') };
    } catch (e) { console.error('[googleDrive] GOOGLE_SERVICE_ACCOUNT_JSON inválido:', e.message); }
  }
  return _cred;
}
const ativo = () => !!credenciais();

const b64url = (b) => Buffer.from(b).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');

function req(method, path, { headers = {}, body, binary = false } = {}) {
  return new Promise((resolve, reject) => {
    const data = body == null ? null : (typeof body === 'string' ? body : JSON.stringify(body));
    const r = https.request({
      method, host: 'www.googleapis.com', path,
      headers: {
        ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}),
        ...(typeof body === 'string' || body == null ? {} : { 'Content-Type': 'application/json' }),
        ...headers,
      },
    }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        if (res.statusCode >= 200 && res.statusCode < 300) {
          if (binary) return resolve(buf);
          let j = null; try { j = buf.length ? JSON.parse(buf.toString('utf-8')) : null; } catch {}
          resolve(j);
        } else {
          let j = null; try { j = JSON.parse(buf.toString('utf-8')); } catch {}
          const e = new Error(`Drive ${res.statusCode}: ${j?.error?.message || buf.toString('utf-8').slice(0, 200)}`);
          e.status = res.statusCode;
          reject(e);
        }
      });
    });
    r.on('error', reject);
    r.setTimeout(20000, () => r.destroy(new Error('Drive: timeout')));
    if (data) r.write(data);
    r.end();
  });
}

let _token = null, _tokenExp = 0;
async function accessToken() {
  if (_token && Date.now() < _tokenExp - 60000) return _token;
  const c = credenciais();
  const agora = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = b64url(JSON.stringify({
    iss: c.email, scope: 'https://www.googleapis.com/auth/drive',
    aud: 'https://oauth2.googleapis.com/token', iat: agora, exp: agora + 3600,
  }));
  const assinatura = b64url(crypto.sign('RSA-SHA256', Buffer.from(`${header}.${claim}`), c.key));
  const j = await new Promise((resolve, reject) => {
    const body = `grant_type=${encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer')}&assertion=${header}.${claim}.${assinatura}`;
    const r = https.request({
      method: 'POST', host: 'oauth2.googleapis.com', path: '/token',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) },
    }, (res) => {
      let out = '';
      res.on('data', c2 => out += c2);
      res.on('end', () => {
        let parsed = null; try { parsed = JSON.parse(out); } catch {}
        if (res.statusCode >= 200 && res.statusCode < 300) resolve(parsed);
        else reject(new Error(`Google token ${res.statusCode}: ${parsed?.error_description || out.slice(0, 200)}`));
      });
    });
    r.on('error', reject);
    r.write(body);
    r.end();
  });
  _token = j.access_token; _tokenExp = Date.now() + (j.expires_in || 3600) * 1000;
  return _token;
}

async function api(method, path, opts = {}) {
  const t = await accessToken();
  return req(method, path, { ...opts, headers: { Authorization: `Bearer ${t}`, ...(opts.headers || {}) } });
}

// Lista subpastas diretas de um folderId (não-recursivo).
async function listarSubpastas(folderId) {
  if (!ativo()) return [];
  const q = encodeURIComponent(`'${folderId}' in parents and mimeType = 'application/vnd.google-apps.folder' and trashed = false`);
  const j = await api('GET', `/drive/v3/files?q=${q}&fields=files(id,name,createdTime)&pageSize=1000`);
  return j?.files || [];
}

// Lista arquivos (não-pastas, não-nativos do Google) diretos de um folderId.
// Docs/Sheets/Slides/Forms nativos não têm conteúdo binário pra baixar
// (dariam 403 em baixarArquivo) e não são o que se espera encontrar numa
// pasta de documento de cliente — já ficam fora da listagem.
async function listarArquivos(folderId) {
  if (!ativo()) return [];
  const q = encodeURIComponent(
    `'${folderId}' in parents and mimeType != 'application/vnd.google-apps.folder' ` +
    `and not mimeType contains 'application/vnd.google-apps' and trashed = false`
  );
  const j = await api('GET', `/drive/v3/files?q=${q}&fields=files(id,name,mimeType,createdTime)&pageSize=1000`);
  return j?.files || [];
}

// Baixa o conteúdo binário de um arquivo (imagem/PDF). Não tenta exportar
// Google Docs/Sheets/Slides nativos — isso não é esperado nessas pastas de
// cliente (fotos de documento, PDFs), e exportar exigiria outro endpoint.
async function baixarArquivo(fileId) {
  return api('GET', `/drive/v3/files/${fileId}?alt=media`, { binary: true });
}

async function metadataArquivo(fileId) {
  return api('GET', `/drive/v3/files/${fileId}?fields=id,name,mimeType,parents`);
}

module.exports = { ativo, listarSubpastas, listarArquivos, baixarArquivo, metadataArquivo };
