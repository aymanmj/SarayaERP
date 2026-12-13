import { run, psql, verifyIsolation } from './isolated-postgres';
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { tmpdir } from 'node:os';
import { performance } from 'node:perf_hooks';

const repo = path.resolve(__dirname, '../../..');

// Apply the same migrations as a deployment. Only the isolated fixture import
// may bypass business triggers, never the upgrade or subsequent operations.
export function prepareMigration(historicalHead: string, upgradedHead: string) {
  const { url, container, sourceDatabase } = verifyIsolation();
  const sql = (database: string, input: string) =>
    psql(container, database, input);
  const database = `saraya_upgrade_${randomBytes(8).toString('hex')}_test`;
  url.pathname = `/${database}`;
  // Keep the disposable Prisma tree outside the watched checkout on Windows.
  const tempRoot = fs.realpathSync(tmpdir());
  const work = fs.mkdtempSync(path.join(tempRoot, 'saraya-upgrade-migration-'));
  const migrationRoot = path.join(repo, 'server', 'prisma');
  const localMigrations = path.join(work, 'migrations');
  const args = ['exec', container];
  let created = false;
  const dispose = () => {
    try {
      if (created && /^saraya_upgrade_[0-9a-f]{16}_test$/.test(database))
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
      if (/^saraya-upgrade-migration-[a-zA-Z0-9]+$/.test(relative))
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

    const upgrade = () => {
      fs.cpSync(
        path.join(migrationRoot, 'migrations', upgradedHead),
        path.join(localMigrations, upgradedHead),
        { recursive: true },
      );
      const start = performance.now();
      migrate();
      const upgradeMs = Math.round(performance.now() - start);
      if (sql(database, headSql).trim() !== upgradedHead)
        throw new Error('Unexpected upgraded migration head');
      return upgradeMs;
    };
    return {
      url: url.toString(),
      container,
      sourceDatabase,
      database,
      dispose,
      upgrade,
      redeploy: migrate,
    };
  } catch (error) {
    dispose();
    throw error;
  }
}
