// Endpoint /metrics untuk Prometheus, ditulis tanpa library tambahan.
// Format teks mengikuti "Prometheus exposition format" versi 0.0.4.
const { pool } = require('./db');

const BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5];
const requests = new Map(); // jumlah request per method/route/status
const durations = new Map(); // histogram durasi per method/route
const startTime = Date.now() / 1000;

function escapeLabel(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}

function labelText(labels) {
  const parts = Object.entries(labels).map(([k, v]) => `${k}="${escapeLabel(v)}"`);
  return parts.length ? `{${parts.join(',')}}` : '';
}

// Nama route dipakai sebagai label (misal /api/notes/:id), bukan URL asli,
// supaya jumlah deret waktu di Prometheus tetap kecil.
function routeOf(req) {
  if (req.route && req.route.path) return (req.baseUrl || '') + req.route.path;
  return 'lainnya';
}

function middleware(req, res, next) {
  if (req.path === '/metrics') return next();
  const start = process.hrtime.bigint();
  res.on('finish', () => {
    const seconds = Number(process.hrtime.bigint() - start) / 1e9;
    const route = routeOf(req);

    const reqLabels = { method: req.method, route, status: String(res.statusCode) };
    const reqKey = labelText(reqLabels);
    requests.set(reqKey, (requests.get(reqKey) || 0) + 1);

    const durKey = labelText({ method: req.method, route });
    let h = durations.get(durKey);
    if (!h) {
      h = { labels: { method: req.method, route }, counts: BUCKETS.map(() => 0), sum: 0, count: 0 };
      durations.set(durKey, h);
    }
    BUCKETS.forEach((b, i) => { if (seconds <= b) h.counts[i] += 1; });
    h.sum += seconds;
    h.count += 1;
  });
  next();
}

async function dbGauge(sql) {
  try {
    const [rows] = await pool.query(sql);
    return Number(rows[0].total);
  } catch {
    return NaN;
  }
}

async function render() {
  const lines = [];

  lines.push('# HELP http_requests_total Jumlah request HTTP yang dilayani backend.');
  lines.push('# TYPE http_requests_total counter');
  for (const [key, value] of requests) lines.push(`http_requests_total${key} ${value}`);

  lines.push('# HELP http_request_duration_seconds Lama backend memproses request.');
  lines.push('# TYPE http_request_duration_seconds histogram');
  for (const h of durations.values()) {
    BUCKETS.forEach((b, i) => {
      lines.push(`http_request_duration_seconds_bucket${labelText({ ...h.labels, le: String(b) })} ${h.counts[i]}`);
    });
    lines.push(`http_request_duration_seconds_bucket${labelText({ ...h.labels, le: '+Inf' })} ${h.count}`);
    lines.push(`http_request_duration_seconds_sum${labelText(h.labels)} ${h.sum}`);
    lines.push(`http_request_duration_seconds_count${labelText(h.labels)} ${h.count}`);
  }

  const mem = process.memoryUsage();
  const cpu = process.cpuUsage();
  lines.push('# HELP process_resident_memory_bytes Memori yang dipakai proses Node.js.');
  lines.push('# TYPE process_resident_memory_bytes gauge');
  lines.push(`process_resident_memory_bytes ${mem.rss}`);
  lines.push('# HELP nodejs_heap_used_bytes Heap JavaScript yang terpakai.');
  lines.push('# TYPE nodejs_heap_used_bytes gauge');
  lines.push(`nodejs_heap_used_bytes ${mem.heapUsed}`);
  lines.push('# HELP process_cpu_seconds_total Total waktu CPU proses (user + system).');
  lines.push('# TYPE process_cpu_seconds_total counter');
  lines.push(`process_cpu_seconds_total ${(cpu.user + cpu.system) / 1e6}`);
  lines.push('# HELP process_start_time_seconds Waktu proses mulai (detik sejak epoch).');
  lines.push('# TYPE process_start_time_seconds gauge');
  lines.push(`process_start_time_seconds ${startTime}`);

  const notes = await dbGauge('SELECT COUNT(*) AS total FROM notes');
  const users = await dbGauge('SELECT COUNT(*) AS total FROM users');
  lines.push('# HELP keluhkesah_notes Jumlah cerita yang tersimpan di database.');
  lines.push('# TYPE keluhkesah_notes gauge');
  lines.push(`keluhkesah_notes ${notes}`);
  lines.push('# HELP keluhkesah_users Jumlah akun pengguna di database.');
  lines.push('# TYPE keluhkesah_users gauge');
  lines.push(`keluhkesah_users ${users}`);

  return lines.join('\n') + '\n';
}

async function handler(req, res, next) {
  try {
    res.set('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
    res.send(await render());
  } catch (err) { next(err); }
}

module.exports = { middleware, handler, render };
