# معمارية التشغيل الوطني والتوافر العالي للمنصة الوطنية (`NCHIC` — المرحلة 31)

> يوضح هذا المستند المعمارية المرجعية المنجزة برمجيًا وتهيئاتيًا لتشغيل **المنصة الوطنية للتأمين الصحي والمقاصة (`NCHIC`)** بمستوى توافر عالٍ وتوسّع أفقي، مع التمييز الصريح بين ما هو مثبَت برمجيًا/محليًا وبين ما يتطلب اختبارًا فعليًا في مركزي بيانات مستقلين.

---

## 1. الطوبولوجيا المرجعية (`Active/Active`)

```text
Internet / Partners (mTLS + OAuth2)
        │
        ▼
┌───────────────────────────────────────────┐
│   Nginx HA Load Balancer (least_conn)     │
│   docker/clearinghouse-nginx-ha.conf      │
│   proxy_next_upstream + /metrics internal │
└──────────────┬───────────────┬────────────┘
               ▼               ▼
   ┌───────────────────┐ ┌───────────────────┐
   │ nchic-node-1      │ │ nchic-node-2      │   ← Stateless Horizontal Scaling
   │ Outbox SKIP LOCKED│ │ Outbox SKIP LOCKED│
   └─────────┬─────────┘ └─────────┬─────────┘
             └──────────┬──────────┘
                        ▼
        ┌──────────────────────────────┐
        │ PgBouncer (transaction pool) │   ← 1000 client conns → 40 DB pool
        └───────────────┬──────────────┘
                        ▼
        ┌──────────────────────────────┐       ┌────────────────────────┐
        │ PostgreSQL 15 Primary        │ ────► │ PostgreSQL 15 Standby  │
        │ WAL archive (timeout = 300s) │  WAL  │ (profile: ha-replica)  │
        └──────────────────────────────┘       └────────────────────────┘
                        │
        ┌───────────────┴──────────────┐
        │ Shared Redis 7 (AOF enabled) │   ← Distributed Rate Limits & Quotas
        └──────────────────────────────┘
```

## 2. الضمانات الهندسية المنجزة

1. **تعدد العقد وتوزيع الأحمال (`docker-compose.clearinghouse.ha.yml`):**
   - عقدتان فعالتان (`clearinghouse_server_1` و`clearinghouse_server_2`) بهوية `INSTANCE_ID` مستقلة خلف `least_conn` مع تحويل فوري (`proxy_next_upstream error timeout http_502 http_503 http_504`).
   - أوسمة صور مثبّتة (`IMAGE_TAG:?`) ومنع `:latest` وحراس أسرار fail-closed (`:?`).
2. **أمان المعالجة المتزامنة للرسائل (`Outbox`):**
   - يعتمد `OutboxService` على `FOR UPDATE SKIP LOCKED` وتوقيت قاعدة البيانات المركزي مع عقد `lease` مؤقت، ما يضمن تشغيل عدة عمال `Outbox` بالتوازي دون ضياع رسالة أو تسليمها مرتين من عقدتين في آن واحد.
3. **إدارة اتصالات قاعدة البيانات (`PgBouncer`):**
   - وضع `POOL_MODE=transaction` لاستيعاب `1000` اتصال عميل متزامن عبر `40` اتصالًا فعليًا نحو PostgreSQL، مع إبقاء `DIRECT_DATABASE_URL` لتطبيق الترحيلات بأمان.
4. **مراقبة الجاهزية واتفاقيات مستوى الخدمة (`SLA`):**
   - `GET /api/v1/health/live` — فحص الحياة لكل عقدة.
   - `GET /api/v1/health/ready` — يفحص PostgreSQL وRedis ويعيد **`503`** فور تعثر أي منهما ليُخرج `Load Balancer` العقدة تلقائيًا.
   - `GET /api/v1/health/metrics` — مقاييس Prometheus (محجوبة داخليًا عبر `allow/deny all;`) شاملة `nchic_outbox_oldest_pending_age_seconds` و`nchic_partner_requests_total` و`nchic_partner_p95_ms`.
   - `GET /api/v1/operator/sla-metrics` — تقرير `SLA` تفصيلي لكل مقدم خدمة وضامن (`P50/P95/P99` ومعدل الأخطاء وحالة الالتزام `COMPLIANT / BREACHED`).
5. **قواعد التنبيه (`monitoring/nchic.alert.rules.yml`):** `7` قواعد تغطي سقوط العقد وPostgreSQL وRedis، و`Dead Letter`، وتأخر طابور `Outbox` فوق 5 دقائق، ونسبة أخطاء `5xx` فوق 2%، وزمن `P95` فوق `1000ms`.

## 3. إجراء التحويل عند تعطل مركز البيانات الأساسي (`DC Failover Target: RTO < 15m / RPO < 5m`)

1. التأكد من توقف كتابة المركز الأساسي (`STONITH / Fence`) لتجنّب `Split-Brain`.
2. تطبيق آخر مقاطع WAL المؤرشفة (`archive_timeout=300s` ⇒ `RPO <= 5m`) وترقية قاعدة `Standby` (`pg_ctl promote`).
3. تحويل سجل DNS / Cloudflare Tunnel / `Load Balancer` نحو عقد المركز الاحتياطي والتحقق من `GET /api/v1/health/ready` (`200`).
4. التحقق من استئناف طابور `Outbox` وسلامة سلسلة التدقيق `GET /api/v1/operator/audit/verify`.

> **حد الأمانة الهندسية:** التحقق المنفّذ الآن يشمل القالب المعماري (`nchic-ha-preflight.cjs`)، وقواعد `promtool`، واختبار التزامن متعدد المستشفيات والضامنين في بيئة Docker المعزولة؛ أمّا بروفة السقوط الفيزيائي بين مركزي بيانات حقيقيين (`Multi-DC Chaos Drill`) فتُنفَّذ عند توفير البنية التحتية الوطنية الفعلية.
