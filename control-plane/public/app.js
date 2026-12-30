'use strict';

const state = {
  admin: null,
  catalog: { editions: {}, features: [] },
  tenants: [],
  releases: [],
  publicKey: '',
  publicKeyFingerprint: '',
};

const UPGRADE_LABELS = {
  IDLE: 'مستقر',
  PENDING: 'بانتظار السحب',
  PRE_PULLED: 'تم سحب الصور',
  IN_PROGRESS: 'قيد الترقية',
  SUCCEEDED: 'مكتملة ✅',
  ROLLED_BACK: 'تراجع تلقائي ⚠️',
  FAILED: 'فشلت ❌',
  BLOCKED: 'محظورة ⛔',
};

function $(id) {
  return document.getElementById(id);
}

function showToast(message) {
  const el = $('toast');
  el.textContent = message;
  el.classList.remove('hidden');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => el.classList.add('hidden'), 3600);
}

function applyTheme(theme) {
  const normalized = theme === 'light' ? 'light' : 'dark';
  if (normalized === 'light') {
    document.documentElement.setAttribute('data-theme', 'light');
    $('btn-theme-toggle').textContent = '🌙 داكن';
  } else {
    document.documentElement.removeAttribute('data-theme');
    $('btn-theme-toggle').textContent = '☀️ نهاري';
  }
  localStorage.setItem('saraya_cp_theme', normalized);
}

async function api(url, options = {}) {
  const res = await fetch(url, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.message || `HTTP ${res.status}`);
  }
  return data;
}

function makeBadge(text, className) {
  const span = document.createElement('span');
  span.className = `badge ${className}`;
  span.textContent = text;
  return span;
}

function makeBtn(label, cls, actionName, id) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = `btn btn-sm ${cls}`;
  b.textContent = label;
  b.dataset.action = actionName;
  b.dataset.id = String(id);
  return b;
}

function editionBadgeClass(edition) {
  if (edition === 'MEDICAL_CENTER') return 'badge-medical-center';
  if (edition === 'ENTERPRISE') return 'badge-active';
  return 'badge-sky';
}

function renderKpis(metrics) {
  $('kpi-total').textContent = String(metrics.totalTenants ?? 0);
  $('kpi-active').textContent = String(metrics.active ?? 0);
  $('kpi-online').textContent = String(metrics.onlineCount ?? 0);
  $('kpi-expiring').textContent = String(metrics.expiringSoon ?? 0);
  $('kpi-suspended').textContent = String(metrics.suspendedReadOnly ?? 0);
  $('kpi-revoked').textContent = String(metrics.revokedHardLock ?? 0);
  $('kpi-upgrades').textContent = String(metrics.pendingUpgradesCount ?? 0);
}

function renderStatusCell(t) {
  const td = document.createElement('td');
  if (t.subscriptionState === 'REVOKED' || t.enforcementMode === 'HARD_LOCK') {
    td.appendChild(makeBadge('⛔ ملغى (إغلاق تام)', 'badge-revoked'));
  } else if (t.subscriptionState === 'SUSPENDED' || t.enforcementMode === 'READ_ONLY') {
    td.appendChild(makeBadge('🔒 معلّق (قراءة فقط)', 'badge-suspended'));
  } else {
    td.appendChild(makeBadge('✅ نشط (تشغيل كامل)', 'badge-active'));
  }
  if (t.statusReason) {
    const p = document.createElement('div');
    p.className = 'cell-note';
    p.textContent = t.statusReason;
    td.appendChild(p);
  }
  const rev = document.createElement('div');
  rev.className = 'mono';
  rev.textContent = `Rev #${t.revocationVersion}`;
  td.appendChild(rev);
  return td;
}

