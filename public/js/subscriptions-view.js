/* ==========================================================================
   Switch Google — Multi-Service Subscriptions & Account Plans View
   ========================================================================== */

(function () {
  let cachedProfiles = [];
  let cachedExternalSubs = [];
  let activeServiceFilter = 'ALL';
  let noExpiryFlag = false;

  const PRESET_SERVICES = [
    'ChatGPT',
    'Claude',
    'Cursor',
    'GitHub Copilot',
    'Midjourney',
    'OpenRouter',
    'Google One',
    'VPS / Hosting',
    'Domain'
  ];

  const SERVICE_DEFAULTS = {
    ChatGPT: { plan: 'ChatGPT Plus', url: 'https://chatgpt.com/#settings/Subscription' },
    Claude: { plan: 'Claude Pro', url: 'https://claude.ai/settings/billing' },
    Cursor: { plan: 'Cursor Pro', url: 'https://www.cursor.com/settings' },
    'GitHub Copilot': { plan: 'Pro', url: 'https://github.com/settings/copilot' },
    Midjourney: { plan: 'Pro', url: 'https://www.midjourney.com/account' },
    OpenRouter: { plan: 'Pro', url: 'https://openrouter.ai/settings/credits' },
    'Google One': { plan: 'Google AI Pro', url: 'https://one.google.com/settings' },
    'VPS / Hosting': { plan: 'Pro', url: '' },
    Domain: { plan: 'Pro', url: '' }
  };

  const PRESET_PLANS = [
    'Google AI Pro',
    'Google AI Ultra',
    'ChatGPT Plus',
    'ChatGPT Pro',
    'ChatGPT Team',
    'Claude Pro',
    'Claude Max',
    'Cursor Pro',
    'Pro',
    'Plus',
    'Enterprise',
    'Free'
  ];

  function parseExpiryDate(raw) {
    if (!raw || typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.toLowerCase().includes('không hết hạn') || trimmed.toLowerCase().includes('chưa')) {
      return null;
    }
    const isoMatch = trimmed.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (isoMatch) {
      return new Date(Number(isoMatch[1]), Number(isoMatch[2]) - 1, Number(isoMatch[3]), 23, 59, 59);
    }
    const vnMatch = trimmed.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (vnMatch) {
      return new Date(Number(vnMatch[3]), Number(vnMatch[2]) - 1, Number(vnMatch[1]), 23, 59, 59);
    }
    const parsed = new Date(trimmed);
    return isNaN(parsed.getTime()) ? null : parsed;
  }

  function formatDateDisplay(raw) {
    if (!raw) return 'Chưa đặt ngày gia hạn';
    if (raw.toLowerCase().includes('không hết hạn')) return 'Không hết hạn';
    const d = parseExpiryDate(raw);
    if (!d) return raw;
    const dd = String(d.getDate()).padStart(2, '0');
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const yyyy = d.getFullYear();
    return `${dd}/${mm}/${yyyy}`;
  }

  function toInputDateValue(raw) {
    const d = parseExpiryDate(raw);
    if (!d) return '';
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  }

  function getRenewalState(planTier, planExpiresAt) {
    const lowerPlan = String(planTier || '').toLowerCase();
    const lowerExp = String(planExpiresAt || '').toLowerCase();

    if (lowerExp.includes('không hết hạn')) {
      return { state: 'unlimited', priority: 4, daysLeft: null, label: 'Vô thời hạn', badgeClass: 'badge-success', badgeText: 'Còn Hạn' };
    }

    const d = parseExpiryDate(planExpiresAt);
    if (!d) {
      if (lowerPlan === 'free' || lowerPlan.includes('miễn phí')) {
        return { state: 'free', priority: 5, daysLeft: null, label: 'Không cần gia hạn', badgeClass: 'badge-neutral', badgeText: 'Gói Free' };
      }
      return { state: 'unset', priority: 3, daysLeft: null, label: '—', badgeClass: 'badge-neutral', badgeText: 'Chưa Đặt Hạn' };
    }

    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const expDay = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const daysLeft = Math.round((expDay - todayStart) / (24 * 60 * 60 * 1000));

    if (daysLeft < 0) {
      return {
        state: 'expired',
        priority: 0,
        daysLeft,
        label: `Quá hạn ${Math.abs(daysLeft)} ngày`,
        badgeClass: 'badge-danger',
        badgeText: 'Cần Gia Hạn'
      };
    }
    if (daysLeft === 0) {
      return {
        state: 'expiring',
        priority: 1,
        daysLeft: 0,
        label: 'Hết hạn hôm nay',
        badgeClass: 'badge-warning',
        badgeText: 'Gia Hạn Ngay'
      };
    }
    if (daysLeft <= 7) {
      return {
        state: 'expiring',
        priority: 1,
        daysLeft,
        label: `Còn ${daysLeft} ngày`,
        badgeClass: 'badge-warning',
        badgeText: 'Sắp Hết Hạn'
      };
    }
    return {
      state: 'active',
      priority: 2,
      daysLeft,
      label: `Còn ${daysLeft} ngày`,
      badgeClass: 'badge-success',
      badgeText: 'Còn Hạn'
    };
  }

  function renderServiceBadge(serviceName) {
    const esc = window.SG.escapeHtml;
    const lower = String(serviceName || '').toLowerCase();
    let style = 'background: rgba(100,116,139,0.14); color: var(--text-primary); border: 1px solid var(--border-default);';
    let icon = '🧩';
    if (lower.includes('google')) {
      style = 'background: rgba(59, 130, 246, 0.14); color: #2563eb; border: 1px solid rgba(59, 130, 246, 0.35);';
      icon = '🔵';
    } else if (lower.includes('chatgpt') || lower.includes('openai')) {
      style = 'background: rgba(16, 185, 129, 0.14); color: #059669; border: 1px solid rgba(16, 185, 129, 0.35);';
      icon = '🟢';
    } else if (lower.includes('claude') || lower.includes('anthropic')) {
      style = 'background: rgba(217, 119, 6, 0.14); color: #d97706; border: 1px solid rgba(217, 119, 6, 0.35);';
      icon = '🟠';
    } else if (lower.includes('cursor')) {
      style = 'background: rgba(99, 102, 241, 0.14); color: #4f46e5; border: 1px solid rgba(99, 102, 241, 0.35);';
      icon = '⚡';
    } else if (lower.includes('copilot') || lower.includes('github')) {
      style = 'background: rgba(71, 85, 105, 0.16); color: var(--text-primary); border: 1px solid rgba(71, 85, 105, 0.35);';
      icon = '🐙';
    } else if (lower.includes('vps') || lower.includes('domain') || lower.includes('hosting')) {
      style = 'background: rgba(14, 165, 233, 0.14); color: #0284c7; border: 1px solid rgba(14, 165, 233, 0.35);';
      icon = '🌐';
    }
    return `<span class="badge" style="${style} font-weight: 700;">${icon} ${esc(serviceName)}</span>`;
  }

  function renderPlanBadge(planTier) {
    const esc = window.SG.escapeHtml;
    if (!planTier || planTier === 'Chưa xác định') {
      return '<span class="badge badge-neutral">Chưa quét gói</span>';
    }
    const lower = planTier.toLowerCase();
    if (lower.includes('ultra') || lower.includes('max')) {
      return `<span class="badge" style="background: rgba(234, 88, 12, 0.15); color: #ea580c; border: 1px solid rgba(234, 88, 12, 0.35); font-weight: 700;">⭐ ${esc(planTier)}</span>`;
    }
    if (lower.includes('pro') || lower.includes('plus') || lower.includes('team') || lower.includes('premium') || lower.includes('enterprise') || lower.includes('workspace') || lower.includes('standard')) {
      return `<span class="badge" style="background: rgba(124, 58, 237, 0.14); color: #7c3aed; border: 1px solid rgba(124, 58, 237, 0.35); font-weight: 700;">💎 ${esc(planTier)}</span>`;
    }
    return `<span class="badge badge-neutral">${esc(planTier)}</span>`;
  }

  function buildUnifiedItems() {
    const googleItems = cachedProfiles.map((p) => ({
      source: 'google',
      id: p.name,
      serviceName: 'Google',
      accountLabel: p.email || p.name,
      subLabel: String(p.type || '').toUpperCase(),
      planTier: p.planTier || 'Chưa xác định',
      planExpiresAt: p.planExpiresAt || '',
      priceVnd: null,
      manageUrl: 'https://one.google.com/settings',
      notes: ''
    }));

    const externalItems = cachedExternalSubs.map((s) => ({
      source: 'external',
      id: s.id,
      serviceName: s.serviceName || 'Khác',
      accountLabel: s.accountLabel || '',
      subLabel: s.priceVnd ? `${Number(s.priceVnd).toLocaleString('vi-VN')}₫` : '',
      planTier: s.planTier || 'Pro',
      planExpiresAt: s.planExpiresAt || '',
      priceVnd: s.priceVnd || null,
      manageUrl: s.manageUrl || '',
      notes: s.notes || ''
    }));

    const combined = [...googleItems, ...externalItems];
    // Đưa các mục Đã hết hạn / Sắp hết hạn lên đầu bảng
    combined.sort((a, b) => {
      const ra = getRenewalState(a.planTier, a.planExpiresAt);
      const rb = getRenewalState(b.planTier, b.planExpiresAt);
      if (ra.priority !== rb.priority) return ra.priority - rb.priority;
      if (ra.daysLeft !== null && rb.daysLeft !== null && ra.daysLeft !== rb.daysLeft) {
        return ra.daysLeft - rb.daysLeft;
      }
      return a.serviceName.localeCompare(b.serviceName);
    });
    return combined;
  }

  function renderFilterBar(items) {
    const bar = document.getElementById('sub-service-filter-bar');
    if (!bar) return;
    const esc = window.SG.escapeHtml;

    const counts = { ALL: items.length };
    for (const item of items) {
      counts[item.serviceName] = (counts[item.serviceName] || 0) + 1;
    }

    const serviceKeys = ['ALL', ...Object.keys(counts).filter((k) => k !== 'ALL')];
    if (!serviceKeys.includes(activeServiceFilter)) {
      activeServiceFilter = 'ALL';
    }

    bar.innerHTML = serviceKeys
      .map((key) => {
        const isActive = key === activeServiceFilter;
        const label = key === 'ALL' ? 'Tất cả dịch vụ' : key;
        const safeKey = window.SG.encodeArg(key);
        return `<button class="btn btn-sm ${isActive ? 'btn-primary' : ''}" onclick="setSubscriptionServiceFilter(decodeURIComponent('${safeKey}'))" style="border-radius: 999px; font-size: 0.8rem;">
          ${esc(label)} <span style="opacity: 0.8; margin-left: 4px;">(${counts[key]})</span>
        </button>`;
      })
      .join('');
  }

  window.setSubscriptionServiceFilter = function (serviceKey) {
    activeServiceFilter = serviceKey || 'ALL';
    const items = buildUnifiedItems();
    renderFilterBar(items);
    renderSubscriptionsTable(items);
  };

  window.fetchSubscriptionsList = async function () {
    const tbody = document.getElementById('subscriptions-table-body');
    const badge = document.getElementById('sub-active-count-badge');
    if (tbody) {
      tbody.innerHTML = '<tr><td colspan="7" style="padding: 24px; text-align: center; color: var(--text-muted);">Đang cập nhật danh sách...</td></tr>';
    }

    try {
      const [profRes, subRes] = await Promise.all([
        fetch('/api/profiles'),
        fetch('/api/subscriptions').catch(() => null)
      ]);
      if (!profRes.ok) throw new Error('Không thể lấy danh sách tài khoản');
      const profData = await profRes.json();
      cachedProfiles = profData.profiles || [];

      if (subRes && subRes.ok) {
        const subData = await subRes.json();
        cachedExternalSubs = subData.subscriptions || [];
      } else {
        cachedExternalSubs = [];
      }

      const items = buildUnifiedItems();

      let paidCount = 0;
      let expiringCount = 0;
      let expiredCount = 0;

      for (const item of items) {
        const tier = String(item.planTier || '').toLowerCase();
        if (tier.includes('pro') || tier.includes('plus') || tier.includes('ultra') || tier.includes('max') || tier.includes('team') || tier.includes('premium') || tier.includes('enterprise') || tier.includes('workspace') || tier.includes('standard')) {
          paidCount++;
        }
        const renewal = getRenewalState(item.planTier, item.planExpiresAt);
        if (renewal.state === 'expiring') expiringCount++;
        if (renewal.state === 'expired') expiredCount++;
      }

      const setTxt = (id, val) => {
        const el = document.getElementById(id);
        if (el) el.textContent = String(val);
      };
      setTxt('sub-kpi-total', items.length);
      setTxt('sub-kpi-paid', paidCount);
      setTxt('sub-kpi-expiring', expiringCount);
      setTxt('sub-kpi-expired', expiredCount);

      if (badge) {
        if (expiredCount > 0) {
          badge.textContent = `${expiredCount} Cần gia hạn ngay`;
          badge.className = 'badge badge-danger';
        } else if (expiringCount > 0) {
          badge.textContent = `${expiringCount} Sắp hết hạn`;
          badge.className = 'badge badge-warning';
        } else {
          badge.textContent = `${paidCount} Gói trả phí · ${items.length} Tổng`;
          badge.className = 'badge badge-success';
        }
      }

      renderFilterBar(items);
      renderSubscriptionsTable(items);
    } catch (err) {
      if (tbody) {
        tbody.innerHTML = `<tr><td colspan="7" style="padding: 24px; text-align: center; color: var(--status-err);">Lỗi: ${err.message}</td></tr>`;
      }
    }
  };

  window.syncSubscriptionsFromGoogle = async function () {
    const btn = document.getElementById('btn-sync-subscriptions');
    const origText = btn ? btn.innerHTML : '';
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = '⏳ Đang quét từ Google...';
    }
    try {
      const res = await fetch('/api/subscriptions/sync', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Quét gói thất bại');

      if (window.SG && window.SG.toast) {
        window.SG.toast(`Đã đồng bộ gói dịch vụ cho ${data.syncedCount}/${data.totalChecked} tài khoản Google!`, 'success');
      }
      await window.fetchSubscriptionsList();
    } catch (err) {
      if (window.SG && window.SG.toast) {
        window.SG.toast(`Lỗi quét gói: ${err.message}`, 'error');
      } else {
        alert(`Lỗi quét gói: ${err.message}`);
      }
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = origText || '🔍 Quét Gói Google';
      }
    }
  };

  function renderSubscriptionsTable(allItems) {
    const tbody = document.getElementById('subscriptions-table-body');
    if (!tbody) return;

    const filtered = activeServiceFilter === 'ALL'
      ? allItems
      : allItems.filter((item) => item.serviceName === activeServiceFilter);

    if (!filtered || filtered.length === 0) {
      tbody.innerHTML = '<tr><td colspan="7" style="padding: 24px; text-align: center; color: var(--text-muted);">Chưa có gói dịch vụ nào trong mục này. Bấm "➕ Thêm Dịch Vụ" để thêm ChatGPT, Claude, Cursor...</td></tr>';
      return;
    }

    const esc = window.SG.escapeHtml;

    tbody.innerHTML = filtered.map((item) => {
      const safeId = window.SG.encodeArg(item.id);
      const expiresDisplay = formatDateDisplay(item.planExpiresAt);
      const renewal = getRenewalState(item.planTier, item.planExpiresAt);

      const countdownColor =
        renewal.state === 'expired'
          ? 'var(--status-err)'
          : renewal.state === 'expiring'
            ? '#d97706'
            : renewal.state === 'active' || renewal.state === 'unlimited'
              ? 'var(--status-ok, #16a34a)'
              : 'var(--text-muted)';

      const metaParts = [];
      if (item.subLabel) metaParts.push(item.subLabel);
      if (item.notes) metaParts.push(item.notes);
      const metaLine = metaParts.join(' · ');

      const editOnClick = item.source === 'google'
        ? `openEditSubscriptionModal(decodeURIComponent('${safeId}'))`
        : `openEditExternalSubscriptionModal(decodeURIComponent('${safeId}'))`;

      const manageLinkHtml = item.manageUrl
        ? `<a class="btn btn-sm" href="${esc(item.manageUrl)}" target="_blank" rel="noopener" title="Mở trang quản lý / gia hạn" style="font-size: 0.76rem; margin-left: 4px; text-decoration: none;">↗ Gia Hạn</a>`
        : '';

      const deleteBtnHtml = item.source === 'external'
        ? `<button class="btn btn-sm" onclick="deleteExternalSubscription(decodeURIComponent('${safeId}'))" title="Xóa dịch vụ này" style="font-size: 0.76rem; margin-left: 4px; color: var(--status-err);">🗑️</button>`
        : '';

      return `
        <tr style="border-bottom: 1px solid var(--border-subtle); transition: background 0.2s;" onmouseover="this.style.background='var(--bg-subtle)'" onmouseout="this.style.background='transparent'">
          <td style="padding: 14px 18px; white-space: nowrap;">
            ${renderServiceBadge(item.serviceName)}
          </td>
          <td style="padding: 14px 18px;">
            <div style="font-weight: 600; color: var(--text-primary);">${esc(item.accountLabel)}</div>
            ${metaLine ? `<div style="font-size: 0.75rem; color: var(--text-muted); margin-top: 2px;">${esc(metaLine)}</div>` : ''}
          </td>
          <td style="padding: 14px 18px; white-space: nowrap;">
            ${renderPlanBadge(item.planTier)}
          </td>
          <td style="padding: 14px 18px; white-space: nowrap;">
            <div style="font-family: var(--font-mono); font-size: 0.85rem; color: ${item.planExpiresAt ? 'var(--text-primary)' : 'var(--text-muted)'};">
              ${esc(expiresDisplay)}
            </div>
          </td>
          <td style="padding: 14px 18px; white-space: nowrap;">
            <strong style="font-size: 0.85rem; color: ${countdownColor};">${esc(renewal.label)}</strong>
          </td>
          <td style="padding: 14px 18px; white-space: nowrap;">
            <span class="badge ${renewal.badgeClass}">${esc(renewal.badgeText)}</span>
          </td>
          <td style="padding: 14px 18px; text-align: right; white-space: nowrap;">
            <button class="btn btn-sm btn-secondary" onclick="${editOnClick}" style="font-size: 0.78rem;">
              ✏️ Sửa
            </button>
            ${manageLinkHtml}
            ${deleteBtnHtml}
          </td>
        </tr>
      `;
    }).join('');
  }

  function setPlanSelectValue(planTier) {
    const selectEl = document.getElementById('sub-modal-plan-select');
    const customInput = document.getElementById('sub-modal-plan-custom');
    if (!selectEl) return;
    if (PRESET_PLANS.includes(planTier)) {
      selectEl.value = planTier;
      if (customInput) {
        customInput.style.display = 'none';
        customInput.value = '';
      }
    } else {
      selectEl.value = '__custom__';
      if (customInput) {
        customInput.style.display = 'block';
        customInput.value = planTier || '';
      }
    }
  }

  window.openEditSubscriptionModal = function (profileName) {
    const p = cachedProfiles.find((item) => item.name === profileName);
    if (!p) return;

    noExpiryFlag = String(p.planExpiresAt || '').toLowerCase().includes('không hết hạn');
    document.getElementById('sub-modal-mode').value = 'google';
    document.getElementById('sub-modal-item-id').value = p.name;
    document.getElementById('sub-modal-title').textContent = '✏️ Cập Nhật Gói Google & Ngày Gia Hạn';
    document.getElementById('sub-modal-account-label').textContent = p.email || p.name;
    document.getElementById('sub-modal-external-fields').style.display = 'none';
    document.getElementById('sub-modal-extra-fields').style.display = 'none';

    setPlanSelectValue(p.planTier || 'Google AI Pro');
    document.getElementById('sub-modal-expiry-date').value = toInputDateValue(p.planExpiresAt);
    document.getElementById('modal-edit-subscription').style.display = 'flex';
  };

  window.openAddServiceSubscriptionModal = function () {
    noExpiryFlag = false;
    document.getElementById('sub-modal-mode').value = 'external_create';
    document.getElementById('sub-modal-item-id').value = '';
    document.getElementById('sub-modal-title').textContent = '➕ Thêm Dịch Vụ & Thời Hạn Gia Hạn';
    document.getElementById('sub-modal-account-label').textContent = 'ChatGPT, Claude, Cursor, Copilot, VPS, Domain...';
    document.getElementById('sub-modal-external-fields').style.display = 'flex';
    document.getElementById('sub-modal-extra-fields').style.display = 'flex';

    document.getElementById('sub-modal-service-select').value = 'ChatGPT';
    document.getElementById('sub-modal-service-custom').style.display = 'none';
    document.getElementById('sub-modal-service-custom').value = '';
    document.getElementById('sub-modal-account-input').value = '';
    document.getElementById('sub-modal-price-input').value = '';
    document.getElementById('sub-modal-url-input').value = SERVICE_DEFAULTS.ChatGPT.url;
    document.getElementById('sub-modal-notes-input').value = '';

    setPlanSelectValue(SERVICE_DEFAULTS.ChatGPT.plan);
    document.getElementById('sub-modal-expiry-date').value = '';
    document.getElementById('modal-edit-subscription').style.display = 'flex';
  };

  window.openEditExternalSubscriptionModal = function (subId) {
    const s = cachedExternalSubs.find((item) => item.id === subId);
    if (!s) return;

    noExpiryFlag = String(s.planExpiresAt || '').toLowerCase().includes('không hết hạn');
    document.getElementById('sub-modal-mode').value = 'external_edit';
    document.getElementById('sub-modal-item-id').value = s.id;
    document.getElementById('sub-modal-title').textContent = '✏️ Chỉnh Sửa Gói Dịch Vụ';
    document.getElementById('sub-modal-account-label').textContent = `${s.serviceName} · ${s.accountLabel}`;
    document.getElementById('sub-modal-external-fields').style.display = 'flex';
    document.getElementById('sub-modal-extra-fields').style.display = 'flex';

    const svcSelect = document.getElementById('sub-modal-service-select');
    const svcCustom = document.getElementById('sub-modal-service-custom');
    if (PRESET_SERVICES.includes(s.serviceName)) {
      svcSelect.value = s.serviceName;
      svcCustom.style.display = 'none';
      svcCustom.value = '';
    } else {
      svcSelect.value = '__custom__';
      svcCustom.style.display = 'block';
      svcCustom.value = s.serviceName || '';
    }

    document.getElementById('sub-modal-account-input').value = s.accountLabel || '';
    document.getElementById('sub-modal-price-input').value = s.priceVnd || '';
    document.getElementById('sub-modal-url-input').value = s.manageUrl || '';
    document.getElementById('sub-modal-notes-input').value = s.notes || '';

    setPlanSelectValue(s.planTier || 'Pro');
    document.getElementById('sub-modal-expiry-date').value = toInputDateValue(s.planExpiresAt);
    document.getElementById('modal-edit-subscription').style.display = 'flex';
  };

  window.closeEditSubscriptionModal = function () {
    const modal = document.getElementById('modal-edit-subscription');
    if (modal) modal.style.display = 'none';
  };

  window.onSubServiceSelectChange = function () {
    const svcSelect = document.getElementById('sub-modal-service-select');
    const svcCustom = document.getElementById('sub-modal-service-custom');
    const urlInput = document.getElementById('sub-modal-url-input');
    if (!svcSelect) return;

    if (svcSelect.value === '__custom__') {
      if (svcCustom) svcCustom.style.display = 'block';
      return;
    }
    if (svcCustom) svcCustom.style.display = 'none';
    const def = SERVICE_DEFAULTS[svcSelect.value];
    if (def) {
      setPlanSelectValue(def.plan);
      if (urlInput && !urlInput.value.trim()) {
        urlInput.value = def.url;
      } else if (urlInput && document.getElementById('sub-modal-mode').value === 'external_create') {
        urlInput.value = def.url;
      }
    }
  };

  window.onSubPlanSelectChange = function () {
    const selectEl = document.getElementById('sub-modal-plan-select');
    const customInput = document.getElementById('sub-modal-plan-custom');
    if (!selectEl || !customInput) return;
    customInput.style.display = selectEl.value === '__custom__' ? 'block' : 'none';
  };

  window.quickSetSubExpiry = function (days) {
    const dateInput = document.getElementById('sub-modal-expiry-date');
    if (!dateInput) return;
    if (days === 0) {
      noExpiryFlag = true;
      dateInput.value = '';
      return;
    }
    noExpiryFlag = false;
    const d = new Date();
    d.setDate(d.getDate() + days);
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    dateInput.value = `${yyyy}-${mm}-${dd}`;
  };

  window.submitEditSubscriptionModal = async function () {
    const mode = document.getElementById('sub-modal-mode').value;
    const itemId = document.getElementById('sub-modal-item-id').value;
    const selectEl = document.getElementById('sub-modal-plan-select');
    const customInput = document.getElementById('sub-modal-plan-custom');
    const dateInput = document.getElementById('sub-modal-expiry-date');

    const planTier =
      selectEl && selectEl.value === '__custom__'
        ? (customInput ? customInput.value.trim() : '') || 'Pro'
        : selectEl
          ? selectEl.value
          : 'Pro';

    let planExpiresAt = '';
    if (dateInput && dateInput.value) {
      planExpiresAt = formatDateDisplay(dateInput.value);
    } else if (noExpiryFlag) {
      planExpiresAt = 'Không hết hạn';
    }

    if (mode === 'google') {
      if (!itemId) return;
      await saveGoogleSubscription(itemId, planTier, planExpiresAt);
      window.closeEditSubscriptionModal();
      return;
    }

    const svcSelect = document.getElementById('sub-modal-service-select');
    const svcCustom = document.getElementById('sub-modal-service-custom');
    const serviceName =
      svcSelect.value === '__custom__' ? svcCustom.value.trim() : svcSelect.value;
    const accountLabel = document.getElementById('sub-modal-account-input').value.trim();
    const priceVnd = document.getElementById('sub-modal-price-input').value;
    const manageUrl = document.getElementById('sub-modal-url-input').value.trim();
    const notes = document.getElementById('sub-modal-notes-input').value.trim();

    if (!serviceName || !accountLabel) {
      if (window.SG && window.SG.toast) {
        window.SG.toast('Vui lòng nhập Tên dịch vụ và Tài khoản / Email!', 'warning');
      } else {
        alert('Vui lòng nhập Tên dịch vụ và Tài khoản / Email!');
      }
      return;
    }

    const payload = { serviceName, accountLabel, planTier, planExpiresAt, priceVnd, manageUrl, notes };
    try {
      const url = mode === 'external_edit' ? `/api/subscriptions/${encodeURIComponent(itemId)}` : '/api/subscriptions';
      const method = mode === 'external_edit' ? 'PUT' : 'POST';
      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi lưu gói dịch vụ');

      if (window.SG && window.SG.toast) {
        window.SG.toast(mode === 'external_edit' ? 'Đã cập nhật gói dịch vụ!' : `Đã thêm ${serviceName} (${accountLabel})!`, 'success');
      }
      window.closeEditSubscriptionModal();
      window.fetchSubscriptionsList();
    } catch (err) {
      if (window.SG && window.SG.toast) {
        window.SG.toast(`Lỗi: ${err.message}`, 'error');
      } else {
        alert(`Lỗi: ${err.message}`);
      }
    }
  };

  window.deleteExternalSubscription = async function (subId) {
    const s = cachedExternalSubs.find((item) => item.id === subId);
    const label = s ? `${s.serviceName} (${s.accountLabel})` : subId;
    if (!confirm(`Xóa gói dịch vụ ${label}?`)) return;

    try {
      const res = await fetch(`/api/subscriptions/${encodeURIComponent(subId)}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Xóa thất bại');
      if (window.SG && window.SG.toast) {
        window.SG.toast(`Đã xóa ${label}`, 'success');
      }
      window.fetchSubscriptionsList();
    } catch (err) {
      if (window.SG && window.SG.toast) {
        window.SG.toast(`Lỗi: ${err.message}`, 'error');
      }
    }
  };

  async function saveGoogleSubscription(name, planTier, planExpiresAt) {
    try {
      const res = await fetch(`/api/profiles/${encodeURIComponent(name)}/subscription`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ planTier, planExpiresAt })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi lưu thông tin gói');

      if (window.SG && window.SG.toast) {
        window.SG.toast('Đã cập nhật gói dịch vụ & ngày hết hạn thành công!', 'success');
      }
      window.fetchSubscriptionsList();
    } catch (err) {
      if (window.SG && window.SG.toast) {
        window.SG.toast(`Lỗi: ${err.message}`, 'error');
      } else {
        alert(`Lỗi: ${err.message}`);
      }
    }
  }
})();
