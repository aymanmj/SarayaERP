#!/usr/bin/env bash
set -euo pipefail
umask 077

# Provision an isolated, ransomware-immutable (WORM / Object Lock) backup bucket
# and append-only IAM user for a single Saraya hospital tenant on MinIO DR Vault.
#
# Usage:
#   MC_ALIAS=saraya-vault \
#   TENANT_SLUG=tripoli-central \
#   TENANT_ACCESS_KEY=hosp-tripoli-backup \
#   TENANT_SECRET_KEY=<strong-random-secret> \
#   RETENTION_DAYS=30 \
#   QUOTA_SIZE=50GiB \
#   bash scripts/provision-dr-vault-tenant.sh

MC_ALIAS="${MC_ALIAS:-saraya-vault}"
TENANT_SLUG="${TENANT_SLUG:?TENANT_SLUG is required (lowercase letters, digits, hyphens)}"
TENANT_ACCESS_KEY="${TENANT_ACCESS_KEY:?TENANT_ACCESS_KEY is required}"
TENANT_SECRET_KEY="${TENANT_SECRET_KEY:?TENANT_SECRET_KEY is required}"
RETENTION_DAYS="${RETENTION_DAYS:-30}"
RETENTION_MODE="${RETENTION_MODE:-COMPLIANCE}"
QUOTA_SIZE="${QUOTA_SIZE:-50GiB}"

if [[ ! "$TENANT_SLUG" =~ ^[a-z0-9][a-z0-9-]{1,40}$ ]]; then
  echo "Invalid TENANT_SLUG '$TENANT_SLUG': use lowercase letters, digits, and hyphens (2-41 chars)." >&2
  exit 1
fi
if [[ "$RETENTION_MODE" != "COMPLIANCE" && "$RETENTION_MODE" != "GOVERNANCE" ]]; then
  echo "Invalid RETENTION_MODE '$RETENTION_MODE': must be COMPLIANCE or GOVERNANCE." >&2
  exit 1
fi
if [[ ! "$RETENTION_DAYS" =~ ^[0-9]+$ ]] || (( RETENTION_DAYS < 1 )); then
  echo "Invalid RETENTION_DAYS '$RETENTION_DAYS': must be a positive integer." >&2
  exit 1
fi

BUCKET="saraya-dr-${TENANT_SLUG}"
POLICY_NAME="saraya-dr-append-${TENANT_SLUG}"
TMP_POLICY="$(mktemp "${TMPDIR:-/tmp}/.saraya-dr-policy.XXXXXXXX.json")"
trap 'rm -f -- "$TMP_POLICY"' EXIT

# Immutable write/read policy: PutObject + GetObject (needed by rclone/aws HeadObject
# checks before/after upload) + ListBucket + GetBucketLocation.
# Zero-Knowledge SROBK1 encryption keeps contents unreadable without the hospital passphrase,
# and COMPLIANCE Object Lock WORM blocks any modification or deletion until retention expires.
# Explicitly NO s3:DeleteObject, NO s3:DeleteObjectVersion, NO s3:DeleteBucket,
# NO s3:PutObjectRetention, NO s3:BypassGovernanceRetention.
cat >"$TMP_POLICY" <<EOF
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": [
        "s3:GetBucketLocation",
        "s3:ListBucket"
      ],
      "Resource": [
        "arn:aws:s3:::${BUCKET}"
      ]
    },
    {
      "Effect": "Allow",
      "Action": [
        "s3:PutObject",
        "s3:GetObject"
      ],
      "Resource": [
        "arn:aws:s3:::${BUCKET}/*"
      ]
    }
  ]
}
EOF

mc mb --with-lock --ignore-existing "${MC_ALIAS}/${BUCKET}"
mc retention set --default "${RETENTION_MODE}" "${RETENTION_DAYS}d" "${MC_ALIAS}/${BUCKET}"
mc quota set "${MC_ALIAS}/${BUCKET}" --size "${QUOTA_SIZE}"
mc admin policy create "${MC_ALIAS}" "${POLICY_NAME}" "$TMP_POLICY"
mc admin user add "${MC_ALIAS}" "${TENANT_ACCESS_KEY}" "${TENANT_SECRET_KEY}"
mc admin policy attach "${MC_ALIAS}" "${POLICY_NAME}" --user "${TENANT_ACCESS_KEY}"

echo "DR_VAULT_TENANT_PROVISIONED bucket=${BUCKET} mode=${RETENTION_MODE} retentionDays=${RETENTION_DAYS} quota=${QUOTA_SIZE} user=${TENANT_ACCESS_KEY}"
