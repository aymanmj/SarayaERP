#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');

function validateHaCompose(text) {
  const errors = [];
  const latestMatches = text.match(/^\s*image:\s*[^\s#]+:latest\b.*$/gim);
  if (latestMatches && latestMatches.length > 0) {
    errors.push(`Unpinned :latest images detected: ${latestMatches.join('; ')}`);
  }

  const requiredGuards = [
    'IMAGE_TAG:?',
    'CLEARINGHOUSE_DB_PASSWORD:?',
    'CLEARINGHOUSE_REDIS_PASSWORD:?',
    'CLEARINGHOUSE_JWT_SECRET:?',
    'CLEARINGHOUSE_ATTACHMENT_KEY:?',
    'CLEARINGHOUSE_FALLBACK_HMAC_SECRET:?',
    'CLEARINGHOUSE_CORS_ORIGIN:?',
    'CLEARINGHOUSE_PUBLIC_ORIGIN:?',
  ];
  for (const guard of requiredGuards) {
    if (!text.includes(guard)) {
      errors.push(`Missing fail-closed compose guard "${guard}".`);
    }
  }

  if (!/clearinghouse_server_1\s*:/.test(text) || !/clearinghouse_server_2\s*:/.test(text)) {
    errors.push('HA compose must define at least 2 API replicas (clearinghouse_server_1 & clearinghouse_server_2).');
  }

  if (!/POOL_MODE:\s*transaction/.test(text)) {
    errors.push('HA compose must configure PgBouncer in transaction pool mode.');
  }

  if (!/wal_level=replica/.test(text) || !/archive_mode=on/.test(text) || !/archive_timeout=300/.test(text)) {
    errors.push('HA PostgreSQL primary must enable wal_level=replica, archive_mode=on, and archive_timeout=300.');
  }

  if (!/\/api\/v1\/health\/ready/.test(text)) {
    errors.push('HA compose healthchecks must probe /api/v1/health/ready.');
  }

  return errors;
}

function validateHaNginx(text, options = { requireMultiUpstream: true }) {
  const errors = [];
  if (!/server_tokens\s+off\s*;/.test(text)) {
    errors.push('Nginx must set "server_tokens off;".');
  }
  if (!/location\s+=\s+\/api\/v1\/health\/metrics\s*\{[^}]*deny\s+all\s*;/s.test(text)) {
    errors.push('Nginx must restrict /api/v1/health/metrics with IP allowlist + "deny all;".');
  }
  if (!/location\s+~\s+\/\\\.\s*\{[^}]*deny\s+all\s*;/s.test(text)) {
    errors.push('Nginx must deny hidden dotfiles.');
  }
  if (options.requireMultiUpstream) {
    if (!/least_conn\s*;/.test(text)) {
      errors.push('HA Nginx upstream must use least_conn balancing.');
    }
    if (!/clearinghouse_server_1:4100/.test(text) || !/clearinghouse_server_2:4100/.test(text)) {
      errors.push('HA Nginx upstream must balance across both clearinghouse_server_1 and clearinghouse_server_2.');
    }
    if (!/proxy_next_upstream\s+error\s+timeout/.test(text)) {
      errors.push('HA Nginx must configure proxy_next_upstream failover.');
    }
  }
  return errors;
}

function validateAlertRules(text) {
  const errors = [];
  const requiredAlerts = [
    'NchicInstanceDown',
    'NchicDatabaseDown',
    'NchicRedisDown',
    'NchicOutboxDeadLetterGrowing',
    'NchicOutboxBacklogStale',
    'NchicHighErrorRate',
    'NchicSlaLatencyBreached',
  ];
  for (const name of requiredAlerts) {
    if (!text.includes(`alert: ${name}`)) {
      errors.push(`Missing required NCHIC alert rule: ${name}`);
    }
  }
  return errors;
}

function runNchicHaPreflight(repoRoot = path.resolve(__dirname, '..')) {
  const composePath = path.join(repoRoot, 'docker-compose.clearinghouse.ha.yml');
  const haNginxPath = path.join(repoRoot, 'docker', 'clearinghouse-nginx-ha.conf');
  const vpsNginxPath = path.join(repoRoot, 'docker', 'clearinghouse-nginx.conf');
  const rulesPath = path.join(repoRoot, 'monitoring', 'nchic.alert.rules.yml');

  const errors = [
    ...validateHaCompose(fs.readFileSync(composePath, 'utf8')),
    ...validateHaNginx(fs.readFileSync(haNginxPath, 'utf8'), { requireMultiUpstream: true }),
    ...validateHaNginx(fs.readFileSync(vpsNginxPath, 'utf8'), { requireMultiUpstream: false }),
    ...validateAlertRules(fs.readFileSync(rulesPath, 'utf8')),
  ];

  return { passed: errors.length === 0, errors };
}

if (require.main === module) {
  const result = runNchicHaPreflight();
  if (!result.passed) {
    console.error('FAIL: NCHIC HA preflight failed:');
    for (const err of result.errors) console.error('  -', err);
    process.exit(1);
  }
  console.log('PASS: NCHIC Phase 31 HA compose, Nginx LB, metrics restriction, and alert rules validated.');
}

module.exports = {
  validateHaCompose,
  validateHaNginx,
  validateAlertRules,
  runNchicHaPreflight,
};
