import { fork, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import { once } from 'node:events';
import * as path from 'node:path';
import request from 'supertest';
import { run, verifyIsolation } from './isolated-postgres';

type Identity = {
  provider: string;
  payer: string;
  policy: string;
  member: string;
  patient: string;
};
type Dispatch = {
  delivered: number;
  retryScheduled: number;
  rows: {
    eventType: string;
    deliveryId: string;
    status: string;
    attemptCount: number;
    lastHttpStatus: number;
  }[];
};
type Partner = {
  url: string;
  payerSecret: string;
  dispatch: () => Promise<Dispatch>;
  interruptSettlement: () => Promise<Dispatch>;
  deferAppealOnce: () => void;
  awaitAutomaticDelivery: () => Promise<Dispatch>;
};

function nextMessage<T>(child: ChildProcess): Promise<T> {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      child.off('message', receive);
      child.off('exit', fail);
      child.off('error', fail);
    };
    function fail() {
      cleanup();
      reject(new Error('Partner process exited or timed out'));
    }
    function receive(data: T) {
      cleanup();
      resolve(data);
    }
    const timer = setTimeout(fail, 30000);
    child.once('message', receive).once('exit', fail).once('error', fail);
  });
}

export async function withNationalPartner(
  server: Server,
  id: Identity,
  exercise: (peer: Partner) => Promise<void>,
) {
  const { url, container } = verifyIsolation();
  if (
    url.port !== '15432' ||
    process.env.REDIS_HOST !== '127.0.0.1' ||
    process.env.REDIS_PORT !== '16379'
  )
    throw new Error('Only the local repair stack is supported');
  const cwd = path.resolve(__dirname, '../../../clearinghouse-server');
  const database = 'saraya_partner_' + randomBytes(8).toString('hex') + '_test';
  url.pathname = '/' + database;
  const secret = randomUUID(),
    signing = randomUUID(),
    payerSecret = randomUUID();
  const settings: Record<string, string> = {
    CLEARINGHOUSE_CLIENT_ID: id.provider,
    CLEARINGHOUSE_CLIENT_SECRET: secret,
    CLEARINGHOUSE_HMAC_SECRET: signing,
    CLEARINGHOUSE_BASE_URL: '',
    CLEARINGHOUSE_MTLS_SUBJECT_DN: '',
    CLEARINGHOUSE_MTLS_KEY_FILE: '',
    CLEARINGHOUSE_MTLS_CA_FILE: '',
    CLEARINGHOUSE_MTLS_CERT_FILE: '',
  };
  const original = Object.keys(settings).map(
    (k) => [k, process.env[k]] as const,
  );
  // Forward the exact signed body. Simulate one lost ACK per event type.
  const loseAck = new Set([
    'CLAIM_BATCH_SETTLED',
    'CLAIM_APPEAL_DECIDED',
    'CLAIM_APPEAL_SETTLED',
  ]);
  let interrupt: (() => void) | undefined;
  let deferAppeal = false;
  async function forward(req: IncomingMessage, res: ServerResponse) {
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      if (
        deferAppeal &&
        req.headers['x-saraya-event-type'] === 'CLAIM_APPEAL_DECIDED'
      ) {
        deferAppeal = false;
        res.writeHead(503).end();
        return;
      }
      const post = request(server).post('/webhooks/clearinghouse/inbound');
      for (const [key, val] of Object.entries(req.headers)) {
        if (
          (key === 'content-type' || key.startsWith('x-saraya-')) &&
          typeof val === 'string'
        )
          post.set(key, val);
      }
      const response = await post.send(Buffer.concat(chunks).toString('utf8'));
      if (
        response.status === 200 &&
        interrupt &&
        req.headers['x-saraya-event-type'] === 'CLAIM_BATCH_SETTLED'
      ) {
        // Commit in the hospital, then kill the sender before returning an HTTP response.
        interrupt();
        interrupt = undefined;
        return;
      }
      if (
        response.status === 200 &&
        loseAck.delete(String(req.headers['x-saraya-event-type']))
      ) {
        res.writeHead(503).end();
        return;
      }
      res.writeHead(response.status).end();
    } catch {
      res.writeHead(502).end();
    }
  }
  const relay = createServer((req, res) => void forward(req, res));
  let child: ChildProcess | undefined;
  run('docker', [
    'exec',
    container,
    'createdb',
    '-U',
    'saraya_test',
    '--template=template0',
    database,
  ]);
  try {
    const env = { ...process.env, DATABASE_URL: url.toString() };
    run(
      process.execPath,
      [
        path.join(cwd, 'node_modules/prisma/build/index.js'),
        'migrate',
        'deploy',
      ],
      undefined,
      cwd,
      env,
    );
    relay.listen(0, '127.0.0.1');
    await once(relay, 'listening');
    const addr = relay.address();
    if (!addr || typeof addr === 'string')
      throw new Error('Missing local callback');
    const workerEnv = {
      ...env,
      CLEARINGHOUSE_REDIS_HOST: '127.0.0.1',
      CLEARINGHOUSE_REDIS_PORT: '16379',
      CLEARINGHOUSE_REDIS_PASSWORD: process.env.REDIS_PASSWORD,
      OUTBOX_POLL_INTERVAL_MS: '5000',
      CLEARINGHOUSE_ATTACHMENT_KEY: randomBytes(32).toString('hex'),
      CLEARINGHOUSE_JWT_SECRET: randomUUID(),
      TEST_CALLBACK:
        'http://127.0.0.1:' + addr.port + '/webhooks/clearinghouse/inbound',
      TEST_PROVIDER: id.provider,
      TEST_PAYER: id.payer,
      TEST_PATIENT: id.patient,
      TEST_MEMBER: id.member,
      TEST_POLICY: id.policy,
      TEST_SECRET: secret,
      TEST_PAYER_SECRET: payerSecret,
      TEST_SIGNING: signing,
    };
    async function boot(port = '0') {
      const resume = port !== '0';
      const worker = fork(path.join(cwd, 'test/partner-fixture.ts'), [], {
        cwd,
        execArgv: ['-r', 'ts-node/register/transpile-only'],
        env: {
          ...workerEnv,
          TEST_PORT: port,
          TEST_RESUME: String(resume),
          OUTBOX_WORKER_ENABLED: String(resume),
        },
      });
      child = worker;
      return nextMessage<{ url: string }>(worker);
    }
    const ready = await boot();
    if (!/^http:\/\/127\.0\.0\.1:\d+\/api\/v1$/.test(ready.url))
      throw new Error('Unexpected partner URL');
    Object.assign(process.env, settings, { CLEARINGHOUSE_BASE_URL: ready.url });
    const command = (name: string) => {
      const worker = child!;
      const result = nextMessage<Dispatch>(worker);
      worker.send(name);
      return result;
    };
    async function waitForStatus(status: string) {
      const until = Date.now() + 60_000;
      do {
        const snapshot = await command('observe');
        if (snapshot.rows.at(-1)?.status === status) return snapshot;
        await new Promise((resolve) => setTimeout(resolve, 250));
      } while (Date.now() < until);
      throw new Error('Timed out waiting for outbox ' + status);
    }
    await exercise({
      url: ready.url,
      payerSecret,
      dispatch: () => command('dispatch'),
      deferAppealOnce: () => {
        deferAppeal = true;
      },
      interruptSettlement: async () => {
        const worker = child!;
        const exit = once(worker, 'exit');
        let received = false;
        interrupt = () => {
          received = true;
          worker.kill('SIGKILL');
        };
        const timeout = setTimeout(() => worker.kill('SIGKILL'), 16000);
        try {
          await command('start');
          await exit;
          if (!received) throw new Error('Settlement did not reach receiver');
        } finally {
          clearTimeout(timeout);
        }
        const restarted = await boot(new URL(ready.url).port);
        if (restarted.url !== ready.url)
          throw new Error('Partner listener changed');
        const lease = await command('observe');
        if (lease.rows.at(-1)?.status !== 'PROCESSING')
          throw new Error('Expected interrupted worker lease');
        return waitForStatus('RETRY_SCHEDULED');
      },
      awaitAutomaticDelivery: async () => {
        const delivered = await waitForStatus('DELIVERED');
        await command('stop');
        return delivered;
      },
    });
  } finally {
    for (const [k, v] of original) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    if (child && child.exitCode === null && !child.signalCode) {
      const worker = child;
      const exit = once(worker, 'exit');
      const kill = setTimeout(() => worker.kill(), 5000);
      if (worker.connected) worker.disconnect();
      try {
        await exit;
      } finally {
        clearTimeout(kill);
      }
    }
    relay.closeAllConnections();
    relay.close();
    run('docker', ['exec', container, 'dropdb', '-U', 'saraya_test', database]);
  }
}
