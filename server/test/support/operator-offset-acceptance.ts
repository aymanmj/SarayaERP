import { run, psql, verifyIsolation } from './isolated-postgres';
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { tmpdir } from 'node:os';
import { performance } from 'node:perf_hooks';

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
  // Keep the disposable Prisma tree outside the watched checkout on Windows.
  const tempRoot = fs.realpathSync(tmpdir());
  const work = fs.mkdtempSync(path.join(tempRoot, 'saraya-offset-migration-'));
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
      const relative = path.relative(tempRoot, fs.realpathSync(work));
      if (/^saraya-offset-migration-[a-zA-Z0-9]+$/.test(relative))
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
        'NationalClaimAppeal',
        'NationalPreAuthLine',
        'SupplementReversal',
        'SupplementResultDelivery',
        'NationalAppealSupplement',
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
