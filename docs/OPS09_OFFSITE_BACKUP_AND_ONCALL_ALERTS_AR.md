# دليل التشغيل الميداني للمسار A (`OPS09`): النسخ الاحتياطي المشفّر الخارجي وتنبيهات المناوب

يغطي هذا الدليل خطوتين إلزاميتين قبل تشغيل أول منشأة ببيانات مرضى حقيقية:
1. **حفظ نسخة احتياطية مشفّرة خارج خادم التشغيل (`Offsite Encrypted Backup`)** وبروفة استعادتها على مضيف مستقل.
2. **تشغيل منظومة التنبيه الحي للمناوب (`Prometheus + Alertmanager`)** المرتبطة بتيليغرام أو Webhook أو البريد دون فتح منافذ عامة.

---

## أولًا: النسخ الاحتياطي المشفّر خارج السيرفر (`Offsite Sync & Restore`)

### المكونات المضافة
- **[offsite-backup-crypto.cjs](../scripts/offsite-backup-crypto.cjs):** تغليف ثنائي `SROBK1` بتشفير `AES-256-GCM` ومفتاح مشتق بـ `scrypt` (`salt 16B`, `IV 12B`, `Tag 16B`) وربط `AAD` باسم الملف لمنع التبديل، مع توليد ملف التحقق `.sha256`.
- **[offsite-backup-sync.sh](../scripts/offsite-backup-sync.sh):** يأخذ أحدث أرشيف تم توليده (`saraya_backup_<stamp>.sql.gz` + `saraya_uploads_<stamp>.tar.gz`)، يتحقق من `.sha256` المحلي، يشفّره بـ `SROBK1`، ويرفعه عبر `rclone` (مثل Cloudflare R2) أو `s3` أو `ssh` أو مجلد محلي معزول، ويكتب إيصال الحالة غير السري `last-offsite-sync.json`.
- **[offsite-backup-restore.sh](../scripts/offsite-backup-restore.sh):** يسحب النسخة المشفّرة `.tar.enc` و`.sha256`، يتحقق من البصمة، يفك التشفير، ويفحص سلامة `pg_restore --file=/dev/null` وأرشيف المرفقات `tar -tzf`.

### 1. حفظ عبارة المرور خارج السيرفر وتهيئة الوجهة (`Cloudflare R2` نموذجًا)
1. ولّد عبارة مرور مستقلة بطول لا يقل عن `24` محرفًا (مختلفة عن `POSTGRES_PASSWORD` وعن `ENCRYPTION_KEY`) واحفظها في خزنة أسرار أو مدير كلمات مرور خارج الـ VPS:
   ```bash
   openssl rand -base64 36
   ```
2. أنشئ Bucket خاصًا (مثل `saraya-offsite-backups`) في Cloudflare R2 بمفتاح صلاحيات قراءة/كتابة لهذا الـ Bucket فقط، وعرّف بعيدًا باسم `r2` داخل `/root/.config/rclone/rclone.conf` بصلاحيات `600`.
3. احفظ متغيرات المزامنة في ملف محمي على الخادم (مثل `/etc/saraya/offsite.env` بصلاحيات `chmod 600`):
   ```ini
   OFFSITE_TRANSPORT=rclone
   OFFSITE_RCLONE_REMOTE=r2:saraya-offsite-backups/demo
   BACKUP_DIR=/opt/saraya-demo/backups
   OFFSITE_BACKUP_PASSPHRASE=<STRONG_24_PLUS_CHAR_PASSPHRASE>
   ```

### 2. تجربة المزامنة والاستعادة على مضيف أو مجلد مستقل
```bash
set -euo pipefail
set -a && source /etc/saraya/offsite.env && set +a

# أ) مزامنة أحدث نسخة مشفّرة إلى الخارج
bash /opt/saraya-erp/scripts/offsite-backup-sync.sh

# ب) قراءة الوسم الزمني والتحقق من الاستعادة من الوجهة الخارجية
STAMP=$(node -e "console.log(require('/opt/saraya-demo/backups/last-offsite-sync.json').stamp)")
RESTORE_OUT="/tmp/offsite-restore-drill-${STAMP}"
rm -rf "$RESTORE_OUT"

BACKUP_STAMP="$STAMP" \
RESTORE_OUTPUT_DIR="$RESTORE_OUT" \
bash /opt/saraya-erp/scripts/offsite-backup-restore.sh
```

> **بروفة المضيف المستقل وقياس `RTO / RPO`:** على خادم ثانٍ نظيف (أو حاوية PostgreSQL مستقلة دون أي وصول لمجلد `/opt/saraya-demo/backups` المحلي)، نفّذ الاستعادة عبر [offsite-backup-restore.sh](../scripts/offsite-backup-restore.sh) ثم استرجع ملف `.sql.gz` إلى قاعدة فارغة باستخدام [restore.sh](../scripts/restore.sh) مع مفاتيح التشفير (`ENCRYPTION_KEY`, `ENCRYPTION_SALT`, `ENCRYPTION_KEY_ID`, `ENCRYPTION_PREVIOUS_KEYS`) وأرشيف المرفقات، وسجّل الزمن الفعلي من بدء السحب حتى نجاح الاستعلام وفتح المرفق.

