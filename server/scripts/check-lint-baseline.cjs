const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const baselinePath = path.join(root, 'eslint-baseline.json');
const DEFAULT_BATCH_SIZE = 250;
const SKIPPED_DIRS = new Set(['node_modules', 'dist', '.git']);

function collectTargetFiles(base = root, roots = ['src', 'apps', 'libs', 'test']) {
  const files = [];

  function walk(dir) {
    if (!fs.existsSync(dir)) return;
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (SKIPPED_DIRS.has(entry.name)) continue;
        walk(path.join(dir, entry.name));
      } else if (entry.isFile() && entry.name.endsWith('.ts')) {
        const rel = path.relative(base, path.join(dir, entry.name)).split(path.sep).join('/');
        files.push(rel);
      }
    }
  }

  for (const r of roots) {
    walk(path.join(base, r));
  }
  return files.sort();
}

function chunkArray(items, size) {
  if (!Number.isInteger(size) || size <= 0) {
    throw new Error('Batch size must be a positive integer');
  }
  const chunks = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

function errorCounts(results, base = root) {
  const files = {};
  for (const result of results) {
    const file = path.relative(base, result.filePath).split(path.sep).join('/');
    const counts = {};
    for (const message of result.messages) {
      if (message.severity !== 2) continue;
      const rule = message.ruleId || '<fatal>';
      counts[rule] = (counts[rule] || 0) + 1;
    }
    if (Object.keys(counts).length) {
      files[file] = Object.fromEntries(Object.entries(counts).sort());
    }
  }
  return Object.fromEntries(Object.entries(files).sort());
}

function regressions(current, baseline) {
  const failures = [];
  for (const [file, rules] of Object.entries(current)) {
    for (const [rule, count] of Object.entries(rules)) {
      const previous = baseline[file]?.[rule] || 0;
      // Parser/configuration errors must never be accepted as technical debt.
      if (rule === '<fatal>' || count > previous) {
        failures.push(`${file}: ${rule}: ${count} errors (baseline: ${previous})`);
      }
    }
  }
  return failures;
}

async function runWorker(inputPath, outputPath) {
  const batchFiles = JSON.parse(fs.readFileSync(inputPath, 'utf8'));
  const { ESLint } = require('eslint');
  const eslint = new ESLint({ cwd: root, fix: false });
  const results = await eslint.lintFiles(batchFiles);
  const compact = results.map((r) => ({
    filePath: r.filePath,
    errorCount: r.errorCount,
    warningCount: r.warningCount,
    messages: r.messages
      .filter((m) => m.severity === 2)
      .map((m) => ({ severity: m.severity, ruleId: m.ruleId })),
  }));
  fs.writeFileSync(outputPath, JSON.stringify(compact));
}

async function main() {
  if (process.argv[2] === '--worker') {
    const inputPath = process.argv[3];
    const outputPath = process.argv[4];
    if (!inputPath || !outputPath) {
      throw new Error('Worker requires <inputJsonPath> <outputJsonPath>');
    }
    await runWorker(inputPath, outputPath);
    return;
  }

  const targetFiles = collectTargetFiles(root);
  if (!targetFiles.length) throw new Error('ESLint did not inspect any files');

  const rawBatchSize = Number(process.env.SARAYA_LINT_BATCH_SIZE || DEFAULT_BATCH_SIZE);
  const batchSize =
    Number.isInteger(rawBatchSize) && rawBatchSize > 0 ? rawBatchSize : DEFAULT_BATCH_SIZE;
  const batches = chunkArray(targetFiles, batchSize);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'saraya-lint-'));
  const results = [];
  try {
    for (let i = 0; i < batches.length; i += 1) {
      const inFile = path.join(tmpDir, `batch-${i}.in.json`);
      const outFile = path.join(tmpDir, `batch-${i}.out.json`);
      fs.writeFileSync(inFile, JSON.stringify(batches[i]));
      // Spawn an isolated process per batch so TypeScript projectService memory
      // is fully reclaimed before the next batch (avoids V8 4 GB heap OOM in CI).
      execFileSync(process.execPath, [__filename, '--worker', inFile, outFile], {
        cwd: root,
        stdio: 'inherit',
      });
      const batchResults = JSON.parse(fs.readFileSync(outFile, 'utf8'));
      results.push(...batchResults);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  if (results.length !== targetFiles.length) {
    throw new Error(
      `ESLint batch mismatch: expected ${targetFiles.length} files, inspected ${results.length}`,
    );
  }

  const baseline = JSON.parse(fs.readFileSync(baselinePath, 'utf8'));
  if (baseline.version !== 1 || !baseline.files) {
    throw new Error('Unsupported ESLint baseline');
  }
  const current = errorCounts(results);
  const failures = regressions(current, baseline.files);
  const errors = results.reduce((sum, result) => sum + result.errorCount, 0);
  const warnings = results.reduce((sum, result) => sum + result.warningCount, 0);
  console.log(`ESLint: ${results.length} files, ${errors} existing errors, ${warnings} warnings`);
  if (failures.length) {
    console.error(failures.join('\n'));
    process.exitCode = 1;
    return;
  }
  if (process.argv.includes('--update-baseline')) {
    fs.writeFileSync(baselinePath, JSON.stringify({ version: 1, files: current }, null, 2) + '\n');
    console.log('Baseline reduced. Increases cannot be recorded by this command.');
  }
  console.log('No new ESLint errors per file and rule. Existing debt remains to be fixed.');
}

module.exports = { errorCounts, regressions, collectTargetFiles, chunkArray };
if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
