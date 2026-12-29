import { PrismaClient } from '@prisma/client';
import { run, psql } from './isolated-postgres';
import {
  getHistoricalDumpExclusions,
  prepareMigration,
  stripMissingSequenceSetvals,
} from './migration-rehearsal';

const tables = [
  'NationalAppealSupplement',
  'NationalClaimAppeal',
  'ERATransaction',
  'ERALineItem',
  'BankStatementLine',
  'ClaimReceipt',
  'ClaimReceiptRefund',
  'Claim',
  'Invoice',
  'AccountingEntry',
  'AccountingEntryLine',
  'FinancialPeriod',
  'AuditLog',
] as const;

export async function withSupplementUpgrade(
  exercise: (clone: PrismaClient) => Promise<void>,
) {
  const fixture = prepareMigration(
    '20261212170000_national_appeal_supplements',
    '20261212190000_supplement_reconciliation',
  );
  const { container, database, sourceDatabase } = fixture;
  const sql = (query: string) => psql(container, database, query).trim();
  const snapshot = () =>
    sql(
      tables
        .map(
          (table) => `SELECT '${table}',count(*),
    md5(string_agg(to_jsonb(t)::text,'' ORDER BY to_jsonb(t)::text COLLATE "C"))
    FROM "${table}" t`,
        )
        .join(' UNION ALL ') + ' ORDER BY 1;',
    );
  try {
    // Both scenarios use only 21.3-compatible bank statements. The new outbox
    // must be populated by the real migration, not copied from the test app.
    const excludedTables = getHistoricalDumpExclusions(
      container,
      sourceDatabase,
      database,
      [
        '_prisma_migrations',
        'SupplementReversal',
        'SupplementResultDelivery',
        'DischargeSummary',
        'BiometricDevice',
        'NotificationChannelConfig',
        'NotificationDeliveryLog',
        'StaffSession',
      ],
    );
    const dump = stripMissingSequenceSetvals(
      container,
      database,
      run('docker', [
        'exec',
        container,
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
    sql(
      `BEGIN; SET LOCAL session_replication_role='replica';\n${dump}\nCOMMIT;`,
    );
    if (sql('SELECT count(*) FROM "NationalAppealSupplement";') !== '1')
      throw new Error('Expected exactly one historical supplement');
    const before = snapshot();
    fixture.upgrade();
    const pending = () =>
      sql('SELECT to_jsonb(d) FROM "SupplementResultDelivery" d ORDER BY id;');
    const initial = pending();
    fixture.redeploy();
    if (pending() !== initial || snapshot() !== before)
      throw new Error(
        'Supplement upgrade changed financial history or replayed the backfill',
      );
    const clone = new PrismaClient({ datasourceUrl: fixture.url });
    try {
      await exercise(clone);
      if (snapshot() !== before)
        throw new Error('Result delivery changed financial history');
    } finally {
      await clone.$disconnect();
    }
  } finally {
    fixture.dispose();
  }
}
