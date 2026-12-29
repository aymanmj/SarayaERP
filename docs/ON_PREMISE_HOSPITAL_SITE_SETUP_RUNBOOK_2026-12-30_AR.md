# دليل التأسيس الموقعي للمستشفى الأول (`On-Premise LAN Site Setup Runbook`)

**التاريخ:** 2026-12-30  
**الإصدار المرجعي:** `v2.0.0-rc1` (الترحيل `#113` `20261229210000_staff_session_workstation_tracking`)  
**المراجع المكمّلة (دون تكرار):**
- [MODULAR_PACKAGING_AND_GO_LIVE_MASTER_PLAN_2026-12-29_AR.md](MODULAR_PACKAGING_AND_GO_LIVE_MASTER_PLAN_2026-12-29_AR.md)
- [UAT01_HOSPITAL_SITE_ACCEPTANCE_PACK_2026-12-06_AR.md](UAT01_HOSPITAL_SITE_ACCEPTANCE_PACK_2026-12-06_AR.md) (`9` مسارات / `48` حالة + `9` توقيعات)
- [CUTOVER_DOWNTIME_AND_GO_LIVE_GATE_2026-12-06_AR.md](CUTOVER_DOWNTIME_AND_GO_LIVE_GATE_2026-12-06_AR.md) (`Cutover T-72h → T+72h` + `Downtime Kits`)

---

## 1. متطلبات العتاد والشبكة قبل يوم التركيب

- **الخادم المحلي:** أقراص **`NVMe RAID-1/10`** + ذاكرة `32GB+ RAM` + وحدة **`UPS` ذكية** مربوطة بإغلاق آمن تلقائي (`Graceful Shutdown`) لحماية `PostgreSQL WAL` و`Vault`.
- **عزل الشبكة (`VLAN`):** عزل شبكة الخادم، أجهزة المختبر (`ASTM/HL7`)، طابعات الملصقات (`ZPL 9100..9109`)، بصمة الحضور (`ZKTeco /iclock`)، ومحطات الأشعة (`Orthanc PACS`) عن شبكة `Wi-Fi` الزوار.
- **قرص/جهاز `NAS` محلي:** مركّب بعيدًا عن غرفة السيرفر (مثال: `/mnt/saraya-nas-backup`) للنسخ المزدوج السريع داخل `LAN`.
- **الأدوات المثبتة:** Docker Engine + Compose v2، `openssl`، `rclone`، `nodejs` (`v18+`).

---

## 2. توليد بيئة الموقع وشهادات `HTTPS LAN` و`Vault TLS`

نفّذ سكربت التهيئة الآلي خارج مجلد المستودع:

```bash
bash /opt/saraya-erp/scripts/init-onprem-hospital-site.sh \
  --site-dir /opt/saraya-hospital \
  --hospital-domain his.hospital-name.ly \
  --lan-ip 192.168.10.20 \
  --image-tag v2.0.0-rc1 \
  --local-mirror-dir /mnt/saraya-nas-backup \
  --dr-vault-endpoint https://dr-vault.alsarayatech.ly
```

**ينشئ السكربت تلقائيًا (مع اجتياز `production-preflight.cjs`):**
1. شهادة `Root CA` داخلية (`certs/ca.crt`) + شهادتَي `SAN` لـ `Nginx` (`fullchain.pem`/`privkey.pem`) و`Vault` (`vault.crt`/`vault.key`).
2. `vault/vault-tls.hcl` و`docker-compose.vault-tls.override.yml` لتفعيل `TLS` صارم بين `backend` و`vault`.
3. `.env.production` بصلاحية `600` و`7` أسرار عشوائية مستقلة (`COOKIE_SECURE=true`, `ENABLE_STRICT_CSP=true`, `AV_SCANNER_MODE=clamd`, `RUN_DEMO_SEED=false`, `OFFSITE_BACKUP_EXPECTED=true`).
4. `secrets/bootstrap-admin-password` للتهيئة النظيفة الأولى.
5. `dr-tenant.env.template` و`run-offsite-sync.sh` و`saraya-offsite-sync.cron`.

> **اعتماد الشهادة على محطات العمل:** وزّع ملف **`/opt/saraya-hospital/certs/ca.crt`** فقط (لا توزّع `ca.key` مطلقًا) عبر Group Policy / MDM على حواسيب وأجهزة المستشفى اللوحية لضمان عمل `HTTPS` والكاميرا (قراءة الباركود) و`PWA` بدون تحذيرات متصفح.

*(إذا كانت المنشأة تستخدم طابعات `ZPL` شبكية أو بوابة `GSM SMS` محلية، أضف عناوينها الصريحة فقط في `THERMAL_PRINTER_ALLOWLIST` و`SMS_HTTP_ALLOWED_PRIVATE_HOSTS` داخل `.env.production`.)*

---

## 3. التشغيل الأول وتفعيل `Vault TLS` والتهيئة النظيفة

انسخ ملفات Compose والإعدادات (`docker-compose.production.yml`, `docker-compose.pitr.yml`, `production/`, `monitoring/`, `scripts/`) إلى `/opt/saraya-hospital` ثم شغّل `Vault` أولًا:

```bash
cd /opt/saraya-hospital
docker compose --env-file .env.production \
  -f docker-compose.production.yml \
  -f docker-compose.vault-tls.override.yml \
  up -d vault

# تهيئة Vault وفك القفل (احتفظ بمفاتيح Unseal وRoot Token في خزنة مادية)
docker exec -e VAULT_ADDR=https://127.0.0.1:8200 -e VAULT_SKIP_VERIFY=1 saraya_vault vault operator init
# حدّث VAULT_TOKEN داخل .env.production برمز تشغيلي محدود الصلاحيات بعد فك القفل

# تشغيل كامل المنظومة مع PITR WAL
docker compose --env-file .env.production \
  -f docker-compose.production.yml \
  -f docker-compose.vault-tls.override.yml \
  -f docker-compose.pitr.yml \
  up -d --wait
```

> **أمان ما بعد التأسيس:** فور نجاح تسجيل الدخول الأول بحساب `admin` وتغيير كلمة المرور وتفعيل **`MFA/TOTP`**، احذف ملف `/opt/saraya-hospital/secrets/bootstrap-admin-password`.

---

## 4. إصدار وتفعيل ترخيص `HOSPITAL` بوضع `On-Premise` (`offlineMode: true`)

1. استخرج `machineId` من `GET /api/license/machine-id` أو من شاشة `/activation`.
2. من لوحة **`control-plane`**، أصدر ترخيصًا موقّعًا بـ **`RS256`**:
   - الباقة: **`HOSPITAL`** (`60` محطة عمل متزامنة — السيرفر لا يُحسب، وحسابات الموظفين مفتوحة للورديات).
   - **`offlineMode: true`** (يعفي المستشفى المحلي من قفل الـ `7` أيام عند انقطاع الإنترنت، مع استمرار فرض `expiryDate` وحالات التعليق/الإلغاء الموقّعة).
   - أضف `OBGYN` أو `PAYMENT_GATEWAY` فقط إذا شملهما عقد المنشأة (وإلا يبقى التحصيل النقدي + `POS` + التحويل البنكي + التأمين جاهزًا لليوم الأول).
3. ارفع ملف `.lic` من شاشة `/activation` وتأكد من:
   - `GET /api/license/status` يُظهر `isValid: true`, `plan: "HOSPITAL"`, `maxWorkstations: 60`, `offlineMode: true`, `enforcementMode: "FULL"`.

---

## 5. ربط النسخ الاحتياطي المزدوج (`Dual-Target 3-2-1 DR`) وإثبات الاستعادة

1. على خادم **`Saraya Managed DR Vault`** المركزي المستقل للشركة، نفّذ `scripts/provision-dr-vault-tenant.sh` لإنشاء حاوية **`COMPLIANCE` WORM** ومستخدم `PutObject + GetObject` بلا أي حذف.
2. انسخ `dr-tenant.env.template` إلى `dr-tenant.env` (`chmod 600`) وأدخل بيانات المستأجر وعبارة **`OFFSITE_BACKUP_PASSPHRASE`** (`>= 24` حرفًا — **احتفظ بنسخة ورقية مختومة منها لدى إدارة المستشفى**).
3. فعّل الجدولة `/etc/cron.d/saraya-offsite-sync` ونفّذ `/opt/saraya-hospital/run-offsite-sync.sh` وتأكد من:
   - `localMirrorStatus: "ok"` على `NAS` المحلي.
   - `remoteStatus: "ok"` على `DR Vault`.
   - فشل حذف الملف بمفاتيح المستشفى (`403 AccessDenied`).
   - نجاح `offsite-backup-restore.sh` على مضيف ثانٍ مستقل وتوثيق **`RTO < 15m` / `RPO < 5m`**.
   - تحوّل `saraya_offsite_backup_configured=1` و`saraya_offsite_backup_rpo_compliant=1` في Prometheus.

---

## 6. القبول الميداني (`UAT-01`) والتحول التشغيلي (`Cutover`)

1. نفّذ كامل المسارات التسعة (`48` حالة) في [UAT01_HOSPITAL_SITE_ACCEPTANCE_PACK_2026-12-06_AR.md](UAT01_HOSPITAL_SITE_ACCEPTANCE_PACK_2026-12-06_AR.md) باستخدام بيانات اصطناعية `SYN-UAT-*` وأجهزة المستشفى الفعلية (الباركود، طابعات `ZPL`/`A4`، أجهزة `ASTM/HL7`، بصمة `ZKTeco LAN`، `Orthanc PACS`) مع اعتماد المدير المالي وتوقيع الجهات التسع.
2. اتبع [CUTOVER_DOWNTIME_AND_GO_LIVE_GATE_2026-12-06_AR.md](CUTOVER_DOWNTIME_AND_GO_LIVE_GATE_2026-12-06_AR.md) لمسح بيانات الاختبار، توزيع حقائب الانقطاع الورقية (`Downtime Kits`)، تحميل الأرصدة الافتتاحية وجرد الصيدلية/المخازن الفعلي بالتشغيلات وتواريخ الصلاحية، وتشغيل مرافقة **`72h Hypercare`**.