function renderTenantsTable(tenants) {
  const tbody = $('tenants-tbody');
  tbody.innerHTML = '';

  if (tenants.length === 0) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 6;
    td.className = 'muted';
    td.textContent = 'لا توجد مؤسسات مطابقة للبحث أو التصفية.';
    tr.appendChild(td);
    tbody.appendChild(tr);
    return;
  }

  for (const t of tenants) {
    const tr = document.createElement('tr');

    // 1. Hospital & Code
    const tdInfo = document.createElement('td');
    const strong = document.createElement('strong');
    strong.textContent = t.hospitalName;
    const meta = document.createElement('div');
    meta.className = 'mono';
    meta.textContent = `${t.code} • ${t.city || '—'} • HW: ${t.machineId.slice(0, 12)}…`;
    tdInfo.append(strong, meta);
    tr.appendChild(tdInfo);

    // 2. Edition, Workstations & Sync Mode
    const tdPkg = document.createElement('td');
    const badgesWrap = document.createElement('div');
    badgesWrap.appendChild(makeBadge(t.edition, editionBadgeClass(t.edition)));
    badgesWrap.appendChild(
      t.offlineMode
        ? makeBadge('معزول دائم', 'badge-perpetual')
        : makeBadge('مزامنة سحابية', 'badge-online'),
    );
    const wsCount = t.maxWorkstations ?? t.maxUsers;
    const pkgMeta = document.createElement('div');
    pkgMeta.className = 'mono';
    pkgMeta.textContent = `${t.modules.length} وحدة • ${wsCount} محطة عمل`;
    tdPkg.append(badgesWrap, pkgMeta);
    tr.appendChild(tdPkg);

    // 3. Expiry
    const tdExp = document.createElement('td');
    const expVal = document.createElement('div');
    expVal.textContent = t.expiryDate;
    const daysEl = document.createElement('div');
    daysEl.className = 'mono';
    daysEl.textContent =
      t.daysRemaining >= 0
        ? `متبقي ${t.daysRemaining} يوم (سماح ${t.offlineGraceDays}د)`
        : `منتهي منذ ${Math.abs(t.daysRemaining)} يوم`;
    tdExp.append(expVal, daysEl);
    tr.appendChild(tdExp);

    // 4. Status
    tr.appendChild(renderStatusCell(t));

    // 5. Fleet Telemetry & Upgrade Status
    const tdFleet = document.createElement('td');
    const verLine = document.createElement('div');
    const dot = document.createElement('span');
    dot.className = `dot ${t.isOnline ? 'dot-online' : 'dot-offline'}`;
    verLine.appendChild(dot);
    verLine.appendChild(
      document.createTextNode(
        t.lastSeenVersion
          ? `v${t.lastSeenVersion} (${t.lastSeenChannel || t.releaseChannel})`
          : t.releaseChannel,
      ),
    );
    tdFleet.appendChild(verLine);

    if (t.targetVersion) {
      const statusTxt = UPGRADE_LABELS[t.upgradeStatus] || t.upgradeStatus;
      tdFleet.appendChild(
        makeBadge(`← v${t.targetVersion} (${statusTxt})`, 'badge-upgrade'),
      );
      if (t.upgradeStatusMessage) {
        const msg = document.createElement('div');
        msg.className = 'cell-note';
        msg.textContent = t.upgradeStatusMessage;
        tdFleet.appendChild(msg);
      }
    }

    const seen = document.createElement('div');
    seen.className = 'mono';
    seen.textContent = t.lastSeenAt
      ? `نبض: ${new Date(t.lastSeenAt).toLocaleString('ar-LY')}`
      : 'لم يتصل بعد';
    tdFleet.appendChild(seen);
    tr.appendChild(tdFleet);

    // 6. Actions
    const tdActions = document.createElement('td');
    const wrap = document.createElement('div');
    wrap.className = 'actions-cell';

    wrap.appendChild(makeBtn('⬇ .lic', 'btn-ghost', 'download-lic', t.id));
    wrap.appendChild(makeBtn('نسخ المفتاح', 'btn-ghost', 'copy-key', t.id));
    wrap.appendChild(makeBtn('🔑 رمز الأسطول', 'btn-ghost', 'copy-fleet-token', t.id));
    wrap.appendChild(makeBtn('تدوير الرمز', 'btn-ghost', 'rotate-fleet-token', t.id));
    wrap.appendChild(makeBtn('تعديل الباقة', 'btn-ghost', 'edit', t.id));
    wrap.appendChild(makeBtn('⬆ ترقية', 'btn-indigo', 'upgrade', t.id));
    wrap.appendChild(makeBtn('تجديد', 'btn-emerald', 'renew', t.id));

    if (t.subscriptionState !== 'SUSPENDED') {
      wrap.appendChild(makeBtn('تعليق (قراءة)', 'btn-amber', 'suspend', t.id));
    }
    if (t.subscriptionState !== 'REVOKED') {
      wrap.appendChild(makeBtn('إلغاء (إغلاق تام)', 'btn-rose', 'revoke', t.id));
    }
    if (t.subscriptionState !== 'ACTIVE') {
      wrap.appendChild(makeBtn('إعادة تفعيل', 'btn-primary', 'reactivate', t.id));
    }

    tdActions.appendChild(wrap);
    tr.appendChild(tdActions);
    tbody.appendChild(tr);
  }
}

