const express = require('express');
const multer = require('multer');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { ensureBookParsed, getFileId } = require('./lib/parser');

const app = express();
const PORT = process.env.PORT || 3000;
const ROOT_DIR = __dirname;
const DATA_DIR = process.env.DATA_DIR || ROOT_DIR;
const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
const CACHE_DIR = path.join(DATA_DIR, 'cache');
const APP_PASSWORD = process.env.APP_PASSWORD || '';
const SESSION_SECRET = process.env.SESSION_SECRET || '';

if (process.env.NODE_ENV === 'production' && (!APP_PASSWORD || !SESSION_SECRET)) {
  throw new Error('Production requires APP_PASSWORD and SESSION_SECRET environment variables.');
}

fs.mkdirSync(UPLOADS_DIR, { recursive: true });
fs.mkdirSync(CACHE_DIR, { recursive: true });

function sessionSignature(expiresAt) {
  return crypto.createHmac('sha256', SESSION_SECRET).update(String(expiresAt)).digest('base64url');
}

function hasValidSession(req) {
  if (!APP_PASSWORD || !SESSION_SECRET) return process.env.NODE_ENV !== 'production';
  const token = (req.headers.cookie || '').split(';').map((part) => part.trim())
    .find((part) => part.startsWith('softpage_session='))?.slice('softpage_session='.length);
  if (!token) return false;
  const [expiresAt, signature] = token.split('.');
  if (!/^\d+$/.test(expiresAt || '') || Number(expiresAt) < Date.now() || !signature) return false;
  const expected = Buffer.from(sessionSignature(expiresAt));
  const actual = Buffer.from(signature);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

app.use(express.urlencoded({ extended: false, limit: '2kb' }));
const loginAttempts = new Map();
app.get('/login', (req, res) => {
  res.set('Cache-Control', 'no-store').sendFile(path.join(ROOT_DIR, 'public', 'login.html'));
});
app.post('/auth/login', (req, res) => {
  const now = Date.now();
  const attempt = loginAttempts.get(req.ip);
  if (attempt && now - attempt.startedAt < 15 * 60 * 1000 && attempt.count >= 10) {
    return res.status(429).send('Demasiados intentos. Espera 15 minutos e inténtalo de nuevo.');
  }
  const submitted = crypto.createHash('sha256').update(String(req.body.password || '')).digest();
  const expected = crypto.createHash('sha256').update(APP_PASSWORD).digest();
  if (!APP_PASSWORD || !SESSION_SECRET || !crypto.timingSafeEqual(submitted, expected)) {
    if (!attempt || now - attempt.startedAt >= 15 * 60 * 1000) loginAttempts.set(req.ip, { startedAt: now, count: 1 });
    else loginAttempts.set(req.ip, { ...attempt, count: attempt.count + 1 });
    return res.redirect(303, '/login?error=1');
  }
  loginAttempts.delete(req.ip);
  const expiresAt = Date.now() + 30 * 24 * 60 * 60 * 1000;
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.set('Set-Cookie', `softpage_session=${expiresAt}.${sessionSignature(expiresAt)}; Max-Age=2592000; Path=/; HttpOnly; SameSite=Strict${secure}`);
  res.redirect(303, '/');
});
app.use((req, res, next) => {
  if (hasValidSession(req)) return next();
  if (req.path.startsWith('/api/')) return res.status(401).json({ error: 'Inicia sesión para continuar.' });
  return res.redirect(303, '/login');
});

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOADS_DIR),
  filename: (req, file, cb) => {
    const safeName = Buffer.from(file.originalname, 'latin1').toString('utf8').replace(/[<>:"/\\|?*]/g, '_');
    cb(null, safeName);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 150 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (ext === '.pdf' || ext === '.docx') return cb(null, true);
    cb(new Error('Solo se permiten archivos .pdf o .docx'));
  },
});

app.use(express.static(path.join(ROOT_DIR, 'public')));
app.use('/pdfjs', express.static(path.join(ROOT_DIR, 'node_modules', 'pdfjs-dist', 'legacy', 'build')));

function discoverBookFiles() {
  const dirs = [ROOT_DIR, UPLOADS_DIR];
  const files = [];
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (ext === '.pdf' || ext === '.docx') {
        const fullPath = path.join(dir, entry.name);
        files.push({ id: getFileId(fullPath), path: fullPath, name: entry.name, ext: ext.slice(1) });
      }
    }
  }
  return files;
}

const parsingInFlight = new Map();

async function getOrParseBook(bookFile) {
  if (parsingInFlight.has(bookFile.id)) {
    return parsingInFlight.get(bookFile.id);
  }
  const p = ensureBookParsed(bookFile.path, CACHE_DIR).finally(() => {
    parsingInFlight.delete(bookFile.id);
  });
  parsingInFlight.set(bookFile.id, p);
  return p;
}

