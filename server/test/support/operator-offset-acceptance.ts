import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { performance } from 'node:perf_hooks';

const localContainer = 'saraya-repair-postgres-v2-20261106';
const repo = path.resolve(__dirname, '../../..');
const scratch = path.join(repo, 'scratch', 'operator-offset-acceptance');
const historicalHead = '20261211220000_operator_fee_lifecycle';
const upgradedHead = '20261211230000_operator_fee_group_offsets';
const projected = {
  OperatorFeeNote:
    'id,"hospitalId","batchId","reviewId",kind,reference,"bankReference",amount,"requestId","recordedById","createdAt","postingEntryId",resolution,"resolutionId"',
  OperatorFeeOperation:
    'id,"noteId","counterpartId",kind,reason,"evidenceRef","requestId","requestedById","createdAt","approvedById","approvedAt","approvalRequestId","postingEntryId","bankLineId","originalMatchedById","originalMatchedAt","originalMatchKey"',
};

function run(
  command: string,
  args: string[],
  input?: string,
  cwd?: string,
  env?: NodeJS.ProcessEnv,
) {
  const result = spawnSync(command, args, {
    input,
    cwd,
    env,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 90000,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) {
    // Do not echo fixture dumps or connection strings.
    throw new Error(
      `${command} failed at ${command === 'docker' ? args[0] : 'Prisma migration'} (exit ${result.status}): ${result.error?.message ?? result.stderr.slice(-1500)}`,
    );
  }
  return result.stdout;
}

function psql(container: string, database: string, input: string) {
  return run(
    'docker',
    [
      'exec',
      '-i',
      container,
      'psql',
      '-X',
      '-qAt',
      '-v',
      'ON_ERROR_STOP=1',
      '-U',
      'saraya_test',
      '-d',
      database,
    ],
    input,
  );
}

function verifyIsolation() {
  const url = new URL(process.env.DATABASE_URL ?? 'postgresql://invalid');
  const ciContainer = process.env.SARAYA_CI_POSTGRES_CONTAINER;
  const githubActions = process.env.GITHUB_ACTIONS === 'true';
  if (githubActions && !/^[a-f0-9]{64}$/.test(ciContainer ?? ''))
    throw new Error(
      'GitHub E2E must provide its PostgreSQL service container ID',
    );
  const container = githubActions ? ciContainer! : localContainer;
  const sourceDatabase = githubActions
    ? 'saraya_ci_test'
    : 'saraya_repair_test';
  const port = githubActions ? '5432' : '15432';
  if (
    process.env.NODE_ENV !== 'test' ||
    !['postgresql:', 'postgres:'].includes(url.protocol) ||
    url.hostname !== '127.0.0.1' ||
    url.port !== port ||
    url.pathname !== `/${sourceDatabase}` ||
    url.username !== 'saraya_test'
  )
    throw new Error(
      'Expected the approved local or GitHub disposable PostgreSQL database',
    );
  // Inspect only selected metadata. Container environment values may contain credentials.
  const [running, image, purpose, hostIp, hostPort, db, user] = run('docker', [
    'inspect',
    '--format',
    '{{.State.Running}}|{{.Config.Image}}|{{index .Config.Labels "saraya.purpose"}}|{{(index (index .HostConfig.PortBindings "5432/tcp") 0).HostIp}}|{{(index (index .HostConfig.PortBindings "5432/tcp") 0).HostPort}}|{{range .Config.Env}}{{if or (eq . "POSTGRES_DB=saraya_ci_test") (eq . "POSTGRES_DB=saraya_repair_test")}}{{.}}{{end}}{{end}}|{{range .Config.Env}}{{if eq . "POSTGRES_USER=saraya_test"}}{{.}}{{end}}{{end}}',
    container,
  ])
    .trim()
    .split('|');
  const bindingOk = githubActions
    ? ['0.0.0.0', '127.0.0.1', ''].includes(hostIp)
    : hostIp === '127.0.0.1';
  if (
    running !== 'true' ||
    image !== 'postgres:15-alpine' ||
    !bindingOk ||
    hostPort !== port ||
    db !== `POSTGRES_DB=${sourceDatabase}` ||
    user !== 'POSTGRES_USER=saraya_test' ||
    (!githubActions && purpose !== 'repair-test')
  )
    throw new Error('Unexpected isolated PostgreSQL service container');
  return { url, container, sourceDatabase };
}

function controlSnapshot(container: string, database: string) {
  return JSON.parse(
    psql(
      container,
      database,
      `
    SELECT json_build_object(
      'operations', (SELECT count(*) FROM "OperatorFeeOperation"),
      'notes', (SELECT count(*) FROM "OperatorFeeNote"),
      'journalRows', (SELECT count(*) FROM "AccountingEntryLine"),
      'bankRows', (SELECT count(*) FROM "BankStatementLine"),
      'auditRows', (SELECT count(*) FROM "AuditLog"),
      'operationDigest', (SELECT md5(string_agg((to_jsonb(t)-'sourceOperationId')::text, '' ORDER BY id)) FROM "OperatorFeeOperation" t),
      'noteDigest', (SELECT md5(string_agg((to_jsonb(t)-'offsetReversalId')::text, '' ORDER BY id)) FROM "OperatorFeeNote" t),
      'journalDigest', (SELECT md5(string_agg(to_jsonb(t)::text, '' ORDER BY id)) FROM "AccountingEntry" t),
      'journalLineDigest', (SELECT md5(string_agg(to_jsonb(t)::text, '' ORDER BY id)) FROM "AccountingEntryLine" t),
      'bankDigest', (SELECT md5(string_agg(to_jsonb(t)::text, '' ORDER BY id)) FROM "BankStatementLine" t),
      'auditDigest', (SELECT md5(string_agg(to_jsonb(t)::text, '' ORDER BY id)) FROM "AuditLog" t),
      'balanceDigest', (SELECT md5(string_agg(to_jsonb(t)::text, '' ORDER BY "accountId")) FROM (
        SELECT "accountId", sum(debit-credit) AS balance FROM "AccountingEntryLine" GROUP BY "accountId"
      ) t)
    );`,
    ).trim(),
  ) as Record<string, number | string>;
}

export function rehearseOffsetUpgrade() {
  const { url, container, sourceDatabase } = verifyIsolation();
  const sql = (database: string, input: string) =>
    psql(container, database, input);
  const database = `saraya_offset_${randomBytes(8).toString('hex')}_test`;
  url.pathname = `/${database}`;
  fs.mkdirSync(scratch, { recursive: true });
  const work = fs.mkdtempSync(path.join(scratch, 'migration-'));
  const migrationRoot = path.join(repo, 'server', 'prisma');
  const localMigrations = path.join(work, 'migrations');
  const args = ['exec', container];
  let created = false;
  const dispose = () => {
    try {
      if (created && /^saraya_offset_[0-9a-f]{16}_test$/.test(database))
        run('docker', [
          ...args,
          'dropdb',
          '-U',
          'saraya_test',
          '--if-exists',
          database,
        ]);
    } finally {
      const relative = path.relative(
        fs.realpathSync(scratch),
        fs.realpathSync(work),
      );
      if (/^migration-[a-zA-Z0-9]+$/.test(relative))
        fs.rmSync(work, {
          recursive: true,
          force: true,
          maxRetries: 5,
          retryDelay: 150,
        });
    }
  };
  const migrate = () =>
    run(
      process.execPath,
      [
        path.join(repo, 'server/node_modules/prisma/build/index.js'),
        'migrate',
        'deploy',
        '--schema',
        path.join(work, 'schema.prisma'),
      ],
      undefined,
      work,
      { ...process.env, DATABASE_URL: url.toString() },
    );
  try {
    fs.mkdirSync(localMigrations);
    fs.copyFileSync(
      path.join(migrationRoot, 'schema.prisma'),
      path.join(work, 'schema.prisma'),
    );
    fs.copyFileSync(
      path.join(migrationRoot, 'migrations', 'migration_lock.toml'),
      path.join(localMigrations, 'migration_lock.toml'),
    );
    for (const entry of fs.readdirSync(path.join(migrationRoot, 'migrations'), {
      withFileTypes: true,
    })) {
      if (entry.isDirectory() && entry.name <= historicalHead)
        fs.cpSync(
          path.join(migrationRoot, 'migrations', entry.name),
          path.join(localMigrations, entry.name),
          { recursive: true },
        );
    }
    run('docker', [
      ...args,
      'createdb',
      '-U',
      'saraya_test',
      '--template=template0',
      database,
    ]);
    created = true;
    migrate();
    const headSql =
      'SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NOT NULL ORDER BY migration_name DESC LIMIT 1;';
    if (sql(database, headSql).trim() !== historicalHead)
      throw new Error('Unexpected historical migration head');
    const dump = run('docker', [
      ...args,
      'pg_dump',
      '-U',
      'saraya_test',
      '-d',
      sourceDatabase,
      '--data-only',
      '--no-owner',
      '--no-acl',
      ...[
        '_prisma_migrations',
        'OperatorFeeOffsetMember',
        ...Object.keys(projected),
      ].map((table) => `--exclude-table-data=public."${table}"`),
    ]);
    const copies = Object.entries(projected)
      .map(([table, columns]) => {
        const csv = sql(
          sourceDatabase,
          `COPY (SELECT ${columns} FROM "${table}" ORDER BY id) TO STDOUT WITH (FORMAT csv);`,
        );
        return `COPY "${table}" (${columns}) FROM STDIN WITH (FORMAT csv);\n${csv}\\.\nSELECT setval(pg_get_serial_sequence('"${table}"','id'),(SELECT max(id) FROM "${table}"));`;
      })
      .join('\n');
    // Only the disposable seed import suppresses triggers. Both real migration deployments and the exercise use normal controls.
    sql(
      database,
      `BEGIN; SET LOCAL session_replication_role='replica';\n${dump}\nSET LOCAL search_path TO public;\n${copies}\nCOMMIT;`,
    );
    const before = controlSnapshot(container, database);
    const originalPairs = sql(
      database,
      `SELECT id,"noteId","counterpartId","approvedAt" IS NOT NULL AS posted FROM "OperatorFeeOperation" WHERE kind='OFFSET' ORDER BY id;`,
    )
      .trim()
      .split('\n');
    fs.cpSync(
      path.join(migrationRoot, 'migrations', upgradedHead),
      path.join(localMigrations, upgradedHead),
      { recursive: true },
    );
    const start = performance.now();
    migrate();
    const upgradeMs = Math.round(performance.now() - start);
    const after = controlSnapshot(container, database);
    const upgradedPairs = sql(
      database,
      `SELECT id,"noteId","counterpartId","approvedAt" IS NOT NULL AS posted FROM "OperatorFeeOperation" WHERE kind='OFFSET' ORDER BY id;`,
    )
      .trim()
      .split('\n');
    const membershipRows = sql(
      database,
      `SELECT "operationId",array_agg("noteId" ORDER BY "noteId") FROM "OperatorFeeOffsetMember" GROUP BY "operationId" ORDER BY "operationId";`,
    ).trim();
    if (sql(database, headSql).trim() !== upgradedHead)
      throw new Error('Unexpected upgraded migration head');
    return {
      url: url.toString(),
      dispose,
      before,
      after,
      originalPairs,
      upgradedPairs,
      membershipRows,
      historicalHead,
      upgradedHead,
      upgradeMs,
    };
  } catch (error) {
    dispose();
    throw error;
  }
}

export function writeOffsetEvidence(
  name: 'upgrade' | 'load' | 'capacity',
  evidence: object,
) {
  fs.mkdirSync(scratch, { recursive: true });
  fs.writeFileSync(
    path.join(scratch, `${name}.json`),
    JSON.stringify(
      { generatedAtUtc: new Date().toISOString(), ...evidence },
      null,
      2,
    ) + '\n',
  );
}