function renderReleasesTable(releases) {
  const tbody = $('releases-tbody');
  tbody.innerHTML = '';

  if (releases.length === 0) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 5;
    td.className = 'muted';
    td.textContent = 'لا توجد إصدارات مسجلة.';
    tr.appendChild(td);
    tbody.appendChild(tr);
    return;
  }

  for (const rel of releases) {
    const tr = document.createElement('tr');

    const tdVer = document.createElement('td');
    const strong = document.createElement('strong');
    strong.textContent = `v${rel.version}`;
    const ch = document.createElement('div');
    ch.appendChild(makeBadge(rel.channel, 'badge-sky'));
    tdVer.append(strong, ch);

    const tdImg = document.createElement('td');
    const tag = document.createElement('div');
    tag.className = 'mono';
    tag.textContent = `Tag: ${rel.imageTag}`;
    const sch = document.createElement('div');
    sch.className = 'mono';
    sch.textContent = rel.schemaMigrationHead
      ? `DB: ${rel.schemaMigrationHead}`
      : 'DB: —';
    tdImg.append(tag, sch);

    const tdRules = document.createElement('td');
    const floor = document.createElement('div');
    floor.className = 'mono';
    floor.textContent = `minUpgradeFrom: ${rel.minUpgradeFrom || '—'}`;
    const stops = document.createElement('div');
    stops.className = 'mono';
    stops.textContent =
      rel.requiredIntermediateReleases.length > 0
        ? `محطات إلزامية: ${rel.requiredIntermediateReleases.join(' → ')}`
        : 'محطات وسيطة: لا يوجد';
    tdRules.append(floor, stops);

    const tdState = document.createElement('td');
    tdState.appendChild(
      rel.isActive
        ? makeBadge('مفعّل', 'badge-active')
        : makeBadge('معطّل', 'badge-offline'),
    );
    if (rel.releaseNotes) {
      const notes = document.createElement('div');
      notes.className = 'cell-note';
      notes.textContent = rel.releaseNotes;
      tdState.appendChild(notes);
    }

    const tdAct = document.createElement('td');
    tdAct.appendChild(makeBtn('تعديل', 'btn-ghost', 'edit-release', rel.id));

    tr.append(tdVer, tdImg, tdRules, tdState, tdAct);
    tbody.appendChild(tr);
  }
}

function renderPublicKeyPanel() {
  $('pubkey-fingerprint').textContent = state.publicKeyFingerprint || '—';
  $('pubkey-content').textContent = state.publicKey || '—';
  const origin = window.location.origin;
  $('env-snippet').textContent = [
    `SARAYA_LICENSE_SERVER_URL=${origin}`,
    'SARAYA_FLEET_AUTH_TOKEN=<انسخ الرمز من زر 🔑 رمز الأسطول>',
    'SARAYA_LICENSE_SYNC_INTERVAL_MS=300000',
    'LICENSE_PATH=/app/data/license/saraya.lic',
  ].join('\n');
}

function populateModulesCheckboxes(selectedModules) {
  const grid = $('t-modules-grid');
  grid.innerHTML = '';
  const selectedSet = new Set(selectedModules || []);
  for (const feat of state.catalog.features) {
    const label = document.createElement('label');
    label.className = 'mod-item';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.name = 'modules';
    cb.value = feat.code;
    cb.checked = selectedSet.has(feat.code);
    const span = document.createElement('span');
    span.textContent = `${feat.nameAr} (${feat.code})`;
    label.append(cb, span);
    grid.appendChild(label);
  }
}

