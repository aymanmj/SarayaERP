const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  errorCounts,
  regressions,
  collectTargetFiles,
  chunkArray,
} = require('./check-lint-baseline.cjs');

test('normalizes file paths and counts errors by file and rule', () => {
  const base = path.resolve('fixture');
  const counts = errorCounts([{
    filePath: path.join(base, 'src', 'example.ts'),
    messages: [
      { severity: 2, ruleId: 'unsafe' },
      { severity: 2, ruleId: 'unsafe' },
      { severity: 1, ruleId: 'warning' },
    ],
  }], base);
  assert.deepEqual(counts, { 'src/example.ts': { unsafe: 2 } });
});

test('accepts unchanged debt and improvements', () => {
  assert.deepEqual(regressions({ a: { unsafe: 1 } }, { a: { unsafe: 2 } }), []);
  assert.deepEqual(regressions({}, { a: { unsafe: 2 } }), []);
});

test('rejects increased counts, new rules and new files', () => {
  const failures = regressions({ a: { unsafe: 3, unused: 1 }, b: { unsafe: 1 } }, { a: { unsafe: 2 } });
  assert.equal(failures.length, 3);
});

test('always rejects fatal parser errors even when listed in a baseline', () => {
  assert.equal(regressions({ a: { '<fatal>': 1 } }, { a: { '<fatal>': 1 } }).length, 1);
});

test('chunkArray partitions deterministically and preserves every element', () => {
  const items = [1, 2, 3, 4, 5, 6, 7];
  assert.deepEqual(chunkArray(items, 3), [[1, 2, 3], [4, 5, 6], [7]]);
  assert.deepEqual(chunkArray(items, 10), [[1, 2, 3, 4, 5, 6, 7]]);
  assert.throws(() => chunkArray(items, 0));
});

test('collectTargetFiles finds nested .ts files while skipping node_modules and dist', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'saraya-lint-collect-'));
  try {
    fs.mkdirSync(path.join(tmp, 'src', 'sub'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'src', 'node_modules', 'pkg'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'src', 'dist'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'test'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'src', 'a.ts'), '');
    fs.writeFileSync(path.join(tmp, 'src', 'sub', 'b.ts'), '');
    fs.writeFileSync(path.join(tmp, 'src', 'ignore.js'), '');
    fs.writeFileSync(path.join(tmp, 'src', 'node_modules', 'pkg', 'dep.ts'), '');
    fs.writeFileSync(path.join(tmp, 'src', 'dist', 'out.ts'), '');
    fs.writeFileSync(path.join(tmp, 'test', 'c.ts'), '');
    const found = collectTargetFiles(tmp, ['src', 'apps', 'libs', 'test']);
    assert.deepEqual(found, ['src/a.ts', 'src/sub/b.ts', 'test/c.ts']);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
