'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  validateHaCompose,
  validateHaNginx,
  validateAlertRules,
  runNchicHaPreflight,
} = require('../scripts/nchic-ha-preflight.cjs');

test('nchic-ha-preflight passes against committed Phase 31 artifacts', () => {
  const res = runNchicHaPreflight();
  assert.equal(res.passed, true, res.errors.join('\n'));
});

test('validateHaCompose rejects :latest image tags and missing PgBouncer pooling', () => {
  const errors = validateHaCompose('services:\n  api:\n    image: foo/bar:latest\n');
  assert.ok(errors.some((e) => e.includes(':latest')));
  assert.ok(errors.some((e) => e.includes('PgBouncer')));
  assert.ok(errors.some((e) => e.includes('clearinghouse_server_1')));
});

test('validateHaNginx rejects missing least_conn or exposed metrics endpoint', () => {
  const errors = validateHaNginx('server { location /api/ {} }', { requireMultiUpstream: true });
  assert.ok(errors.some((e) => e.includes('/api/v1/health/metrics')));
  assert.ok(errors.some((e) => e.includes('least_conn')));
});

test('validateAlertRules detects missing critical SLA alert rules', () => {
  const errors = validateAlertRules('groups:\n  - name: empty\n    rules: []\n');
  assert.equal(errors.length, 7);
});