app.get('/api/books', async (req, res) => {
  try {
    const files = discoverBookFiles();
    const list = [];
    for (const f of files) {
      const metaPath = path.join(CACHE_DIR, f.id, 'meta.json');
      let meta = null;
      if (fs.existsSync(metaPath)) {
        meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      }
      const stat = fs.statSync(f.path);
      list.push({
        id: f.id,
        filename: f.name,
        title: meta?.title || path.basename(f.name, path.extname(f.name)),
        type: f.ext,
        numPages: meta?.numPages || null,
        numChapters: meta?.numChapters || null,
        hasCover: Boolean(meta?.cover),
        parsed: Boolean(meta),
        addedAt: stat.birthtimeMs || stat.mtimeMs,
      });
    }
    list.sort((a, b) => b.addedAt - a.addedAt);
    res.json({ books: list });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/upload', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No se recibió archivo' });
    const id = getFileId(req.file.path);
    const { meta } = await getOrParseBook({ id, path: req.file.path });
    res.json({ id, meta });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/books/:id', (req, res) => {
  try {
    const bookFile = discoverBookFiles().find((f) => f.id === req.params.id);
    if (!bookFile) return res.status(404).json({ error: 'Libro no encontrado' });
    if (fs.existsSync(bookFile.path)) fs.unlinkSync(bookFile.path);
    const bookCacheDir = path.join(CACHE_DIR, bookFile.id);
    if (fs.existsSync(bookCacheDir)) fs.rmSync(bookCacheDir, { recursive: true, force: true });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/books/:id/meta', async (req, res) => {
  try {
    const bookFile = discoverBookFiles().find((f) => f.id === req.params.id);
    if (!bookFile) return res.status(404).json({ error: 'Libro no encontrado' });
    const { meta } = await getOrParseBook(bookFile);
    res.json({ id: bookFile.id, ...meta });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/books/:id/chapter/:idx', async (req, res) => {
  try {
    const bookFile = discoverBookFiles().find((f) => f.id === req.params.id);
    if (!bookFile) return res.status(404).json({ error: 'Libro no encontrado' });
    await getOrParseBook(bookFile);
    const chapterPath = path.join(CACHE_DIR, bookFile.id, `chapter_${Number(req.params.idx)}.json`);
    if (!fs.existsSync(chapterPath)) return res.status(404).json({ error: 'Capítulo no encontrado' });
    res.sendFile(chapterPath, { dotfiles: 'allow' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/books/:id/cover', (req, res) => {
  const coverPath = path.join(CACHE_DIR, req.params.id, 'cover.png');
  if (!fs.existsSync(coverPath)) return res.status(404).end();
  res.sendFile(coverPath, { dotfiles: 'allow' });
});

app.get('/api/books/:id/raw', (req, res) => {
  const bookFile = discoverBookFiles().find((f) => f.id === req.params.id);
  if (!bookFile) return res.status(404).json({ error: 'Archivo no encontrado' });
  res.sendFile(bookFile.path);
});

app.get('/api/books/:id/search', async (req, res) => {
  try {
    const q = String(req.query.q || '').trim().toLowerCase();
    if (q.length < 2) return res.json({ results: [] });

    const bookFile = discoverBookFiles().find((f) => f.id === req.params.id);
    if (!bookFile) return res.status(404).json({ error: 'Libro no encontrado' });
    const { meta } = await getOrParseBook(bookFile);

    const results = [];
    for (const ch of meta.chapters) {
      const chapterPath = path.join(CACHE_DIR, bookFile.id, `chapter_${ch.index}.json`);
      if (!fs.existsSync(chapterPath)) continue;
      const data = JSON.parse(fs.readFileSync(chapterPath, 'utf8'));
      for (const page of data.pages) {
        const plain = page.html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
        const pos = plain.toLowerCase().indexOf(q);
        if (pos !== -1) {
          const start = Math.max(0, pos - 45);
          const end = Math.min(plain.length, pos + q.length + 65);
          results.push({
            chapterIndex: ch.index,
            chapterTitle: ch.title,
            pageNumber: page.pageNumber,
            snippet: (start > 0 ? '…' : '') + plain.slice(start, end) + (end < plain.length ? '…' : ''),
          });
          if (results.length >= 40) break;
        }
      }
      if (results.length >= 40) break;
    }
    res.json({ results });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

function getLocalIps() {
  const nets = os.networkInterfaces();
  const ips = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name]) {
      if (net.family === 'IPv4' && !net.internal) ips.push(net.address);
    }
  }
  return ips;
}

app.listen(PORT, '0.0.0.0', async () => {
  console.log(`SoftPage Web Reader running at http://localhost:${PORT}`);
  for (const ip of getLocalIps()) {
    console.log(`iPhone / LAN URL: http://${ip}:${PORT}`);
  }
  // Pre-parse books in workspace so the first load is instant
  for (const f of discoverBookFiles()) {
    try {
      const start = Date.now();
      const { meta } = await getOrParseBook(f);
      console.log(`Ready: "${meta.title}" (${meta.numPages} págs, ${meta.numChapters} capítulos) in ${Date.now() - start}ms`);
    } catch (e) {
      console.error(`Failed to pre-parse ${f.name}:`, e.message);
    }
  }
});
