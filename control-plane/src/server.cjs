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
const RATE_WINDOW_MS = 15 * 60 * 1000;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy':
    "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; base-uri 'self'; frame-ancestors 'none'",
};

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...SECURITY_HEADERS,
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

function getClientIp(req) {
  const cfIp = req.headers['cf-connecting-ip'];
  if (typeof cfIp === 'string' && cfIp.trim()) {
    return cfIp.split(',')[0].trim();
  }
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) {
    return xff.split(',')[0].trim();
  }
  return req.socket?.remoteAddress || 'unknown';
}

function consumeRateBucket(map, key, maxAttempts, windowMs = RATE_WINDOW_MS) {
  const now = Date.now();
  const record = map.get(key);
  if (!record || now > record.resetAt) {
    map.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (record.count >= maxAttempts) return false;
  record.count += 1;
  return true;
}

function isRateLimited(map, key, maxAttempts) {
  const record = map.get(key);
  if (!record) return false;
  if (Date.now() > record.resetAt) {
    map.delete(key);
    return false;
  }
  return record.count >= maxAttempts;
}

function isClientValidationError(message) {
  return (
    message.includes('غير موجود') ||
    message.includes('غير مفعّل') ||
    message.includes('غير صالح') ||
    message.includes('مطلوبة') ||
    message.includes('مطلوب') ||
    message.includes('غير مطابق') ||
    message.includes('يجب إدخال') ||
    message.includes('يجب أن يكون') ||
    message.includes('مسار الترقية محظور') ||
    message.includes('Invalid ') ||
    message.includes('Downgrade blocked') ||
    message.includes('intermediate release') ||
    message.includes('minimum direct upgrade floor') ||
    message.includes('UNIQUE constraint failed')
  );
}

function createControlPlaneApp(options = {}) {
  const isProd = (options.nodeEnv ?? process.env.NODE_ENV) === 'production';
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

  const rawSessionSecret =
    options.sessionSecret ?? process.env.VENDOR_SESSION_SECRET ?? '';
  if (isProd && (!rawSessionSecret || rawSessionSecret.length < 32)) {
    throw new Error(
      'VENDOR_SESSION_SECRET (>= 32 chars) is required in production.',
    );
  }
  const sessionSecret = rawSessionSecret || crypto.randomBytes(32).toString('hex');

  const { privateKey, publicKey } = ensureRsaKeyPair(
    privateKeyPath,
    publicKeyPath,
  );
  const publicKeyFingerprint = crypto
    .createHash('sha256')
    .update(publicKey)
    .digest('hex');

  const store = new ControlPlaneStore(dbPath, privateKey);

  const adminUsername =
    options.adminUsername ||
    process.env.VENDOR_ADMIN_USERNAME ||
    'saraya-owner';
  const adminPassword =
    options.adminPassword ??
    process.env.VENDOR_ADMIN_PASSWORD ??
    (isProd ? '' : 'SarayaVendor#2026');

  if (isProd && !adminPassword && !store.hasAnyAdmin()) {
    store.close();
    throw new Error(
      'VENDOR_ADMIN_PASSWORD is required in production when no vendor admin exists.',
    );
  }

  if (adminPassword) {
    store.ensureDefaultAdmin(
      adminUsername,
      adminPassword,
      'مجموعة السرايا للتقنية — المالك',
    );
  }

  const allowedOrigins = new Set(
    String(
      options.allowedOrigins ?? process.env.CONTROL_PLANE_ALLOWED_ORIGINS ?? '',
    )
      .split(',')
      .map((s) => s.trim().replace(/\/+$/, ''))
      .filter(Boolean),
  );

  const loginIpAttempts = new Map();
  const loginUserIpAttempts = new Map();
  const loginUserAttempts = new Map();
  const fleetSyncAttempts = new Map();
  const upgradeReportAttempts = new Map();
  const sseSubscribers = new Map(); // machineId -> Set<{ res, heartbeat }>
  const requireFleetSyncAuth =
    (options.requireFleetSyncAuth ??
      process.env.CONTROL_PLANE_REQUIRE_FLEET_SYNC_AUTH) !== 'false';

  function closeTenantSseStreams(machineId) {
    const subs = sseSubscribers.get(machineId);
    if (!subs) return;
    for (const sub of Array.from(subs)) {
      clearInterval(sub.heartbeat);
      try {
        sub.res.end();
      } catch {
        // Ignore already-closed stream
      }
    }
    sseSubscribers.delete(machineId);
  }

  function notifyTenantChange(tenant, reason) {
    if (!tenant || !tenant.machineId) return;
    const subs = sseSubscribers.get(tenant.machineId);
    if (!subs || subs.size === 0) return;
    const payload = JSON.stringify({
      machineId: tenant.machineId,
      licenseId: tenant.licenseId,
      subscriptionState: tenant.subscriptionState,
      enforcementMode: tenant.enforcementMode,
      revocationVersion: tenant.revocationVersion,
      targetVersion: tenant.targetVersion || '',
      reason,
      emittedAt: new Date().toISOString(),
    });
    const frame = `event: lease_updated\ndata: ${payload}\n\n`;
    for (const sub of Array.from(subs)) {
      try {
        if (sub.res.writableEnded || sub.res.destroyed) {
          clearInterval(sub.heartbeat);
          subs.delete(sub);
          continue;
        }
        sub.res.write(frame);
      } catch {
        clearInterval(sub.heartbeat);
        subs.delete(sub);
      }
    }
    if (subs.size === 0) {
      sseSubscribers.delete(tenant.machineId);
    }
  }

  function verifySameOrigin(req, res) {
    const fetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
    if (fetchSite === 'cross-site') {
      sendJson(res, 403, {
        error: 'CSRF_BLOCKED',
        message: 'طلب غير مصرح به عبر نطاق خارجي.',
      });
      return false;
    }

    const origin = req.headers.origin;
    if (typeof origin === 'string' && origin.trim()) {
      const cleanOrigin = origin.trim().replace(/\/+$/, '');
      if (allowedOrigins.has(cleanOrigin)) {
        return true;
      }
      let originHost = '';
      try {
        originHost = new URL(cleanOrigin).host;
      } catch {
        sendJson(res, 403, {
          error: 'CSRF_BLOCKED',
          message: 'قيمة Origin غير صالحة.',
        });
        return false;
      }
      const rawHost = String(
        req.headers['x-forwarded-host'] || req.headers.host || '',
      )
        .split(',')[0]
        .trim();
      if (!rawHost || originHost.toLowerCase() !== rawHost.toLowerCase()) {
        sendJson(res, 403, {
          error: 'CSRF_BLOCKED',
          message: 'تم رفض الطلب لعدم تطابق النطاق (CSRF Protection).',
        });
        return false;
      }
    }

    return true;
  }

  function requireAdmin(req, res) {
    const cookies = parseCookies(req);
    const token = cookies[COOKIE_NAME];
    const session = verifySessionToken(token, sessionSecret);
    if (!session) {
      sendJson(res, 401, {
        error: 'UNAUTHORIZED',
        message: 'يجب تسجيل الدخول أولاً.',
      });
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
          apiVersion: '2.1',
        });
        return;
      }

      // Public Hospital Outbound SSE Push Stream (instant lease_updated signal)
      if (method === 'GET' && pathname === '/api/v1/fleet/stream') {
        const ip = getClientIp(req);
        if (!consumeRateBucket(fleetSyncAttempts, ip, 120)) {
          sendJson(res, 429, {
            message: 'تم تجاوز معدل اتصال بث التحديثات. يرجى المحاولة لاحقًا.',
          });
          return;
        }
        const machineId = String(urlObj.searchParams.get('machineId') || '').trim();
        const licenseId = String(urlObj.searchParams.get('licenseId') || '').trim();
        if (!machineId) {
          sendJson(res, 400, { message: 'machineId is required' });
          return;
        }
        const providedToken = String(req.headers['x-saraya-fleet-token'] || '').trim();
        const auth = store.verifyFleetAuth(machineId, licenseId || undefined, providedToken);
        if (!auth.found) {
          sendJson(res, 404, {
            message: 'لم يتم تسجيل هذه المؤسسة لدى لوحة تحكم المورّد بعد.',
          });
          return;
        }
        if ((requireFleetSyncAuth || providedToken) && !auth.authorized) {
          sendJson(res, 401, {
            error: 'INVALID_FLEET_TOKEN',
            message: 'رمز مصادقة الأسطول (X-Saraya-Fleet-Token) مفقود أو غير صحيح.',
          });
          return;
        }

        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
          ...SECURITY_HEADERS,
        });
        res.flushHeaders?.();
        res.write(
          `event: connected\ndata: ${JSON.stringify({
            machineId,
            revocationVersion: auth.tenantRow.revocation_version,
            connectedAt: new Date().toISOString(),
          })}\n\n`,
        );

        const heartbeat = setInterval(() => {
          if (res.writableEnded || res.destroyed) {
            clearInterval(heartbeat);
            return;
          }
          try {
            res.write(': keepalive\n\n');
          } catch {
            clearInterval(heartbeat);
          }
        }, 25_000);
        heartbeat.unref?.();

        const sub = { res, heartbeat };
        let set = sseSubscribers.get(machineId);
        if (!set) {
          set = new Set();
          sseSubscribers.set(machineId, set);
        }
        set.add(sub);

        const cleanup = () => {
          clearInterval(heartbeat);
          const current = sseSubscribers.get(machineId);
          if (current) {
            current.delete(sub);
            if (current.size === 0) sseSubscribers.delete(machineId);
          }
        };
        req.on('close', cleanup);
        res.on('close', cleanup);
        return;
      }

      // Public Hospital Fleet Sync Endpoint (Outbound-Only Pull)
      if (method === 'POST' && pathname === '/api/v1/fleet/sync') {
        const ip = getClientIp(req);
        if (!consumeRateBucket(fleetSyncAttempts, ip, 120)) {
          sendJson(res, 429, {
            message: 'تم تجاوز معدل مزامنة الأسطول. يرجى المحاولة لاحقًا.',
          });
          return;
        }
        const body = await readJsonBody(req);
        if (!body.machineId) {
          sendJson(res, 400, { message: 'machineId is required' });
          return;
        }
        const providedToken = String(req.headers['x-saraya-fleet-token'] || '').trim();
        const auth = store.verifyFleetAuth(body.machineId, body.licenseId, providedToken);
        if (!auth.found) {
          sendJson(res, 404, {
            message: 'لم يتم تسجيل هذه المؤسسة لدى لوحة تحكم المورّد بعد.',
          });
          return;
        }
        if ((requireFleetSyncAuth || providedToken) && !auth.authorized) {
          sendJson(res, 401, {
            error: 'INVALID_FLEET_TOKEN',
            message: 'رمز مصادقة الأسطول (X-Saraya-Fleet-Token) مفقود أو غير صحيح.',
          });
          return;
        }
        const lease = store.syncHospitalFleet(body);
        sendJson(res, 200, lease);
        return;
      }

      // Public Hospital Upgrade-Agent Status Report Callback (ALWAYS requires fleet token)
      if (method === 'POST' && pathname === '/api/v1/fleet/upgrade-report') {
        const ip = getClientIp(req);
        if (!consumeRateBucket(upgradeReportAttempts, ip, 60)) {
          sendJson(res, 429, {
            message: 'تم تجاوز معدل إرسال تقارير الترقية. يرجى المحاولة لاحقًا.',
          });
          return;
        }
        const body = await readJsonBody(req);
        if (!body.machineId || !body.status) {
          sendJson(res, 400, { message: 'machineId and status are required' });
          return;
        }
        const providedToken = String(req.headers['x-saraya-fleet-token'] || '').trim();
        const auth = store.verifyFleetAuth(body.machineId, body.licenseId, providedToken);
        if (!auth.found) {
          sendJson(res, 404, {
            message: 'لم يتم تسجيل هذه المؤسسة لدى لوحة تحكم المورّد بعد.',
          });
          return;
        }
        if (!auth.authorized) {
          sendJson(res, 401, {
            error: 'INVALID_FLEET_TOKEN',
            message: 'رمز مصادقة الأسطول (X-Saraya-Fleet-Token) مفقود أو غير صحيح.',
          });
          return;
        }
        const report = store.recordFleetUpgradeReport(body);
        sendJson(res, 200, report);
        return;
      }

      // CSRF Same-Origin Guard for all mutating /api/admin/* endpoints
      if (
        pathname.startsWith('/api/admin/') &&
        (method === 'POST' || method === 'PUT' || method === 'DELETE')
      ) {
        if (!verifySameOrigin(req, res)) return;
      }

      // Admin Login / Logout / Me
      if (method === 'POST' && pathname === '/api/admin/login') {
        const ip = getClientIp(req);
        if (isRateLimited(loginIpAttempts, ip, 30)) {
          sendJson(res, 429, {
            message: 'تم تجاوز عدد محاولات الدخول من هذا العنوان. يرجى الانتظار 15 دقيقة.',
          });
          return;
        }
        const body = await readJsonBody(req);
        const username = String(body.username || '').trim();
        const userIpKey = `${ip}:${username.toLowerCase()}`;

        if (
          (username && isRateLimited(loginUserAttempts, username.toLowerCase(), 15)) ||
          isRateLimited(loginUserIpAttempts, userIpKey, 10)
        ) {
          sendJson(res, 429, {
            message: 'تم قفل محاولات الدخول مؤقتًا لمدة 15 دقيقة حمايةً للحساب.',
          });
          return;
        }

        const admin = store.authenticateAdmin(username, String(body.password || ''));
        if (!admin) {
          consumeRateBucket(loginIpAttempts, ip, 30);
          consumeRateBucket(loginUserIpAttempts, userIpKey, 10);
          if (username) {
            consumeRateBucket(loginUserAttempts, username.toLowerCase(), 15);
          }
          sendJson(res, 401, { message: 'بيانات الدخول غير صحيحة.' });
          return;
        }

        loginUserIpAttempts.delete(userIpKey);
        loginUserAttempts.delete(username.toLowerCase());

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
          'SameSite=Strict',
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
            'Set-Cookie': `${COOKIE_NAME}=; HttpOnly; Path=/; Max-Age=0; SameSite=Strict`,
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
          publicKeyFingerprint,
        });
        return;
      }

      if (method === 'GET' && pathname === '/api/admin/public-key') {
        const session = requireAdmin(req, res);
        if (!session) return;
        res.writeHead(200, {
          'Content-Type': 'application/x-pem-file',
          'Content-Disposition': 'attachment; filename="public.key"',
          'Cache-Control': 'no-store',
          ...SECURITY_HEADERS,
        });
        res.end(publicKey);
        return;
      }

      // Tenants CRUD & Actions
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

      const tenantLicenseFileMatch =
        /^\/api\/admin\/tenants\/(\d+)\/license-file$/.exec(pathname);
      if (method === 'GET' && tenantLicenseFileMatch) {
        const session = requireAdmin(req, res);
        if (!session) return;
        const id = Number(tenantLicenseFileMatch[1]);
        const tenant = store.getTenantById(id);
        if (!tenant) {
          sendJson(res, 404, { message: 'المؤسسة غير موجودة.' });
          return;
        }
        const safeCode = tenant.code.replace(/[^A-Z0-9_-]/gi, '_');
        res.writeHead(200, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Content-Disposition': `attachment; filename="saraya-${safeCode}.lic"`,
          'Cache-Control': 'no-store',
          ...SECURITY_HEADERS,
        });
        res.end(tenant.lastIssuedToken || '');
        return;
      }

      const tenantEditMatch = /^\/api\/admin\/tenants\/(\d+)$/.exec(pathname);
      if (method === 'PUT' && tenantEditMatch) {
        const session = requireAdmin(req, res);
        if (!session) return;
        const id = Number(tenantEditMatch[1]);
        const body = await readJsonBody(req);
        const updated = store.updateTenantPackage(id, body, session.username);
        notifyTenantChange(updated, 'package_updated');
        sendJson(res, 200, { tenant: updated });
        return;
      }

      const tenantRotateTokenMatch =
        /^\/api\/admin\/tenants\/(\d+)\/rotate-fleet-token$/.exec(pathname);
      if (method === 'POST' && tenantRotateTokenMatch) {
        const session = requireAdmin(req, res);
        if (!session) return;
        const id = Number(tenantRotateTokenMatch[1]);
        const tenant = store.rotateFleetAuthToken(id, session.username);
        closeTenantSseStreams(tenant.machineId);
        sendJson(res, 200, { tenant });
        return;
      }

      const tenantUpgradeMatch =
        /^\/api\/admin\/tenants\/(\d+)\/upgrade$/.exec(pathname);
      if (method === 'POST' && tenantUpgradeMatch) {
        const session = requireAdmin(req, res);
        if (!session) return;
        const id = Number(tenantUpgradeMatch[1]);
        const body = await readJsonBody(req);
        const tenant = store.assignTenantUpgrade(id, body, session.username);
        notifyTenantChange(tenant, 'upgrade_assigned');
        sendJson(res, 200, { tenant });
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

        notifyTenantChange(tenant, action);
        sendJson(res, 200, { tenant });
        return;
      }

      // Release Registry (SemVer 2.0)
      if (method === 'GET' && pathname === '/api/admin/releases') {
        const session = requireAdmin(req, res);
        if (!session) return;
        const channel = urlObj.searchParams.get('channel') || 'ALL';
        const activeOnly = urlObj.searchParams.get('activeOnly') === 'true';
        sendJson(res, 200, {
          releases: store.listReleases({ channel, activeOnly }),
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/admin/releases') {
        const session = requireAdmin(req, res);
        if (!session) return;
        const body = await readJsonBody(req);
        const release = store.createRelease(body, session.username);
        sendJson(res, 201, { release });
        return;
      }

      const releaseEditMatch = /^\/api\/admin\/releases\/(\d+)$/.exec(pathname);
      if (method === 'PUT' && releaseEditMatch) {
        const session = requireAdmin(req, res);
        if (!session) return;
        const id = Number(releaseEditMatch[1]);
        const body = await readJsonBody(req);
        const release = store.updateRelease(id, body, session.username);
        sendJson(res, 200, { release });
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
          safePath.startsWith(PUBLIC_DIR) &&
          fs.existsSync(safePath) &&
          fs.statSync(safePath).isFile()
            ? safePath
            : path.join(PUBLIC_DIR, 'index.html');

        if (fs.existsSync(resolvedFile)) {
          const ext = path.extname(resolvedFile).toLowerCase();
          res.writeHead(200, {
            'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
            ...SECURITY_HEADERS,
          });
          fs.createReadStream(resolvedFile).pipe(res);
          return;
        }
      }

      sendJson(res, 404, { message: 'Not Found' });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Internal Error';
      const status = isClientValidationError(message) ? 400 : 500;
      sendJson(res, status, { message });
    }
  });

  return {
    server,
    store,
    publicKey,
    publicKeyFingerprint,
    close: () =>
      new Promise((resolve) => {
        for (const machineId of Array.from(sseSubscribers.keys())) {
          closeTenantSseStreams(machineId);
        }
        server.closeAllConnections?.();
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
