'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  UAT_PHASE6_GATES,
  selectGates,
  resolveScratchOutputDir,
  parseJestSummary,
  parseNodeTestSummary,
  runUatPhase6Rehearsal,
} = require('../scripts/run-uat-phase6-rehearsal.cjs');

const REPO_ROOT = path.resolve(__dirname, '..');

test('all 14 UAT Phase 6 gates have unique IDs and point to existing files on disk', () => {
  assert.equal(UAT_PHASE6_GATES.length, 14);
  const seenIds = new Set();
  const seenSlugs = new Set();

  for (const gate of UAT_PHASE6_GATES) {
    assert.ok(gate.id && !seenIds.has(gate.id), `Duplicate or missing gate id: ${gate.id}`);
    assert.ok(gate.slug && !seenSlugs.has(gate.slug), `Duplicate or missing gate slug: ${gate.slug}`);
    seenIds.add(gate.id);
    seenSlugs.add(gate.slug);

    assert.ok(gate.department && gate.department.length > 3);
    assert.ok(Array.isArray(gate.registerIds) && gate.registerIds.length >= 1);

    const target =
      gate.type === 'isolated-e2e'
        ? path.join(REPO_ROOT, 'server', gate.testPath)
        : path.join(REPO_ROOT, gate.script);
    assert.ok(fs.existsSync(target), `Missing target file for ${gate.id}: ${target}`);
  }

  assert.equal(selectGates('quick').length, 7);
  assert.equal(selectGates('full').length, 14);
});

test('parseJestSummary and parseNodeTestSummary parse test metrics cleanly', () => {
  const jestSample = [
    'PASS test/e2e/blood-bank-cap04.e2e-spec.ts (9.41 s)',
    'Test Suites: 1 passed, 1 total',
    'Tests:       1 skipped, 8 passed, 9 total',
  ].join('\n');

  const jestParsed = parseJestSummary(jestSample);
  assert.equal(jestParsed.runner, 'jest');
  assert.equal(jestParsed.suites.passed, 1);
  assert.equal(jestParsed.suites.total, 1);
  assert.equal(jestParsed.tests.passed, 8);
  assert.equal(jestParsed.tests.skipped, 1);
  assert.equal(jestParsed.tests.total, 9);

  const nodeTestSample = [
    'ℹ tests 4',
    'ℹ pass 4',
    'ℹ fail 0',
    'ℹ skipped 0',
  ].join('\n');
  const nodeParsed = parseNodeTestSummary(nodeTestSample);
  assert.equal(nodeParsed.runner, 'node:test');
  assert.equal(nodeParsed.tests.passed, 4);
  assert.equal(nodeParsed.tests.failed, 0);
  assert.equal(nodeParsed.tests.total, 4);
});

test('resolveScratchOutputDir rejects paths outside scratch/', () => {
  assert.throws(() => resolveScratchOutputDir(REPO_ROOT, '../outside'), /inside scratch/i);
  assert.throws(() => resolveScratchOutputDir(REPO_ROOT, 'docs/phase6'), /inside scratch/i);
  assert.throws(() => resolveScratchOutputDir(REPO_ROOT, 'scratch'), /inside scratch/i);
  const valid = resolveScratchOutputDir(REPO_ROOT, 'scratch/test-uat-phase6-dir');
  assert.ok(valid.startsWith(path.join(REPO_ROOT, 'scratch')));
});

test('runUatPhase6Rehearsal dry-run writes JSON and Markdown reports with pending human acceptance notice', () => {
  const relDir = `scratch/test-uat-dryrun-${Date.now()}`;
  const absDir = path.join(REPO_ROOT, relDir);
  try {
    const { report, jsonPath, mdPath } = runUatPhase6Rehearsal({
      profile: 'quick',
      dryRun: true,
      outputDir: relDir,
    });

    assert.equal(report.passed, true);
    assert.equal(report.passedCount, 7);
    assert.equal(report.failedCount, 0);
    assert.match(report.humanAcceptanceStatus, /HUMAN_SIGN_OFF_REQUIRED/);
    assert.ok(fs.existsSync(jsonPath));
    assert.ok(fs.existsSync(mdPath));

    const mdContent = fs.readFileSync(mdPath, 'utf8');
    assert.match(mdContent, /HUMAN_SIGN_OFF_REQUIRED/);
    assert.match(mdContent, /UAT-PRE-01/);
  } finally {
    fs.rmSync(absDir, { recursive: true, force: true });
  }
});

test('runUatPhase6Rehearsal fails closed when any gate returns non-zero exit code', () => {
  const relDir = `scratch/test-uat-fail-${Date.now()}`;
  const absDir = path.join(REPO_ROOT, relDir);
  const executedOrder = [];

  try {
    const { report } = runUatPhase6Rehearsal({
      profile: 'quick',
      outputDir: relDir,
      executor: ({ gate }) => {
        executedOrder.push(gate.id);
        if (gate.id === 'UAT-PRE-04') {
          return {
            exitCode: 1,
            durationMs: 120,
            summary: { runner: 'jest', suites: { passed: 0, failed: 1, skipped: 0, total: 1 }, tests: { passed: 0, failed: 1, skipped: 0, todo: 0, total: 1 } },
            error: 'Synthetic isolation check failure',
          };
        }
        return {
          exitCode: 0,
          durationMs: 45,
          summary: null,
          error: null,
        };
      },
    });

    assert.deepEqual(executedOrder, [
      'UAT-PRE-01',
      'UAT-PRE-02',
      'UAT-PRE-03',
      'UAT-PRE-04',
      'UAT-PRE-05',
      'UAT-PRE-07',
      'UAT-PRE-13',
    ]);
    assert.equal(report.passed, false);
    assert.equal(report.passedCount, 6);
    assert.equal(report.failedCount, 1);
    const failedGate = report.gates.find((g) => g.id === 'UAT-PRE-04');
    assert.equal(failedGate.status, 'FAIL');
    assert.equal(failedGate.exitCode, 1);
  } finally {
    fs.rmSync(absDir, { recursive: true, force: true });
  }
});