function openTenantModal(tenant = null) {
  $('t-id').value = tenant ? String(tenant.id) : '';
  $('tenant-modal-title').textContent = tenant
    ? `تعديل اشتراك وباقة: ${tenant.hospitalName}`
    : 'إضافة مؤسسة طبية جديدة وإصدار ترخيص';
  $('t-code').value = tenant ? tenant.code : '';
  $('t-code').disabled = Boolean(tenant);
  $('t-name').value = tenant ? tenant.hospitalName : '';
  $('t-city').value = tenant ? tenant.city : '';
  $('t-machine').value = tenant ? tenant.machineId : '';
  $('t-edition').value = tenant ? tenant.edition : 'HOSPITAL';
  $('t-expiry').value = tenant
    ? tenant.expiryDate
    : new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10);
  $('t-max-users').value = tenant
    ? String(tenant.maxWorkstations ?? tenant.maxUsers)
    : String(state.catalog.editions.HOSPITAL?.defaultMaxUsers || 60);
  $('t-grace-days').value = tenant ? String(tenant.offlineGraceDays) : '7';
  $('t-channel').value = tenant ? tenant.releaseChannel : 'stable';
  $('t-contact').value = tenant ? tenant.contactPhone || tenant.contactEmail || '' : '';
  $('t-offline-mode').checked = tenant ? Boolean(tenant.offlineMode) : false;

  const defaultMods = tenant
    ? tenant.modules
    : state.catalog.editions.HOSPITAL?.defaultModules || [];
  populateModulesCheckboxes(defaultMods);

  $('tenant-modal').classList.remove('hidden');
}

function openReleaseModal(release = null) {
  $('r-id').value = release ? String(release.id) : '';
  $('release-modal-title').textContent = release
    ? `تعديل الإصدار v${release.version}`
    : 'نشر إصدار جديد في سجل SemVer';
  $('r-version').value = release ? release.version : '';
  $('r-version').disabled = Boolean(release);
  $('r-channel').value = release ? release.channel : 'stable';
  $('r-image-tag').value = release ? release.imageTag : '';
  $('r-min-from').value = release ? release.minUpgradeFrom || '' : '2.0.0';
  $('r-intermediates').value = release
    ? (release.requiredIntermediateReleases || []).join(', ')
    : '';
  $('r-schema-head').value = release ? release.schemaMigrationHead || '' : '';
  $('r-git-sha').value = release ? release.gitSha || '' : '';
  $('r-notes').value = release ? release.releaseNotes || '' : '';
  $('r-active').checked = release ? Boolean(release.isActive) : true;
  $('release-modal').classList.remove('hidden');
}

async function openUpgradeModal(tenant) {
  const relData = await api('/api/admin/releases?activeOnly=true');
  state.releases = relData.releases || [];

  $('u-tenant-id').value = String(tenant.id);
  $('u-summary').textContent = `${tenant.hospitalName} (${tenant.code}) — الحالي: ${
    tenant.lastSeenVersion ? `v${tenant.lastSeenVersion}` : 'غير مبلغ بعد'
  }`;

  const select = $('u-target-version');
  select.innerHTML = '';
  const cancelOpt = document.createElement('option');
  cancelOpt.value = '';
  cancelOpt.textContent = '— إلغاء توجيه الترقية الحالي —';
  select.appendChild(cancelOpt);

  for (const rel of state.releases) {
    const opt = document.createElement('option');
    opt.value = rel.version;
    opt.textContent = `v${rel.version} (${rel.channel}) — ${rel.imageTag}`;
    if (tenant.targetVersion === rel.version) opt.selected = true;
    select.appendChild(opt);
  }

  $('u-policy').value = tenant.upgradePolicy || 'MAINTENANCE_WINDOW';
  $('u-window').value = tenant.maintenanceWindow || '02:00-04:00';
  $('upgrade-modal').classList.remove('hidden');
}

function openActionModal(type, tenant) {
  $('a-tenant-id').value = String(tenant.id);
  $('a-type').value = type;
  $('action-summary').textContent = `${tenant.hospitalName} (${tenant.code}) — الباقة: ${tenant.edition}`;

  $('a-renew-fields').classList.add('hidden');
  $('a-suspend-fields').classList.add('hidden');
  $('a-reason-field').classList.add('hidden');
  $('a-revoke-confirm-field').classList.add('hidden');
  $('a-reason').value = '';
  $('a-confirm-code').value = '';

  const submitBtn = $('a-submit-btn');
  submitBtn.className = 'btn btn-primary';

  if (type === 'renew') {
    $('action-modal-title').textContent = 'تجديد الاشتراك وإعادة التفعيل';
    $('a-renew-fields').classList.remove('hidden');
    submitBtn.className = 'btn btn-emerald';
    submitBtn.textContent = 'تأكيد التجديد';
  } else if (type === 'suspend') {
    $('action-modal-title').textContent = 'تجميد / تعليق اشتراك المؤسسة';
    $('a-suspend-fields').classList.remove('hidden');
    $('a-reason-field').classList.remove('hidden');
    submitBtn.className = 'btn btn-amber';
    submitBtn.textContent = 'تطبيق التعليق وتوقيع العقد';
  } else if (type === 'revoke') {
    $('action-modal-title').textContent = 'إلغاء نهائي (إغلاق تام HARD_LOCK)';
    $('a-reason-field').classList.remove('hidden');
    $('a-revoke-confirm-field').classList.remove('hidden');
    $('a-expected-code').textContent = tenant.code;
    submitBtn.className = 'btn btn-rose';
    submitBtn.textContent = 'تأكيد الإلغاء النهائي';
  } else if (type === 'reactivate') {
    $('action-modal-title').textContent = 'إعادة تفعيل الاشتراك بالكامل';
    submitBtn.className = 'btn btn-primary';
    submitBtn.textContent = 'إعادة تفعيل المؤسسة الآن';
  }

  $('action-modal').classList.remove('hidden');
}

