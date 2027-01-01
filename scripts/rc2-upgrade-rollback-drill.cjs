// Schema #123 -> #124 -> restore #123 on a disposable, loopback-only PostgreSQL instance.
// No site URL, persistent volume, or host backup is accepted by this drill.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const assert = require("node:assert/strict");
const { setTimeout: delay } = require("node:timers/promises");
const repo = path.resolve(__dirname, "..");
const sources = path.join(repo, "server/prisma");
const cli = path.join(repo, "server/node_modules/prisma/build/index.js");
const previous = "20270101230000_obgyn_wave4_safety";
const upgrade = "20270101233000_obgyn_wave41_rc2";
const name = "saraya-rc2-" + randomBytes(8).toString("hex");
const user = "rc2_drill";
const password = randomBytes(20).toString("hex");
const run = (cmd, args, opts = {}) =>
  execFileSync(cmd, args, {
    encoding: "utf8",
    windowsHide: true,
    timeout: 240000,
    ...opts,
  }).trim();
const docker = (...args) => run("docker", args);
const sql = (database, input) =>
  run(
    "docker",
    [
      "exec",
      "-i",
      name,
      "psql",
      "-XAtq",
      "-U",
      user,
      "-d",
      database,
      "-v",
      "ON_ERROR_STOP=1",
    ],
    { input },
  );
const head = (db) =>
  sql(
    db,
    'SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name DESC LIMIT 1',
  );
const snapshot = (db) =>
  sql(
    db,
    `SELECT h.code,s.code,s."defaultPrice",s."isActive" FROM "Hospital" h JOIN "ServiceItem" s ON s."hospitalId"=h.id WHERE h.id=1 ORDER BY s.code;`,
  );
async function main() {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "saraya-rc2-"));
  let owned = false;
  try {
    const dirs = fs
      .readdirSync(path.join(sources, "migrations"), { withFileTypes: true })
      .filter((e) => e.isDirectory() && e.name <= upgrade)
      .map((e) => e.name)
      .sort();
    assert.equal(dirs.length, 124);
    assert.deepEqual(dirs.slice(-2), [previous, upgrade]);
    fs.copyFileSync(
      path.join(sources, "schema.prisma"),
      path.join(folder, "schema.prisma"),
    );
    const migrations = path.join(folder, "migrations");
    fs.mkdirSync(migrations);
    for (const m of dirs.slice(0, -1))
      fs.cpSync(path.join(sources, "migrations", m), path.join(migrations, m), {
        recursive: true,
      });
    docker(
      "run",
      "--detach",
      "--name",
      name,
      "--label",
      "saraya.purpose=dr-drill",
      "-e",
      "POSTGRES_USER=" + user,
      "-e",
      "POSTGRES_PASSWORD=" + password,
      "-e",
      "POSTGRES_DB=stage",
      "-p",
      "127.0.0.1::5432",
      "postgres:15-alpine",
    );
    owned = true;
    const addr = docker("port", name, "5432/tcp");
    assert.match(addr, /^127\.0\.0\.1:\d+$/);
    for (let i = 0; i < 60; i++) {
      await delay(500);
      try {
        docker(
          "exec",
          name,
          "pg_isready",
          "-h",
          "127.0.0.1",
          "-U",
          user,
          "-d",
          "stage",
        );
        break;
      } catch (err) {
        if (i === 59) throw err;
      }
    }
    function deploy() {
      run(
        process.execPath,
        [cli, "migrate", "deploy", "--schema", "schema.prisma"],
        {
          cwd: folder,
          env: {
            ...process.env,
            NODE_ENV: "test",
            DATABASE_URL:
              "postgresql://" +
              user +
              ":" +
              password +
              "@" +
              addr +
              "/stage?schema=public",
          },
        },
      );
    }
    deploy();
    assert.equal(head("stage"), previous);
    sql(
      "stage",
      `INSERT INTO "Hospital" (id,code,name,"updatedAt") VALUES (1,'TEST-A','A',NOW()),(2,'TEST-B','B',NOW());
   INSERT INTO "ServiceItem" ("hospitalId",code,name,type,"defaultPrice") VALUES (1,'NVD_PKG','original','PROCEDURE',125.6789);`,
    );
    const before = snapshot("stage");
    assert.equal(before, "TEST-A|NVD_PKG|125.6789|t");
    docker(
      "exec",
      name,
      "pg_dump",
      "-U",
      user,
      "-Fc",
      "-d",
      "stage",
      "-f",
      "/tmp/base.dump",
    );
    fs.cpSync(
      path.join(sources, "migrations", upgrade),
      path.join(migrations, upgrade),
      { recursive: true },
    );
    deploy();
    deploy();
    assert.equal(head("stage"), upgrade);
    const placeholders = sql(
      "stage",
      `SELECT count(*) FROM "ServiceItem" WHERE NOT "isActive" AND "defaultPrice"=0 AND code LIKE '%_H'||"hospitalId"::text`,
    );
    assert.equal(placeholders, "15");
    assert.equal(
      sql(
        "stage",
        `SELECT "defaultPrice" FROM "ServiceItem" WHERE code='NVD_PKG' AND "isActive"`,
      ),
      "125.6789",
    );
    sql(
      "stage",
      `UPDATE "ServiceItem" SET "defaultPrice"=777 WHERE code='NVD_PKG'`,
    );
    const start = Date.now();
    docker("exec", name, "createdb", "-U", user, "restored");
    docker(
      "exec",
      name,
      "pg_restore",
      "--exit-on-error",
      "-U",
      user,
      "-d",
      "restored",
      "/tmp/base.dump",
    );
    assert.equal(head("restored"), previous);
    assert.equal(snapshot("restored"), before);
    assert.equal(sql("restored", `SELECT count(*) FROM "ServiceItem"`), "1");
    assert.equal(
      sql(
        "restored",
        `SELECT count(*) FROM information_schema.columns WHERE table_name='DeliveryAdmission' AND column_name='billingPlan'`,
      ),
      "0",
    );
    console.log(
      JSON.stringify(
        {
          passed: true,
          syntheticOnly: true,
          previous,
          upgrade,
          restored: head("restored"),
          restoreMs: Date.now() - start,
          disabledPlaceholders: Number(placeholders),
          preservedPrice: "125.6789",
          executedAt: new Date().toISOString(),
        },
        null,
        2,
      ),
    );
  } finally {
    if (owned) docker("rm", "-fv", name);
    fs.rmSync(folder, { recursive: true, force: true });
  }
}
main().catch((error) => {
  console.error(String(error.message).replaceAll(password, "[redacted]"));
  process.exitCode = 1;
});
