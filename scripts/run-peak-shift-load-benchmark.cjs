#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const REPO_ROOT = path.resolve(__dirname, '..');
const SERVER_DIR = path.join(REPO_ROOT, 'server');
const DEFAULT_REPORT_PATH = path.join(
  REPO_ROOT,
  'scratch',
  'phase5-load-20261206',
  'peak-shift-load-report.json',
);

function parseArgs(argv) {
  const result = {
    mode: 'isolated',
    target: '',
    reportPath: DEFAULT_REPORT_PATH,
    concurrency: 25,
    iterationsPerWorker: 20,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--isolated') {
      result.mode = 'isolated';
    } else if (arg === '--target' && argv[i + 1]) {
      result.mode = 'target';
      result.target = argv[++i];
    } else if (arg === '--report' && argv[i + 1]) {
      result.reportPath = path.resolve(argv[++i]);
    } else if (arg === '--concurrency' && argv[i + 1]) {
      result.concurrency = Math.max(1, Number.parseInt(argv[++i], 10) || 25);
    } else if (arg === '--iterations' && argv[i + 1]) {
      result.iterationsPerWorker = Math.max(
        1,
        Number.parseInt(argv[++i], 10) || 20,
      );
    }
  }
  return result;
}

function summarizeLatencies(samples) {
  if (!samples.length) {
    return { count: 0, minMs: 0, p50Ms: 0, p95Ms: 0, p99Ms: 0, maxMs: 0 };
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const pick = (q) =>
    sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)];
  return {
    count: sorted.length,
    minMs: Number(sorted[0].toFixed(2)),
    p50Ms: Number(pick(0.5).toFixed(2)),
    p95Ms: Number(pick(0.95).toFixed(2)),
    p99Ms: Number(pick(0.99).toFixed(2)),
    maxMs: Number(sorted[sorted.length - 1].toFixed(2)),
  };
}

function memorySnapshotMb() {
  const m = process.memoryUsage();
  return {
    rssMb: Number((m.rss / (1024 * 1024)).toFixed(2)),
    heapUsedMb: Number((m.heapUsed / (1024 * 1024)).toFixed(2)),
  };
}

async function timedFetch(url, options = {}) {
  const start = performance.now();
  const res = await fetch(url, options);
  const text = await res.text();
  const durationMs = performance.now() - start;
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  return { status: res.status, headers: res.headers, body, durationMs };
}

async function runTargetProbe(opts) {
  const baseUrl = opts.target.replace(/\/+$/, '');
  const concurrency = 8;
  const iterationsPerWorker = 5; // 40 total bounded read-only requests
  const endpoints = [
    '/api/health/ready',
    '/api/fhir/.well-known/smart-configuration',
  ];

  const statusHistogram = {};
  const latencies = [];
  const startAll = performance.now();

  await Promise.all(
    Array.from({ length: concurrency }, async (_u, workerId) => {
      for (let step = 0; step < iterationsPerWorker; step++) {
        const endpoint = endpoints[(workerId + step) % endpoints.length];
        const res = await timedFetch(`${baseUrl}${endpoint}`);
        statusHistogram[res.status] = (statusHistogram[res.status] || 0) + 1;
        latencies.push(res.durationMs);
      }
    }),
  );

  const totalElapsedMs = performance.now() - startAll;
  const totalRequests = concurrency * iterationsPerWorker;
  const summary = {
    mode: 'target',
    target: baseUrl,
    executedAt: new Date().toISOString(),
    totalRequests,
    concurrency,
    throughputRps: Number((totalRequests / (totalElapsedMs / 1000)).toFixed(2)),
    totalElapsedMs: Number(totalElapsedMs.toFixed(2)),
    statusHistogram,
    latency: summarizeLatencies(latencies),
  };

  console.log(JSON.stringify(summary, null, 2));
  const fiveXx = Object.entries(statusHistogram)
    .filter(([code]) => Number(code) >= 500)
    .reduce((acc, [, n]) => acc + n, 0);
  if (fiveXx > 0 || (statusHistogram[200] || 0) !== totalRequests) {
    process.exitCode = 1;
  }
}

function serverRequire(id) {
  return require(require.resolve(id, { paths: [SERVER_DIR] }));
}