function switchTab(active) {
  const sections = {
    fleet: ['fleet-section', 'btn-show-fleet'],
    releases: ['releases-section', 'btn-show-releases'],
    keys: ['keys-section', 'btn-show-keys'],
    audit: ['audit-section', 'btn-show-audit'],
  };
  for (const [key, [secId, btnId]] of Object.entries(sections)) {
    $(secId).classList.toggle('hidden', key !== active);
    $(btnId).classList.toggle('active-tab', key === active);
  }
}

async function loadDashboard() {
  const [overview, tenantsRes] = await Promise.all([
    api('/api/admin/overview'),
    api(
      `/api/admin/tenants?search=${encodeURIComponent($('filter-search').value)}&state=${encodeURIComponent($('filter-state').value)}&edition=${encodeURIComponent($('filter-edition').value)}`,
    ),
  ]);
  state.catalog = overview.catalog;
  state.publicKey = overview.publicKey || '';
  state.publicKeyFingerprint = overview.publicKeyFingerprint || '';
  state.tenants = tenantsRes.tenants;
  renderKpis(overview.metrics);
  renderTenantsTable(state.tenants);
  renderPublicKeyPanel();
}

async function loadReleases() {
  const res = await api('/api/admin/releases');
  state.releases = res.releases || [];
  renderReleasesTable(state.releases);
}

async function loadAuditLogs() {
  const res = await api('/api/admin/audit-logs');
  const badge = $('audit-chain-badge');
  if (res.chainIntegrity?.valid) {
    badge.className = 'chain-badge';
    badge.textContent = `✅ سلسلة التدقيق سليمة (${res.chainIntegrity.count} سجل موثّق بـ SHA-256)`;
  } else {
    badge.className = 'chain-badge chain-badge-danger';
    badge.textContent = '⚠️ تم رصد كسر في سلسلة التدقيق!';
  }

  const tbody = $('audit-tbody');
  tbody.innerHTML = '';
  for (const log of res.logs) {
    const tr = document.createElement('tr');
    const c1 = document.createElement('td');
    c1.className = 'mono';
    c1.textContent = new Date(log.createdAt).toLocaleString('ar-LY');
    const c2 = document.createElement('td');
    c2.textContent = log.action;
    const c3 = document.createElement('td');
    c3.textContent = log.tenantCode || '—';
    const c4 = document.createElement('td');
    c4.textContent = log.actor;
    const c5 = document.createElement('td');
    c5.className = 'mono';
    c5.textContent = JSON.stringify(log.details);
    const c6 = document.createElement('td');
    c6.className = 'mono';
    c6.textContent = `${log.entryHash.slice(0, 14)}…`;
    tr.append(c1, c2, c3, c4, c5, c6);
    tbody.appendChild(tr);
  }
}

async function triggerAuthenticatedDownload(url, fallbackName) {
  const res = await fetch(url, { credentials: 'same-origin' });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.message || `HTTP ${res.status}`);
  }
  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objectUrl;
  a.download = fallbackName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(objectUrl);
}

async function boot() {
  try {
    const me = await api('/api/admin/me');
    state.admin = me.admin;
    $('admin-name-label').textContent = `مسجل كـ: ${me.admin.fullName}`;
    $('login-view').classList.add('hidden');
    $('app-view').classList.remove('hidden');
    await loadDashboard();
  } catch {
    $('login-view').classList.remove('hidden');
    $('app-view').classList.add('hidden');
  }
}

