'use strict';

const state = {
  admin: null,
  catalog: { editions: {}, features: [] },
  tenants: [],
};

function $(id) {
  return document.getElementById(id);
}

function showToast(message) {
  const el = $('toast');
  el.textContent = message;
  el.classList.remove('hidden');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => el.classList.add('hidden'), 3200);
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

function renderKpis(metrics) {
  $('kpi-total').textContent = String(metrics.totalTenants ?? 0);
  $('kpi-active').textContent = String(metrics.active ?? 0);
  $('kpi-expiring').textContent = String(metrics.expiringSoon ?? 0);
  $('kpi-suspended').textContent = String(metrics.suspendedReadOnly ?? 0);
  $('kpi-revoked').textContent = String(metrics.revokedHardLock ?? 0);
}

function makeBadge(text, className) {
  const span = document.createElement('span');
  span.className = `badge ${className}`;
  span.textContent = text;
  return span;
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
    p.className = 'muted';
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

    // 2. Edition & Modules
    const tdPkg = document.createElement('td');
    tdPkg.appendChild(makeBadge(t.edition, 'badge-sky'));
    const pkgMeta = document.createElement('div');
    pkgMeta.className = 'mono';
    pkgMeta.textContent = `${t.modules.length} وحدة • حد المستخدمين: ${t.maxUsers}`;
    tdPkg.appendChild(pkgMeta);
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

    // 5. Fleet Telemetry
    const tdFleet = document.createElement('td');
    const ver = document.createElement('div');
    ver.textContent = t.lastSeenVersion
      ? `v${t.lastSeenVersion} (${t.lastSeenChannel || 'stable'})`
      : t.releaseChannel;
    const seen = document.createElement('div');
    seen.className = 'mono';
    seen.textContent = t.lastSeenAt
      ? `نبض: ${new Date(t.lastSeenAt).toLocaleString('ar-LY')}`
      : 'لم يتصل بعد (أو معزول)';
    tdFleet.append(ver, seen);
    tr.appendChild(tdFleet);

    // 6. Actions
    const tdActions = document.createElement('td');
    const wrap = document.createElement('div');
    wrap.className = 'actions-cell';

    const makeBtn = (label, cls, actionName) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `btn btn-sm ${cls}`;
      b.textContent = label;
      b.dataset.action = actionName;
      b.dataset.id = String(t.id);
      return b;
    };

    wrap.appendChild(makeBtn('نسخ المفتاح', 'btn-ghost', 'copy-key'));
    wrap.appendChild(makeBtn('تعديل الباقة', 'btn-ghost', 'edit'));
    wrap.appendChild(makeBtn('تجديد', 'btn-emerald', 'renew'));

    if (t.subscriptionState !== 'SUSPENDED') {
      wrap.appendChild(makeBtn('تعليق (قراءة)', 'btn-amber', 'suspend'));
    }
    if (t.subscriptionState !== 'REVOKED') {
      wrap.appendChild(makeBadgeBtn(t));
    }
    if (t.subscriptionState !== 'ACTIVE') {
      wrap.appendChild(makeBtn('إعادة تفعيل', 'btn-primary', 'reactivate'));
    }

    tdActions.appendChild(wrap);
    tr.appendChild(tdActions);
    tbody.appendChild(tr);
  }
}

function makeBadgeBtn(t) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'btn btn-sm btn-rose';
  b.textContent = 'إلغاء (إغلاق تام)';
  b.dataset.action = 'revoke';
  b.dataset.id = String(t.id);
  return b;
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
  $('t-max-users').value = tenant ? String(tenant.maxUsers) : '120';
  $('t-grace-days').value = tenant ? String(tenant.offlineGraceDays) : '7';
  $('t-channel').value = tenant ? tenant.releaseChannel : 'stable';
  $('t-contact').value = tenant ? tenant.contactPhone || tenant.contactEmail || '' : '';

  const defaultMods = tenant
    ? tenant.modules
    : state.catalog.editions.HOSPITAL?.defaultModules || [];
  populateModulesCheckboxes(defaultMods);

  $('tenant-modal').classList.remove('hidden');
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
    $('action-modal-title').textContent = 'تعليق اشتراك المؤسسة';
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

async function loadDashboard() {
  const [overview, tenantsRes] = await Promise.all([
    api('/api/admin/overview'),
    api(
      `/api/admin/tenants?search=${encodeURIComponent($('filter-search').value)}&state=${encodeURIComponent($('filter-state').value)}&edition=${encodeURIComponent($('filter-edition').value)}`,
    ),
  ]);
  state.catalog = overview.catalog;
  state.tenants = tenantsRes.tenants;
  renderKpis(overview.metrics);
  renderTenantsTable(state.tenants);
}

async function loadAuditLogs() {
  const res = await api('/api/admin/audit-logs');
  const badge = $('audit-chain-badge');
  badge.textContent = res.chainIntegrity?.valid
    ? `✅ سلسلة التدقيق سليمة (${res.chainIntegrity.count} سجل موثّق بـ SHA-256)`
    : '⚠️ تم رصد كسر في سلسلة التدقيق!';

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

  $('btn-show-fleet').addEventListener('click', () => {
    $('fleet-section').classList.remove('hidden');
    $('audit-section').classList.add('hidden');
    $('btn-show-fleet').classList.add('active-tab');
    $('btn-show-audit').classList.remove('active-tab');
  });

  $('btn-show-audit').addEventListener('click', async () => {
    $('fleet-section').classList.add('hidden');
    $('audit-section').classList.remove('hidden');
    $('btn-show-audit').classList.add('active-tab');
    $('btn-show-fleet').classList.remove('active-tab');
    await loadAuditLogs();
  });

  $('btn-open-create').addEventListener('click', () => openTenantModal(null));
  $('btn-refresh').addEventListener('click', () => loadDashboard());
  $('btn-refresh-audit').addEventListener('click', () => loadAuditLogs());
  $('filter-search').addEventListener('input', () => loadDashboard());
  $('filter-state').addEventListener('change', () => loadDashboard());
  $('filter-edition').addEventListener('change', () => loadDashboard());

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
    if (action === 'copy-key') {
      await navigator.clipboard.writeText(tenant.lastIssuedToken || '');
      showToast(`تم نسخ مفتاح RS256 لـ ${tenant.hospitalName}`);
    } else if (action === 'edit') {
      openTenantModal(tenant);
    } else {
      openActionModal(action, tenant);
    }
  });

  $('tenant-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = $('t-id').value;
    const checkedModules = Array.from(
      document.querySelectorAll('#t-modules-grid input[name="modules"]:checked'),
    ).map((el) => el.value);

    const payload = {
      code: $('t-code').value.trim(),
      hospitalName: $('t-name').value.trim(),
      city: $('t-city').value.trim(),
      machineId: $('t-machine').value.trim(),
      edition: $('t-edition').value,
      expiryDate: $('t-expiry').value,
      maxUsers: Number($('t-max-users').value),
      offlineGraceDays: Number($('t-grace-days').value),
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
