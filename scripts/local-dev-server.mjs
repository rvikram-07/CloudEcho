/**
 * CloudEcho Lightweight Local Development Server
 *
 * Why this exists:
 * On Windows machines where Application Control blocks `workerd.exe`, this server lets
 * you run and test the EXACT unmodified Cloudflare Worker (`worker/src/index.js`) and
 * real D1 SQL schema (`worker/migrations/0001_init.sql`) locally using Node.js 24's
 * built-in `node:http` and `node:sqlite` (zero external dependencies, persistent SQLite file).
 *
 * Usage:
 *   node scripts/local-dev-server.mjs
 *
 * Optional environment variables:
 *   PORT=8788
 *   INCOMPLETE_TIMEOUT_SECONDS=30
 *   INGEST_API_KEY=your-local-secret
 *   DEMO_RATE_LIMIT_PER_MIN=60
 */

import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import http from 'node:http';
import { dirname, extname, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import worker from '../worker/src/index.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = resolve(__dirname, '..');
const FRONTEND_DIR = resolve(ROOT_DIR, 'frontend');
const MIGRATION_PATH = resolve(ROOT_DIR, 'worker/migrations/0001_init.sql');
const DATA_DIR = resolve(ROOT_DIR, '.local-data');
const DB_PATH = resolve(DATA_DIR, 'cloudecho-local.sqlite');

const PORT = Number.parseInt(process.env.PORT || '8788', 10);
const HOST = process.env.HOST || '127.0.0.1';

const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
});

/**
 * Minimal Cloudflare D1-compatible adapter backed by a persistent SQLite file.
 */
function createPersistentD1Adapter(dbPath, migrationSql) {
  mkdirSync(dirname(dbPath), { recursive: true });
  const sqlite = new DatabaseSync(dbPath);
  sqlite.exec('PRAGMA journal_mode = WAL;');
  sqlite.exec('PRAGMA foreign_keys = ON;');
  sqlite.exec(migrationSql);

  function makePrepared(sql, boundValues = []) {
    return {
      bind(...args) {
        return makePrepared(sql, args);
      },
      async first() {
        const stmt = sqlite.prepare(sql);
        const row = stmt.get(...boundValues);
        return row ?? null;
      },
      async all() {
        const stmt = sqlite.prepare(sql);
        const results = stmt.all(...boundValues);
        return { success: true, results };
      },
      async run() {
        const stmt = sqlite.prepare(sql);
        const info = stmt.run(...boundValues);
        return { success: true, meta: { changes: Number(info.changes ?? 0) } };
      },
      _execSync() {
        const stmt = sqlite.prepare(sql);
        if (/RETURNING/i.test(sql) || /^\s*SELECT/i.test(sql)) {
          const results = stmt.all(...boundValues);
          return { success: true, results, meta: { changes: results.length } };
        }
        const info = stmt.run(...boundValues);
        return { success: true, results: [], meta: { changes: Number(info.changes ?? 0) } };
      },
    };
  }

  return {
    sqlite,
    db: {
      prepare(sql) {
        return makePrepared(sql);
      },
      async batch(statements) {
        sqlite.exec('BEGIN IMMEDIATE');
        try {
          const outputs = statements.map((s) => s._execSync());
          sqlite.exec('COMMIT');
          return outputs;
        } catch (err) {
          sqlite.exec('ROLLBACK');
          throw err;
        }
      },
    },
  };
}

function readNodeRequestBody(req) {
  return new Promise((resolveBody, rejectBody) => {
    const chunks = [];
    let total = 0;
    const hardCap = 256 * 1024; // 256 KB safety cap before Worker validates 16 KB / 128 KB
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > hardCap) {
        chunks.length = 0;
        resolveBody(Buffer.alloc(hardCap + 1)); // triggers Worker 413 response cleanly
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolveBody(Buffer.concat(chunks)));
    req.on('error', rejectBody);
  });
}

