#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const REPO_ROOT = path.resolve(__dirname, '..');

/**
 * Sequential Phase 6 Pre-UAT gate catalog mapped to hospital departments and
 * master remediation register IDs. E2E gates share the isolated PostgreSQL/Redis
 * repair test database and MUST execute sequentially.
 */
const UAT_PHASE6_GATES = [
  {
    id: 'UAT-PRE-01',
    slug: 'ops-preflight',
    titleAr: 'فحص جاهزية النشر الساكن (Compose + Nginx + أسرار الإنتاج)',
    department: 'IT Ops & Security',
    registerIds: ['OPS06', 'OPS07', 'SEC05'],
    type: 'node',
    script: 'scripts/production-preflight.cjs',
    quick: true,
  },
  {
    id: 'UAT-PRE-02',
    slug: 'ops-offsite-alerts',
    titleAr: 'تحقق تشفير النسخ الخارجي (SROBK1) وقوالب إنذار المناوب (OPS09)',
    department: 'IT Ops & Continuity (OPS09)',
    registerIds: ['OPS09'],
    type: 'node-test',
    script: 'tests/offsite-backup-and-alerts.test.cjs',
    quick: true,
  },
  {
    id: 'UAT-PRE-03',
    slug: 'ops-prod-bootstrap',
    titleAr: 'أمان التهيئة الإنتاجية النظيفة وحفظ حساب المدير دون بيانات عرض',
    department: 'IT Ops & Identity',
    registerIds: ['OPS07', 'JWT01'],
    type: 'isolated-e2e',
    testPath: 'test/e2e/production-bootstrap.e2e-spec.ts',
    quick: true,
  },
  {
    id: 'UAT-PRE-04',
    slug: 'sec-isolation-matrix',
    titleAr: 'مصفوفة العزل متعدد المستأجرين وضبط الخصوصية (SEC03)',
    department: 'Security & Multi-Tenancy (SEC03)',
    registerIds: ['SEC03'],
    type: 'isolated-e2e',
    testPath: 'test/e2e/sec03-security-isolation-matrix.e2e-spec.ts',
    quick: true,
  },
  {
    id: 'UAT-PRE-05',
    slug: 'sec-nat-rate-limit',
    titleAr: 'تقييد الدخول المتوافق مع NAT المشترك للمستشفيات وحماية OTP/الجلسات',
    department: 'Hospital Shared-NAT Login Security',
    registerIds: ['SEC04', 'OPS-NAT'],
    type: 'isolated-e2e',
    testPath: 'test/e2e/identity-rate-limit.e2e-spec.ts',
    quick: true,
  },
  {
    id: 'UAT-PRE-06',
    slug: 'rec-waitlist-isolation',
    titleAr: 'عزل قائمة الانتظار والمنشآت ومنع إسقاط متابعة الحجوزات الملغاة',
    department: 'Reception, Scheduling & Waitlist',
    registerIds: ['SEC03', 'UAT01'],
    type: 'isolated-e2e',
    testPath: 'test/e2e/waitlist-isolation.e2e-spec.ts',
    quick: false,
  },
  {
    id: 'UAT-PRE-07',
    slug: 'cln-patient-journeys',
    titleAr: 'رحلات الاستمرارية السريرية الشاملة (الطوارئ / العيادات / التنويم / العناية / الولادة)',
    department: 'ER / OPD / IPD / ICU / OBGYN Continuity',
    registerIds: ['FLOW01', 'FLOW02', 'CAP05'],
    type: 'isolated-e2e',
    testPath: 'test/e2e/patient-journeys-wave2.e2e-spec.ts',
    quick: true,
  },
  {
    id: 'UAT-PRE-08',
    slug: 'cln-five-rights-cdss',
    titleAr: 'سلامة إعطاء الدواء بالحقوق الخمسة ودعم القرار السريري CDSS',
    department: 'Nursing Five-Rights & Pharmacy CDSS (CAP03/CLN03)',
    registerIds: ['CAP03', 'CLN03', 'UI14'],
    type: 'isolated-e2e',
    testPath: 'test/e2e/cap03-five-rights-cln03-cdss.e2e-spec.ts',
    quick: false,
  },
  {
    id: 'UAT-PRE-09',
    slug: 'cln-blood-bank',
    titleAr: 'سلامة نقل الدم والمطابقة وفحص الصلاحية المزدوج بجانب السرير (CAP04)',
    department: 'Blood Bank Transfusion Safety (CAP04)',
    registerIds: ['CAP04'],
    type: 'isolated-e2e',
    testPath: 'test/e2e/blood-bank-cap04.e2e-spec.ts',
    quick: false,
  },
  {
    id: 'UAT-PRE-10',
    slug: 'cln-lab-critical',
    titleAr: 'القيم المخبرية الحرجة وتوقيع النتائج وضبط الجودة (CAP02)',
    department: 'Laboratory Critical Values & QC (CAP02)',
    registerIds: ['CAP02'],
    type: 'isolated-e2e',
    testPath: 'test/e2e/lab-modernization-p0.e2e-spec.ts',
    quick: false,
  },
  {
    id: 'UAT-PRE-11',
    slug: 'cln-radiology-p0',
    titleAr: 'تنبيهات الأشعة الحرجة والملاحق وقوائم العمل التشخيصية (CAP13)',
    department: 'Radiology Critical Alerts & Addenda (CAP13)',
    registerIds: ['CAP13'],
    type: 'isolated-e2e',
    testPath: 'test/e2e/radiology-modernization-p0.e2e-spec.ts',
    quick: false,
  },
  {
    id: 'UAT-PRE-12',
    slug: 'cln-surgical-safety',
    titleAr: 'قائمة السلامة الجراحية WHO وسجل التخدير والولادة (CAP05)',
    department: 'Operating Theatre, WHO Checklist & Anesthesia (CAP05)',
    registerIds: ['CAP05'],
    type: 'isolated-e2e',
    testPath: 'test/e2e/surgical-safety-cap05.e2e-spec.ts',
    quick: false,
  },
  {
    id: 'UAT-PRE-13',
    slug: 'fin-cash-control',
    titleAr: 'رقابة الصندوق والاسترداد والعهدة الاستثنائية ومطابقة الأستاذ العام (CASH01/REF01)',
    department: 'Cashier, Refunds, Custody & GL Balance (CASH01/REF01)',
    registerIds: ['CASH01', 'CASH02', 'REF01', 'FIN02'],
    type: 'isolated-e2e',
    testPath: 'test/e2e/refunds-cash-control.e2e-spec.ts',
    quick: true,
  },
  {
    id: 'UAT-PRE-14',
    slug: 'int-fhir-smart',
    titleAr: 'قابلية التشغيل البيني FHIR R4 وتدفق SMART on FHIR PKCE وعزل المريض',
    department: 'FHIR R4 & SMART on FHIR PKCE Interoperability',
    registerIds: ['INT01', 'SEC03'],
    type: 'isolated-e2e',
    testPath: 'test/fhir.e2e-spec.ts',
    quick: false,
  },
];