document.addEventListener('DOMContentLoaded', () => {
  applyTheme(localStorage.getItem('saraya_cp_theme') || 'dark');

  $('btn-theme-toggle').addEventListener('click', () => {
    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    applyTheme(isLight ? 'dark' : 'light');
  });

  $('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('login-error').classList.add('hidden');
    try {
      await api('/api/admin/login', {
        method: 'POST',
        body: JSON.stringify({
          username: $('login-username').value.trim(),
          password: $('login-password').value,
        }),
      });
      await boot();
    } catch (err) {
      $('login-error').textContent = err.message;
      $('login-error').classList.remove('hidden');
    }
  });

  $('btn-logout').addEventListener('click', async () => {
    await api('/api/admin/logout', { method: 'POST' });
    state.admin = null;
    await boot();
  });

  $('btn-show-fleet').addEventListener('click', () => switchTab('fleet'));
  $('btn-show-releases').addEventListener('click', async () => {
    switchTab('releases');
    await loadReleases();
  });
  $('btn-show-keys').addEventListener('click', () => {
    switchTab('keys');
    renderPublicKeyPanel();
  });
  $('btn-show-audit').addEventListener('click', async () => {
    switchTab('audit');
    await loadAuditLogs();
  });

  $('btn-open-create').addEventListener('click', () => openTenantModal(null));
  $('btn-open-create-release').addEventListener('click', () => openReleaseModal(null));
  $('btn-refresh').addEventListener('click', () => loadDashboard());
  $('btn-refresh-releases').addEventListener('click', () => loadReleases());
  $('btn-refresh-audit').addEventListener('click', () => loadAuditLogs());
  $('filter-search').addEventListener('input', () => loadDashboard());
  $('filter-state').addEventListener('change', () => loadDashboard());
  $('filter-edition').addEventListener('change', () => loadDashboard());

  $('btn-copy-pubkey').addEventListener('click', async () => {
    await navigator.clipboard.writeText(state.publicKey || '');
    showToast('تم نسخ المفتاح العام public.key');
  });

  $('btn-download-pubkey').addEventListener('click', async () => {
    try {
      await triggerAuthenticatedDownload('/api/admin/public-key', 'public.key');
      showToast('تم تنزيل public.key بنجاح');
    } catch (err) {
      showToast(err.message);
    }
  });

  $('btn-copy-env').addEventListener('click', async () => {
    await navigator.clipboard.writeText($('env-snippet').textContent || '');
    showToast('تم نسخ مقتطف .env للربط');
  });

  $('t-edition').addEventListener('change', (e) => {
    const plan = state.catalog.editions[e.target.value];
    if (!plan) return;
    $('t-max-users').value = String(plan.defaultMaxUsers);
    populateModulesCheckboxes(plan.defaultModules);
  });

  document.querySelectorAll('.modal-close').forEach((btn) => {
    btn.addEventListener('click', () => {
      $(btn.dataset.close).classList.add('hidden');
    });
  });

  $('tenants-tbody').addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const id = Number(btn.dataset.id);
    const tenant = state.tenants.find((x) => x.id === id);
    if (!tenant) return;

    const action = btn.dataset.action;
    try {
      if (action === 'copy-key') {
        await navigator.clipboard.writeText(tenant.lastIssuedToken || '');
        showToast(`تم نسخ مفتاح RS256 لـ ${tenant.hospitalName}`);
      } else if (action === 'copy-fleet-token') {
        await navigator.clipboard.writeText(
          `SARAYA_FLEET_AUTH_TOKEN=${tenant.fleetAuthToken || ''}`,
        );
        showToast(`تم نسخ رمز مصادقة الأسطول لـ ${tenant.hospitalName}`);
      } else if (action === 'rotate-fleet-token') {
        const rotated = await api(
          `/api/admin/tenants/${tenant.id}/rotate-fleet-token`,
          { method: 'POST', body: JSON.stringify({}) },
        );
        await navigator.clipboard.writeText(
          `SARAYA_FLEET_AUTH_TOKEN=${rotated.tenant.fleetAuthToken || ''}`,
        );
        showToast('تم تدوير رمز الأسطول ونسخ الرمز الجديد');
        await loadDashboard();
      } else if (action === 'download-lic') {
        await triggerAuthenticatedDownload(
          `/api/admin/tenants/${tenant.id}/license-file`,
          `saraya-${tenant.code}.lic`,
        );
        showToast(`تم تنزيل saraya-${tenant.code}.lic`);
      } else if (action === 'edit') {
        openTenantModal(tenant);
      } else if (action === 'upgrade') {
        await openUpgradeModal(tenant);
      } else {
        openActionModal(action, tenant);
      }
    } catch (err) {
      showToast(err.message);
    }
  });

  $('releases-tbody').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-action="edit-release"]');
    if (!btn) return;
    const rel = state.releases.find((x) => x.id === Number(btn.dataset.id));
    if (rel) openReleaseModal(rel);
  });

  $('tenant-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = $('t-id').value;
    const checkedModules = Array.from(
      document.querySelectorAll('#t-modules-grid input[name="modules"]:checked'),
    ).map((el) => el.value);
    const maxWorkstations = Number($('t-max-users').value);

    const payload = {
      code: $('t-code').value.trim(),
      hospitalName: $('t-name').value.trim(),
      city: $('t-city').value.trim(),
      machineId: $('t-machine').value.trim(),
      edition: $('t-edition').value,
      expiryDate: $('t-expiry').value,
      maxUsers: maxWorkstations,
      maxWorkstations,
      offlineGraceDays: Number($('t-grace-days').value),
      offlineMode: $('t-offline-mode').checked,
      releaseChannel: $('t-channel').value,
      contactPhone: $('t-contact').value.trim(),
      modules: checkedModules,
    };

    try {
      if (id) {
        await api(`/api/admin/tenants/${id}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        showToast('تم تحديث الباقة وإعادة توقيع المفتاح بنجاح');
      } else {
        await api('/api/admin/tenants', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        showToast('تم إنشاء المؤسسة وإصدار الترخيص بنجاح');
      }
      $('tenant-modal').classList.add('hidden');
      await loadDashboard();
    } catch (err) {
      showToast(err.message);
    }
  });

  $('release-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = $('r-id').value;
    const intermediates = $('r-intermediates')
      .value.split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const payload = {
      version: $('r-version').value.trim(),
      channel: $('r-channel').value,
      imageTag: $('r-image-tag').value.trim(),
      minUpgradeFrom: $('r-min-from').value.trim(),
      requiredIntermediateReleases: intermediates,
      schemaMigrationHead: $('r-schema-head').value.trim(),
      gitSha: $('r-git-sha').value.trim(),
      releaseNotes: $('r-notes').value.trim(),
      isActive: $('r-active').checked,
    };

    try {
      if (id) {
        await api(`/api/admin/releases/${id}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        showToast('تم تحديث الإصدار بنجاح');
      } else {
        await api('/api/admin/releases', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        showToast('تم نشر الإصدار الجديد بنجاح');
      }
      $('release-modal').classList.add('hidden');
      await loadReleases();
    } catch (err) {
      showToast(err.message);
    }
  });

  $('upgrade-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = $('u-tenant-id').value;
    try {
      await api(`/api/admin/tenants/${id}/upgrade`, {
        method: 'POST',
        body: JSON.stringify({
          targetVersion: $('u-target-version').value,
          upgradePolicy: $('u-policy').value,
          maintenanceWindow: $('u-window').value.trim(),
        }),
      });
      $('upgrade-modal').classList.add('hidden');
      showToast('تم حفظ وتوقيع توجيه الترقية بنجاح');
      await loadDashboard();
    } catch (err) {
      showToast(err.message);
    }
  });

  $('action-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = $('a-tenant-id').value;
    const type = $('a-type').value;

    const body = {};
    if (type === 'renew') {
      body.addDays = Number($('a-add-days').value);
    } else if (type === 'suspend') {
      body.enforcementMode = $('a-enforcement-mode').value;
      body.reason = $('a-reason').value.trim();
    } else if (type === 'revoke') {
      body.reason = $('a-reason').value.trim();
      body.confirmCode = $('a-confirm-code').value.trim();
    }

    try {
      await api(`/api/admin/tenants/${id}/${type}`, {
        method: 'POST',
        body: JSON.stringify(body),
      });
      $('action-modal').classList.add('hidden');
      showToast('تم تنفيذ الإجراء وتوقيع العقد الجديد بنجاح');
      await loadDashboard();
    } catch (err) {
      showToast(err.message);
    }
  });

  void boot();
});
