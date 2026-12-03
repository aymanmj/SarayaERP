$ErrorActionPreference = 'Stop'
$repoPath = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $repoPath

$containerName = 'saraya-repair-postgres-v2-20261106'
$containerJson = docker inspect $containerName
if ($LASTEXITCODE -ne 0) { throw "Missing isolated PostgreSQL test container: $containerName" }
$testContainer = ($containerJson | ConvertFrom-Json)[0]
if ($testContainer.Config.Labels.'saraya.purpose' -ne 'repair-test' -or !$testContainer.State.Running) {
    throw "Container is not a running repair-test container: $containerName"
}

$dbName = 'saraya_clearinghouse_test'
$dbUrl = "postgresql://saraya_test:local_repair_test_only_20261106@127.0.0.1:15432/${dbName}?schema=public"

docker exec $containerName psql -U saraya_test -d postgres -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '$dbName' AND pid <> pg_backend_pid();" | Out-Null
docker exec $containerName psql -U saraya_test -d postgres -c "DROP DATABASE IF EXISTS $dbName;"
if ($LASTEXITCODE -ne 0) { throw "Failed to drop clearinghouse test database" }
docker exec $containerName psql -U saraya_test -d postgres -c "CREATE DATABASE $dbName;"
if ($LASTEXITCODE -ne 0) { throw "Failed to create clearinghouse test database" }

$prevEnv = @{
    CLEARINGHOUSE_REDIS_HOST = $env:CLEARINGHOUSE_REDIS_HOST
    CLEARINGHOUSE_REDIS_PORT = $env:CLEARINGHOUSE_REDIS_PORT
    CLEARINGHOUSE_REDIS_PASSWORD = $env:CLEARINGHOUSE_REDIS_PASSWORD
    DATABASE_URL = [Environment]::GetEnvironmentVariable('DATABASE_URL', 'Process')
    NODE_ENV = [Environment]::GetEnvironmentVariable('NODE_ENV', 'Process')
    CLEARINGHOUSE_JWT_SECRET = [Environment]::GetEnvironmentVariable('CLEARINGHOUSE_JWT_SECRET', 'Process')
    OUTBOX_WORKER_ENABLED = [Environment]::GetEnvironmentVariable('OUTBOX_WORKER_ENABLED', 'Process')
}

try {
    $env:CLEARINGHOUSE_REDIS_HOST = '127.0.0.1'
    $env:CLEARINGHOUSE_REDIS_PORT = '16379'
    $env:CLEARINGHOUSE_REDIS_PASSWORD = 'local_repair_test_only_20261106'
    [Environment]::SetEnvironmentVariable('DATABASE_URL', $dbUrl, 'Process')
    [Environment]::SetEnvironmentVariable('NODE_ENV', 'test', 'Process')
    [Environment]::SetEnvironmentVariable('CLEARINGHOUSE_JWT_SECRET', 'synthetic_clearinghouse_e2e_jwt_secret_2026', 'Process')
    [Environment]::SetEnvironmentVariable('OUTBOX_WORKER_ENABLED', 'false', 'Process')

    Set-Location -LiteralPath (Join-Path $repoPath 'clearinghouse-server')
    npx.cmd prisma migrate deploy
    if ($LASTEXITCODE -ne 0) { throw "Prisma migrate deploy failed for clearinghouse-server" }

    npm.cmd run test:e2e
    if ($LASTEXITCODE -ne 0) { throw "Clearinghouse E2E suite failed" }
} finally {
    Set-Location -LiteralPath $repoPath
    foreach ($k in $prevEnv.Keys) {
        [Environment]::SetEnvironmentVariable($k, $prevEnv[$k], 'Process')
    }
}
