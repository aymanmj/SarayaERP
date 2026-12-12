# دليل نشر وتشغيل الديمو الإنتاجي الكامل على سيرفر Ubuntu Server VM

> آخر تحديث: **2026-11-27** | يغطي حزمة [docker-compose.demo.yml](file:///d:/SarayaERP/docker-compose.demo.yml) وسكربت [install-demo.sh](file:///d:/SarayaERP/scripts/install-demo.sh) للعمل في وضع `NODE_ENV=production` الحقيقي مع قاعدة PostgreSQL وRedis والترخيص المؤسسي الموقّع وNginx.

---

## 1. مواصفات وتجهيز السيرفر (Ubuntu Server 24.04 LTS VM)

* **نظام التشغيل:** `Ubuntu Server 24.04 LTS` (64-bit) — فعّل `OpenSSH Server` أثناء التثبيت.
* **المواصفات المقترحة:**
  * المعالج: `4 vCPU` (الحد الأدنى `2 vCPU`)
  * الذاكرة: `6–8 GB RAM` (تصلح `4 GB RAM` للتشغيل بعد جاهزية الصور، لكن `8 GB` مُوصى بها للبناء المحلي داخل الـ VM)
  * القرص: `40 GB SSD`
  * الشبكة: `Bridged Adapter` (أو `NAT` مع فتح المنافذ `22` و`80` و`443` عند التجربة محلياً)

### تجهيز Ubuntu بعد الإقلاع الأول:

```bash
sudo apt update && sudo apt upgrade -y
sudo timedatectl set-timezone Africa/Tripoli
sudo ufw allow OpenSSH
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw --force enable
sudo ufw status
```

---

## 2. تنبيه أمني حاسم قبل الرفع أو النقل إلى GitHub / VM

> [!CAUTION]
> **لا تقم أبداً برفع أو نسخ `admin-tools/private.key` إلى GitHub أو إلى سيرفر الـ VM أو العميل.**
> المفتاح الخاص لإصدار التراخيص يبقى على جهاز الإدارة الخاص بك فقط، وتصدر منه التراخيص باستخدام `node admin-tools/issue-license.js` بناءً على `Machine ID` الخاص بالـ VM.
>
> كذلك لا تلتقط ملفات مؤقتة أو ملفات `admin-tools/activation.json` تجريبية غير مطلوبة عند إنشاء `git commit`.

---

## 3. اختيار مسار النشر (حسب جاهزيتك الآن)

### المسار أ (المُوصى به لمشاركة رابط HTTPS احترافي مع العميل): نشر عبر GHCR + Cloudflare Tunnel

1. **من جهاز التطوير (Windows):** راجع التغييرات وارفع الكود النظيف إلى فرع `main` لتنفيذ خط أنابيب [deploy.yml](file:///d:/SarayaERP/.github/workflows/deploy.yml) وبناء صور `saraya-backend` و`saraya-frontend` على `ghcr.io`.
2. **في لوحة Cloudflare Zero Trust:**
   * أنشئ نفقاً (`Tunnel`) جديداً واحصل على `TUNNEL_TOKEN`.
   * أضف `Public Hostname` (مثل `demo.alsarayatech.ly`) موجّهاً إلى Origin URL:
     ```text
     http://saraya_nginx:80
     ```
3. **داخل Ubuntu Server VM:**
   ```bash
   git clone <REPO_URL> ~/SarayaERP
   cd ~/SarayaERP
   sudo bash scripts/install-demo.sh
   ```
   * اختر الخيار الافتراضي `[1]` (سحب من GHCR) ثم الخيار الافتراضي `[1]` (Cloudflare Tunnel HTTPS).

---

### المسار ب (تشغيل فوري على الـ VM من الكود الحالي دون انتظار GHCR): بناء محلي داخل الـ VM

إذا أردت تجربة النسخة الحالية فوراً على الـ VM قبل الرفع إلى GitHub أو بدون اتصال بـ GHCR:

1. انقل المستودع أو استنسخه داخل الـ VM (بدون `node_modules` وبدون `admin-tools/private.key`).
2. شغّل المثبّت بخيار البناء المحلي:
   * **مع Cloudflare Tunnel HTTPS:**
     ```bash
     sudo bash scripts/install-demo.sh --local-build
     ```
   * **أو على شبكة المختبر/المكتب المحلية بدون Cloudflare (HTTP على IP الـ VM):**
     ```bash
     sudo bash scripts/install-demo.sh --local-build --lan-http
     ```

> عند اختيار `--lan-http` يضبط السكربت تلقائياً `COOKIE_SECURE=false` و`CORS_ORIGINS=http://<VM_IP>,http://localhost,http://127.0.0.1` ولا يشغّل حاوية `tunnel`، بينما يعمل كامل المكدس (`postgres`, `redis`, `backend`, `frontend`, `nginx`) في `NODE_ENV=production`.

---

## 4. تفعيل الترخيص الإنتاجي (Enterprise License)

عند انتهاء خطوة `[7/7]` في [install-demo.sh](file:///d:/SarayaERP/scripts/install-demo.sh) سيظهر لك في الطرفية رقم **`Machine ID`** الخاص بالـ VM:

1. على جهاز الإدارة الخاص بك (المحتوي على `admin-tools/private.key`):
   ```bash
   node admin-tools/issue-license.js
   ```
   * أدخل `Machine ID` الظاهر على الـ VM.
   * اختر خطة **Enterprise** وشغّل جميع الوحدات:
     `ACCOUNTS, HR, ASSETS, LAB, RADIOLOGY, PHARMACY, OBGYN, INSURANCE_INTEGRATION`
2. افتح صفحة التفعيل عبر المتصفح:
   * `https://demo.<your-domain>/activation` (أو `http://<VM_IP>/activation`)
   * الصق مفتاح الترخيص الموقّع — أو انسخ الملف يدوياً إلى `/opt/saraya-demo/data/license/saraya.lic` ثم نفّذ:
     ```bash
     docker restart saraya_demo_backend
     ```

---

## 5. التحقق الحي والتصفير قبل عرض العميل

### 1) فحص الدخان الإنتاجي من الخارج (`HTTP` أو `HTTPS`)
بعد التثبيت وتفعيل الترخيص، نفّذ [smoke-demo.cjs](file:///d:/SarayaERP/scripts/smoke-demo.cjs) (يختبر الواجهة، `/api/health/ready`، الترخيص، حجم الكوكيز، `CsrfOriginGuard`، مسارات النساء والولادة والخصوبة، تبديل الفروع، وتسجيل الدخول لجميع الأدوار):

```bash
node scripts/smoke-demo.cjs https://demo.<your-domain>
# أو في وضع LAN HTTP:
node scripts/smoke-demo.cjs http://<VM_IP>
```

### 2) تصفير وإعادة تهيئة بيانات الديمو قبل اجتماع العميل
يحذف السكربت [reset-demo.sh](file:///d:/SarayaERP/scripts/reset-demo.sh) قاعدة البيانات ويعيد تشغيل الـ migrations + `seed.js` + `seed-demo.js` (بما فيها رفع وربط دراسات PACS/OHIF الثلاثة تلقائياً) مع **الحفاظ على الترخيص و`Machine ID`**:

```bash
sudo /opt/saraya-demo/scripts/reset-demo.sh
```

### ترقية ديمو قائم مع الحفاظ على بيانات العرض

يرفع GitHub Actions صور الخادم والواجهة إلى GHCR بعد نجاح فحوص الالتزام. انتظر نجاح مهمتي بناء الصورتين ونشرهما، واستخدم وسمهما المشترك `sha-<full-commit>`. يجلب السيرفر الصور من GHCR وملف Compose من الالتزام نفسه. يتضمن ملف Compose الحالي تعريف `SARAYA_DEPLOYMENT_MODE=demo` الذي يحتاجه الخادم الجديد لتشغيل تعبئة الديمو.

قبل الترقية احفظ وسم الإصدار الجاري ونسخة من قاعدة الديمو قابلة للتحقق، والمرفقات والترخيص وملفات التهيئة والمفاتيح وأرشيف Orthanc إذا كان جزءًا من العرض. نفّذ الترقية من مجلد التثبيت نفسه وباسم مشروع Compose نفسه حفاظًا على وحدات التخزين. اضبط `IMAGE_TAG` في `.env.demo` على الوسم المنشور بعد تنزيل ملف Compose المطابق. ثم نفّذ من داخل مجلد الديمو:

```bash
demo=(sudo docker compose -f docker-compose.demo.yml --env-file .env.demo)
if [[ -f docker-compose.partner-mtls.yml ]]; then
  demo+=(-f docker-compose.partner-mtls.yml)
elif [[ -d site-mtls ]]; then
  echo 'Missing partner Compose configuration' >&2
  exit 1
fi
"${demo[@]}" config --quiet &&
  "${demo[@]}" pull backend frontend &&
  "${demo[@]}" up -d --pull never --wait --wait-timeout 300 backend frontend &&
  "${demo[@]}" restart nginx &&
  "${demo[@]}" ps
```

في حالة تعثر صحة الخادم أو البوابة، افحص حالة ترحيلات قاعدة البيانات ونسخة ما قبل الترقية قبل الرجوع. بعد نجاح التشغيل اختبر الدخول والتمريض وبنك الدم وقائمة الانتظار من رابط الديمو الفعلي. قد تحتاج وحدات الدم والمطابقات التجريبية القديمة التي تفتقد مراجع تقارير إلى إنشاء حالات عرض جديدة ببيانات اصطناعية. يحافظ هذا المسار على قاعدة البيانات الحالية. سكربت `reset-demo.sh` مخصص للتصفير.

### تشغيل النسخ الاحتياطي من واجهة الديمو

عند تحديث موقع قائم، ثبّت `docker-compose.demo.yml` في مجلد الموقع، وضع `backup-worker.sh` و`backup.sh` و`restore.sh` و`verify-backup.sh` في `scripts/` بصيغة أسطر Linux. خذ الملفات وصورة الواجهة من الالتزام نفسه. نفّذ الأوامر من مجلد التثبيت الحالي وباسم مشروع Compose الحالي. أوقف الخطوات إذا وُجد `backups/trigger_restore` وراجع طلب الاستعادة المعلق قبل تشغيل العامل. سيعالج العامل طلب النسخ المعلق في `backups/trigger_backup` عند بدء التشغيل.

```bash
test ! -e backups/trigger_restore &&
  docker compose -p saraya-demo -f docker-compose.demo.yml --env-file .env.demo config --quiet &&
  docker compose -p saraya-demo -f docker-compose.demo.yml --env-file .env.demo up -d --no-deps backup
docker compose -p saraya-demo -f docker-compose.demo.yml --env-file .env.demo logs --tail=30 backup
```

بعد تحديث صورة الواجهة، افتح إعدادات النسخ الاحتياطي واضغط «نسخ احتياطي فورًا». تحقق من ظهور ملف جديد في الجدول ومن نجاح فحص الأرشيف باستخدام `bash /opt/saraya-erp/scripts/verify-backup.sh /backups/<اسم-الأرشيف>` داخل خدمة `backup`.

تظهر نسخ الواجهة المحفوظة في مجلد `backups/` المربوط بالخادم وعامل النسخ. تبقى النسخ الإدارية المحفوظة خارج هذا المجلد، مثل `/root/saraya-demo-before-*`، على المضيف وتُراجع من خلال أدوات التشغيل. النسخة من الواجهة تشمل قاعدة البيانات والمرفقات. تظل حزمة التعافي التي تشمل الترخيص والمفاتيح وأرشيف Orthanc جزءًا من النسخ التشغيلي على المضيف.

### ترقية ديمو قائم لإدراج قسم الأشعة (Orthanc PACS + OHIF)
إذا كان الديمو شغّالاً بالفعل على الـ VM وتريد تفعيل حاوية `orthanc` والدراسات الطبية التجريبية (`DX / CT 24-slice / MRI 16-slice`) مباشرةً:

```bash
cd ~/SarayaERP && git pull
sudo cp docker-compose.demo.yml /opt/saraya-demo/docker-compose.demo.yml
cd /opt/saraya-demo
grep -q '^PACS_USER=' .env.demo || echo 'PACS_USER=saraya_pacs' | sudo tee -a .env.demo
grep -q '^PACS_PASSWORD=' .env.demo || echo "PACS_PASSWORD=$(openssl rand -hex 20)" | sudo tee -a .env.demo
grep -q '^RADIOLOGY_OHIF_ENABLED=' .env.demo || printf 'RADIOLOGY_OHIF_ENABLED=true\nRADIOLOGY_ORTHANC_URL=http://orthanc:8042\n' | sudo tee -a .env.demo
demo=(sudo docker compose -f docker-compose.demo.yml --env-file .env.demo)
if [[ -f docker-compose.partner-mtls.yml ]]; then
  demo+=(-f docker-compose.partner-mtls.yml)
elif [[ -d site-mtls ]]; then
  echo 'Missing partner Compose configuration' >&2
  exit 1
fi
"${demo[@]}" config --quiet && "${demo[@]}" pull && "${demo[@]}" up -d --wait
```

> عند إقلاع `backend` مع الصورتين الجديدتين من `main` (Commit ما بعد الدفعة 43)، سيرفع `seed-demo.js` تلقائياً الـ 41 صورة DICOM إلى Orthanc ويربطها بطلبات الأشعة القائمة (`ACC-DEMO-2026-001/002/003`) دون مسح أي بيانات أخرى.

### تفعيل HashiCorp Vault في نسخة الديمو (إدارة الأسرار المركزية)
يتضمن [docker-compose.demo.yml](file:///d:/SarayaERP/docker-compose.demo.yml) حاوية `vault` (`hashicorp/vault:1.15`) محصورة على `127.0.0.1:8200`. عند إقلاع `backend` مع `VAULT_ADDR=http://vault:8200`:
- يهيّئ الخادم تلقائيًا خزنة Vault ويفك قفلها ويحفظ مفاتيح العنقود في `/opt/saraya-demo/data/keys/vault-cluster.json` (بصلاحية `1000:1000` وإذن `0600`).
- يرحّل تلقائيًا الأسرار من `.env.demo` (مثل `JWT_SECRET` و`ENCRYPTION_KEY` و`GEMINI_API_KEY`) إلى المسار `secret/data/saraya`.
- تأكد من إدراج `/opt/saraya-demo/data/keys/vault-cluster.json` ضمن النسخ الإداري للمضيف وعدم حذفه عند الترقية.

### 3) حسابات العرض المجهزة مسبقاً
* **المدير العام:** `admin` / `admin123`
* **الأطباء والتمريض والخدمات:** `dr_ahmed`, `dr_sara`, `nurse_laila`, `reception_user`, `pharm_ali`, `cashier_mo`, `acc_samir`, `lab_user`, `rad_user`, `hr_muna` (كلمة المرور للجميع: `123456`)
* **سيناريو العرض المقترح للعميل:** راجع [CLIENT_DEMO_WALKTHROUGH_AR.md](file:///d:/SarayaERP/docs/CLIENT_DEMO_WALKTHROUGH_AR.md).
