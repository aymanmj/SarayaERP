import { fork, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { startTestGateway } from '../nursing-test-gateway';

export type CapacityGateway = Awaited<ReturnType<typeof startTestGateway>>;

function startWorker(workers: ChildProcess[]) {
  const worker = fork(resolve('test/nursing-load-worker.cjs'), [], {
    execArgv: [],
    env: {
      ...process.env,
      NURSING_LOAD_GATEWAY: 'true',
      NURSING_LOAD_PROFILE: 'false',
      SARAYA_OPERATOR_CAPACITY_WORKER: 'true',
    },
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
  });
  workers.push(worker);
  return new Promise<string>((done, reject) => {
    const timeout = setTimeout(
      () => reject(new Error('Operator load worker readiness timed out')),
      45000,
    );
    worker.once('error', (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    worker.once('exit', (code) => {
      clearTimeout(timeout);
      reject(new Error(`Operator load worker exited with code ${code}`));
    });
    worker.once('message', (message: unknown) => {
      clearTimeout(timeout);
      const port = (message as { port?: unknown } | null)?.port;
      if (
        typeof port !== 'number' ||
        !Number.isInteger(port) ||
        port < 1 ||
        port > 65535
      ) {
        reject(new Error('Invalid operator load worker port'));
        return;
      }
      done(`http://127.0.0.1:${port}`);
    });
  });
}

async function stopWorker(worker: ChildProcess) {
  if (worker.exitCode !== null || worker.signalCode !== null || !worker.pid)
    return;
  const finished = once(worker, 'exit');
  const timeout = setTimeout(() => worker.kill(), 10000);
  try {
    if (worker.connected)
      worker.send('shutdown', (error) => {
        if (error) worker.kill();
      });
    else worker.kill();
    await finished;
  } finally {
    clearTimeout(timeout);
  }
}

export async function withOperatorCapacityGateway(
  run: (gateway: CapacityGateway | null) => Promise<void>,
) {
  if (process.env.SARAYA_OPERATOR_CAPACITY !== 'true') return run(null);
  const workers: ChildProcess[] = [];
  let gateway: CapacityGateway | undefined;
  try {
    const upstreams = await Promise.all([
      startWorker(workers),
      startWorker(workers),
    ]);
    gateway = await startTestGateway(upstreams);
    await run(gateway);
  } finally {
    try {
      gateway?.close();
    } finally {
      await Promise.all(workers.map(stopWorker));
    }
  }
}
