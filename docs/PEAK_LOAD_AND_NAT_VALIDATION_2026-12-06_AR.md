# تقرير اختبار الحِمل والذروة وتوافق `NAT` المشترك في المستشفيات — 2026-12-06

يُوثّق هذا التقرير مخرجات **المسار B** لتحصين بوابة تسجيل الدخول للمستشفيات العاملة خلف عنوان `NAT` مشترك، وقياس أداء الخادم تحت ضغط مناوبة ذروة معزولة وقياس استجابة الحافة الحيّة عبر `QUIC + Post-Quantum`.

---

## 1. حل مشكلة `NAT` المشترك عند تبديل المناوبة (`NatAwareLoginThrottle`)

### التحليل والخلل السابق
كان مسار `POST /api/auth/login` يعتمد على `@SensitiveThrottle(5)` بحساب مفتاح واحد مرتبط بعنوان العميل (`IP`) فقط دون اسم المستخدم. في مستشفى حقيقي يتصل جميع أطباؤه وممرضوه من بوابة إنترنت واحدة (`Shared NAT IP`)، يؤدي دخول `6` موظفين مختلفين خلال دقيقة تغيير الوردية إلى حظر الباقين (`429 Too Many Requests`).

### الحل المطبق
في [sensitive-throttle.ts](../server/src/common/security/sensitive-throttle.ts) و[auth.controller.ts](../server/src/auth/auth.controller.ts)، استُبدل المحدد الأحادي بمحدد ثنائي الدلاء `NatAwareLoginThrottle(5, 30)` يعمل على نافذة Redis المنزلقة (`SLIDING_WINDOW_LUA`) وبنمط `Fail-Closed` (`503` عند تعطل Redis في الإنتاج):
- **دلو الحساب (`short`):** حد صارم **`5` محاولات في الدقيقة لكل `(IP + normalized username)`** لحماية كل حساب من التخمين مع إرجاع ترويسة `Retry-After`.
- **دلو المنشأة (`medium`):** سقف مشترك لـ **`IP` الواحد (`30` محاولة في الدقيقة افتراضيًا)**، قابل للضبط في البيئة عبر `AUTH_LOGIN_NAT_LIMIT_PER_MIN` (مقيّد بين `5` و`120`) ليتناسب مع حجم كل مستشفى دون فتح باب التخمين العام.

### أدلة التحقق
- **اختبارات الوحدة:** [sensitive-throttle.spec.ts](../server/src/common/security/sensitive-throttle.spec.ts) (`4` حالات) مع `redis-throttler.storage.spec.ts` و`auth.service.spec.ts` (`3/3` مجموعات، `31/31` اختبارًا — نجاح كامل).
- **اختبار التكامل المعزول (`PostgreSQL + Redis` عبر Docker):** [identity-rate-limit.e2e-spec.ts](../server/test/e2e/identity-rate-limit.e2e-spec.ts) (**`3/3` اختبارات ناجحة** في `20.754s`):
  1. دخول `8` موظفين مختلفين متزامنًا خلف عنوان `NAT` واحد (`200 OK` دون حظر كاذب).
  2. وصول محاولة واحدة لحساب واحد إلى `429` مع `Retry-After` عند المحاولة السادسة خلال الدقيقة، مع استمرار نجاح موظف آخر على عنوان `NAT` نفسه (`200 OK`).
  3. تفعيل سقف `AUTH_LOGIN_NAT_LIMIT_PER_MIN=6` ورفض المحاولة السابعة على نفس العنوان (`429` + `Retry-After`).

---

## 2. نتائج اختبار الحِمل والذروة المعزول (`Peak-Shift Hospital Benchmark`)

نُفّذت الأداة [run-peak-shift-load-benchmark.cjs](../scripts/run-peak-shift-load-benchmark.cjs) (`--isolated`) على البناء المُصرّف لـ `AppModule` مرتبطًا بـ `PostgreSQL 15` و`Redis 7` معزولين:

