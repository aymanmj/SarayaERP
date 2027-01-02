// Local Docker only. No site URLs, .env files, bind mounts or published ports.
const { spawnSync } = require('node:child_process');
const { randomBytes, createHash } = require('node:crypto');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const secret = () => randomBytes(32).toString('hex');
const run = 'rc2-' + secret().slice(0, 12);
const work = path.resolve(__dirname, '../scratch/rc2', run);
fs.mkdirSync(work, { recursive: true });
const old = {
  version: '2.0.0',
  sha: 'b3a77e14d950adbf209e32d4dc3ddae1250a4c43',
  backend: 'sha256:74eb69251a568c22e513dc83013ded2daa276601a94a7930da8eabaf9610fdcd',
  frontend: 'sha256:f3448d39cd3c662dc52a050495de8b6e697339ad7de6534358acc40b0ffaa894',
  migrations: 113,
  head: '20261229210000_staff_session_workstation_tracking',
};
const rc = {
  version: '2.0.1-rc.2',
  sha: 'c2bfbe526ad4f8897b41e40e94ec0d7890d7d3e0',
  backend: 'sha256:65a828eddb6bc7ecdd3b1910a4fc5be4cd3bb8657410485390b9c22d05530049',
  frontend: 'sha256:2fb55e2cf1e1f23f99d542079654f07bf3c2ef6e9a45d3c30f3ad6dc2e7d5cc3',
  migrations: 124,
  head: '20270101233000_obgyn_wave41_rc2',
};
const report = { run, started: new Date(), old, rc, stages: [], passed: false };
const containers = [];
let network, pg, app;
const password = secret();
const common = {
  JWT_SECRET: secret(),
  ENCRYPTION_KEY: secret(),
  ENCRYPTION_SALT: secret(),
  NODE_ENV: 'production',
  SARAYA_DEPLOYMENT_MODE: 'demo',
  PORT: '3000',
  TZ: 'Africa/Tripoli',
  REDIS_PORT: '6379',
  REDIS_PASSWORD: secret(),
  SARAYA_DOMAIN: 'rc2.invalid',
  CORS_ORIGINS: 'https://rc2.invalid',
  RUN_DEMO_SEED: 'true',
  LICENSE_PATH: '/app/data/license/saraya.lic',
};
function docker(args, input, optional = false) {
  const result = spawnSync('docker', args, {
    input,
    encoding: 'utf8',
    timeout: 480000,
    windowsHide: true,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    if (optional) return null;
    throw Error(args[0] + ' failed: ' + result.stderr.slice(-1200));
  }
  return result.stdout.trim();
}
function start(alias, image, env = {}, args = []) {
  const id = docker([
    'run',
    '--pull=never',
    '-d',
    '--network',
    run,
    '--network-alias',
    alias,
    '--label',
    'saraya.rc2=' + run,
    '--name',
    run + '-' + alias,
    ...Object.entries(env).flatMap(([k, v]) => ['-e', k + '=' + v]),
    image,
    ...args,
  ]);
  containers.push(id);
  return id;
}
function wait(check, seconds = 720) {
  const end = Date.now() + seconds * 1000;
  do {
    if (check()) return;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000);
  } while (Date.now() < end);
  throw Error('Timed out waiting for readiness');
}
const sql = (db, input) =>
  docker(['exec', '-i', pg, 'psql', '-XAtq', '-U', 'qa', '-d', db, '-v', 'ON_ERROR_STOP=1'], input);
