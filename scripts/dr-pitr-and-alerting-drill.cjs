#!/usr/bin/env node
/**
 * Saraya ERP — Reproducible Live PITR (RPO <= 5m) & Alertmanager Delivery Drill (OPS09 / Phase 25)
 *
 * Exercises and verifies:
 *   1. Continuous PostgreSQL 15 WAL archiving (wal_level=replica, archive_mode=on, archive_timeout=300)
 *   2. scripts/pitr-basebackup.sh + post-basebackup committed transaction + pg_switch_wal()
 *   3. Total primary destruction + scripts/pitr-restore.sh on clean target PGDATA
 *   4. Zero committed transaction loss across WAL replay (RPO <= 5m) & measured PITR RTO
 *   5. promtool config & 11 alert rule checks (both production prometheus.yml and prometheus.vps.yml)
 *   6. Live Alertmanager container FIRING -> RESOLVED webhook delivery proof
 *   7. Orthanc PACS compose & archive script readiness checks
 */

const { spawnSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { performance } = require('node:perf_hooks');

const REPO_ROOT = path.resolve(__dirname, '..');
const runId = randomBytes(6).toString('hex');
const PITR_PRIMARY = `saraya-pitr-primary-${runId}`;
const PITR_PREP = `saraya-pitr-prep-${runId}`;
const PITR_TARGET = `saraya-pitr-target-${runId}`;
const ALERTMANAGER_CONTAINER = `saraya-am-drill-${runId}`;
const VOL_WAL = `saraya_pitr_wal_${runId}`;
const VOL_BASE = `saraya_pitr_base_${runId}`;
const VOL_PGDATA = `saraya_pitr_pgdata_${runId}`;

const containers = [];
const volumes = [];

const PG_USER = 'saraya_pitr';
const PG_PASS = 'synthetic_pitr_drill_only_2026';
const PG_DB = 'saraya_pitr_db';
const ORTHANC_IMAGE =
  'orthancteam/orthanc@sha256:25738bcd515926ac8d33cacf09729a410a32c0a65d6cb8e61bd86fce81a4cd30';

function parseArgs(argv) {
  let reportPath = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--report' && argv[i + 1]) {
      reportPath = path.resolve(argv[i + 1]);
      i++;
    }
  }
  return { reportPath };
}

