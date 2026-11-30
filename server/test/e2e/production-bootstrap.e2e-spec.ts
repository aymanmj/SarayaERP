import { PrismaClient } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { resetDatabase } from '../db-reset';

const run = promisify(execFile);

describe('production bootstrap', () => {
  const prisma = new PrismaClient();
  let workDir: string;

  beforeAll(async () => {
    workDir = await mkdtemp(join(tmpdir(), 'saraya-bootstrap-test-'));
    await resetDatabase(prisma);
  });

  afterAll(async () => {
    await prisma.$disconnect();
    if (workDir) await rm(workDir, { force: true, recursive: true });
  });

  it('requires a password on first boot and preserves the first user after setup', async () => {
    const passwordFile = join(workDir, 'bootstrap-password');
    const bootstrap = () =>
      run(
        process.execPath,
        ['-r', 'ts-node/register/transpile-only', 'prisma/seed.ts'],
        {
          env: {
            ...process.env,
            NODE_ENV: 'production',
            SARAYA_DEPLOYMENT_MODE: 'production',
            SARAYA_BOOTSTRAP_PASSWORD_FILE: passwordFile,
          },
        },
      );

    await expect(bootstrap()).rejects.toThrow(
      'requires a readable bootstrap password',
    );
    expect(await prisma.user.count()).toBe(0);

    const password = 'synthetic-production-bootstrap-2026';
    await writeFile(passwordFile, password + '\n', { mode: 0o600 });
    await Promise.all([bootstrap(), bootstrap()]);
    const users = await prisma.user.findMany({
      include: { userRoles: { include: { role: true } } },
    });
    expect(users).toHaveLength(1);
    const [admin] = users;
    expect(admin.username).toBe('admin');
    expect(admin.userRoles.map(({ role }) => role.name)).toEqual(['ADMIN']);
    expect(await bcrypt.compare(password, admin.passwordHash)).toBe(true);

    await prisma.user.update({
      where: { id: admin.id },
      data: { username: 'configured-site-admin' },
    });
    await rm(passwordFile);
    await bootstrap();
    expect(await prisma.user.count()).toBe(1);
    const configured = await prisma.user.findUniqueOrThrow({
      where: { id: admin.id },
    });
    expect(configured.username).toBe('configured-site-admin');
    expect(configured.passwordHash).toBe(admin.passwordHash);
  });
});
