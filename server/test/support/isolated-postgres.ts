import { spawnSync } from 'node:child_process';
const localContainer = 'saraya-repair-postgres-v2-20261106';

export function run(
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

export function psql(container: string, database: string, input: string) {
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

export function verifyIsolation() {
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