function runCmd(cmd, args, opts = {}) {
  const result = spawnSync(cmd, args, {
    cwd: opts.cwd || REPO_ROOT,
    encoding: 'utf8',
    input: opts.input,
    env: opts.env || process.env,
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (!opts.allowFailure && result.status !== 0) {
    throw new Error(
      `${cmd} ${args.join(' ')} failed (${result.status}): ${result.stderr || result.stdout || result.error?.message}`,
    );
  }
  return result;
}

function runDocker(args, opts = {}) {
  return runCmd('docker', args, opts);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function execPsql(container, sql) {
  return runDocker(
    ['exec', '-i', container, 'psql', '-U', PG_USER, '-d', PG_DB, '-v', 'ON_ERROR_STOP=1', '-AtF', '|'],
    { input: sql },
  ).stdout.trim();
}

async function runPitrDrill() {
  runDocker(['volume', 'create', '--label', 'saraya.purpose=pitr-drill', VOL_WAL]);
  volumes.push(VOL_WAL);
  runDocker(['volume', 'create', '--label', 'saraya.purpose=pitr-drill', VOL_BASE]);
  volumes.push(VOL_BASE);
  runDocker(['volume', 'create', '--label', 'saraya.purpose=pitr-drill', VOL_PGDATA]);
  volumes.push(VOL_PGDATA);

  runDocker([
    'run',
    '--detach',
    '--name',
    PITR_PRIMARY,
    '--label',
    'saraya.purpose=pitr-drill',
    '--network',
    'none',
    '--mount',
    `type=volume,source=${VOL_WAL},target=/wal_archive`,
    '--mount',
    `type=volume,source=${VOL_BASE},target=/basebackup`,
    '--env',
    `POSTGRES_USER=${PG_USER}`,
    '--env',
    `POSTGRES_PASSWORD=${PG_PASS}`,
    '--env',
    `POSTGRES_DB=${PG_DB}`,
    'postgres:15-alpine',
    'postgres',
    '-c',
    'wal_level=replica',
    '-c',
    'archive_mode=on',
    '-c',
    'archive_timeout=300',
    '-c',
    'archive_command=test ! -f /wal_archive/%f && cp %p /wal_archive/%f.tmp && mv /wal_archive/%f.tmp /wal_archive/%f',
    '-c',
    'max_wal_senders=4',
  ]);
  containers.push(PITR_PRIMARY);

  let ready = false;
  for (let attempt = 0; attempt < 40; attempt++) {
    const check = runDocker(
      ['exec', PITR_PRIMARY, 'pg_isready', '-h', '127.0.0.1', '-U', PG_USER, '-d', PG_DB],
      { allowFailure: true },
    );
    if (check.status === 0) {
      ready = true;
      break;
    }
    await sleep(500);
  }
  if (!ready) {
    throw new Error('PITR primary container did not become ready');
  }

  runDocker(['exec', PITR_PRIMARY, 'mkdir', '-p', '/opt/saraya-erp/scripts']);
  runDocker([
    'cp',
    path.join(REPO_ROOT, 'scripts', 'pitr-basebackup.sh'),
    `${PITR_PRIMARY}:/opt/saraya-erp/scripts/pitr-basebackup.sh`,
  ]);
  runDocker(['exec', PITR_PRIMARY, 'chown', '-R', 'postgres:postgres', '/wal_archive', '/basebackup']);

  execPsql(
    PITR_PRIMARY,
    `
    CREATE TABLE pitr_ledger (
      tx_code TEXT PRIMARY KEY,
      amount NUMERIC(18, 3) NOT NULL,
      committed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    INSERT INTO pitr_ledger (tx_code, amount) VALUES ('TX_PRE_BASEBACKUP', '100.000'::numeric(18,3));
    `,
  );

  const baseOut = runDocker([
    'exec',
    '-e',
    'POSTGRES_HOST=127.0.0.1',
    '-e',
    `POSTGRES_USER=${PG_USER}`,
    '-e',
    `POSTGRES_PASSWORD=${PG_PASS}`,
    '-e',
    'BASEBACKUP_DIR=/basebackup',
    PITR_PRIMARY,
    'gosu',
    'postgres',
    'bash',
    '/opt/saraya-erp/scripts/pitr-basebackup.sh',
  ]).stdout;

  const baseMatch = baseOut.match(/PITR_BASEBACKUP_PUBLISHED=(.+)/);
  if (!baseMatch) {
    throw new Error(`Missing PITR_BASEBACKUP_PUBLISHED marker in output: ${baseOut}`);
  }
  const baseBackupPath = baseMatch[1].trim();

  // Commit transaction AFTER physical basebackup and switch WAL
  execPsql(
    PITR_PRIMARY,
    `
    INSERT INTO pitr_ledger (tx_code, amount) VALUES ('TX_POST_BASEBACKUP', '250.500'::numeric(18,3));
    SELECT pg_switch_wal();
    `,
  );

  let walArchivedCount = 0;
  for (let i = 0; i < 30; i++) {
    const statCount = Number(
      execPsql(PITR_PRIMARY, `SELECT archived_count FROM pg_stat_archiver;`),
    );
    const filesOut = runDocker([
      'exec',
      PITR_PRIMARY,
      'sh',
      '-ec',
      'find /wal_archive -maxdepth 1 -type f ! -name "*.tmp" | wc -l',
    ]).stdout.trim();
    const fileCount = Number(filesOut);
    if (statCount >= 1 && fileCount >= 1) {
      walArchivedCount = fileCount;
      break;
    }
    await sleep(300);
  }
  if (walArchivedCount < 1) {
    throw new Error('WAL segment was not archived to /wal_archive');
  }

  // Simulate total loss of primary Postgres container
  runDocker(['rm', '-f', PITR_PRIMARY]);
  const primaryIdx = containers.indexOf(PITR_PRIMARY);
  if (primaryIdx !== -1) containers.splice(primaryIdx, 1);

  // Measure PITR recovery time from clean target PGDATA prep through WAL replay & promotion
  const recoveryStart = performance.now();

  runDocker([
    'run',
    '--rm',
    '--name',
    PITR_PREP,
    '--label',
    'saraya.purpose=pitr-drill',
    '--network',
    'none',
    '--mount',
    `type=volume,source=${VOL_BASE},target=/basebackup,readonly`,
    '--mount',
    `type=volume,source=${VOL_WAL},target=/wal_archive,readonly`,
    '--mount',
    `type=volume,source=${VOL_PGDATA},target=/target_pgdata`,
    '-v',
    `${path.join(REPO_ROOT, 'scripts', 'pitr-restore.sh')}:/opt/pitr-restore.sh:ro`,
    '--entrypoint',
    'bash',
    'postgres:15-alpine',
    '/opt/pitr-restore.sh',
    baseBackupPath,
    '/target_pgdata',
    '/wal_archive',
  ]);

  runDocker([
    'run',
    '--detach',
    '--name',
    PITR_TARGET,
    '--label',
    'saraya.purpose=pitr-drill',
    '--network',
    'none',
    '--mount',
    `type=volume,source=${VOL_PGDATA},target=/var/lib/postgresql/data`,
    '--mount',
    `type=volume,source=${VOL_WAL},target=/wal_archive,readonly`,
    'postgres:15-alpine',
  ]);
  containers.push(PITR_TARGET);

  let targetReady = false;
  for (let attempt = 0; attempt < 60; attempt++) {
    const check = runDocker(
      ['exec', PITR_TARGET, 'pg_isready', '-h', '127.0.0.1', '-U', PG_USER, '-d', PG_DB],
      { allowFailure: true },
    );
    if (check.status === 0) {
      const inRec = runDocker(
        ['exec', '-i', PITR_TARGET, 'psql', '-U', PG_USER, '-d', PG_DB, '-At'],
        { input: 'SELECT pg_is_in_recovery();', allowFailure: true },
      ).stdout.trim();
      if (inRec === 'f') {
        targetReady = true;
        break;
      }
    }
    await sleep(500);
  }
  if (!targetReady) {
    const logs = runDocker(['logs', PITR_TARGET], { allowFailure: true });
    throw new Error(`PITR target failed to complete recovery/promote: ${logs.stderr || logs.stdout}`);
  }

  const rows = execPsql(
    PITR_TARGET,
    `SELECT tx_code || '=' || amount::text FROM pitr_ledger ORDER BY tx_code;`,
  )
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);

  if (
    !rows.includes('TX_PRE_BASEBACKUP=100.000') ||
    !rows.includes('TX_POST_BASEBACKUP=250.500')
  ) {
    throw new Error(`PITR ledger mismatch after recovery: ${JSON.stringify(rows)}`);
  }

  const measuredPitrRtoMs = Math.round(performance.now() - recoveryStart);
  return {
    walLevel: 'replica',
    archiveMode: 'on',
    archiveTimeoutSeconds: 300,
    walArchivedCount,
    recoveredRows: rows,
    postBasebackupTransactionRecovered: true,
    measuredPitrRtoMs,
  };
}

async function runAlertingDrill(workDir) {
  // 1. Validate production prometheus.yml + 11 alert rules via promtool
  runDocker([
    'run',
    '--rm',
    '--network',
    'none',
    '-v',
    `${path.join(REPO_ROOT, 'monitoring')}:/etc/prometheus_config:ro`,
    '--entrypoint',
    'promtool',
    'prom/prometheus:v2.55.1',
    'check',
    'config',
    '/etc/prometheus_config/prometheus.yml',
  ]);

  // 2. Validate VPS prometheus.vps.yml + alert.rules.yml via promtool
  runDocker([
    'run',
    '--rm',
    '--network',
    'none',
    '-v',
    `${path.join(REPO_ROOT, 'monitoring', 'prometheus.vps.yml')}:/etc/prometheus/prometheus.yml:ro`,
    '-v',
    `${path.join(REPO_ROOT, 'monitoring', 'alert.rules.yml')}:/etc/prometheus/alert.rules.yml:ro`,
    '--entrypoint',
    'promtool',
    'prom/prometheus:v2.55.1',
    'check',
    'config',
    '/etc/prometheus/prometheus.yml',
  ]);

  // 3. Spin up ephemeral HTTP webhook receiver for live Alertmanager delivery test
  const receivedEvents = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        receivedEvents.push({
          receivedAt: Date.now(),
          status: body.status,
          alerts: Array.isArray(body.alerts)
            ? body.alerts.map((a) => ({
                alertname: a.labels?.alertname,
                severity: a.labels?.severity,
                status: a.status,
              }))
            : [],
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"ok":true}');
      } catch {
        res.writeHead(400);
        res.end('bad payload');
      }
    });
  });

  await new Promise((resolve) => server.listen(0, '0.0.0.0', resolve));
  const addr = server.address();
  const webhookPort = typeof addr === 'object' && addr ? addr.port : 0;

  try {
    const amConfigPath = path.join(workDir, 'alertmanager.drill.yml');
    const amYaml = [
      'route:',
      "  group_by: ['alertname', 'severity']",
      '  group_wait: 1s',
      '  group_interval: 1s',
      '  repeat_interval: 1m',
      "  receiver: 'oncall-webhook'",
      'receivers:',
      "  - name: 'oncall-webhook'",
      '    webhook_configs:',
      `      - url: 'http://host.docker.internal:${webhookPort}/alerts'`,
      '        send_resolved: true',
      '',
    ].join('\n');
    fs.writeFileSync(amConfigPath, amYaml, 'utf8');

    // Validate config with amtool
    runDocker([
      'run',
      '--rm',
      '--network',
      'none',
      '-v',
      `${amConfigPath}:/etc/alertmanager/alertmanager.yml:ro`,
      '--entrypoint',
      'amtool',
      'prom/alertmanager:v0.27.0',
      'check-config',
      '/etc/alertmanager/alertmanager.yml',
    ]);

    // Start live Alertmanager container
    runDocker([
      'run',
      '--detach',
      '--name',
      ALERTMANAGER_CONTAINER,
      '--label',
      'saraya.purpose=pitr-drill',
      // Docker Desktop provides its own host DNS. Overriding it can route to the VM.
      ...(process.platform === 'linux' ? ['--add-host=host.docker.internal:host-gateway'] : []),
      '--publish',
      '127.0.0.1::9093',
      '-v',
      `${amConfigPath}:/etc/alertmanager/alertmanager.yml:ro`,
      'prom/alertmanager:v0.27.0',
      '--config.file=/etc/alertmanager/alertmanager.yml',
      '--storage.path=/alertmanager',
      '--cluster.listen-address=', // single-instance drill, no peer discovery
    ]);
    containers.push(ALERTMANAGER_CONTAINER);

    const mapped = runDocker(['port', ALERTMANAGER_CONTAINER, '9093/tcp']).stdout.trim();
    const amBaseUrl = `http://${mapped.split(/\r?\n/)[0].trim()}`;

    let amReady = false;
    for (let i = 0; i < 30; i++) {
      try {
        const resp = await fetch(`${amBaseUrl}/-/ready`);
        if (resp.ok) {
          amReady = true;
          break;
        }
      } catch {
        // retry
      }
      await sleep(300);
    }
    if (!amReady) {
      throw new Error('Alertmanager drill container failed readiness');
    }

    const startsAt = new Date(Date.now() - 5000).toISOString();
    const fireStart = performance.now();
    const fireResp = await fetch(`${amBaseUrl}/api/v2/alerts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify([
        {
          labels: {
            alertname: 'BackupWorkerUnavailable',
            severity: 'critical',
            instance: 'dr-drill-node',
          },
          annotations: {
            summary: 'عامل النسخ الاحتياطي غير متاح (DR Drill)',
            description: 'Synthetic Phase 25 on-call alert delivery drill.',
          },
          startsAt,
          endsAt: new Date(Date.now() + 300000).toISOString(),
        },
      ]),
    });
    if (!fireResp.ok) {
      throw new Error(`Alertmanager fire POST failed: HTTP ${fireResp.status}`);
    }

    let fired = false;
    for (let i = 0; i < 40; i++) {
      if (
        receivedEvents.some(
          (e) =>
            e.status === 'firing' &&
            e.alerts.some((a) => a.alertname === 'BackupWorkerUnavailable'),
        )
      ) {
        fired = true;
        break;
      }
      await sleep(250);
    }
    if (!fired) {
      throw new Error('Webhook receiver did not receive FIRING BackupWorkerUnavailable alert');
    }
    const alertFiringLatencyMs = Math.round(performance.now() - fireStart);

    // Send RESOLVED event
    const resolveStart = performance.now();
    const resolveResp = await fetch(`${amBaseUrl}/api/v2/alerts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify([
        {
          labels: {
            alertname: 'BackupWorkerUnavailable',
            severity: 'critical',
            instance: 'dr-drill-node',
          },
          annotations: {
            summary: 'عامل النسخ الاحتياطي غير متاح (DR Drill Resolved)',
            description: 'Synthetic Phase 25 resolution event.',
          },
          startsAt,
          endsAt: new Date(Date.now() - 1000).toISOString(),
        },
      ]),
    });
    if (!resolveResp.ok) {
      throw new Error(`Alertmanager resolve POST failed: HTTP ${resolveResp.status}`);
    }

    let resolved = false;
    for (let i = 0; i < 40; i++) {
      if (
        receivedEvents.some(
          (e) =>
            e.status === 'resolved' &&
            e.alerts.some((a) => a.alertname === 'BackupWorkerUnavailable'),
        )
      ) {
        resolved = true;
        break;
      }
      await sleep(250);
    }
    if (!resolved) {
      throw new Error('Webhook receiver did not receive RESOLVED BackupWorkerUnavailable alert');
    }
    const alertResolvedLatencyMs = Math.round(performance.now() - resolveStart);

    return {
      promtoolProductionPassed: true,
      promtoolVpsPassed: true,
      amtoolConfigPassed: true,
      alertFiringReceived: true,
      alertResolvedReceived: true,
      alertFiringLatencyMs,
      alertResolvedLatencyMs,
    };
  } finally {
    server.close();
  }
}

