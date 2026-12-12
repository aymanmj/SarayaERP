# دليل نشر المنصة الوطنية للتأمين الصحي (NCHIC) على VPS والربط الفعلي عبر الخوادم مع السرايا أو أي نظام HIS

يشرح هذا الدليل خطوات تشغيل **المنصة الوطنية للتأمين الصحي والمقاصة (`clearinghouse-server` + `clearinghouse-client`)** كخادم مستقل تمامًا عن خادم المستشفى (`demo.alsarayatech.ly` أو أي خادم HIS خاص بمستشفى آخر)، وربطهما عبر HTTPS باستخدام OAuth2 وHMAC-SHA256 وموارد FHIR R4. يخدم النفق واجهة الديمو، ويستخدم الشركاء المرتبطون بشهادة مستمع TLS المبيّن في قسم الترقية.

---

## 1. البنية المعمارية للمحاكاة الواقعية (خادمان مستقلان)

| الطرف | النطاق (مثال) | المجلد المستقل على VPS | قاعدة البيانات | الوظيفة |
|---|---|---|---|---|
| **المستشفى (عميل س — نظام السرايا الطبي)** | `https://demo.alsarayatech.ly` | `/opt/saraya-demo` | `saraya_demo_db` | إنشاء الفواتير والمطالبات وتجميعها وإرسال حزمة FHIR R4 للمنصة الوطنية واستلام الرد الآلي عبر Webhook |
| **المنصة الوطنية للتأمين الصحي (NCHIC)** | `https://clearinghouse.alsarayatech.ly` | `/opt/saraya-clearinghouse` | `saraya_clearinghouse_db` | التحقق من الأهلية وقفل السقف الوطني العابر للمنشآت واستلام الدفعات وإتاحتها لبوابة الضامن (`PHIF` وشركات التأمين) وبث قرارات البت عبر `OutboxService` وبوابة الرقابة `LISA` |

> [!IMPORTANT]
> لا يشارك الخادمان قاعدة بيانات أو حاوية تطبيقية؛ التواصل بينهما يتم حصريًا عبر **HTTPS + OAuth2 + HMAC-SHA256** وكأنهما في مركزَي بيانات مختلفين.

---

## 2. تهيئة نفق Cloudflare Tunnel للمنصة الوطنية

في لوحة **Cloudflare Zero Trust → Networks → Tunnels**:

1. أنشئ نفقًا جديدًا مستقلًا عن نفق الديمو، وليكن اسمه `saraya-clearinghouse`.
2. انسخ الـ `TUNNEL_TOKEN` الخاص بالنفق الجديد (ستضعه في `.env.clearinghouse` لاحقًا).
3. في تبويب **Public Hostname** أضف المسار:
   - **Subdomain:** `clearinghouse` · **Domain:** `alsarayatech.ly` (ليصبح الرابط `https://clearinghouse.alsarayatech.ly`)
   - **Service Type:** `HTTP`
   - **URL:** `saraya_clearinghouse_edge:80`
   (يجب أن يطابق اسم الحاوية الداخلي `saraya_clearinghouse_edge` على المنفذ `80`).

---

## 3. التثبيت على خادم الـ VPS في `/opt/saraya-clearinghouse`

بعد دفع التعديلات إلى `main` واكتمال نشر الصور الأربع في **GitHub Actions → GHCR**:
- `ghcr.io/aymanmj/saraya-clearinghouse-server:<tag>`
- `ghcr.io/aymanmj/saraya-clearinghouse-client:<tag>`

نفّذ الأوامر التالية على الـ VPS (يفضّل تثبيت `IMAGE_TAG=sha-<commit>` المطابق لـ GHCR أو `latest`):

```bash
mkdir -p /opt/saraya-clearinghouse/docker
cd /opt/saraya-clearinghouse

# تنزيل ملف Compose وإعداد Nginx ومثال البيئة من المستودع (أو نسخها عبر scp/git)
curl -fsSL https://raw.githubusercontent.com/aymanmj/SarayaERP/main/docker-compose.clearinghouse.vps.yml -o docker-compose.clearinghouse.vps.yml
curl -fsSL https://raw.githubusercontent.com/aymanmj/SarayaERP/main/docker/clearinghouse-nginx.conf -o docker/clearinghouse-nginx.conf
curl -fsSL https://raw.githubusercontent.com/aymanmj/SarayaERP/main/docker/clearinghouse-tunnel-realip.conf -o docker/clearinghouse-tunnel-realip.conf
curl -fsSL https://raw.githubusercontent.com/aymanmj/SarayaERP/main/.env.clearinghouse.vps.example -o .env.clearinghouse
```

حرّر `.env.clearinghouse` واملأ الأسرار ورمز النفق:

