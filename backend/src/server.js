const express = require('express');
const { pool, waitForDb } = require('./db');
const { registerHandler, loginHandler, requireAuth } = require('./auth');
const metrics = require('./metrics');

const app = express();
const PORT = Number(process.env.PORT || 3000);

app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));
app.use(metrics.middleware);

// --- Endpoint untuk Kubernetes dan Prometheus (tidak lewat Nginx) ---
// Liveness: proses Node hidup, tanpa cek database
app.get('/healthz', (req, res) => res.json({ status: 'ok' }));
// Metrik format Prometheus
app.get('/metrics', metrics.handler);

// --- Endpoint publik ---
app.get('/api/health', async (req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ status: 'ok', db: 'up' });
  } catch {
    res.status(503).json({ status: 'error', db: 'down' });
  }
});
app.post('/api/auth/register', registerHandler);
app.post('/api/auth/login', loginHandler);

// --- Semua endpoint di bawah ini wajib login ---
app.use('/api', requireAuth);
app.get('/api/auth/me', (req, res) => res.json(req.user));
app.use('/api/notes', require('./routes/notes'));
app.use('/api/daily-notes', require('./routes/dailyNotes'));
app.use('/api/private-notes', require('./routes/privateNotes'));

app.use('/api', (req, res) => res.status(404).json({ error: 'Endpoint tidak ditemukan' }));

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error('[error]', err);
  res.status(500).json({ error: 'Terjadi kesalahan pada server' });
});

let server;
waitForDb()
  .then(() => {
    server = app.listen(PORT, () => console.log(`[api] berjalan di port ${PORT}`));
  })
  .catch((err) => {
    console.error(err.message);
    process.exit(1);
  });

// Graceful shutdown: saat Kubernetes/Docker mengirim SIGTERM (rolling update,
// scale down, docker stop), selesaikan request yang sedang berjalan dulu.
function shutdown(signal) {
  console.log(`[api] menerima ${signal}, berhenti dengan rapi...`);
  const done = () => pool.end().finally(() => process.exit(0));
  if (server) server.close(done); else done();
  setTimeout(() => process.exit(0), 10000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
