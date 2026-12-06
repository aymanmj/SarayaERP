'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { URL } = require('node:url');
const { EDITIONS, SYSTEM_FEATURES } = require('./catalog.cjs');
const {
  ensureRsaKeyPair,
  signSessionToken,
  verifySessionToken,
} = require('./crypto.cjs');
const { ControlPlaneStore } = require('./db.cjs');

const CONTROL_PLANE_ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(CONTROL_PLANE_ROOT, 'public');
const COOKIE_NAME = 'saraya_vendor_session';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'",
    ...extraHeaders,
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 256 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Request payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON request body'));
      }
    });
    req.on('error', reject);
  });
}

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const map = {};
  for (const part of header.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (key) map[key] = decodeURIComponent(val);
  }
  return map;
}

function createControlPlaneApp(options = {}) {
  const dataDir =
    options.dataDir ||
    process.env.CONTROL_PLANE_DATA_DIR ||
    path.join(CONTROL_PLANE_ROOT, 'data');
  const dbPath =
    options.dbPath ||
    process.env.CONTROL_PLANE_DB_PATH ||
    path.join(dataDir, 'control-plane.sqlite');

  const privateKeyPath =
    options.privateKeyPath ||
    process.env.VENDOR_PRIVATE_KEY_PATH ||
    path.join(dataDir, 'keys', 'private.key');
  const publicKeyPath =
    options.publicKeyPath ||
    process.env.VENDOR_PUBLIC_KEY_PATH ||
    path.join(dataDir, 'keys', 'public.key');

  const { privateKey, publicKey } = ensureRsaKeyPair(
    privateKeyPath,
    publicKeyPath,
  );
  const store = new ControlPlaneStore(dbPath, privateKey);

  const adminUsername =
    options.adminUsername ||
    process.env.VENDOR_ADMIN_USERNAME ||
    'saraya-owner';
  const adminPassword =
    options.adminPassword ||
    process.env.VENDOR_ADMIN_PASSWORD ||
    (process.env.NODE_ENV === 'production'
      ? ''
      : 'SarayaVendor#2026');

  if (adminPassword) {
    store.ensureDefaultAdmin(
      adminUsername,
      adminPassword,
      'مجموعة السرايا للتقنية — المالك',
    );
  }

  const sessionSecret =
    options.sessionSecret ||
    process.env.VENDOR_SESSION_SECRET ||
    crypto.randomBytes(32).toString('hex');

  const loginAttempts = new Map();

  function checkLoginRateLimit(ip) {
    const now = Date.now();
    const record = loginAttempts.get(ip);
    if (!record || now > record.resetAt) {
      loginAttempts.set(ip, { count: 1, resetAt: now + 15 * 60 * 1000 });
      return true;
    }
    if (record.count >= 20) return false;
    record.count += 1;
    return true;
  }

  function requireAdmin(req, res) {
    const cookies = parseCookies(req);
    const token = cookies[COOKIE_NAME];
    const session = verifySessionToken(token, sessionSecret);
    if (!session) {
      sendJson(res, 401, { error: 'UNAUTHORIZED', message: 'يجب تسجيل الدخول أولاً.' });
      return null;
    }
    return session;
  }

  const server = http.createServer(async (req, res) => {
    const method = (req.method || 'GET').toUpperCase();
    const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = urlObj.pathname;

    try {
      if (method === 'GET' && pathname === '/api/health') {
        sendJson(res, 200, {
          status: 'ok',
          service: 'saraya-vendor-control-plane',
          version: '2.0.0',
        });
        return;
      }

      // Public Hospital Fleet Sync Endpoint
      if (method === 'POST' && pathname === '/api/v1/fleet/sync') {
        const body = await readJsonBody(req);
        if (!body.machineId) {
          sendJson(res, 400, { message: 'machineId is required' });
          return;
        }
        const lease = store.syncHospitalFleet(body);
        if (!lease) {
          sendJson(res, 404, {
            message: 'لم يتم تسجيل هذه المنشأة لدى لوحة تحكم المورّد بعد.',
          });
          return;
        }
        sendJson(res, 200, lease);
        return;
      }

      // Admin Login / Logout / Me
      if (method === 'POST' && pathname === '/api/admin/login') {
        const ip = req.socket?.remoteAddress || 'unknown';
        if (!checkLoginRateLimit(ip)) {
          sendJson(res, 429, {
            message: 'تم تجاوز عدد محاولات الدخول. يرجى الانتظار 15 دقيقة.',
          });
          return;
        }
        const body = await readJsonBody(req);
        const admin = store.authenticateAdmin(
          String(body.username || ''),
          String(body.password || ''),
        );
        if (!admin) {
          sendJson(res, 401, { message: 'بيانات الدخول غير صحيحة.' });
          return;
        }
        const token = signSessionToken(
          {
            id: admin.id,
            username: admin.username,
            fullName: admin.fullName,
            exp: Date.now() + 8 * 60 * 60 * 1000,
          },
          sessionSecret,
        );
        const isHttps =
          req.headers['x-forwarded-proto'] === 'https' ||
          process.env.FORCE_SECURE_COOKIE === 'true';
        const cookieFlags = [
          `${COOKIE_NAME}=${encodeURIComponent(token)}`,
          'HttpOnly',
          'Path=/',
          'SameSite=Lax',
          `Max-Age=${8 * 60 * 60}`,
          ...(isHttps ? ['Secure'] : []),
        ].join('; ');
        sendJson(res, 200, { admin }, { 'Set-Cookie': cookieFlags });
        return;
      }

      if (method === 'POST' && pathname === '/api/admin/logout') {
        sendJson(
          res,
          200,
          { ok: true },
          {
            'Set-Cookie': `${COOKIE_NAME}=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax`,
          },
        );
        return;
      }

      if (method === 'GET' && pathname === '/api/admin/me') {
        const session = requireAdmin(req, res);
        if (!session) return;
        sendJson(res, 200, { admin: session });
        return;
      }

      if (method === 'GET' && pathname === '/api/admin/overview') {
        const session = requireAdmin(req, res);
        if (!session) return;
        sendJson(res, 200, {
          metrics: store.getOverviewMetrics(),
          catalog: { editions: EDITIONS, features: SYSTEM_FEATURES },
          publicKey,
        });
        return;
      }

      if (method === 'GET' && pathname === '/api/admin/tenants') {
        const session = requireAdmin(req, res);
        if (!session) return;
        const tenants = store.listTenants({
          search: urlObj.searchParams.get('search') || '',
          state: urlObj.searchParams.get('state') || 'ALL',
          edition: urlObj.searchParams.get('edition') || 'ALL',
        });
        sendJson(res, 200, { tenants });
        return;
      }

      if (method === 'POST' && pathname === '/api/admin/tenants') {
        const session = requireAdmin(req, res);
        if (!session) return;
        const body = await readJsonBody(req);
        const created = store.createTenant(body, session.username);
        sendJson(res, 201, { tenant: created });
        return;
      }

      const tenantEditMatch = /^\/api\/admin\/tenants\/(\d+)$/.exec(pathname);
      if (method === 'PUT' && tenantEditMatch) {
        const session = requireAdmin(req, res);
        if (!session) return;
        const id = Number(tenantEditMatch[1]);
        const body = await readJsonBody(req);
        const updated = store.updateTenantPackage(id, body, session.username);
        sendJson(res, 200, { tenant: updated });
        return;
      }

      const tenantActionMatch =
        /^\/api\/admin\/tenants\/(\d+)\/(renew|suspend|revoke|reactivate)$/.exec(
          pathname,
        );
      if (method === 'POST' && tenantActionMatch) {
        const session = requireAdmin(req, res);
        if (!session) return;
        const id = Number(tenantActionMatch[1]);
        const action = tenantActionMatch[2];
        const body = await readJsonBody(req);

        let tenant;
        if (action === 'renew') {
          tenant = store.renewTenant(id, body, session.username);
        } else if (action === 'suspend') {
          const mode =
            body.enforcementMode === 'HARD_LOCK' ? 'HARD_LOCK' : 'READ_ONLY';
          tenant = store.setSubscriptionState(
            id,
            { state: 'SUSPENDED', enforcementMode: mode, reason: body.reason },
            session.username,
          );
        } else if (action === 'revoke') {
          tenant = store.setSubscriptionState(
            id,
            {
              state: 'REVOKED',
              enforcementMode: 'HARD_LOCK',
              reason: body.reason,
              confirmCode: body.confirmCode,
            },
            session.username,
          );
        } else {
          tenant = store.setSubscriptionState(
            id,
            {
              state: 'ACTIVE',
              enforcementMode: 'FULL',
              reason: body.reason || '',
            },
            session.username,
          );
        }

        sendJson(res, 200, { tenant });
        return;
      }

      if (method === 'GET' && pathname === '/api/admin/audit-logs') {
        const session = requireAdmin(req, res);
        if (!session) return;
        sendJson(res, 200, {
          logs: store.listAuditLogs(100),
          chainIntegrity: store.verifyAuditChain(),
        });
        return;
      }

      // Serve Static Frontend SPA Files
      if (method === 'GET' && !pathname.startsWith('/api/')) {
        const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
        const safePath = path.resolve(PUBLIC_DIR, rel);
        const resolvedFile =
          safePath.startsWith(PUBLIC_DIR) && fs.existsSync(safePath) && fs.statSync(safePath).isFile()
            ? safePath
            : path.join(PUBLIC_DIR, 'index.html');

        if (fs.existsSync(resolvedFile)) {
          const ext = path.extname(resolvedFile).toLowerCase();
          res.writeHead(200, {
            'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
            'X-Content-Type-Options': 'nosniff',
            'X-Frame-Options': 'DENY',
          });
          fs.createReadStream(resolvedFile).pipe(res);
          return;
        }
      }

      sendJson(res, 404, { message: 'Not Found' });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Internal Error';
      const status =
        message.includes('غير موجود') || message.includes('مطلوبة') || message.includes('غير مطابق') || message.includes('يجب إدخال')
          ? 400
          : 500;
      sendJson(res, status, { message });
    }
  });

  return {
    server,
    store,
    publicKey,
    close: () =>
      new Promise((resolve) => {
        server.close(() => {
          store.close();
          resolve();
        });
      }),
  };
}

if (require.main === module) {
  const port = Number(process.env.PORT || 4100);
  const host = process.env.HOST || '0.0.0.0';
  const app = createControlPlaneApp();
  app.server.listen(port, host, () => {
    console.log(`Saraya Vendor Control Plane listening on http://${host}:${port}`);
  });
}

module.exports = { createControlPlaneApp };