function serveStaticFile(urlPath, res) {
  let cleanPath = decodeURIComponent(urlPath.split('?')[0]);
  if (cleanPath === '/favicon.ico') {
    cleanPath = '/favicon.svg';
  } else if (cleanPath === '/' || cleanPath === '') {
    cleanPath = '/index.html';
  } else if (cleanPath.endsWith('/')) {
    cleanPath += 'index.html';
  }

  const candidate = resolve(FRONTEND_DIR, `.${cleanPath}`);
  // Block path traversal outside frontend/
  if (!candidate.startsWith(FRONTEND_DIR + sep) && candidate !== FRONTEND_DIR) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  let filePath = candidate;
  if (existsSync(filePath) && statSync(filePath).isDirectory()) {
    // Redirect /dashboard -> /dashboard/ so relative asset URLs resolve accurately
    if (!urlPath.split('?')[0].endsWith('/')) {
      res.writeHead(302, { Location: `${urlPath.split('?')[0]}/` });
      res.end();
      return;
    }
    filePath = resolve(filePath, 'index.html');
  }

  if (!existsSync(filePath) || !statSync(filePath).isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }

  const ext = extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const content = readFileSync(filePath);
  res.writeHead(200, {
    'Content-Type': contentType,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-cache',
  });
  res.end(content);
}

const migrationSql = readFileSync(MIGRATION_PATH, 'utf8');
const { db, sqlite } = createPersistentD1Adapter(DB_PATH, migrationSql);

const workerEnv = {
  DB: db,
  ENVIRONMENT: 'local-node-sqlite',
  ALLOWED_ORIGINS: process.env.ALLOWED_ORIGINS || `http://localhost:${PORT},http://127.0.0.1:${PORT}`,
  INCOMPLETE_TIMEOUT_SECONDS: process.env.INCOMPLETE_TIMEOUT_SECONDS || '30',
  ALLOW_DEMO_INGEST: process.env.ALLOW_DEMO_INGEST || 'true',
  DEMO_RATE_LIMIT_PER_MIN: process.env.DEMO_RATE_LIMIT_PER_MIN || '60',
  DEMO_GLOBAL_RATE_LIMIT_PER_MIN: process.env.DEMO_GLOBAL_RATE_LIMIT_PER_MIN || '240',
  ...(process.env.INGEST_API_KEY ? { INGEST_API_KEY: process.env.INGEST_API_KEY } : {}),
};

const server = http.createServer(async (req, res) => {
  try {
    const reqUrl = req.url || '/';
    const parsedUrl = new URL(reqUrl, `http://${HOST}:${PORT}`);

    // Proxy all /api/* requests directly into the unmodified Cloudflare Worker code
    if (parsedUrl.pathname.startsWith('/api/')) {
      const headers = new Headers();
      for (const [key, value] of Object.entries(req.headers)) {
        if (value === undefined) continue;
        headers.set(key, Array.isArray(value) ? value.join(', ') : value);
      }
      if (!headers.has('CF-Connecting-IP') && req.socket?.remoteAddress) {
        headers.set('CF-Connecting-IP', req.socket.remoteAddress);
      }

      const method = (req.method || 'GET').toUpperCase();
      const hasBody = method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS';
      const body = hasBody ? await readNodeRequestBody(req) : undefined;

      const fetchReq = new Request(parsedUrl.toString(), {
        method,
        headers,
        body: body && body.length > 0 ? body : undefined,
      });

      const workerRes = await worker.fetch(fetchReq, workerEnv);
      const resHeaders = {};
      workerRes.headers.forEach((value, key) => {
        resHeaders[key] = value;
      });
      res.writeHead(workerRes.status, resHeaders);
      const buf = Buffer.from(await workerRes.arrayBuffer());
      res.end(buf);
      return;
    }

    serveStaticFile(reqUrl, res);
  } catch (err) {
    console.error('[local-dev-server] Error:', err?.message || err);
    res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: { code: 'LOCAL_SERVER_ERROR', message: 'Local server error.' } }));
  }
});

server.listen(PORT, HOST, () => {
  console.log('\n======================================================');
  console.log('  CloudEcho Local Development Server (Node + SQLite)  ');
  console.log('======================================================');
  console.log(`  Portal      : http://localhost:${PORT}/`);
  console.log(`  Dashboard   : http://localhost:${PORT}/dashboard/`);
  console.log(`  DocuFlow App: http://localhost:${PORT}/sample-app/`);
  console.log(`  API Health  : http://localhost:${PORT}/api/health`);
  console.log(`  SQLite DB   : ${DB_PATH}`);
  console.log(`  Timeout     : ${workerEnv.INCOMPLETE_TIMEOUT_SECONDS}s`);
  console.log('======================================================\n');
});

function shutdown() {
  server.close(() => {
    sqlite.close();
    process.exit(0);
  });
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
