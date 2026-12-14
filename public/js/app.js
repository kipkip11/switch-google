/* ==========================================================================
   Switch Google — UniFi OS Studio Core State, Theme, Command Palette & Routing
   ========================================================================== */

(function () {
  const DEFAULT_GATEWAY =
    window.location.origin && window.location.origin.startsWith('http')
      ? `${window.location.origin}/v1`
      : 'http://localhost:1909/v1';

  const TAB_TITLES = {
    switch: 'Switch & Định Tuyến',
    analytics: 'Phân Tích Token',
    quotas: 'Quota Model',
    combos: 'Model Combos',
    'smart-routing': 'Smart-Routing Inspector & Simulator',
    keys: 'Virtual API Keys',
    providers: 'Dịch Vụ AI (Multi-Providers)',
    subscriptions: 'Gói Đăng Ký & Thời Hạn',
    tunnels: 'Kết Nối Đa Thiết Bị (Tailscale & Cloudflare)',
    integration: 'Tích Hợp & Direct Link',
    system: 'Hệ Thống & Sao Lưu'
  };

  window.SG = {
    gatewayBaseUrl: DEFAULT_GATEWAY,
    currentTab: 'switch',
    activeStrategy: 'least-traffic',
    selectedTimeframe: '24h',
    currentAnalyticsPeriod: 'day',
    rotationConfigLoaded: false,
    cachedPorts: [],
    cachedActiveProfile: null,
    inspectedProfile: null,
    liveTrafficData: null,
    realHealthResults: {},
    cachedLogsData: [],
    cachedCombosList: [],
    currentEditingCombo: null,
    currentUpgradeProfile: null,
    currentSystemInfo: null,
    mitmInfo: { running: false, dnsEnabled: false, trustCommand: '', enableDnsCommand: '', portForwardCommand: '', disablePortForwardCommand: '', port: 443 },

    escapeHtml(str) {
      if (str === null || str === undefined) return '';
      return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    },

    encodeArg(str) {
      return encodeURIComponent(String(str ?? '')).replace(/'/g, '%27');
    },

    formatTokens(num) {
      const n = Number(num || 0);
      if (!n) return '0';
      if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + 'M';
      if (n >= 1_000) return (n / 1_000).toFixed(1) + 'K';
      return n.toLocaleString();
    },

    toast(message, type = 'info', duration = 3200) {
      const container = document.getElementById('toast-container');
      if (!container) return;
      const item = document.createElement('div');
      item.className = `toast-item${type === 'error' ? ' toast-error' : ''}`;
      item.setAttribute('role', 'status');
      item.textContent = message;
      container.appendChild(item);
      setTimeout(() => {
        item.style.opacity = '0';
        item.style.transition = 'opacity 0.2s ease';
        setTimeout(() => item.remove(), 220);
      }, duration);
    },

    copyText(text, successMsg = 'Đã sao chép vào Clipboard') {
      const fallbackCopy = () => {
        try {
          const ta = document.createElement('textarea');
          ta.value = text;
          ta.setAttribute('readonly', '');
          ta.style.position = 'fixed';
          ta.style.top = '-9999px';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.focus();
          ta.select();
          const ok = document.execCommand('copy');
          ta.remove();
          if (ok) {
            window.SG.toast(successMsg);
          } else {
            window.SG.toast('Không thể truy cập Clipboard', 'error');
          }
        } catch (_) {
          window.SG.toast('Không thể truy cập Clipboard', 'error');
        }
      };

      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard
          .writeText(text)
          .then(() => window.SG.toast(successMsg))
          .catch(() => fallbackCopy());
      } else {
        fallbackCopy();
      }
    },

    getCssVar(name) {
      return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    }
  };

  /* --- Theme System (Dark Studio Default + macOS Light Mode) --- */
  function applyTheme(theme) {
    const resolved = theme === 'light' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', resolved);
    localStorage.setItem('switch_google_studio_theme', resolved);

    const sunIcon = document.getElementById('icon-theme-sun');
    const moonIcon = document.getElementById('icon-theme-moon');
    const btn = document.getElementById('btn-theme-toggle');
    if (sunIcon && moonIcon) {
      sunIcon.style.display = resolved === 'dark' ? 'block' : 'none';
      moonIcon.style.display = resolved === 'dark' ? 'none' : 'block';
    }
    if (btn) {
      const tip = resolved === 'dark' ? 'Chuyển Light Mode' : 'Chuyển Dark Mode';
      btn.setAttribute('data-tooltip', tip);
      btn.setAttribute('aria-label', tip);
    }

    if (typeof window.redrawChartsForTheme === 'function') {
      window.redrawChartsForTheme();
    }
    if (typeof window.drawSvgCables === 'function' && window.SG.cachedPorts.length > 0) {
      setTimeout(() => window.drawSvgCables(window.SG.cachedPorts, window.SG.cachedActiveProfile), 50);
    }
  }

  window.toggleTheme = function () {
    const current = document.documentElement.getAttribute('data-theme') || 'dark';
    applyTheme(current === 'dark' ? 'light' : 'dark');
  };

  /* --- Mobile Rail Drawer --- */
  window.openMobileSidebar = function () {
    document.getElementById('app-rail')?.classList.add('open');
    document.getElementById('sidebar-overlay')?.classList.add('open');
  };

  window.closeMobileSidebar = function () {
    document.getElementById('app-rail')?.classList.remove('open');
    document.getElementById('sidebar-overlay')?.classList.remove('open');
  };

  /* --- Tab Navigation --- */
  window.navigateTab = function (tabKey) {
    if (!TAB_TITLES[tabKey]) return;
    window.SG.currentTab = tabKey;

    document.querySelectorAll('.rail-btn[data-tab]').forEach((btn) => {
      const isMatch = btn.getAttribute('data-tab') === tabKey;
      btn.classList.toggle('active', isMatch);
      btn.setAttribute('aria-selected', isMatch ? 'true' : 'false');
    });

    document.querySelectorAll('.view-pane').forEach((pane) => {
      pane.classList.toggle('active', pane.id === `pane-${tabKey}`);
    });

    const titleEl = document.getElementById('topbar-page-title');
    if (titleEl) titleEl.textContent = TAB_TITLES[tabKey];

    window.closeMobileSidebar();

    if (tabKey === 'switch') {
      setTimeout(() => {
        if (window.SG.cachedPorts.length > 0 && typeof window.drawSvgCables === 'function') {
          window.drawSvgCables(window.SG.cachedPorts, window.SG.cachedActiveProfile);
        }
      }, 60);
      window.fetchAuditLogs?.();
    } else if (tabKey === 'analytics') {
      window.fetchAnalyticsData?.();
      window.fetchAuditLogs?.();
    } else if (tabKey === 'quotas') {
      window.loadDetailedAnalytics?.();
    } else if (tabKey === 'combos') {
      window.fetchCombos?.();
    } else if (tabKey === 'smart-routing') {
      window.fetchCombos?.();
      window.fetchSmartRoutingTraces?.();
      setTimeout(() => {
        if (typeof window.renderSmartRoutingTopology === 'function') {
          window.renderSmartRoutingTopology();
        }
      }, 80);
    } else if (tabKey === 'keys') {
      window.fetchApiKeys?.();
    } else if (tabKey === 'providers') {
      window.fetchProviders?.();
    } else if (tabKey === 'subscriptions') {
      window.fetchSubscriptionsList?.();
    } else if (tabKey === 'tunnels') {
      window.fetchNetworkStatus?.();
    } else if (tabKey === 'integration') {
      window.checkMitmStatus?.();
    } else if (tabKey === 'system') {
      window.checkSystemVersion?.();
      window.fetchLocalSnapshots?.();
    }
  };

  /* --- Command Palette (Cmd+K / Ctrl+K) --- */
  let cmdSelectedIndex = 0;
  let currentCmdActions = [];

  function buildCommandActions() {
    const actions = [
      { label: 'Chuyển đến: Switch & Định Tuyến', sub: 'View', keywords: 'switch routing port rack topology home', run: () => window.navigateTab('switch') },
      { label: 'Chuyển đến: Phân Tích Token', sub: 'View', keywords: 'analytics chart stats token logs usage', run: () => window.navigateTab('analytics') },
      { label: 'Chuyển đến: Quota Model', sub: 'View', keywords: 'quotas limits rpm tpm models', run: () => window.navigateTab('quotas') },
      { label: 'Chuyển đến: Model Combos', sub: 'View', keywords: 'combos fallback preset models', run: () => window.navigateTab('combos') },
      { label: 'Chuyển đến: Smart-Routing Inspector & Simulator', sub: 'View', keywords: 'smart routing inspector simulator trace topology latency', run: () => window.navigateTab('smart-routing') },
      { label: 'Chuyển đến: Virtual API Keys', sub: 'View', keywords: 'api keys virtual token secret', run: () => window.navigateTab('keys') },
      { label: 'Chuyển đến: Dịch Vụ AI', sub: 'View', keywords: 'providers ai models failover external', run: () => window.navigateTab('providers') },
      { label: 'Chuyển đến: Gói Đăng Ký & Thời Hạn', sub: 'View', keywords: 'subscriptions plans expire package account', run: () => window.navigateTab('subscriptions') },
      { label: 'Chuyển đến: Kết Nối Đa Thiết Bị', sub: 'View', keywords: 'tunnels remote tailscale cloudflare mesh vpn network', run: () => window.navigateTab('tunnels') },
      { label: 'Chuyển đến: Tích Hợp & Direct Link', sub: 'View', keywords: 'integration mitm direct link cursor cline curl', run: () => window.navigateTab('integration') },
      { label: 'Chuyển đến: Hệ Thống & Sao Lưu', sub: 'View', keywords: 'system backup sqlite json update daemon restart', run: () => window.navigateTab('system') },
      { label: 'Thêm cổng tài khoản mới', sub: 'Action', keywords: 'add port account oauth web cookie key', run: () => window.openAddModal?.() },
      { label: 'Ping kiểm tra tất cả cổng Google', sub: 'Action', keywords: 'ping health latency test network', run: () => window.runPingAllPorts?.() },
      { label: 'Sao chép Base URL Gateway', sub: 'Copy', keywords: 'copy base url gateway endpoint v1', run: () => window.copyGatewayBaseUrl() },
      { label: 'Chuyển đổi giao diện Sáng / Tối', sub: 'Theme', keywords: 'theme dark light mode appearance', run: () => window.toggleTheme() },
      { label: 'Chiến lược: Cân Bằng Tải', sub: 'Route', keywords: 'strategy least traffic load balance can bang tai', run: () => window.selectStrategyMode?.('least-traffic') },
      { label: 'Chiến lược: Xoay Vòng', sub: 'Route', keywords: 'strategy round robin rotate xoay vong', run: () => window.selectStrategyMode?.('round-robin') },
      { label: 'Chiến lược: Dự Phòng', sub: 'Route', keywords: 'strategy fallback priority du phong', run: () => window.selectStrategyMode?.('fallback') },
      { label: 'Chiến lược: Cố Định', sub: 'Route', keywords: 'strategy fixed single default co dinh', run: () => window.selectStrategyMode?.('fixed') }
    ];

    (window.SG.cachedPorts || []).forEach((p) => {
      const code = String(p.portNumber).padStart(2, '0');
      actions.push({
        label: `Kiểm tra cổng P${code}: ${p.email || p.profile}`,
        sub: p.type.toUpperCase(),
        keywords: `port p${code} inspector account ${p.email || ''} ${p.profile || ''}`,
        run: () => {
          window.navigateTab('switch');
          window.openPortInspector?.(p.profile);
        }
      });
    });

    return actions;
  }

  window.openCmdPalette = function () {
    const input = document.getElementById('cmd-search-input');
    if (input) input.value = '';
    cmdSelectedIndex = 0;
    window.filterCmdPalette('');
    window.openModalById('modal-cmd-palette');
  };

  window.closeCmdPalette = function () {
    window.closeModalById('modal-cmd-palette');
  };

  window.filterCmdPalette = function (query) {
    const listEl = document.getElementById('cmd-results-list');
    if (!listEl) return;
    const q = (query || '').trim().toLowerCase();
    const all = buildCommandActions();
    currentCmdActions = q
      ? all.filter(
        (a) =>
          a.label.toLowerCase().includes(q) ||
          a.sub.toLowerCase().includes(q) ||
          (a.keywords && a.keywords.toLowerCase().includes(q))
      )
      : all;

    if (cmdSelectedIndex >= currentCmdActions.length) cmdSelectedIndex = 0;

    if (currentCmdActions.length === 0) {
      listEl.innerHTML = `<div style="padding: 20px; text-align: center; color: var(--text-muted); font-size: 0.82rem;">Không tìm thấy lệnh phù hợp.</div>`;
      return;
    }

    listEl.innerHTML = currentCmdActions
      .map(
        (item, idx) => `
        <button class="cmd-item ${idx === cmdSelectedIndex ? 'selected' : ''}" onclick="executeCmdAction(${idx})">
          <span>${window.SG.escapeHtml(item.label)}</span>
          <span class="cmd-item-sub">${window.SG.escapeHtml(item.sub)}</span>
        </button>
      `
      )
      .join('');
  };

  window.executeCmdAction = function (idx) {
    const item = currentCmdActions[idx];
    window.closeCmdPalette();
    if (item && typeof item.run === 'function') item.run();
  };

  window.onCmdKeyDown = function (e) {
    if (!currentCmdActions.length) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      cmdSelectedIndex = (cmdSelectedIndex + 1) % currentCmdActions.length;
      window.filterCmdPalette(document.getElementById('cmd-search-input')?.value || '');
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      cmdSelectedIndex = (cmdSelectedIndex - 1 + currentCmdActions.length) % currentCmdActions.length;
      window.filterCmdPalette(document.getElementById('cmd-search-input')?.value || '');
    } else if (e.key === 'Enter') {
      e.preventDefault();
      window.executeCmdAction(cmdSelectedIndex);
    }
  };

  /* --- Copy Helpers --- */
  window.copyGatewayBaseUrl = function () {
    window.SG.copyText(
      window.SG.gatewayBaseUrl,
      `Đã sao chép Base URL: ${window.SG.gatewayBaseUrl}`
    );
  };

  window.copyPlain = function (text) {
    window.SG.copyText(text, 'Đã sao chép vào Clipboard');
  };

  window.copySnippet = function (text) {
    window.SG.copyText(text, 'Đã sao chép cấu hình vào Clipboard');
  };

  /* --- Modals & Keyboard Shortcuts --- */
  window.openModalById = function (modalId) {
    const el = document.getElementById(modalId);
    if (!el) return;
    el.classList.add('open');
    const focusable = el.querySelector('input, button, select, textarea');
    if (focusable) setTimeout(() => focusable.focus(), 40);
  };

  window.closeModalById = function (modalId) {
    const el = document.getElementById(modalId);
    if (el) el.classList.remove('open');
  };

  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      const modal = document.getElementById('modal-cmd-palette');
      if (modal && modal.classList.contains('open')) {
        window.closeCmdPalette();
      } else {
        window.openCmdPalette();
      }
      return;
    }

    if (e.key === 'Escape') {
      document.querySelectorAll('.modal-backdrop.open').forEach((m) => {
        if (m.id !== 'admin-login-overlay' && m.id !== 'client-portal-overlay') {
          m.classList.remove('open');
        }
      });
      window.closePortInspector?.();
      window.closeMobileSidebar();
    }
  });

  document.addEventListener('click', (e) => {
    if (e.target && e.target.classList && e.target.classList.contains('modal-backdrop')) {
      if (e.target.id !== 'admin-login-overlay' && e.target.id !== 'client-portal-overlay') {
        e.target.classList.remove('open');
      }
    }
  });

  /* --- Account Auth Guard, Registration & User Profile Portal --- */
  function renderPortalData(data) {
    const esc = window.SG.escapeHtml;
    const user = data.user || {};
    const billing = data.billing || {};
    const userEl = document.getElementById('portal-username');
    const urlEl = document.getElementById('portal-openai-url');
    const keyEl = document.getElementById('portal-api-key');
    const brokerSec = document.getElementById('portal-token-broker-section');

    if (userEl) userEl.textContent = `${user.displayName || user.username || 'user'} (@${user.username || 'user'})`;
    if (urlEl) urlEl.value = data.openAiUrl || `${window.location.origin}/v1`;
    if (keyEl) keyEl.value = data.apiKey || '(Chưa gắn Client Key — liên hệ Admin)';
    if (brokerSec) brokerSec.style.display = data.allowTokenBroker ? 'block' : 'none';

    const costVndEl = document.getElementById('portal-stat-cost-vnd');
    const costUsdEl = document.getElementById('portal-stat-cost-usd');
    const tokEl = document.getElementById('portal-stat-tokens');
    const tokIoEl = document.getElementById('portal-stat-tokens-io');
    const reqEl = document.getElementById('portal-stat-requests');
    const machEl = document.getElementById('portal-stat-machines');
    const budgetEl = document.getElementById('portal-stat-budget');

    if (costVndEl) costVndEl.textContent = `${Math.round(billing.costVnd || 0).toLocaleString('vi-VN')} đ`;
    if (costUsdEl) costUsdEl.textContent = `~$${Number(billing.costUsd || 0).toFixed(4)}`;
    if (tokEl) tokEl.textContent = window.SG.formatTokens(billing.totalTokens || 0);
    if (tokIoEl) tokIoEl.textContent = `In: ${window.SG.formatTokens(billing.promptTokens || 0)} · Out: ${window.SG.formatTokens(billing.completionTokens || 0)}`;
    if (reqEl) reqEl.textContent = Number(billing.totalRequests || 0).toLocaleString();
    if (machEl) machEl.textContent = `${billing.machinesCount || 0} (${billing.onlineMachinesCount || 0} online)`;
    if (budgetEl) {
      budgetEl.textContent =
        billing.budgetLimitVnd > 0
          ? `Hạn mức: ${Number(billing.budgetLimitVnd).toLocaleString('vi-VN')} đ (${billing.budgetPercent || 0}%)`
          : 'Không giới hạn ngân sách';
    }

    const svcBox = document.getElementById('portal-services-list');
    const modelSel = document.getElementById('portal-preferred-model');
    const services = data.availableServices || [];
    const combos = data.availableCombos || [];

    if (svcBox) {
      if (services.length === 0) {
        svcBox.innerHTML = '<div style="font-size:0.78rem;color:var(--text-muted);">Admin chưa cấp quyền dịch vụ nào cho tài khoản này.</div>';
      } else {
        svcBox.innerHTML = services
          .map((s) => {
            const priceText = s.isFree
              ? 'Miễn phí'
              : `${Number(s.inputPer1MVnd || 0).toLocaleString('vi-VN')}đ / ${Number(s.outputPer1MVnd || 0).toLocaleString('vi-VN')}đ / 1M`;
            return `
              <label style="display:flex;align-items:flex-start;gap:8px;padding:8px 10px;border-radius:var(--radius-sm);background:var(--bg-surface);border:1px solid var(--border-default);cursor:pointer;${s.ready ? '' : 'opacity:0.65;'}">
                <input type="checkbox" class="portal-service-cb" value="${esc(s.id)}" ${s.selected ? 'checked' : ''} style="margin-top:3px;" />
                <span style="flex:1;min-width:0;">
                  <span style="display:block;font-size:0.8rem;font-weight:600;color:var(--text-primary);">${esc(s.name)}</span>
                  <span style="display:block;font-size:0.7rem;color:var(--text-muted);">${s.ready ? '🟢 Sẵn sàng' : '⚪ Chưa kích hoạt trên máy chủ'} · ${esc(priceText)}</span>
                </span>
              </label>
            `;
          })
          .join('');
      }
    }

    if (modelSel) {
      let opts = '<option value="">-- Tự động theo máy chủ --</option>';
      if (combos.length > 0) {
        opts += `<optgroup label="Model Combos được cấp">`;
        combos.forEach((c) => {
          opts += `<option value="${esc(c.name)}">📦 ${esc(c.name)} (${esc(c.strategy)})</option>`;
        });
        opts += `</optgroup>`;
      }
      services.forEach((s) => {
        if (s.models && s.models.length > 0) {
          opts += `<optgroup label="${esc(s.name)}">`;
          s.models.forEach((m) => {
            opts += `<option value="${esc(m)}">${esc(m)}</option>`;
          });
          opts += `</optgroup>`;
        }
      });
      modelSel.innerHTML = opts;
      modelSel.value = user.preferredModel || '';
    }

    const machBody = document.getElementById('portal-machines-tbody');
    if (machBody) {
      const machines = data.machines || [];
      if (machines.length === 0) {
        machBody.innerHTML = '<tr><td colspan="6" class="table-empty">Chưa có máy nào gọi API bằng Profile này.</td></tr>';
      } else {
        machBody.innerHTML = machines
          .map((m) => {
            const stBadge =
              m.status === 'online'
                ? '<span class="badge badge-success">Online</span>'
                : m.status === 'idle'
                  ? '<span class="badge badge-neutral">Nghỉ</span>'
                  : '<span class="badge badge-neutral">Offline</span>';
            return `
              <tr>
                <td>${stBadge}</td>
                <td><strong>${esc(m.machineName)}</strong><br/><span style="font-size:0.7rem;color:var(--text-muted);">${esc(m.lastIp)} · ${esc(m.platform || '')}</span></td>
                <td style="font-family:var(--font-mono);font-size:0.74rem;">${esc(m.lastModel || '—')}</td>
                <td>${Number(m.requestCount || 0).toLocaleString()}</td>
                <td>${window.SG.formatTokens(m.totalTokens || 0)}</td>
                <td><strong style="color:var(--brand);">${Math.round(m.costVnd || 0).toLocaleString('vi-VN')} đ</strong><br/><span style="font-size:0.68rem;color:var(--text-muted);">~$${Number(m.costUsd || 0).toFixed(4)}</span></td>
              </tr>
            `;
          })
          .join('');
      }
    }
  }

  window.openClientPortalView = async function () {
    const portal = document.getElementById('client-portal-overlay');
    if (!portal) return;
    try {
      const res = await fetch('/api/portal/me');
      if (!res.ok) return;
      const data = await res.json();
      renderPortalData(data);
      portal.classList.add('open');
    } catch (_) {}
  };

  window.saveUserPortalPreferences = async function () {
    const selectedServices = [...document.querySelectorAll('.portal-service-cb:checked')].map((el) => el.value);
    const preferredModel = document.getElementById('portal-preferred-model')?.value || '';
    try {
      const res = await fetch('/api/portal/preferences', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ selectedServices, preferredModel })
      });
      const data = await res.json();
      if (res.ok) {
        renderPortalData(data);
        window.SG.toast(data.message || 'Đã lưu lựa chọn dịch vụ cho Profile');
      } else {
        window.SG.toast(data.error || 'Không thể lưu lựa chọn dịch vụ', 'error');
      }
    } catch (err) {
      window.SG.toast(`Lỗi kết nối: ${err.message}`, 'error');
    }
  };

  window.portalPullTokenNow = async function () {
    const out = document.getElementById('portal-token-output');
    if (out) out.textContent = '⏳ Đang kéo access_token mới nhất từ Máy Chủ...';
    try {
      const res = await fetch('/api/portal/pull-token', { method: 'POST' });
      const data = await res.json();
      if (res.ok && data.token) {
        if (out) {
          out.innerHTML = `✅ Profile: <strong>${window.SG.escapeHtml(data.token.profile)}</strong> (${data.token.expiresInSeconds ?? '?'}s)<br/><code>${window.SG.escapeHtml(data.token.access_token || '')}</code>`;
        }
        window.SG.toast(`Đã lấy token từ [${data.token.profile}]`);
      } else if (out) {
        out.textContent = `❌ ${data.error || 'Không thể lấy token'}`;
      }
    } catch (err) {
      if (out) out.textContent = `❌ Lỗi: ${err.message}`;
    }
  };

  let currentAuthOverlayMode = 'login'; // 'login' | 'setup'

  window.switchAuthOverlayTab = function (tab) {
    const loginPane = document.getElementById('auth-login-pane');
    const regPane = document.getElementById('auth-register-pane');
    const btnLogin = document.getElementById('auth-tab-login');
    const btnReg = document.getElementById('auth-tab-register');
    const titleEl = document.getElementById('admin-login-title');
    const subEl = document.getElementById('admin-login-subtitle');

    const isReg = tab === 'register';
    if (loginPane) loginPane.style.display = isReg ? 'none' : 'block';
    if (regPane) regPane.style.display = isReg ? 'block' : 'none';
    if (btnLogin) btnLogin.className = `btn btn-xs ${!isReg ? 'btn-primary' : ''}`;
    if (btnReg) btnReg.className = `btn btn-xs ${isReg ? 'btn-primary' : ''}`;
    if (titleEl) titleEl.textContent = isReg ? 'Đăng Ký Tài Khoản Mới' : 'Đăng Nhập Switch Google';
    if (subEl) {
      subEl.textContent = isReg
        ? 'Tạo tài khoản mới để nhận Profile riêng, chọn dịch vụ theo cấu hình Admin và theo dõi chi phí từng máy.'
        : 'Nhập tên đăng nhập và mật khẩu tài khoản của bạn để tiếp tục.';
    }
  };

  window.submitUserRegistration = async function () {
    const uEl = document.getElementById('reg-username');
    const dEl = document.getElementById('reg-displayname');
    const pEl = document.getElementById('reg-password');
    const errEl = document.getElementById('auth-register-error');
    const username = uEl?.value.trim() || '';
    const displayName = dEl?.value.trim() || username;
    const password = pEl?.value || '';
    if (!username || password.length < 4) {
      if (errEl) {
        errEl.textContent = 'Nhập tên đăng nhập (≥3 ký tự) và mật khẩu (≥4 ký tự).';
        errEl.style.display = 'block';
      }
      return;
    }
    try {
      const res = await fetch('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, displayName, password })
      });
      const data = await res.json();
      if (!res.ok) {
        if (errEl) {
          errEl.textContent = data.error || 'Không thể đăng ký tài khoản.';
          errEl.style.display = 'block';
        }
        return;
      }
      if (errEl) errEl.style.display = 'none';
      if (pEl) pEl.value = '';
      if (data.pendingApproval) {
        window.SG.toast(data.message || 'Đã đăng ký thành công, vui lòng chờ Admin kích hoạt.');
        window.switchAuthOverlayTab('login');
        return;
      }
      document.getElementById('admin-login-overlay')?.classList.remove('open');
      window.SG.toast(data.message || `Đăng ký & tạo Profile [${username}] thành công!`);
      await window.checkAdminAuthGate();
    } catch (err) {
      if (errEl) {
        errEl.textContent = `Lỗi kết nối: ${err.message}`;
        errEl.style.display = 'block';
      }
    }
  };

  window.checkAdminAuthGate = async function () {
    try {
      const res = await fetch('/api/auth/me');
      if (!res.ok) return true;
      const data = await res.json();
      const overlay = document.getElementById('admin-login-overlay');
      const portal = document.getElementById('client-portal-overlay');
      const userChip = document.getElementById('topbar-user-chip');
      const userNameEl = document.getElementById('topbar-user-name');
      const titleEl = document.getElementById('admin-login-title');
      const subEl = document.getElementById('admin-login-subtitle');
      const btnEl = document.getElementById('admin-login-submit-btn');
      const userInput = document.getElementById('admin-login-username');
      const authTabs = document.getElementById('auth-mode-tabs');

      if (data.user && data.enabled) {
        if (userChip) userChip.style.display = 'inline-flex';
        if (userNameEl) userNameEl.textContent = `${data.user.username} (${data.user.role})`;
      } else if (userChip) {
        userChip.style.display = 'none';
      }

      // Nếu truy cập từ tên miền ngoài (https://toke.hoangquoc.click) mà chưa có tài khoản Admin nào -> hiện màn hình khởi tạo Admin ngay!
      if (!data.isLocalhost && !data.hasAdminUser) {
        currentAuthOverlayMode = 'setup';
        if (authTabs) authTabs.style.display = 'none';
        window.switchAuthOverlayTab('login');
        if (titleEl) titleEl.textContent = 'Khởi Tạo Tài Khoản Admin Đầu Tiên';
        if (subEl) {
          subEl.textContent =
            'Bạn đang truy cập từ tên miền công khai và chưa có tài khoản Admin nào. Hãy tạo tài khoản Admin ngay để bảo vệ hệ thống.';
        }
        if (btnEl) btnEl.textContent = 'Tạo Tài Khoản Admin & Đăng Nhập';
        if (userInput && !userInput.value) userInput.value = 'admin';
        if (portal) portal.classList.remove('open');
        if (overlay) overlay.classList.add('open');
        setTimeout(() => document.getElementById('admin-login-password')?.focus(), 60);
        return false;
      }

      currentAuthOverlayMode = 'login';
      if (authTabs) authTabs.style.display = data.hasAdminUser && data.allowSelfRegister ? 'flex' : 'none';
      window.switchAuthOverlayTab('login');
      if (btnEl) btnEl.textContent = 'Đăng Nhập';

      if (data.enabled && !data.authenticated) {
        if (portal) portal.classList.remove('open');
        if (overlay) overlay.classList.add('open');
        setTimeout(() => document.getElementById('admin-login-username')?.focus(), 60);
        return false;
      }

      if (overlay) overlay.classList.remove('open');
      if (data.user && data.user.role === 'user') {
        await window.openClientPortalView();
        return false;
      }
      if (portal) portal.classList.remove('open');
      return true;
    } catch (_) {
      return true;
    }
  };

  window.submitAdminLogin = async function () {
    const userInput = document.getElementById('admin-login-username');
    const pwInput = document.getElementById('admin-login-password');
    const errEl = document.getElementById('admin-login-error');
    const username = userInput?.value.trim() || (currentAuthOverlayMode === 'setup' ? 'admin' : '');
    const password = pwInput?.value || '';
    if (!password || (currentAuthOverlayMode === 'setup' && password.length < 4)) {
      if (errEl) {
        errEl.textContent =
          currentAuthOverlayMode === 'setup'
            ? 'Mật khẩu Admin phải có ít nhất 4 ký tự.'
            : 'Vui lòng nhập mật khẩu.';
        errEl.style.display = 'block';
      }
      return;
    }
    const endpoint = currentAuthOverlayMode === 'setup' ? '/api/auth/setup-admin' : '/api/auth/login';
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password })
      });
      const data = await res.json();
      if (!res.ok) {
        if (errEl) {
          errEl.textContent = data.error || 'Tên đăng nhập hoặc mật khẩu không chính xác.';
          errEl.style.display = 'block';
        }
        return;
      }
      if (errEl) errEl.style.display = 'none';
      if (pwInput) pwInput.value = '';
      document.getElementById('admin-login-overlay')?.classList.remove('open');
      window.SG.toast(
        currentAuthOverlayMode === 'setup'
          ? `Đã tạo tài khoản Admin [${data.user?.username || username}] & đăng nhập thành công!`
          : `Đăng nhập thành công (${data.user?.username || 'admin'})!`
      );
      const isAdmin = await window.checkAdminAuthGate();
      if (isAdmin) {
        window.fetchSwitchStatus?.();
        window.fetchApiKeys?.();
        window.fetchHubConfig?.();
        window.fetchHubUsers?.();
        window.checkSystemVersion?.();
      }
    } catch (err) {
      if (errEl) {
        errEl.textContent = `Lỗi kết nối: ${err.message}`;
        errEl.style.display = 'block';
      }
    }
  };

  /* --- Bootstrap Application --- */
  async function initApp() {
    const savedTheme = localStorage.getItem('switch_google_studio_theme') || 'dark';
    applyTheme(savedTheme);

    const topUrlEl = document.getElementById('topbar-gateway-url');
    if (topUrlEl) topUrlEl.textContent = window.SG.gatewayBaseUrl;

    window.initRackScrollEvents?.();
    const authed = await window.checkAdminAuthGate();
    if (authed) {
      window.fetchSwitchStatus?.();
      window.fetchAuditLogs?.();
      window.fetchApiKeys?.();
      window.fetchHubConfig?.();
      window.fetchHubUsers?.();
      window.checkSystemVersion?.();
    }

    setInterval(() => {
      if (!document.getElementById('admin-login-overlay')?.classList.contains('open')) {
        window.fetchSwitchStatus?.();
      }
    }, 2500);

    setInterval(() => {
      if (document.getElementById('admin-login-overlay')?.classList.contains('open')) return;
      if (window.SG.currentTab === 'switch' || window.SG.currentTab === 'analytics') {
        window.fetchAuditLogs?.();
      }
      if (window.SG.currentTab === 'analytics' || window.SG.currentTab === 'quotas') {
        window.fetchAnalyticsData?.();
      }
      if (window.SG.currentTab === 'combos') {
        window.fetchSmartRoutingTraces?.();
      }
    }, 2000);

    setInterval(() => {
      if (!document.getElementById('admin-login-overlay')?.classList.contains('open')) {
        window.checkSystemVersion?.();
      }
    }, 60000);
  }

  document.addEventListener('DOMContentLoaded', initApp);
})();