function selectGates(profile = 'full') {
  if (profile === 'full') {
    return UAT_PHASE6_GATES.slice();
  }
  if (profile === 'quick') {
    return UAT_PHASE6_GATES.filter((g) => g.quick);
  }
  throw new Error(`Unsupported profile "${profile}". Expected "full" or "quick".`);
}

function resolveScratchOutputDir(repoRoot, outputDirArg = 'scratch/phase6-uat-20261206') {
  const scratchRoot = path.resolve(repoRoot, 'scratch');
  const resolved = path.resolve(repoRoot, outputDirArg);
  const rel = path.relative(scratchRoot, resolved);
  if (!rel || rel === '.' || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(
      `Output directory must be a subdirectory inside scratch/: received "${outputDirArg}"`,
    );
  }
  return resolved;
}

function extractCount(segment, label) {
  const match = new RegExp(`(\\d+)\\s+${label}`, 'i').exec(segment);
  return match ? Number(match[1]) : 0;
}

function parseJestSummary(output) {
  if (typeof output !== 'string' || !output.trim()) {
    return null;
  }

  const suiteMatches = [...output.matchAll(/Test Suites:\s*(.+)/gi)];
  const testMatches = [...output.matchAll(/Tests:\s*(.+)/gi)];
  if (suiteMatches.length === 0 && testMatches.length === 0) {
    return null;
  }

  const lastSuites = suiteMatches.length > 0 ? suiteMatches[suiteMatches.length - 1][1] : '';
  const lastTests = testMatches.length > 0 ? testMatches[testMatches.length - 1][1] : '';

  return {
    runner: 'jest',
    suites: lastSuites
      ? {
          passed: extractCount(lastSuites, 'passed'),
          failed: extractCount(lastSuites, 'failed'),
          skipped: extractCount(lastSuites, 'skipped'),
          total: extractCount(lastSuites, 'total'),
          raw: lastSuites.trim(),
        }
      : null,
    tests: lastTests
      ? {
          passed: extractCount(lastTests, 'passed'),
          failed: extractCount(lastTests, 'failed'),
          skipped: extractCount(lastTests, 'skipped'),
          todo: extractCount(lastTests, 'todo'),
          total: extractCount(lastTests, 'total'),
          raw: lastTests.trim(),
        }
      : null,
  };
}