```bash
chmod 600 .env.clearinghouse
# ولّد مفاتيح قوية باستخدام: openssl rand -hex 32
nano .env.clearinghouse
```

عند ترقية تثبيت قائم احتفظ بملف البيئة الحالي وأضف إليه `CLEARINGHOUSE_REDIS_PASSWORD` عشوائيًا مستقلًا. نزّل ملفي Nginx من الإصدار نفسه. تتحقق البوابة من عنوان نفق Cloudflare على شبكة `172.31.253.0/29`، ويجب التأكد من عدم تعارضها مع شبكات الموقع. حدود البدء لكل منشأة هي 100 مطالبة للدفعة ورصيد 200 بمعدل تجدد 10 مطالبات في الثانية. للتحقق المسبق وللتقديم رصيدان مستقلان. تُحسب المطالبات المقبولة للمعالجة حتى إن رفضها التحقق التجاري لاحقًا. اتفق مع الشريك على القيم قبل التشغيل.

في التثبيت القائم، احفظ نسخة قابلة للتحقق من قاعدة البيانات ومفاتيحها وملفات الموقع قبل الترقية. استخدم المشروع نفسه ووسم الالتزام الكامل. عند وجود ملف الشريك المحلي يجب إدراجه في كل تشغيل أو ترقية. قد تظل الصفحة العامة سليمة عند فقد مستمع الشريك.

```bash
cd /opt/saraya-clearinghouse || exit 1
platform=(docker compose -p saraya-clearinghouse --env-file .env.clearinghouse
  -f docker-compose.clearinghouse.vps.yml)
if [[ -f docker-compose.partner-mtls.yml ]]; then
  platform+=(-f docker-compose.partner-mtls.yml)
elif [[ -d site-mtls ]]; then
  echo 'Missing partner Compose configuration' >&2
  exit 1
fi
"${platform[@]}" config --quiet &&
  "${platform[@]}" pull &&
  "${platform[@]}" up -d --pull never --wait --wait-timeout 300
```

بذر البيانات الأولية للمرة الأولى فقط (تُنشأ عبرها شركات التأمين `PHIF/Libya/Sahara` ومستشفى السرايا وحسابات الدخول الافتراضية):

```bash
docker exec saraya_clearinghouse_server npm run prisma:seed
```

تحقق من الحالة الصحية والرابط العام:

```bash
"${platform[@]}" ps
curl -fsS https://clearinghouse.alsarayatech.ly/api/v1/health
```

---

## 4. خطوات الربط الفعلي بين `demo.alsarayatech.ly` و`clearinghouse.alsarayatech.ly`

### أ) من جانب المنصة الوطنية (`https://clearinghouse.alsarayatech.ly`)
1. سجّل الدخول إلى **مشغّل المقاصة (`CLEARINGHOUSE_OPERATOR`)**:
   - اسم المستخدم التجريبي: `clh_operator` (راجع مخرجات البذر أو `.env` المحلي، وغيّر كلمات المرور فورًا بعد التحقق).
2. انتقل إلى تبويب **مقدمو الخدمة (`Providers`)**:
   - في بطاقة المستشفى (`HOSP-SARAYA-01` — أو أنشئ مستشفًى جديدًا لعميل آخر)، أدخل رابط Webhook الرسمي للخادم المستقبِل في السرايا:
     ```text
     https://demo.alsarayatech.ly/api/webhooks/clearinghouse/inbound
     ```
   - اضغط **حفظ Webhook**.
3. انتقل إلى تبويب **مفاتيح الربط والحسابات (`Access`)**:
   - اضغط **تدوير المفاتيح (`Rotate`)** لعميل `saraya-hosp-01-client` (أو أصدر عميل `PROVIDER` جديدًا).
   - انسخ **حزمة `.env` الجاهزة (`Integration Kit`)** الظاهرة مرة واحدة:
     ```env
     CLEARINGHOUSE_BASE_URL=https://clearinghouse.alsarayatech.ly/api/v1
     CLEARINGHOUSE_CLIENT_ID=saraya-hosp-01-client
     CLEARINGHOUSE_CLIENT_SECRET=<SECRET_SHOWN_ONCE>
     CLEARINGHOUSE_HMAC_SECRET=<HMAC_SHOWN_ONCE>
     ```