function checkOrthancAndComposeReadiness() {
  runCmd(process.execPath, ['--check', path.join(REPO_ROOT, 'scripts', 'orthanc-archive.cjs')]);
  const pacsEnv = {
    ...process.env,
    PACS_DB_PASSWORD: 'synthetic_pacs_password_2026',
    PACS_HTTP_USERS: '{"saraya":"synthetic_pacs_http_pass"}',
    PACS_DICOM_MODALITIES: '{}',
  };
  runCmd('docker', ['compose', '-f', 'docker-compose.pacs.yml', 'config', '--quiet'], {
    env: pacsEnv,
  });
  const orthancInspect = runDocker(['image', 'inspect', ORTHANC_IMAGE], { allowFailure: true });
  return {
    orthancArchiveScriptSyntaxValid: true,
    pacsComposeConfigValid: true,
    pinnedOrthancImageCachedLocally: orthancInspect.status === 0,
    priorArchiveRestoreEvidence: 'docs/RADIOLOGY_CAP13_DICOM_PILOT_2026-11-19_AR.md (35s synthetic DX restore, pixel & MWL match)',
  };
}

async function main() {
  const { reportPath } = parseArgs(process.argv.slice(2));
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'saraya-pitr-am-'));

  try {
    const pitr = await runPitrDrill();
    const alerting = await runAlertingDrill(workDir);
    const orthanc = checkOrthancAndComposeReadiness();

    const report = {
      status: 'PASSED',
      executedAt: new Date().toISOString(),
      pitr,
      alerting,
      orthanc,
      rtoTargetMs: 900000,
      rpoTargetSeconds: 300,
      rpoCompliantByDesign: pitr.archiveTimeoutSeconds <= 300 && pitr.postBasebackupTransactionRecovered,
    };

    if (reportPath) {
      fs.mkdirSync(path.dirname(reportPath), { recursive: true });
      fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8');
    }
    console.log(JSON.stringify(report, null, 2));
  } finally {
    if (containers.length) runDocker(['rm', '-f', ...containers], { allowFailure: true });
    if (volumes.length) runDocker(['volume', 'rm', '-f', ...volumes], { allowFailure: true });
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('❌ PITR/Alerting DR Drill failed:', err.message);
  process.exit(1);
});