function parseNodeTestSummary(output) {
  if (typeof output !== 'string' || !output.trim()) {
    return null;
  }
  const testsMatch = /ℹ tests (\d+)/i.exec(output);
  const passMatch = /ℹ pass (\d+)/i.exec(output);
  const failMatch = /ℹ fail (\d+)/i.exec(output);
  const skipMatch = /ℹ skipped (\d+)/i.exec(output);
  if (!testsMatch && !passMatch) {
    return null;
  }
  const total = testsMatch ? Number(testsMatch[1]) : 0;
  const passed = passMatch ? Number(passMatch[1]) : 0;
  const failed = failMatch ? Number(failMatch[1]) : 0;
  const skipped = skipMatch ? Number(skipMatch[1]) : 0;
  return {
    runner: 'node:test',
    suites: { passed: failed === 0 ? 1 : 0, failed: failed === 0 ? 0 : 1, skipped: 0, total: 1 },
    tests: { passed, failed, skipped, todo: 0, total },
  };
}

function getGitHeadShort(repoRoot) {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return 'unknown';
  }
}

function getGateTargetFile(repoRoot, gate) {
  if (gate.type === 'isolated-e2e') {
    return path.join(repoRoot, 'server', gate.testPath);
  }
  return path.join(repoRoot, gate.script);
}

function defaultExecutor({ gate, repoRoot, relLogPath, envFile }) {
  const startedAt = Date.now();
  let cmd;
  let args;

  if (gate.type === 'node') {
    cmd = process.execPath;
    args = [gate.script];
    if (envFile && gate.slug === 'ops-preflight') {
      args.push('--env-file', envFile);
    }
  } else if (gate.type === 'node-test') {
    cmd = process.execPath;
    args = ['--test', gate.script];
  } else if (gate.type === 'isolated-e2e') {
    const psExe = process.platform === 'win32' ? 'powershell.exe' : 'pwsh';
    cmd = psExe;
    args = [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      'scripts/test-isolated-repair.ps1',
      '-TestPath',
      gate.testPath,
      '-LogPath',
      relLogPath,
    ];
  } else {
    throw new Error(`Unknown gate type: ${gate.type}`);
  }

  const res = spawnSync(cmd, args, {
    cwd: repoRoot,
    encoding: 'utf8',
    shell: false,
    maxBuffer: 32 * 1024 * 1024,
  });

  const durationMs = Date.now() - startedAt;
  const stdout = res.stdout || '';
  const stderr = res.stderr || '';
  const combined = `${stdout}\n${stderr}`.trim();
  const exitCode = typeof res.status === 'number' ? res.status : 1;

  if (gate.type !== 'isolated-e2e') {
    fs.writeFileSync(path.join(repoRoot, relLogPath), `${combined}\n`, 'utf8');
  } else if (!fs.existsSync(path.join(repoRoot, relLogPath))) {
    fs.writeFileSync(path.join(repoRoot, relLogPath), `${combined}\n`, 'utf8');
  }

  let logContent = combined;
  const absLogPath = path.join(repoRoot, relLogPath);
  if (fs.existsSync(absLogPath)) {
    logContent = `${combined}\n${fs.readFileSync(absLogPath, 'utf8')}`;
  }

  const summary =
    gate.type === 'node-test'
      ? parseNodeTestSummary(logContent)
      : gate.type === 'isolated-e2e'
        ? parseJestSummary(logContent)
        : null;

  return {
    exitCode,
    durationMs,
    summary,
    error: res.error ? res.error.message : null,
  };
}