### 3. جدولة المزامنة الدورية (`cron`)
```cron
15 3 * * * root bash -c 'set -a && source /etc/saraya/offsite.env && set +a && /opt/saraya-erp/scripts/offsite-backup-sync.sh >> /var/log/saraya-offsite-sync.log 2>&1'
```

---

## ثانيًا: تنبيهات المناوب الحيّة (`Prometheus + Alertmanager`)

### التصميم الأمني والمقاييس المضافة
- يربط ملف [docker-compose.alerts.vps.yml](../docker-compose.alerts.vps.yml) خدمتي `Prometheus (v2.55.1)` و`Alertmanager (v0.27.0)` عبر `127.0.0.1` فقط (`9090` و`9093`) دون كشف أي منفذ على الإنترنت.
- يقرأ [prometheus.vps.yml](../monitoring/prometheus.vps.yml) مقاييس `saraya_demo_backend:3000/api/health/metrics` ويفعّل الـ **`13` قاعدة إنذار** في [alert.rules.yml](../monitoring/alert.rules.yml):
  - قواعد البنية والخدمة: `NodeDown`، `HighCpuUsage`، `HighMemoryUsage`، `DiskSpaceLow`، `BackendDown`، `PostgresDown` (يشمل الآن `saraya_database_up == 0`)، `RedisDown` (يشمل الآن `saraya_redis_up == 0`)، و`HighDatabaseConnections` (مطابقة `datname=~"saraya.*"`).
  - قواعد النسخ المحلي والخارجي: `BackupWorkerUnavailable`، `BackupLastRunFailed`، `BackupRpoBreached`، **`OffsiteBackupSyncFailed`**، و**`OffsiteBackupRpoBreached`**.
- يقرأ `BackupService` إيصال `last-offsite-sync.json` (ويقبل `OFFSITE_BACKUP_EXPECTED=true` لكشف غياب الإيصال منذ اليوم الأول) ويُصدِر المقاييس: `saraya_offsite_backup_configured`، `saraya_offsite_backup_last_result_ok`، `saraya_offsite_backup_age_seconds`، `saraya_offsite_backup_rpo_compliant`، إضافةً إلى `saraya_redis_up`.
- يولّد سكربت [render-alertmanager-config.sh](../scripts/render-alertmanager-config.sh) ملف `alertmanager.generated.yml` من متغيرات البيئة فقط (تيليغرام / Webhook / SMTP) بصلاحيات `600` ويرفض العمل عند غياب أي قناة تنبيه.

### 1. التشغيل الآلي على الـ VPS (`/opt/saraya-alerts`)
يمكن تشغيل المثبّت الجاهز [setup-oncall-alerts.sh](../scripts/setup-oncall-alerts.sh) مباشرةً من نسخة المستودع على الخادم (ينسخ الملفات، يضبط نهايات الأسطر، يولّد `alertmanager.generated.yml` بصلاحيات `600`، يتحقق بـ `amtool` و`promtool`، ويشغّل الحزمة وينتظر الجاهزية):
```bash
read -rsp "ALERT_TELEGRAM_BOT_TOKEN: " ALERT_TELEGRAM_BOT_TOKEN; echo
read -rp "ALERT_TELEGRAM_CHAT_ID: " ALERT_TELEGRAM_CHAT_ID

ALERT_TELEGRAM_BOT_TOKEN="$ALERT_TELEGRAM_BOT_TOKEN" \
ALERT_TELEGRAM_CHAT_ID="$ALERT_TELEGRAM_CHAT_ID" \
bash /opt/saraya-erp/scripts/setup-oncall-alerts.sh --alerts-dir /opt/saraya-alerts
unset ALERT_TELEGRAM_BOT_TOKEN
```
*(يمكن استبدال تيليغرام بـ `ALERT_WEBHOOK_URL` أو إعدادات `SMTP`، أو تمرير `--validate-only` للفحص قبل التشغيل.)*

### 2. بروفة إثبات إنذار المناوب حيًا (`Firing + Resolved`)
1. تأكد أن كل الأهداف `UP` عبر `curl -fsS http://127.0.0.1:9090/api/v1/targets`.
2. أوقف عامل النسخ مؤقتًا على الديمو:
   ```bash
   docker stop saraya_demo_backup
   ```
   خلال قرابة `60–90` ثانية يصل تنبيه **`[FIRING] BackupWorkerUnavailable`** إلى قناة تيليغرام المناوبة.
3. أعد تشغيل العامل:
   ```bash
   docker start saraya_demo_backup
   ```
   يصل تنبيه **`[RESOLVED] BackupWorkerUnavailable`** وتتحقق عودة المقياس `saraya_backup_worker_up 1`.
