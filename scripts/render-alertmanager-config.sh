#!/usr/bin/env bash
set -euo pipefail
umask 077

# Render Alertmanager config from runtime environment variables (no secrets committed to Git).
# Supported channels (at least one required):
#   1) Telegram: ALERT_TELEGRAM_BOT_TOKEN + ALERT_TELEGRAM_CHAT_ID
#   2) Webhook:  ALERT_WEBHOOK_URL (optional ALERT_WEBHOOK_BEARER_TOKEN)
#   3) Email:    ALERT_EMAIL_TO + ALERT_EMAIL_FROM + ALERT_SMTP_SMARTHOST
#                (optional ALERT_SMTP_USERNAME + ALERT_SMTP_PASSWORD)

OUTPUT_PATH="${OUTPUT_PATH:-./alertmanager.generated.yml}"

yaml_quote() {
  local raw=$1
  raw="${raw//\'/\'\'}"
  printf "'%s'" "$raw"
}

has_telegram=false
if [[ -n "${ALERT_TELEGRAM_BOT_TOKEN:-}" || -n "${ALERT_TELEGRAM_CHAT_ID:-}" ]]; then
  : "${ALERT_TELEGRAM_BOT_TOKEN:?ALERT_TELEGRAM_BOT_TOKEN must be set together with ALERT_TELEGRAM_CHAT_ID}"
  : "${ALERT_TELEGRAM_CHAT_ID:?ALERT_TELEGRAM_CHAT_ID must be set together with ALERT_TELEGRAM_BOT_TOKEN}"
  if [[ ! "$ALERT_TELEGRAM_CHAT_ID" =~ ^-?[0-9]+$ ]]; then
    echo "ALERT_TELEGRAM_CHAT_ID must be a numeric integer (got: $ALERT_TELEGRAM_CHAT_ID)" >&2
    exit 1
  fi
  has_telegram=true
fi

has_webhook=false
if [[ -n "${ALERT_WEBHOOK_URL:-}" ]]; then
  if [[ ! "$ALERT_WEBHOOK_URL" =~ ^https?:// ]]; then
    echo "ALERT_WEBHOOK_URL must start with http:// or https://" >&2
    exit 1
  fi
  has_webhook=true
fi

has_email=false
if [[ -n "${ALERT_EMAIL_TO:-}" || -n "${ALERT_EMAIL_FROM:-}" || -n "${ALERT_SMTP_SMARTHOST:-}" ]]; then
  : "${ALERT_EMAIL_TO:?ALERT_EMAIL_TO must be set when email alerting is configured}"
  : "${ALERT_EMAIL_FROM:?ALERT_EMAIL_FROM must be set when email alerting is configured}"
  : "${ALERT_SMTP_SMARTHOST:?ALERT_SMTP_SMARTHOST must be set when email alerting is configured}"
  has_email=true
fi

if [[ "$has_telegram" == "false" && "$has_webhook" == "false" && "$has_email" == "false" ]]; then
  echo "Refusing to render Alertmanager config: configure at least one alert channel (Telegram, Webhook, or Email)." >&2
  exit 1
fi

render_receiver_blocks() {
  if [[ "$has_telegram" == "true" ]]; then
    cat <<EOF
    telegram_configs:
      - bot_token: $(yaml_quote "$ALERT_TELEGRAM_BOT_TOKEN")
        chat_id: ${ALERT_TELEGRAM_CHAT_ID}
        parse_mode: 'HTML'
        send_resolved: true
        message: |
          {{ if eq .Status "firing" }}<b>🚨 [FIRING] Saraya ERP Alert</b>{{ else }}<b>✅ [RESOLVED] Saraya ERP Alert</b>{{ end }}
          {{- range .Alerts }}
          <b>Alert:</b> {{ .Labels.alertname }} ({{ .Labels.severity }})
          <b>Summary:</b> {{ .Annotations.summary }}
          <b>Details:</b> {{ .Annotations.description }}
          {{- end }}
EOF
  fi

  if [[ "$has_webhook" == "true" ]]; then
    cat <<EOF
    webhook_configs:
      - url: $(yaml_quote "$ALERT_WEBHOOK_URL")
        send_resolved: true
EOF
    if [[ -n "${ALERT_WEBHOOK_BEARER_TOKEN:-}" ]]; then
      cat <<EOF
        http_config:
          authorization:
            type: 'Bearer'
            credentials: $(yaml_quote "$ALERT_WEBHOOK_BEARER_TOKEN")
EOF
    fi
  fi

  if [[ "$has_email" == "true" ]]; then
    cat <<EOF
    email_configs:
      - to: $(yaml_quote "$ALERT_EMAIL_TO")
        from: $(yaml_quote "$ALERT_EMAIL_FROM")
        smarthost: $(yaml_quote "$ALERT_SMTP_SMARTHOST")
        send_resolved: true
EOF
    if [[ -n "${ALERT_SMTP_USERNAME:-}" ]]; then
      cat <<EOF
        auth_username: $(yaml_quote "$ALERT_SMTP_USERNAME")
        auth_identity: $(yaml_quote "$ALERT_SMTP_USERNAME")
EOF
    fi
    if [[ -n "${ALERT_SMTP_PASSWORD:-}" ]]; then
      cat <<EOF
        auth_password: $(yaml_quote "$ALERT_SMTP_PASSWORD")
EOF
    fi
  fi
}

mkdir -p -- "$(dirname -- "$OUTPUT_PATH")"
TMP_OUT="${OUTPUT_PATH}.tmp.$$"
trap 'rm -f -- "$TMP_OUT"' EXIT

{
  cat <<'EOF'
route:
  group_by: ['alertname', 'severity']
  group_wait: 15s
  group_interval: 2m
  repeat_interval: 2h
  receiver: 'default'
  routes:
    - matchers:
        - severity="critical"
      receiver: 'critical'
      repeat_interval: 15m
    - matchers:
        - severity="warning"
      receiver: 'default'

receivers:
  - name: 'default'
EOF
  render_receiver_blocks
  cat <<'EOF'
  - name: 'critical'
EOF
  render_receiver_blocks
  cat <<'EOF'

inhibit_rules:
  - source_matchers:
      - severity="critical"
    target_matchers:
      - severity="warning"
    equal: ['alertname']
EOF
} > "$TMP_OUT"

mv -- "$TMP_OUT" "$OUTPUT_PATH"
chmod 600 -- "$OUTPUT_PATH"
echo "ALERTMANAGER_CONFIG_RENDERED path=$OUTPUT_PATH telegram=$has_telegram webhook=$has_webhook email=$has_email"