### ب) من جانب خادم المستشفى (`/opt/saraya-demo`)
1. حدّث صور الديمو إلى الإصدار الجديد (الذي يحتوي مستقبل `/api/webhooks/clearinghouse/inbound` وزر الإرسال من الواجهة):
   - في `/opt/saraya-demo/.env.demo` اضبط `IMAGE_TAG=sha-<new_commit>` وأضف متغيرات المقاصة المنسوخة أعلاه:
     ```env
     CLEARINGHOUSE_BASE_URL=https://clearinghouse.alsarayatech.ly/api/v1
     CLEARINGHOUSE_CLIENT_ID=saraya-hosp-01-client
     CLEARINGHOUSE_CLIENT_SECRET=<SECRET_SHOWN_ONCE>
     CLEARINGHOUSE_HMAC_SECRET=<HMAC_SHOWN_ONCE>
     ```
2. أعد إنشاء `backend` و`frontend` في `/opt/saraya-demo`:
   ```bash
   cd /opt/saraya-demo
   test -f docker-compose.partner-mtls.yml || exit 1
   hospital=(docker compose -p saraya-demo --env-file .env.demo
     -f docker-compose.demo.yml -f docker-compose.partner-mtls.yml)
   "${hospital[@]}" config --quiet &&
     "${hospital[@]}" pull backend frontend &&
     "${hospital[@]}" up -d --no-deps --pull never --wait --wait-timeout 300 backend frontend &&
     "${hospital[@]}" exec -T nginx nginx -t </dev/null &&
     "${hospital[@]}" exec -T nginx nginx -s reload </dev/null
   ```

تخص الأوامر أعلاه الديمو المرتبط بشهادة. استخدم عنوان مستمع الشريك الداخلي في `CLEARINGHOUSE_BASE_URL` بدل عنوان النفق العام في المثال عند اشتراط شهادة. خصّص عنوانين ثابتين مختلفين داخل شبكة الشريك للبوابة وخادم المستشفى. راجع [دليل الديمو](UBUNTU_VM_PRODUCTION_DEMO_GUIDE_AR.md) للتثبيت المستقل.

### فحص قناة الديمو بعد الترقية

نفّذ من نسخة موثوقة من المستودع على المضيف الذي يشغّل حاوية السرايا. يقتصر الفحص على اسم الشريك الداخلي للديمو. يطلب رمز OAuth2 واحدًا، فيظهر حدث إصدار في سجل التدقيق. لا يطبع الرمز ولا يرسل مطالبة. افحص علامة `mtlsVerified` لحدث الإصدار المطابق في المنصة لتأكيد اشتراط الشهادة.

```bash
docker exec -i saraya_demo_backend node - < scripts/verify-demo-nchic.cjs
```

يتحقق الفحص من زوج الشهادة والمفتاح، وصحة المنصة، وبيان قدرات FHIR R4 وهوية عميل المنشأة. عند فشل حل الاسم راجع ملفي الشريك والشبكة المشتركة في المشروعين. عند تعارض العنوان افحص حجز عنوان مستمع البوابة قبل إعادة التشغيل. لا تُعد البذر عند الترقية.

### ج) اختبار الترابط الحي عبر الإنترنت (Cross-Server End-to-End)
1. **فحص الجاهزية العكسي (Clearinghouse → SarayaERP):**
   - في لوحة مشغّل المقاصة (`clearinghouse.alsarayatech.ly`) → تبويب **مقدمو الخدمة** → اضغط **فحص الاتصال (Ping)** بجانب `HOSP-SARAYA-01`.
   - يجب أن يعود الرد: **متصل (`HTTP 200`)** مع زمن الاستجابة الفعلي عبر Cloudflare.
2. **فحص الإرسال والبتّ العكسي الكامل (SarayaERP → NCHIC → PHIF → Webhook → ERA):**
   - من واجهة `demo.alsarayatech.ly`: أنشئ مطالبة تأمينية، اجمعها في دفعة (`OPEN`/`SUBMITTED`) داخل نافذة **مقاصة الدفعات وبوابة الضامنين**.
   - ستظهر شارة خضراء: **متصل بالمنصة الوطنية للتأمين الصحي (NCHIC)**.
   - اضغط **إرسال إلى المنصة الوطنية (NCHIC)** — يتم إرسال حزمة `HL7 FHIR R4 Bundle` مع توقيع OAuth2 + HMAC وإرجاع رقم الدفعة في المقاصة (`CLH-...`).
   - افتح المنصة الوطنية بحساب **صندوق التأمين الصحي العام (`phif_reviewer`)** أو شركة التأمين، واعتمد الدفعة أو ارفض بندًا واضغط **اعتماد البتّ (`Adjudicate`)**.
   - يقوم عامل الصادر `OutboxService` تلقائيًا خلال ثوانٍ بإرسال `CLAIM_BATCH_ADJUDICATED` موقّعًا بـ `HMAC-SHA256` إلى `https://demo.alsarayatech.ly/api/webhooks/clearinghouse/inbound`.
   - تحقّق داخل المنصة الوطنية (تبويب **صندوق الصادر**) من أن الحالة أصبحت `DELIVERED (HTTP 200)`، وفي السرايا من تحدّث الدفعة إلى `CLOSED` وإنشاء سجل الـ `ERA` والقيود تلقائيًا.