async function runIsolatedBenchmark(opts) {
  const appModuleJs = path.join(SERVER_DIR, 'dist', 'src', 'app.module.js');
  if (!fs.existsSync(appModuleJs)) {
    throw new Error(
      `Compiled server build missing at ${appModuleJs}. Run 'npm run build' in server/ first.`,
    );
  }

  execFileSync('node', [path.join(REPO_ROOT, 'scripts', 'prepare-isolated-repair.cjs')], {
    cwd: REPO_ROOT,
    stdio: 'inherit',
  });

  // Ensure relative paths (keys/, uploads/, etc.) resolve inside server/ just like Jest E2E & Nest runtime.
  process.chdir(SERVER_DIR);

  // Bind to isolated repair Docker PostgreSQL & Redis
  Object.assign(process.env, {
    NODE_ENV: 'test',
    DATABASE_URL:
      'postgresql://saraya_test:local_repair_test_only_20261106@127.0.0.1:15432/saraya_repair_test?schema=public',
    REDIS_HOST: '127.0.0.1',
    REDIS_PORT: '16379',
    REDIS_PASSWORD: 'local_repair_test_only_20261106',
    REDIS_MOCK: 'false',
    JWT_SECRET: 'synthetic_isolated_repair_jwt_key_20261106_only',
    ENCRYPTION_KEY: 'synthetic_isolated_encryption_key_20261106_only',
    ENCRYPTION_SALT: 'synthetic_isolated_repair_salt',
    ENCRYPTION_KEY_ID: 'k1',
    VAULT_ADDR: '',
    VAULT_TOKEN: '',
    MACHINE_ID_PATH: '',
    BACKUP_DIR: path.join(REPO_ROOT, 'scratch', 'audit-20261106', 'e2e-backups'),
    LICENSE_PATH: path.join(
      REPO_ROOT,
      'scratch',
      'audit-20261106',
      'e2e-license',
      'saraya.lic',
    ),
    LICENSE_BYPASS: 'true',
    DISABLE_THROTTLER: 'false',
    AUTH_LOGIN_NAT_LIMIT_PER_MIN: '30',
  });

  const Redis = serverRequire('ioredis');
  const bcrypt = serverRequire('bcrypt');
  const cookieParser = serverRequire('cookie-parser');
  const { NestFactory } = serverRequire('@nestjs/core');
  const { AppModule } = require(appModuleJs);
  const { PrismaService } = require(
    path.join(SERVER_DIR, 'dist', 'src', 'prisma', 'prisma.service.js'),
  );

  // Flush old throttle keys in isolated Redis so benchmark metrics are clean
  const redis = new Redis({
    host: process.env.REDIS_HOST,
    port: Number(process.env.REDIS_PORT),
    password: process.env.REDIS_PASSWORD,
  });
  const oldKeys = await redis.keys('saraya:throttle:*');
  if (oldKeys.length > 0) {
    await redis.del(...oldKeys);
  }

  const memBootStart = memorySnapshotMb();
  const app = await NestFactory.create(AppModule, {
    logger: ['error', 'warn'],
  });
  app.use(cookieParser());
  app.set('trust proxy', 1);
  app.setGlobalPrefix('api', { exclude: ['iclock/cdata'] });
  await app.listen(0, '127.0.0.1');

  const address = app.getHttpServer().address();
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const prisma = app.get(PrismaService);

  try {
    // Clean synthetic DB tables before seeding benchmark fixtures
    const tablenames = await prisma.$queryRawUnsafe(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`,
    );
    const tables = tablenames
      .map((t) => `"public"."${t.tablename}"`)
      .join(', ');
    if (tables) {
      await prisma.$executeRawUnsafe(
        `TRUNCATE TABLE ${tables} RESTART IDENTITY CASCADE;`,
      );
    }

    const hospital = await prisma.hospital.create({
      data: {
        code: 'BENCH_HOSP',
        name: 'Synthetic Peak Load Hospital',
        isActive: true,
      },
    });

    const role = await prisma.role.create({
      data: { name: 'ADMIN', description: 'Synthetic Benchmark Role' },
    });
    const permCodes = [
      'patients:view',
      'encounters:view',
      'appointments:view',
      'analytics:manage',
      'analytics:view',
    ];
    for (const code of permCodes) {
      const perm = await prisma.permission.create({ data: { code } });
      await prisma.rolePermission.create({
        data: { roleId: role.id, permissionId: perm.id },
      });
    }

    const password = 'Synthetic-Load-Password-2026!';
    const passwordHash = await bcrypt.hash(password, 10);
    const staffCount = 15;
    const usernames = [];
    const staffIds = [];
    for (let i = 0; i < staffCount; i++) {
      const username = `bench-staff-${i}`;
      const user = await prisma.user.create({
        data: {
          username,
          passwordHash,
          fullName: `Benchmark Doctor ${i}`,
          hospitalId: hospital.id,
          isActive: true,
          isDoctor: true,
        },
      });
      await prisma.userRole.create({
        data: { userId: user.id, roleId: role.id },
      });
      usernames.push(username);
      staffIds.push(user.id);
    }

    // Seed synthetic clinical records so queries return non-trivial data
    const patientIds = [];
    for (let i = 0; i < 30; i++) {
      const p = await prisma.patient.create({
        data: {
          hospitalId: hospital.id,
          mrn: `BENCH-${String(i + 1).padStart(4, '0')}`,
          fullName: `Synthetic Load Patient ${i + 1}`,
          gender: i % 2 === 0 ? 'MALE' : 'FEMALE',
        },
      });
      patientIds.push(p.id);
    }

    for (let i = 0; i < 15; i++) {
      await prisma.encounter.create({
        data: {
          hospitalId: hospital.id,
          patientId: patientIds[i],
          doctorId: staffIds[i % staffIds.length],
          type: 'OPD',
          status: 'OPEN',
        },
      });
      const start = new Date('2026-12-06T09:00:00.000Z');
      start.setMinutes(start.getMinutes() + i * 15);
      const end = new Date(start.getTime() + 15 * 60_000);
      await prisma.appointment.create({
        data: {
          hospitalId: hospital.id,
          patientId: patientIds[i],
          doctorId: staffIds[i % staffIds.length],
          scheduledStart: start,
          scheduledEnd: end,
          status: 'CONFIRMED',
        },
      });
    }

    // =========================================================
    // Phase 1: Shared-NAT Shift-Change Login Storm (15 concurrent staff, 1 NAT IP)
    // =========================================================
    const sharedHospitalNatIp = '198.51.100.42';
    const phase1Start = performance.now();
    const loginResponses = await Promise.all(
      usernames.map((username) =>
        timedFetch(`${baseUrl}/api/auth/login`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Forwarded-For': sharedHospitalNatIp,
          },
          body: JSON.stringify({ username, password }),
        }),
      ),
    );
    const phase1ElapsedMs = performance.now() - phase1Start;

    const authHeaders = [];
    const phase1Latencies = [];
    const phase1Status = {};
    for (const res of loginResponses) {
      phase1Status[res.status] = (phase1Status[res.status] || 0) + 1;
      phase1Latencies.push(res.durationMs);
      const token =
        res.body?.accessToken ?? res.body?.data?.accessToken ?? null;
      const setCookies =
        typeof res.headers.getSetCookie === 'function'
          ? res.headers.getSetCookie()
          : [res.headers.get('set-cookie') || ''];
      const authCookie = setCookies
        .map((c) => c.split(';')[0])
        .find((kv) => kv.startsWith('Authentication='));
      if (token) {
        authHeaders.push({ Authorization: `Bearer ${token}` });
      } else if (authCookie) {
        authHeaders.push({ Cookie: authCookie });
      }
    }

    if (
      (phase1Status[200] || 0) !== staffCount ||
      authHeaders.length !== staffCount
    ) {
      throw new Error(
        `Shared-NAT shift login storm failed: ${JSON.stringify(phase1Status)} sampleBody=${JSON.stringify(loginResponses[0]?.body)}`,
      );
    }

    // Confirm single-account 6th attempt from same NAT IP triggers 429 with Retry-After
    let bruteForceStatus = [];
    let bruteForceRetryAfter = null;
    for (let attempt = 0; attempt < 5; attempt++) {
      const r = await timedFetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': sharedHospitalNatIp,
        },
        body: JSON.stringify({ username: usernames[0], password }),
      });
      bruteForceStatus.push(r.status);
      if (r.status === 429) {
        bruteForceRetryAfter = Number(r.headers.get('retry-after'));
      }
    }
    if (
      !bruteForceStatus.slice(0, 4).every((s) => s === 200) ||
      bruteForceStatus[4] !== 429 ||
      !(bruteForceRetryAfter > 0 && bruteForceRetryAfter <= 60)
    ) {
      throw new Error(
        `Single-account brute-force verification failed: statuses=${JSON.stringify(bruteForceStatus)}, retryAfter=${bruteForceRetryAfter}`,
      );
    }

    // =========================================================
    // Phase 2: Sustained Peak-Shift Mixed Clinical/Analytics/FHIR Concurrency
    // =========================================================
    const routes = [
      '/api/patients',
      '/api/encounters',
      '/api/appointments?date=2026-12-06',
      '/api/analytics/executive',
      '/api/fhir/.well-known/smart-configuration',
      '/api/fhir/metadata',
      '/api/health/ready',
    ];

    const phase2Status = {};
    const phase2ByRoute = {};
    const phase2Latencies = [];
    const phase2Start = performance.now();

    await Promise.all(
      Array.from({ length: opts.concurrency }, async (_u, workerId) => {
        const workerAuth = authHeaders[workerId % authHeaders.length];
        const workerIp = `198.51.101.${10 + workerId}`;
        for (let iter = 0; iter < opts.iterationsPerWorker; iter++) {
          const route = routes[(workerId + iter) % routes.length];
          const res = await timedFetch(`${baseUrl}${route}`, {
            headers: {
              ...workerAuth,
              'X-Forwarded-For': workerIp,
            },
          });
          phase2Status[res.status] = (phase2Status[res.status] || 0) + 1;
          phase2Latencies.push(res.durationMs);
          if (!phase2ByRoute[route]) phase2ByRoute[route] = [];
          phase2ByRoute[route].push(res.durationMs);
        }
      }),
    );

    const phase2ElapsedMs = performance.now() - phase2Start;
    const totalPhase2Requests = opts.concurrency * opts.iterationsPerWorker;
    const memEnd = memorySnapshotMb();

    const perRouteSummary = {};
    for (const [route, samples] of Object.entries(phase2ByRoute)) {
      perRouteSummary[route] = summarizeLatencies(samples);
    }

    const report = {
      mode: 'isolated',
      executedAt: new Date().toISOString(),
      natLoginStorm: {
        sharedNatIp: sharedHospitalNatIp,
        concurrentStaff: staffCount,
        statusHistogram: phase1Status,
        elapsedMs: Number(phase1ElapsedMs.toFixed(2)),
        latency: summarizeLatencies(phase1Latencies),
        singleAccountBruteForceStatuses: bruteForceStatus,
        singleAccountRetryAfterSec: bruteForceRetryAfter,
      },
      peakShiftWorkload: {
        concurrency: opts.concurrency,
        iterationsPerWorker: opts.iterationsPerWorker,
        totalRequests: totalPhase2Requests,
        elapsedMs: Number(phase2ElapsedMs.toFixed(2)),
        throughputRps: Number(
          (totalPhase2Requests / (phase2ElapsedMs / 1000)).toFixed(2),
        ),
        statusHistogram: phase2Status,
        overallLatency: summarizeLatencies(phase2Latencies),
        perRouteLatency: perRouteSummary,
      },
      memoryMb: {
        beforeBoot: memBootStart,
        afterBenchmark: memEnd,
      },
    };

    fs.mkdirSync(path.dirname(opts.reportPath), { recursive: true });
    fs.writeFileSync(
      opts.reportPath,
      JSON.stringify(report, null, 2) + '\n',
      'utf8',
    );
    console.log(JSON.stringify(report, null, 2));

    const fiveXx = Object.entries(phase2Status)
      .filter(([code]) => Number(code) >= 500)
      .reduce((sum, [, n]) => sum + n, 0);
    if (fiveXx > 0 || (phase2Status[200] || 0) !== totalPhase2Requests) {
      throw new Error(
        `Unexpected non-200 or 5xx responses in peak workload: ${JSON.stringify(phase2Status)}`,
      );
    }
  } finally {
    await app.close();
    redis.disconnect();
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.mode === 'target') {
    await runTargetProbe(opts);
  } else {
    await runIsolatedBenchmark(opts);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
