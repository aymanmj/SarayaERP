#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');

function readJson(relPath) {
  return JSON.parse(fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8'));
}

function extractConst(relPath, regex, label) {
  const text = fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
  const match = regex.exec(text);
  if (!match) {
    throw new Error(`Could not extract ${label} from ${relPath}`);
  }
  return match[1];
}

function main() {
  const serverPkg = readJson('server/package.json');
  const clientPkg = readJson('client/package.json');
  const serverLock = readJson('server/package-lock.json');
  const clientLock = readJson('client/package-lock.json');

  const dockerViteVersion = extractConst(
    'client/Dockerfile',
    /ARG\s+VITE_APP_VERSION=([^\s\r\n]+)/,
    'ARG VITE_APP_VERSION',
  );
  const clientAppVersion = extractConst(
    'client/src/config/appVersion.ts',
    /DEFAULT_APP_VERSION\s*=\s*["']([^"']+)["']/,
    'client DEFAULT_APP_VERSION',
  );
  const serverAppVersion = extractConst(
    'server/src/common/version.ts',
    /DEFAULT_APP_VERSION\s*=\s*["']([^"']+)["']/,
    'server DEFAULT_APP_VERSION',
  );

  const checks = [
    { source: 'server/package.json', value: serverPkg.version },
    { source: 'server/package-lock.json (root)', value: serverLock.version },
    {
      source: 'server/package-lock.json (packages[""])',
      value: serverLock.packages?.['']?.version,
    },
    { source: 'server/src/common/version.ts', value: serverAppVersion },
    { source: 'client/package.json', value: clientPkg.version },
    { source: 'client/package-lock.json (root)', value: clientLock.version },
    {
      source: 'client/package-lock.json (packages[""])',
      value: clientLock.packages?.['']?.version,
    },
    { source: 'client/Dockerfile', value: dockerViteVersion },
    { source: 'client/src/config/appVersion.ts', value: clientAppVersion },
  ];

  const canonical = serverPkg.version;
  const mismatches = checks.filter((c) => c.value !== canonical);

  console.log(`Canonical Saraya Medical ERP version: ${canonical}`);
  for (const c of checks) {
    console.log(`  - ${c.source}: ${c.value}`);
  }

  if (!canonical || mismatches.length > 0) {
    console.error('Version mismatch detected:');
    for (const m of mismatches) {
      console.error(`  [FAIL] ${m.source} = "${m.value}" (expected "${canonical}")`);
    }
    process.exit(1);
  }

  console.log(`PASS: All ${checks.length} version sources are synchronized at v${canonical}.`);
}

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.error(`[FAIL] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

module.exports = { main };