---

## 5. عقد الربط المفتوح لأي نظام مستشفى خارجي (`EXTERNAL_HIS`)

يمكن لأي نظام مستشفى أو عيادة غير مبني على السرايا التكامل مع المنصة الوطنية عبر الآلية القياسية نفسها:

1. **إصدار الهوية:** يسجّل مشغّل المنصة المستشفى بنوع `EXTERNAL_HIS` ويصدر له `clientId + clientSecret + hmacSigningSecret` (+ `mtlsSubjectDn` اختياري).
2. **استخراج رمز الدخول (`OAuth2 client_credentials`):**
   - `POST https://clearinghouse.alsarayatech.ly/api/v1/oauth/token`
   - Body JSON: `{ "grant_type": "client_credentials", "client_id": "...", "client_secret": "..." }`
3. **إرسال الطلبات الطبية والمالية (`Authorization: Bearer <access_token>` + توقيع `HMAC-SHA256`):**
   - `POST /api/v1/provider/eligibility/check` (التحقق الفوري من أهلية المريض ورصيد السقف الوطني).
   - `POST /api/v1/provider/pre-auths` (طلب موافقة مسبقة وحجز السقف الوطني العابر للمنشآت).
   - `POST /api/v1/provider/claim-batches` (إرسال حزمة `HL7 FHIR R4 Bundle` المكونة من `Organization + Coverage + Claim`).
4. **استقبال قرارات الضامنين (`Inbound Signed Webhook`):**
   - يتحقق خادم المستشفى من الترويسات:
     - `X-Saraya-Delivery-Id`
     - `X-Saraya-Timestamp` (ضمن ±5 دقائق)
     - `X-Saraya-Payload-Sha256` (`sha256Hex(rawBody)`)
     - `X-Saraya-Signature` (`sha256=` + `HMAC-SHA256(secret, "${timestamp}.${deliveryId.toLowerCase()}.${payloadSha256}")`)
     - `X-Saraya-Event-Type`: `PING_HEALTHCHECK` | `PREAUTH_DECISION` | `CLAIM_BATCH_ADJUDICATED`
   - ويعيد `HTTP 200` فور حفظ الحدث بشكل متماثل (`Idempotent`) على `deliveryId`.


### متطلبات ترقية سلامة الفوترة والمرفقات (الترحيل 0004)

- قبل التشغيل، ولّد `CLEARINGHOUSE_ATTACHMENT_KEY` مرة واحدة بواسطة `openssl rand -hex 32` وضعه في مخزن الأسرار. احفظه مع مفاتيح التعافي خارج قاعدة البيانات. تعتمد قراءة المرفقات الموجودة على استعادة المفتاح نفسه. تتطلب عملية تدويره إعادة تشفير مخططة.
- يحتاج PostgreSQL إلى امتداد `btree_gist`. يرفض الترحيل الفترات النشطة المتداخلة للجهة نفسها، ومراجع الدفعات المكررة، واختلاف المحصّل عن سجل التدقيق. طابق القيد المالي قبل إعادة المحاولة عند ظهور أي من هذه الحالات.
- لتفعيل اتصال الشركاء المرتبطين بشهادة، يركّب مسؤول الموقع ملف إعداد للقراءة فقط تحت `/etc/nginx/saraya-mtls/site.conf` في حاوية الحافة، وشهادات الموقع تحت مسار منفصل. يضم ملف الموقع `listen 8443 ssl;` وتوجيهات `ssl_certificate` و`ssl_certificate_key` و`ssl_client_certificate` و`ssl_verify_client optional;`. انشر منفذ TLS المخصص مع وصول TLS مباشر أو تمرير TCP إلى المستمع. يتحقق التطبيق من نجاح المصافحة ومن DN لكل عميل مرتبط بشهادة. تبقى واجهة الديمو العادية على النفق المتاح.
- في حاوية السرايا الطبية ركّب ملفات PEM الخاصة بالشريك للقراءة فقط واضبط `CLEARINGHOUSE_BASE_URL` على عنوان المستمع. عيّن `CLEARINGHOUSE_MTLS_CERT_FILE` و`CLEARINGHOUSE_MTLS_KEY_FILE` إلى مساري الشهادة والمفتاح داخل الحاوية. استخدم `CLEARINGHOUSE_MTLS_CA_FILE` لمرجع ثقة خاص بشهادة الخادم. أعد تشغيل الموصل بعد تبديل الشهادات.