function renderMarkdownReport(report) {
  const lines = [
    '# تقرير بروفة القبول المسبقة — المرحلة السادسة (`Phase 6 / UAT01 Pre-Check`)',
    '',
    `- **الحالة التنفيذية:** ${report.humanAcceptanceStatus}`,
    `- **المعنى العملي:** هذا التقرير يثبت تنفيذ البوابات الآلية المتسلسلة على بيانات اصطناعية داخل بيئة معزولة، ولا يغني بأي حال عن القبول السريري والإداري البشري داخل المستشفى (\`UAT01\`).`,
    `- **الالتزام:** \`${report.gitCommit}\` | **الملف التعريفي:** \`${report.profile}\` | **وضع المحاكاة:** \`${report.dryRun}\``,
    `- **النتيجة الإجمالية:** ${report.passed ? 'PASS' : 'FAIL'} (${report.passedCount}/${report.totalCount} بوابات ناجحة، ${report.failedCount} فاشلة)`,
    `- **التاريخ (UTC):** ${report.finishedAt}`,
    '',
    '| المعرّف | القسم / النطاق | النوع | الحالة | الزمن | التفاصيل / الاختبارات | السجل |',
    '|---|---|---|---|---:|---|---|',
  ];

  for (const r of report.gates) {
    const statusLabel = r.status;
    const durationSec = `${(r.durationMs / 1000).toFixed(2)}s`;
    let details = r.registerIds.join(', ');
    if (r.summary?.tests) {
      details += ` — ${r.summary.tests.passed}/${r.summary.tests.total} tests`;
      if (r.summary.tests.skipped > 0) {
        details += ` (${r.summary.tests.skipped} skipped)`;
      }
    } else if (r.error) {
      details += ` — ${r.error}`;
    }
    lines.push(
      `| \`${r.id}\` | ${r.department} | \`${r.type}\` | **${statusLabel}** | ${durationSec} | ${details} | \`${r.logPath}\` |`,
    );
  }

  lines.push('');
  return `${lines.join('\n')}\n`;
}

