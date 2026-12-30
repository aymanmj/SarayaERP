'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const {
  parseEnvFile,
  runProductionPreflight,
} = require('../scripts/production-preflight.cjs');

const REPO_ROOT = path.resolve(__dirname, '..');
const INIT_SCRIPT = path.join(REPO_ROOT, 'scripts', 'init-onprem-hospital-site.sh');

function resolveBashExecutable() {
  if (process.platform === 'win32') {
    const gitBash = 'C:\\Program Files\\Git\\bin\\bash.exe';
    if (fs.existsSync(gitBash)) {
      return gitBash;
    }
  }
  return 'bash';
}

function toPosixPath(targetPath) {
  if (process.platform !== 'win32') {
    return targetPath;
  }
  return targetPath
    .replace(/\\/g, '/')
    .replace(/^([A-Za-z]):/, (_, drive) => `/${drive.toLowerCase()}`);
}

test('init-onprem-hospital-site.sh generates valid SAN TLS certs, Vault TLS overlay, and preflight-clean .env.production', () => {
  const bashExe = resolveBashExecutable();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'saraya-onprem-site-'));
  const siteDir = path.join(tmpDir, 'hospital-site');

  try {
    const out = execFileSync(
      bashExe,
      [
        toPosixPath(INIT_SCRIPT),
        '--site-dir',
        toPosixPath(siteDir),
        '--hospital-domain',
        'his.tripoli-medical.ly',
        '--lan-ip',
        '192.168.50.10',
        '--image-tag',
        'v2.0.0-rc1',
        '--dr-vault-endpoint',
        'https://dr.alsarayatech.ly',
      ],
      { encoding: 'utf8' },
    );
    assert.match(out, /ONPREM_SITE_INITIALIZED/);
    assert.match(out, /PASS: All production preflight checks succeeded\./);

    const expectedFiles = [
      'certs/ca.crt',
      'certs/ca.key',
      'certs/nginx.crt',
      'certs/nginx.key',
      'certs/fullchain.pem',
      'certs/privkey.pem',
      'certs/vault.crt',
      'certs/vault.key',
      'vault/vault-tls.hcl',
      'docker-compose.vault-tls.override.yml',
      '.env.production',
      'secrets/bootstrap-admin-password',
      'dr-tenant.env.template',
      'run-offsite-sync.sh',
      'saraya-offsite-sync.cron',
      'upgrade-agent.env.template',
    ];
    for (const rel of expectedFiles) {
      assert.equal(fs.existsSync(path.join(siteDir, rel)), true, `Missing ${rel}`);
    }

    // Verify full preflight with zero errors and zero VAULT_ADDR/VAULT_CACERT/COOKIE_SECURE warnings
    const envPath = path.join(siteDir, '.env.production');
    const preflight = runProductionPreflight({ envFile: envPath });
    assert.equal(preflight.errors.length, 0, preflight.errors.join('\n'));
    const envWarnings = preflight.warnings.filter(
      (w) =>
        !w.includes('Default vault local config') &&
        (w.includes('VAULT_ADDR') || w.includes('VAULT_CACERT') || w.includes('COOKIE_SECURE')),
    );
    assert.deepEqual(envWarnings, []);

    // Verify 7 independent random secrets (no duplicates, strong length)
    const envMap = parseEnvFile(fs.readFileSync(envPath, 'utf8'));
    const secretKeys = [
      'JWT_SECRET',
      'ENCRYPTION_KEY',
      'ENCRYPTION_SALT',
      'POSTGRES_PASSWORD',
      'REDIS_PASSWORD',
      'GRAFANA_PASSWORD',
      'VAULT_TOKEN',
    ];
    const values = secretKeys.map((k) => envMap[k]);
    assert.equal(new Set(values).size, 7);
    assert.ok(envMap.JWT_SECRET.length >= 64);
    assert.ok(envMap.ENCRYPTION_KEY.length >= 64);
    assert.equal(envMap.IMAGE_TAG, 'v2.0.0-rc1');
    assert.equal(envMap.VAULT_ADDR, 'https://vault:8200');
    assert.equal(envMap.VAULT_CACERT, '/etc/saraya/certs/ca.crt');
    assert.equal(envMap.OFFSITE_BACKUP_EXPECTED, 'true');

    // Verify TLS certificate chain & SANs via openssl inside bash
    const verifyOut = execFileSync(
      bashExe,
      [
        '-c',
        [
          `openssl verify -CAfile "${toPosixPath(path.join(siteDir, 'certs/ca.crt'))}" "${toPosixPath(path.join(siteDir, 'certs/nginx.crt'))}"`,
          `openssl verify -CAfile "${toPosixPath(path.join(siteDir, 'certs/ca.crt'))}" "${toPosixPath(path.join(siteDir, 'certs/vault.crt'))}"`,
          `openssl x509 -in "${toPosixPath(path.join(siteDir, 'certs/nginx.crt'))}" -noout -ext subjectAltName`,
          `openssl x509 -in "${toPosixPath(path.join(siteDir, 'certs/vault.crt'))}" -noout -ext subjectAltName`,
        ].join(' && '),
      ],
      { encoding: 'utf8' },
    );
    assert.match(verifyOut, /nginx\.crt: OK/);
    assert.match(verifyOut, /vault\.crt: OK/);
    assert.match(verifyOut, /DNS:his\.tripoli-medical\.ly/);
    assert.match(verifyOut, /IP Address:192\.168\.50\.10/);
    assert.match(verifyOut, /DNS:vault/);

    // Verify Vault TLS config & overlay contents
    const vaultHcl = fs.readFileSync(path.join(siteDir, 'vault/vault-tls.hcl'), 'utf8');
    assert.match(vaultHcl, /tls_disable\s*=\s*0/);
    const overlay = fs.readFileSync(
      path.join(siteDir, 'docker-compose.vault-tls.override.yml'),
      'utf8',
    );
    assert.match(overlay, /\/etc\/saraya\/certs\/ca\.crt/);
    assert.match(overlay, /\/etc\/nginx\/certs\/fullchain\.pem/);

    const upgradeEnvTpl = fs.readFileSync(
      path.join(siteDir, 'upgrade-agent.env.template'),
      'utf8',
    );
    assert.match(upgradeEnvTpl, /ENV_FILE=.*\.env\.production/);
    assert.match(upgradeEnvTpl, /data\/license\/machine\.id/);
    assert.match(upgradeEnvTpl, /data\/license\/public\.key/);
    assert.match(upgradeEnvTpl, /docker-compose\.vault-tls\.override\.yml/);
    assert.match(upgradeEnvTpl, /SARAYA_FLEET_AUTH_TOKEN=/);

    // Verify fail-closed idempotency guard (refuses overwrite without --force)
    const originalEnv = fs.readFileSync(envPath, 'utf8');
    assert.throws(() =>
      execFileSync(
        bashExe,
        [
          toPosixPath(INIT_SCRIPT),
          '--site-dir',
          toPosixPath(siteDir),
          '--hospital-domain',
          'his.tripoli-medical.ly',
          '--lan-ip',
          '192.168.50.10',
        ],
        { encoding: 'utf8' },
      ),
    );
    assert.equal(fs.readFileSync(envPath, 'utf8'), originalEnv);

    // Reject unpinned :latest tag and localhost domain
    assert.throws(() =>
      execFileSync(
        bashExe,
        [
          toPosixPath(INIT_SCRIPT),
          '--site-dir',
          toPosixPath(path.join(tmpDir, 'bad-tag')),
          '--hospital-domain',
          'his.tripoli-medical.ly',
          '--lan-ip',
          '192.168.50.10',
          '--image-tag',
          'latest',
        ],
        { encoding: 'utf8' },
      ),
    );
    assert.throws(() =>
      execFileSync(
        bashExe,
        [
          toPosixPath(INIT_SCRIPT),
          '--site-dir',
          toPosixPath(path.join(tmpDir, 'bad-domain')),
          '--hospital-domain',
          'localhost',
          '--lan-ip',
          '192.168.50.10',
        ],
        { encoding: 'utf8' },
      ),
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