### المرحلة 1 — عاصفة تسجيل دخول تغيير الوردية (`Shared-NAT Login Storm`)
- **السيناريو:** `15` موظفًا مختلفًا يدخلون بالتزامن خلف عنوان `NAT` واحد (`198.51.100.42`)، متبوعًا باختبار التخمين على حساب واحد.
- **النتيجة:** **`15/15` نجاحًا (`200 OK`)** في `554.95ms` (`p50 = 444.23ms`, `p95/max = 548.8ms`)، ثم رفض المحاولة السادسة للحساب المفرد برمز **`429`** و`Retry-After = 60s`.

### المرحلة 2 — حمل مناوبة الذروة المختلط (`500` طلب بـ `25` عاملًا متزامنًا)
- **الإجمالي والزمن:** `500` طلب فعلي عبر مسارات المرضى والزيارات والمواعيد والتحليلات وFHIR والجاهزية خلال **`1632.8 ms`**.
- **الاعتمادية ومعدل المعالجة:** **`500/500` (`200 OK`)**، **`0` أخطاء `5xx`**، ومعدل **`306.22 req/s`**.
- **توزيع زمن الاستجابة الكلي:** `min = 2.23ms` | **`p50 = 78.06ms`** | **`p95 = 151.21ms`** | **`p99 = 187.87ms`** | `max = 260.39ms` (ضمن هدف `p95 < 500ms`).
- **تفصيل زمن الاستجابة (`p95`) حسب المسار:**
  - `/api/fhir/metadata`: `66.60ms`
  - `/api/fhir/.well-known/smart-configuration`: `75.94ms`
  - `/api/health/ready`: `79.33ms`
  - `/api/appointments?date=2026-12-06`: `154.34ms`
  - `/api/patients`: `175.37ms`
  - `/api/encounters`: `185.18ms`
  - `/api/analytics/executive`: `258.81ms`
- **الذاكرة (`RSS / Heap Used`):** قبل الإقلاع `193.52 / 76.03 MB` ← بعد الحِمل `390.83 / 166.54 MB`.

---

## 3. قياس الحافة الحيّة عبر `QUIC + Post-Quantum` (`demo.alsarayatech.ly`)

نُفّذ قياس قراءة محدود غير معدِّل للبيانات (`40` طلبًا بـ `8` مسارات متزامنة) على [demo.alsarayatech.ly](https://demo.alsarayatech.ly) (`/api/health/ready` و`/api/fhir/.well-known/smart-configuration`):
- **النتيجة:** **`40/40` (`200 OK`)** خلال `1974.24 ms` بمعدل **`20.26 req/s`**.
- **الكمون الشامل عبر الشبكة والنفق:** `min = 131.19ms` | **`p50 = 205.86ms`** | `p95 = 885.09ms` | `max = 905.05ms` (شاملًا التفاوض الأولي للاتصال).

---

## 4. التحقق من تمرير عنوان العميل الحقيقي عبر نفق الـ VPS (`CF-Connecting-IP`)

إعدادات `Nginx` على بيئة العرض ([nginx.demo.conf](../production/nginx/nginx.demo.conf)) و`Clearinghouse` ([clearinghouse-nginx.conf](../docker/clearinghouse-nginx.conf)) تضبط:
- `set_real_ip_from 172.31.253.10;` (للديمو) و`real_ip_header CF-Connecting-IP;`
- وضبط `app.set('trust proxy', 1)` في [main.ts](../server/src/main.ts).

للتحقق الفوري على الخادم `vmi3800219` من أن سجل الطلبات يلتقط عنوان العميل العام الحقيقي وليس عنوان حاوية النفق (`172.31.253.10`):
```bash
docker logs --tail=30 saraya_demo_nginx | grep -v '127.0.0.1'
docker logs --tail=30 saraya_clearinghouse_edge | grep -v '127.0.0.1'
```
*(في العمود الأول `$remote_addr` يظهر عنوان `IPv4/IPv6` الحقيقي للمتصفح بدل `172.31.253.x`، وبالمثل يعمل محدد `NatAwareLoginThrottle` على هذا العنوان بعد التحديث).*

كما حُدّث سكربت `k6` المرجعي في [k6-performance.js](../tests/load/k6-performance.js) ليتوافق مع المسارات الفعلية للخادم.