function runUatPhase6Rehearsal(options = {}) {
  const repoRoot = options.repoRoot ? path.resolve(options.repoRoot) : REPO_ROOT;
  const profile = options.profile || 'full';
  const dryRun = Boolean(options.dryRun);
  const failFast = Boolean(options.failFast);
  const envFile = options.envFile ? path.resolve(repoRoot, options.envFile) : null;
  const outputDir = resolveScratchOutputDir(repoRoot, options.outputDir);
  const executor = options.executor || defaultExecutor;

  const gates = selectGates(profile);
  for (const gate of gates) {
    const targetFile = getGateTargetFile(repoRoot, gate);
    if (!fs.existsSync(targetFile)) {
      throw new Error(`Gate ${gate.id} target file missing: ${targetFile}`);
    }
  }

  fs.mkdirSync(outputDir, { recursive: true });
  const startedAt = new Date().toISOString();
  const results = [];
  let abortedEarly = false;

  for (const gate of gates) {
    const relLogPath = path
      .relative(repoRoot, path.join(outputDir, `${gate.id.toLowerCase()}-${gate.slug}.log`))
      .replace(/\\/g, '/');

    if (abortedEarly) {
      results.push({
        id: gate.id,
        slug: gate.slug,
        titleAr: gate.titleAr,
        department: gate.department,
        registerIds: gate.registerIds,
        type: gate.type,
        status: 'SKIPPED',
        exitCode: null,
        durationMs: 0,
        summary: null,
        error: 'Skipped after fail-fast abort',
        logPath: relLogPath,
      });
      continue;
    }

    if (dryRun) {
      results.push({
        id: gate.id,
        slug: gate.slug,
        titleAr: gate.titleAr,
        department: gate.department,
        registerIds: gate.registerIds,
        type: gate.type,
        status: 'DRY_RUN',
        exitCode: 0,
        durationMs: 0,
        summary: null,
        error: null,
        logPath: relLogPath,
      });
      continue;
    }

    const outcome = executor({ gate, repoRoot, outputDir, relLogPath, envFile });
    const passedGate = outcome.exitCode === 0;
    results.push({
      id: gate.id,
      slug: gate.slug,
      titleAr: gate.titleAr,
      department: gate.department,
      registerIds: gate.registerIds,
      type: gate.type,
      status: passedGate ? 'PASS' : 'FAIL',
      exitCode: outcome.exitCode,
      durationMs: outcome.durationMs || 0,
      summary: outcome.summary || null,
      error: outcome.error || null,
      logPath: relLogPath,
    });

    if (!passedGate && failFast) {
      abortedEarly = true;
    }
  }

  const failedCount = results.filter(
    (r) => r.status === 'FAIL' || r.status === 'SKIPPED',
  ).length;
  const passedCount = results.filter(
    (r) => r.status === 'PASS' || r.status === 'DRY_RUN',
  ).length;

  const report = {
    schemaVersion: '1.0',
    phase: 'Phase 6 — UAT01 Pre-Check',
    humanAcceptanceStatus: 'HUMAN_SIGN_OFF_REQUIRED (بانتظار التنفيذ والتوقيع الميداني)',
    syntheticOnly: true,
    gitCommit: getGitHeadShort(repoRoot),
    nodeVersion: process.version,
    profile,
    dryRun,
    startedAt,
    finishedAt: new Date().toISOString(),
    outputDir: path.relative(repoRoot, outputDir).replace(/\\/g, '/'),
    totalCount: results.length,
    passedCount,
    failedCount,
    passed: failedCount === 0,
    gates: results,
  };

  const jsonPath = path.join(outputDir, 'uat-precheck-report.json');
  const mdPath = path.join(outputDir, 'uat-precheck-report.md');
  fs.writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  fs.writeFileSync(mdPath, renderMarkdownReport(report), 'utf8');

  return { report, jsonPath, mdPath };
}

function parseCliArgs(argv) {
  const opts = {
    profile: 'full',
    outputDir: 'scratch/phase6-uat-20261206',
    envFile: null,
    dryRun: false,
    failFast: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--profile' && argv[i + 1]) {
      opts.profile = argv[++i];
    } else if (arg === '--output-dir' && argv[i + 1]) {
      opts.outputDir = argv[++i];
    } else if (arg === '--env-file' && argv[i + 1]) {
      opts.envFile = argv[++i];
    } else if (arg === '--dry-run') {
      opts.dryRun = true;
    } else if (arg === '--fail-fast') {
      opts.failFast = true;
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`);
    }
  }
  return opts;
}

if (require.main === module) {
  try {
    const cliOpts = parseCliArgs(process.argv.slice(2));
    const { report, jsonPath, mdPath } = runUatPhase6Rehearsal(cliOpts);
    console.log('=== Saraya Medical Phase 6 Pre-UAT Rehearsal ===');
    console.log(`Commit: ${report.gitCommit} | Profile: ${report.profile} | DryRun: ${report.dryRun}`);
    for (const gate of report.gates) {
      const testNote = gate.summary?.tests
        ? ` (${gate.summary.tests.passed}/${gate.summary.tests.total} tests)`
        : '';
      console.log(
        `  [${gate.status}] ${gate.id} (${gate.slug}) — ${(gate.durationMs / 1000).toFixed(2)}s${testNote}`,
      );
    }
    console.log(`JSON Report: ${jsonPath}`);
    console.log(`MD Report:   ${mdPath}`);
    process.exit(report.passed ? 0 : 1);
  } catch (err) {
    console.error(`[FAIL] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

module.exports = {
  UAT_PHASE6_GATES,
  selectGates,
  resolveScratchOutputDir,
  parseJestSummary,
  parseNodeTestSummary,
  renderMarkdownReport,
  runUatPhase6Rehearsal,
  parseCliArgs,
};
