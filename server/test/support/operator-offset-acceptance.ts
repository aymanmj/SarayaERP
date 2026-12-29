import { run, psql } from './isolated-postgres';
import {
  getHistoricalDumpExclusions,
  prepareMigration,
  stripMissingSequenceSetvals,
} from './migration-rehearsal';
import * as fs from 'node:fs';
import * as path from 'node:path';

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
  const { url, container, sourceDatabase, database, dispose, upgrade } =
    prepareMigration(historicalHead, upgradedHead);
  const sql = (target: string, input: string) => psql(container, target, input);
  const args = ['exec', container];
  try {
    const excludedTables = getHistoricalDumpExclusions(
      container,
      sourceDatabase,
      database,
      [
        '_prisma_migrations',
        'OperatorFeeOffsetMember',
        'NationalClaimAppeal',
        'NationalPreAuthLine',
        'SupplementReversal',
        'SupplementResultDelivery',
        'NationalAppealSupplement',
        'DischargeSummary',
        'BiometricDevice',
        'NotificationChannelConfig',
        'NotificationDeliveryLog',
        'StaffSession',
        ...Object.keys(projected),
      ],
    );
    const dump = stripMissingSequenceSetvals(
      container,
      database,
      run('docker', [
        ...args,
        'pg_dump',
        '-U',
        'saraya_test',
        '-d',
        sourceDatabase,
        '--data-only',
        '--no-owner',
        '--no-acl',
        ...excludedTables.map(
          (table) => `--exclude-table-data=public."${table}"`,
        ),
      ]),
    );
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
    const upgradeMs = upgrade();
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
    return {
      url,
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