function fingerprint(db) {
  const digest = (select) => {
    const rows = sql(db, select);
    assert.ok(rows.length);
    return { count: rows.split('\n').length, hash: createHash('sha256').update(rows).digest('hex') };
  };
  return {
    patients: digest('SELECT id,"hospitalId",mrn FROM "Patient" ORDER BY id;'),
    encounters: digest('SELECT id,"hospitalId","patientId" FROM "Encounter" ORDER BY id;'),
    invoices: digest(
      'SELECT id,"hospitalId","patientId","totalAmount","discountAmount","paidAmount",currency,status FROM "Invoice" ORDER BY id;',
    ),
  };
}
function schema(db, image) {
  const s = sql(
    db,
    'SELECT count(*),max(migration_name),count(*) FILTER (WHERE finished_at IS NULL OR rolled_back_at IS NOT NULL) FROM _prisma_migrations;',
  );
  assert.equal(s, [image.migrations, image.head, 0].join('|'));
  const files = sql(
    db,
    'SELECT migration_name,checksum FROM _prisma_migrations ORDER BY migration_name;',
  ).split('\n');
  const names = new Set();
  for (const line of files) {
    const [name, checksum] = line.split('|');
    assert.match(name, /^[a-zA-Z0-9_-]+$/);
    names.add(name);
    const source = fs
      .readFileSync(
        path.resolve(__dirname, '../server/prisma/migrations', name, 'migration.sql'),
        'utf8',
      )
      .replace(/\r\n/g, '\n');
    assert.ok(
      [source, source.replace(/\n/g, '\r\n')].some(
        (text) => createHash('sha256').update(text).digest('hex') === checksum,
      ),
      name,
    );
  }
  assert.equal(names.size, image.migrations);
  // A legacy NOT VALID constraint needs a data check. Leave its catalog state untouched.
  assert.equal(
    sql(
      db,
      `BEGIN;
    ALTER TABLE "BloodCrossmatch" VALIDATE CONSTRAINT "BloodCrossmatch_active_report_chk";
    SELECT convalidated FROM pg_constraint WHERE conname='BloodCrossmatch_active_report_chk';
    ROLLBACK;`,
    ),
    't',
  );
}
function stage(name, image, db, before) {
  console.log(new Date().toISOString(), name);
  const started = Date.now();
  const redis = start(name + '-cache', report.redis, {}, [
    'redis-server',
    '--requirepass',
    common.REDIS_PASSWORD,
  ]);
  const ui = start(name + '-ui', image.frontend);
  app = start(name + '-api', image.backend, {
    ...common,
    REDIS_HOST: name + '-cache',
    DATABASE_URL: 'postgresql://qa:' + password + '@pg:5432/' + db + '?schema=public',
  });
  wait(() => {
    assert.equal(docker(['inspect', '-f', '{{.State.Running}}', app]), 'true', 'Backend exited');
    return docker(
      ['exec', app, 'curl', '-fsS', '--max-time', '4', 'http://localhost:3000/api/health/ready'],
      null,
      true,
    );
  });
  const probe = async (host) => {
    const api = async (route) => {
      const r = await fetch('http://localhost:3000/api/health' + route);
      if (!r.ok) throw Error(route + ' HTTP ' + r.status);
      const body = await r.json();
      return body.data ?? body;
    };
    const entry = await fetch('http://' + host + '/');
    const js = (await entry.text()).match(/src="(\/assets\/[^"]+\.js)"/)?.[1];
    if (!entry.ok || !js) throw Error('No JS entry');
    const asset = await fetch('http://' + host + js);
    if (!asset.ok || !asset.headers.get('content-type').includes('javascript'))
      throw Error('Missing asset');
    const ready = await api('/ready');
    const info = await api('/detailed');
    console.log(JSON.stringify({ js, ready, release: info.release, version: (await api('')).version }));
  };
  const result = JSON.parse(
    docker(['exec', '-i', app, 'node', '-'], '(' + probe + ')("' + name + '-ui")'),
  );
  assert.equal(result.ready.checks.database && result.ready.checks.redis, true);
  assert.equal(result.version, image.version);
  assert.equal(result.release.gitSha, image.sha);
  assert.equal(result.release.schemaMigrationHead, image.head);
  assert.equal(result.release.channel, 'canary');
  docker(['stop', '-t', '20', app, ui, redis]);
  schema(db, image);
  const data = fingerprint(db);
  if (before) assert.deepEqual(data, before);
  const witness = Number(sql(db, 'SELECT count(*) FROM "Permission" WHERE code=\'obgyn:witness\';'));
  assert.equal(witness, image === rc ? 1 : 0);
  report.stages.push({
    name,
    ...result,
    migrations: image.migrations,
    data,
    witness,
    elapsedMs: Date.now() - started,
  });
  console.log(name, 'passed', data.patients.count);
  return data;
}
console.log(work);
try {
  report.redis = docker(['image', 'inspect', 'redis:7-alpine', '-f', '{{.Id}}']);
  report.postgres = docker(['image', 'inspect', 'postgres:15-alpine', '-f', '{{.Id}}']);
  network = docker(['network', 'create', '--internal', '--label', 'saraya.rc2=' + run, run]);
  pg = start('pg', report.postgres, {
    POSTGRES_USER: 'qa',
    POSTGRES_PASSWORD: password,
    POSTGRES_DB: 'initial',
  });
  wait(() =>
    docker(['exec', pg, 'pg_isready', '-h', '127.0.0.1', '-U', 'qa', '-d', 'initial'], null, true),
  );
  const before = stage('baseline', old, 'initial');
  docker(['exec', pg, 'pg_dump', '-U', 'qa', '-Fc', '-f', '/tmp/base.dump', 'initial']);
  const checksum = () => docker(['exec', pg, 'sha256sum', '/tmp/base.dump']).split(' ')[0];
  report.dump = checksum();
  stage('upgrade', rc, 'initial', before);
  assert.equal(checksum(), report.dump);
  const rollback = Date.now();
  sql('postgres', 'CREATE DATABASE restored;');
  docker([
    'exec',
    pg,
    'pg_restore',
    '-U',
    'qa',
    '--single-transaction',
    '-e',
    '-d',
    'restored',
    '/tmp/base.dump',
  ]);
  report.restoreMs = Date.now() - rollback;
  schema('restored', old);
  assert.deepEqual(fingerprint('restored'), before);
  stage('rollback', old, 'restored', before);
  schema('initial', rc);
  sql('postgres', 'CREATE DATABASE clean;');
  stage('clean', rc, 'clean');
  report.passed = true;
} finally {
  const failures = [];
  for (const id of containers.reverse())
    if (docker(['rm', '-fv', id], null, true) === null) failures.push(id);
  if (network && !docker(['network', 'rm', network], null, true)) failures.push(network);
  report.finished = new Date();
  report.cleanup = !failures.length;
  fs.writeFileSync(path.join(work, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  assert.deepEqual(failures, []);
}
