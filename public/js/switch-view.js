/* ==========================================================================
   Switch Google — UniFi Etherlighting Switch, Slide-Out Inspector & Topology
   ========================================================================== */

(function () {
  const STRATEGY_EXPLANATIONS = {
    'least-traffic':
      'Cân Bằng Tải: tự động chọn cổng có lượng token thấp nhất để san tải đồng đều và cách ly lỗi 429.',
    'round-robin':
      'Xoay Vòng: luân phiên tuần tự qua các cổng đang sẵn sàng theo định mức req và token mỗi lượt.',
    fallback:
      'Dự Phòng: dồn tải vào cổng ưu tiên số 1, chỉ chuyển mạch sang cổng dự phòng khi gặp 429/hết quota.',
    fixed:
      'Cố Định: ghim toàn bộ lưu lượng vào duy nhất một cổng mặc định đang chọn.'
  };

  let currentRackViewMode = localStorage.getItem('switch_ports_view_mode') || 'single';
  let lastPortsSignature = '';
  let lastTopoSignature = '';
  let inspectorDirtyForProfile = null;

  const LCM_MODE_LABELS = {
    'least-traffic': 'CÂN BẰNG TẢI',
    'round-robin': 'XOAY VÒNG',
    fallback: 'DỰ PHÒNG',
    fixed: 'CỐ ĐỊNH'
  };

  /* --- Strategy & Rotation Controls --- */
  function applyStrategyVisual(strat) {
    const resolved = STRATEGY_EXPLANATIONS[strat] ? strat : 'round-robin';
    window.SG.activeStrategy = resolved;

    document.querySelectorAll('.strategy-pill[data-strategy]').forEach((btn) => {
      const active = btn.getAttribute('data-strategy') === resolved;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });

    const lcmMode = document.getElementById('lcm-mode-tag');
    if (lcmMode) lcmMode.textContent = LCM_MODE_LABELS[resolved] || resolved.toUpperCase();

    const explEl = document.getElementById('strategy-explanation');
    if (explEl) explEl.textContent = STRATEGY_EXPLANATIONS[resolved];
  }

  let pendingStrategySaveUntil = 0;

  window.selectStrategyMode = async function (strat) {
    const prevStrategy = window.SG.activeStrategy || 'least-traffic';
    pendingStrategySaveUntil = Date.now() + 8000;
    applyStrategyVisual(strat);
    return await window.saveRotationConfig(strat, prevStrategy);
  };

  window.saveRotationConfig = async function (overrideStrategy, rollbackStrategy) {
    const strategy = overrideStrategy || window.SG.activeStrategy || 'least-traffic';
    const requestsPerTurn =
      parseInt(document.getElementById('config-requests-per-turn')?.value, 10) || 1;
    const tokensPerTurn =
      parseInt(document.getElementById('config-tokens-per-turn')?.value, 10) || 50000;
    const safeGuardEl = document.getElementById('config-safeguard-enabled');
    const safeGuardEnabled = safeGuardEl ? Boolean(safeGuardEl.checked) : true;
    const maxRpmPerAccount =
      parseInt(document.getElementById('config-max-rpm')?.value, 10) || 12;
    const minPacingSeconds =
      Math.max(0, parseInt(document.getElementById('config-min-pacing')?.value, 10) || 0);
    const maxConcurrentPerAccount =
      parseInt(document.getElementById('config-max-concurrent')?.value, 10) || 1;
    const fixedFallbackPolicy =
      document.getElementById('config-fixed-fallback-policy')?.value === 'resilient' ? 'resilient' : 'strict';

    try {
      const res = await fetch('/api/rotation/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          strategy,
          requestsPerTurn,
          tokensPerTurn,
          safeGuardEnabled,
          maxRpmPerAccount,
          minPacingSeconds,
          maxConcurrentPerAccount,
          fixedFallbackPolicy
        })
      });
      if (res.ok) {
        pendingStrategySaveUntil = 0;
        const label = LCM_MODE_LABELS[strategy] || strategy.toUpperCase();
        window.SG.toast(`Đã lưu chiến lược ${label} & Bảo vệ lưu lượng`);
        window.fetchSwitchStatus();
        return true;
      } else {
        pendingStrategySaveUntil = 0;
        if (rollbackStrategy) applyStrategyVisual(rollbackStrategy);
        let errMsg = '';
        try {
          const errBody = await res.json();
          errMsg = errBody?.error || '';
        } catch {}
        if (res.status === 401) {
          window.SG.toast('Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại', 'error');
          if (typeof window.checkAdminAuthGate === 'function') {
            window.checkAdminAuthGate();
          }
        } else {
          window.SG.toast(errMsg || `Không thể lưu cấu hình luân phiên (HTTP ${res.status})`, 'error');
        }
        return false;
      }
    } catch (err) {
      pendingStrategySaveUntil = 0;
      if (rollbackStrategy) applyStrategyVisual(rollbackStrategy);
      window.SG.toast(`Lỗi lưu cấu hình: ${err.message}`, 'error');
      return false;
    }
  };

  /* --- Switch Status Polling & Single Pane of Glass Telemetry --- */
  window.fetchSwitchStatus = async function () {
    try {
      const res = await fetch(`/api/status?timeframe=${encodeURIComponent(window.SG.selectedTimeframe)}`);
      if (!res.ok) {
        if (res.status === 401 && typeof window.checkAdminAuthGate === 'function') {
          window.checkAdminAuthGate();
        }
        return;
      }
      const data = await res.json();

      window.SG.liveTrafficData = data.liveTraffic || null;
      if (Date.now() >= pendingStrategySaveUntil) {
        applyStrategyVisual(data.strategy);
      }

      if (!window.SG.rotationConfigLoaded && data.rotationConfig) {
        const reqEl = document.getElementById('config-requests-per-turn');
        const tokEl = document.getElementById('config-tokens-per-turn');
        const sgEl = document.getElementById('config-safeguard-enabled');
        const rpmEl = document.getElementById('config-max-rpm');
        const paceEl = document.getElementById('config-min-pacing');
        const concEl = document.getElementById('config-max-concurrent');
        const fixedPolicyEl = document.getElementById('config-fixed-fallback-policy');
        if (reqEl) reqEl.value = data.rotationConfig.requestsPerTurn;
        if (tokEl) tokEl.value = data.rotationConfig.tokensPerTurn;
        if (sgEl && data.rotationConfig.safeGuardEnabled !== undefined) sgEl.checked = Boolean(data.rotationConfig.safeGuardEnabled);
        if (rpmEl && data.rotationConfig.maxRpmPerAccount !== undefined) rpmEl.value = data.rotationConfig.maxRpmPerAccount;
        if (paceEl && data.rotationConfig.minPacingSeconds !== undefined) paceEl.value = data.rotationConfig.minPacingSeconds;
        if (concEl && data.rotationConfig.maxConcurrentPerAccount !== undefined) concEl.value = data.rotationConfig.maxConcurrentPerAccount;
        if (fixedPolicyEl && data.rotationConfig.fixedFallbackPolicy !== undefined) fixedPolicyEl.value = data.rotationConfig.fixedFallbackPolicy;
        window.SG.rotationConfigLoaded = true;
      }

      const ports = data.ports || [];
      window.SG.cachedPorts = ports;

      updateTelemetryStrip(ports, data.usageStats || {}, data.uplink || {});
      renderEtherlightingSwitch(ports, data.serving, data.latestModel);
      renderAiTopology(ports, data.serving);

      if (data.autoModelFallback !== undefined) {
        updateAutoFallbackUI(data.autoModelFallback);
      }

      if (window.SG.inspectedProfile) {
        renderPortInspector();
      }
    } catch (_) {}
  };

  function updateTelemetryStrip(ports, usageStats, uplink) {
    const upCount = ports.filter((p) => !p.isDisabled && p.linkStatus === 'up').length;
    const cooldownCount = ports.filter((p) => !p.isDisabled && p.linkStatus === 'cooldown').length;

    const healthVal = document.getElementById('sg-health-val');
    const healthSub = document.getElementById('sg-health-sub');
    if (healthVal) healthVal.innerHTML = `${upCount} <span class="metric-tile-unit">/ ${ports.length} cổng UP</span>`;
    if (healthSub) {
      healthSub.textContent =
        cooldownCount > 0 ? `${cooldownCount} cổng đang cooldown` : 'Tất cả cổng sẵn sàng';
    }

    const tpsVal = document.getElementById('sg-tps-val');
    if (tpsVal) {
      tpsVal.innerHTML = `${Number(usageStats.tokensPerSecond || 0).toLocaleString()} <span class="metric-tile-unit">tok/s</span>`;
    }

    const avgLat = Number(usageStats.avgLatencyMs || 0);
    const latVal = document.getElementById('sg-latency-val');
    const latBadge = document.getElementById('sg-latency-badge');
    if (latVal) latVal.innerHTML = `${avgLat.toLocaleString()} <span class="metric-tile-unit">ms</span>`;
    if (latBadge) {
      if (!avgLat) {
        latBadge.className = 'badge badge-neutral';
        latBadge.textContent = 'IDLE';
      } else if (avgLat < 4000) {
        latBadge.className = 'badge badge-success';
        latBadge.textContent = 'FAST';
      } else {
        latBadge.className = 'badge badge-warning';
        latBadge.textContent = 'MODERATE';
      }
    }

    const volVal = document.getElementById('sg-volume-val');
    const volSub = document.getElementById('sg-volume-sub');
    const totalTok = uplink.totalTokens || usageStats.totalTokens || 0;
    const totalReq = uplink.totalRequests || usageStats.totalRequests || 0;
    const costVnd = Math.round((totalTok / 1_000_000) * 9000);
    const vndFmt = costVnd.toLocaleString('vi-VN') + ' đ';

    if (volVal) volVal.textContent = window.SG.formatTokens(totalTok);
    if (volSub) volSub.textContent = `${Number(totalReq).toLocaleString()} reqs (~${vndFmt})`;
  }

  /* --- Render UniFi Pro Max Etherlighting Switch --- */
  function renderEtherlightingSwitch(ports, serving, latestModel) {
    const container = document.getElementById('rack-ports-container');
    const countBadge = document.getElementById('badge-port-count');
    const rackCountPill = document.getElementById('port-counter-text');
    const sfpVal = document.getElementById('sfp-token-val');
    const lcmPortEl = document.getElementById('lcm-port-num');
    const lcmModelEl = document.getElementById('lcm-model-name');

    if (countBadge) countBadge.textContent = ports.length;
    if (rackCountPill) {
      const upCount = ports.filter((p) => !p.isDisabled && p.linkStatus === 'up').length;
      rackCountPill.textContent = `${upCount}/${ports.length} UP`;
    }

    if (sfpVal) {
      const sumTok = ports.reduce((acc, p) => acc + (p.totalTokens || 0), 0);
      const sumCostVnd = Math.round((sumTok / 1_000_000) * 9000);
      sfpVal.innerHTML = `${window.SG.formatTokens(sumTok)} <span style="font-size:0.65rem; color:#10B981; font-weight:normal; display:block;">~${sumCostVnd.toLocaleString('vi-VN')} đ</span>`;
    }

    const activeDefaultPort = ports.find((p) => p.isActiveDefault) || null;
    const servingPort =
      ports.find((p) => p.isServingNow) ||
      (serving?.account ? ports.find((p) => p.profile === serving.account) : null);
    const activeMatch =
      window.SG.activeStrategy === 'fixed' && activeDefaultPort
        ? activeDefaultPort
        : servingPort || activeDefaultPort || ports[0];

    if (lcmPortEl) {
      lcmPortEl.textContent = activeMatch
        ? `PORT ${String(activeMatch.portNumber).padStart(2, '0')}`
        : 'NO PORT';
    }
    if (lcmModelEl) {
      lcmModelEl.textContent = latestModel || 'gemini-3-flash';
    }

    const topoModelBadge = document.getElementById('topo-active-model-badge');
    if (topoModelBadge) topoModelBadge.textContent = latestModel || 'gemini-3-flash';

    if (!container) return;

    const nextSig = JSON.stringify({
      selected: window.SG.inspectedProfile || '',
      strategy: window.SG.activeStrategy || '',
      ports: ports.map((p) => [
        p.profile,
        p.portNumber,
        p.type,
        p.email,
        p.isActiveDefault,
        p.isServingNow,
        p.isDisabled,
        p.isBlockedAntigravity,
        p.blockType || '',
        p.originalType || '',
        p.isUsingFallback ? 1 : 0,
        p.effectiveProfile || '',
        p.fallbackProfile || '',
        p.linkStatus,
        p.totalTokens,
        p.totalRequests,
        p.deviceProfile?.proxyUrl || '',
        p.deviceProfile?.osType || '',
        p.deviceProfile?.arch || ''
      ])
    });
    if (nextSig === lastPortsSignature) {
      return;
    }
    lastPortsSignature = nextSig;

    if (!ports || ports.length === 0) {
      container.innerHTML = `
        <div class="port-empty-state">
          <div style="font-size: 0.85rem; font-weight: 700;">Chưa có cổng tài khoản nào được kết nối</div>
          <button class="btn btn-primary btn-sm" onclick="openAddModal()">+ Thêm Cổng Đầu Tiên</button>
        </div>
      `;
      updateRackScrollButtons();
      return;
    }

    const esc = window.SG.escapeHtml;
    const fmt = window.SG.formatTokens;

    container.innerHTML = ports
      .map((p) => {
        const isLive = Boolean(p.isServingNow);
        const isFallbackActive = Boolean(p.isUsingFallback);
        const isBlocked = p.isBlockedAntigravity && (p.type === 'oauth' || p.type === 'token') && !isFallbackActive;
        const isSelected = window.SG.inspectedProfile === p.profile;
        const portCode = String(p.portNumber).padStart(2, '0');
        const shortName = esc((p.email || p.profile).split('@')[0]);
        const isExt = p.type === 'ext_provider' || p.profile.startsWith('ext:');
        const hasDedicatedProxy = Boolean(p.deviceProfile && p.deviceProfile.proxyUrl && p.deviceProfile.proxyUrl.trim());
        const portTypeLabel = isExt
          ? 'EXT'
          : p.type === 'agy_acp'
            ? 'ACP'
            : p.type === 'web_session'
              ? 'WEB'
              : hasDedicatedProxy
                ? `${p.type}·IP`
                : p.type;

        let etherClass = isExt ? 'ether-ext' : 'ether-up';
        let leftLedClass = isExt ? 'led-blue' : 'led-up';
        if (p.isDisabled) {
          etherClass = 'state-down';
          leftLedClass = '';
        } else if (isFallbackActive) {
          etherClass = 'ether-warn';
          leftLedClass = 'led-warn';
        } else if (isBlocked || p.linkStatus === 'banned') {
          etherClass = 'ether-err';
          leftLedClass = 'led-err';
        } else if (p.linkStatus === 'cooldown') {
          etherClass = 'ether-warn';
          leftLedClass = 'led-warn';
        } else if (isLive) {
          etherClass = 'ether-live';
          leftLedClass = 'led-up';
        }

        const safeProfile = window.SG.encodeArg(p.profile);

        const costVnd = p.costVnd || Math.round(((p.totalTokens || 0) / 1_000_000) * 9000);
        const costVndStr = costVnd > 0 ? (costVnd >= 1000 ? `${(costVnd / 1000).toFixed(1)}k đ` : `${costVnd} đ`) : '0 đ';

        const isPinnedFixed = Boolean(p.isActiveDefault && window.SG.activeStrategy === 'fixed');
        const defaultPinBadge = p.isActiveDefault
          ? `<span class="ether-pin-badge ${isPinnedFixed ? 'fixed' : ''}" title="${isPinnedFixed ? 'Đang ghim Cố Định cổng này' : 'Cổng mặc định'}">${isPinnedFixed ? '📌 PIN' : 'DEF'}</span>`
          : '';

        return `
          <button
            type="button"
            class="ether-port ${etherClass} ${isSelected ? 'selected' : ''} ${p.isActiveDefault ? 'is-default' : ''}"
            onclick="openPortInspector(decodeURIComponent('${safeProfile}'))"
            title="Bấm để xem chi tiết & điều khiển cổng ${esc(p.email || p.profile)}"
          >
            <div class="ether-port-top">
              <span>P${portCode}${defaultPinBadge}</span>
              <span class="ether-proto" style="${isExt ? 'background: #0284c7; color: #fff; padding: 1px 4px; border-radius: 4px; font-weight: 700;' : (p.type === 'agy_acp' ? 'background: #059669; color: #fff; padding: 1px 5px; border-radius: 4px; font-weight: 700;' : '')}">${esc(portTypeLabel)}</span>
            </div>

            <div class="ether-jack" aria-hidden="true">
              <span class="ether-led left ${leftLedClass}"></span>
              <span class="ether-led right ${isLive ? 'led-live' : ''}"></span>
              <div class="ether-pins"></div>
            </div>

            <div class="ether-name" style="${isExt ? 'color: #38bdf8; font-weight: 600;' : ''}">${shortName}</div>

            <div class="ether-tok">
              <span>${fmt(p.totalTokens || 0)}</span>
              <span style="color: #10B981; font-weight: 600;">${costVndStr}</span>
            </div>

            <div class="ether-glow-bar" aria-hidden="true"></div>
          </button>
        `;
      })
      .join('');

    setTimeout(updateRackScrollButtons, 40);
  }

  /* --- Slide-Out Port Inspector Drawer --- */
  window.markInspectorDirty = function () {
    if (window.SG && window.SG.inspectedProfile) {
      inspectorDirtyForProfile = window.SG.inspectedProfile;
    }
  };

  window.openPortInspector = function (profile) {
    window.SG.inspectedProfile = profile;
    inspectorDirtyForProfile = null;
    document.getElementById('inspector-backdrop')?.classList.add('open');
    const drawer = document.getElementById('port-inspector');
    if (drawer) {
      drawer.classList.add('open');
      drawer.setAttribute('aria-hidden', 'false');
    }
    renderEtherlightingSwitch(window.SG.cachedPorts, null, document.getElementById('lcm-model-name')?.textContent);
    renderPortInspector(true);
  };

  window.closePortInspector = function () {
    window.SG.inspectedProfile = null;
    inspectorDirtyForProfile = null;
    document.getElementById('inspector-backdrop')?.classList.remove('open');
    const drawer = document.getElementById('port-inspector');
    if (drawer) {
      drawer.classList.remove('open');
      drawer.setAttribute('aria-hidden', 'true');
    }
    if (window.SG.cachedPorts.length > 0) {
      renderEtherlightingSwitch(window.SG.cachedPorts, null, document.getElementById('lcm-model-name')?.textContent);
    }
  };

  function isInspectorInputFocused() {
    const drawer = document.getElementById('port-inspector');
    const active = document.activeElement;
    return Boolean(
      drawer &&
        active &&
        drawer.contains(active) &&
        ['INPUT', 'SELECT', 'TEXTAREA'].includes(active.tagName)
    );
  }

  function isInspectorBusyOrDirty(profile) {
    if (isInspectorInputFocused()) return true;
    if (inspectorDirtyForProfile && inspectorDirtyForProfile === profile) return true;
    const resultBox = document.getElementById('dp-proxy-test-result');
    if (resultBox && resultBox.style.display && resultBox.style.display !== 'none') return true;
    return false;
  }

  function renderPortInspector(forceRender = false) {
    const profile = window.SG.inspectedProfile;
    if (!profile) return;
    if (!forceRender && isInspectorBusyOrDirty(profile)) return;
    const p = (window.SG.cachedPorts || []).find((item) => item.profile === profile);
    const titleEl = document.getElementById('inspector-port-title');
    const subEl = document.getElementById('inspector-port-sub');
    const bodyEl = document.getElementById('inspector-body');
    if (!bodyEl) return;

    if (!p) {
      window.closePortInspector();
      return;
    }

    const esc = window.SG.escapeHtml;
    const code = String(p.portNumber).padStart(2, '0');
    const health = window.SG.realHealthResults[p.profile];
    const safeProfile = window.SG.encodeArg(p.profile);

    if (titleEl) titleEl.textContent = `Port ${code} · ${(p.email || p.profile).split('@')[0]}`;
    if (subEl) subEl.textContent = p.email || p.profile;

    const isExt = p.type === 'ext_provider' || p.profile.startsWith('ext:');
    const isGoogleBlockable = p.type === 'oauth' || p.type === 'token';
    const isBlockedAntigravity = Boolean(p.isBlockedAntigravity && isGoogleBlockable);
    let statusBadge = `<span class="badge badge-success">Sẵn sàng (UP)</span>`;
    if (isExt) statusBadge = `<span class="badge" style="background: rgba(2, 132, 199, 0.2); color: #38bdf8; border: 1px solid rgba(2, 132, 199, 0.4);">Dịch Vụ AI Mở Rộng (UP)</span>`;
    if (p.isDisabled) statusBadge = `<span class="badge badge-neutral">Đã rút cáp (OFF)</span>`;
    else if (p.isUsingFallback) statusBadge = `<span class="badge badge-warning">Đang chạy qua dự phòng: ${esc(p.effectiveProfile || p.fallbackProfile || '')}</span>`;
    else if (isBlockedAntigravity) statusBadge = `<span class="badge badge-danger">Bị chặn Antigravity${p.blockType === 'policy' ? ' (Policy)' : ''}</span>`;
    else if (p.linkStatus === 'banned') statusBadge = `<span class="badge badge-danger">Banned (TOS)</span>`;
    else if (p.linkStatus === 'cooldown') statusBadge = `<span class="badge badge-warning">Cooldown (${p.cooldownRemainingSeconds}s)</span>`;
    else if (p.isServingNow) statusBadge = `<span class="badge badge-live">Đang phục vụ Live</span>`;

    const fallbackCandidates = (window.SG.cachedPorts || []).filter(
      (c) => c.profile !== p.profile && ['api_key', 'web_session', 'oauth', 'token'].includes(c.type)
    );
    const fallbackOptionsHtml = [
      `<option value="">— Không dùng transport dự phòng —</option>`,
      ...fallbackCandidates.map((c) => {
        const label = `${esc((c.email || c.profile).split('@')[0])} (${esc(c.type)}${c.isBlockedAntigravity ? ' · đang chặn' : ''})`;
        const selected = p.fallbackProfile === c.profile ? 'selected' : '';
        return `<option value="${esc(c.profile)}" ${selected}>${label}</option>`;
      })
    ].join('');

    const pingDisplay = health
      ? health.ok
        ? `${health.latencyMs} ms (OK)`
        : `Lỗi (${health.message || 'Fail'})`
      : 'Chưa kiểm tra';

    const portLogs = (window.SG.cachedLogsData || [])
      .filter((l) => l.profile === p.profile || (p.email && l.email === p.email))
      .slice(0, 6);

    const isFixedPinnedThisPort = Boolean(p.isActiveDefault && window.SG.activeStrategy === 'fixed');
    const blockedAtText = p.blockedAt ? new Date(p.blockedAt).toLocaleString() : '';
    const nextProbeText = p.nextProbeAt ? new Date(p.nextProbeAt).toLocaleString() : '';
    const appealText = p.appealSubmittedAt ? new Date(p.appealSubmittedAt).toLocaleString() : '';

    bodyEl.innerHTML = `
      <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;">
        ${statusBadge}
        <span class="badge badge-neutral">${esc(p.type)}</span>
      </div>
      ${
        isFixedPinnedThisPort
          ? `<div style="margin-top: 8px; padding: 6px 10px; border-radius: 6px; font-size: 0.76rem; font-weight: 600; background: rgba(13, 148, 136, 0.14); border: 1px solid var(--brand-border); color: var(--brand);">📌 Đang ghim Cố Định toàn bộ lưu lượng vào cổng này</div>`
          : ''
      }

      <div class="inspector-kpis">
        <div class="inspector-kpi">
          <div class="inspector-kpi-lbl">Tổng Tokens</div>
          <div class="inspector-kpi-val">${Number(p.totalTokens || 0).toLocaleString()}</div>
        </div>
        <div class="inspector-kpi">
          <div class="inspector-kpi-lbl">Requests</div>
          <div class="inspector-kpi-val">${Number(p.totalRequests || 0).toLocaleString()}</div>
        </div>
        <div class="inspector-kpi">
          <div class="inspector-kpi-lbl">Độ trễ Ping</div>
          <div class="inspector-kpi-val" style="font-size: 0.82rem;">${esc(pingDisplay)}</div>
        </div>
        <div class="inspector-kpi">
          <div class="inspector-kpi-lbl">Mặc định</div>
          <div class="inspector-kpi-val" style="font-size: 0.82rem;">${p.isActiveDefault ? 'Đang chọn' : 'Không'}</div>
        </div>
      </div>

      ${
        !isExt
          ? `
      <div class="inspector-section-title">🩺 Sức khỏe &amp; Transport dự phòng</div>
      <div style="display: flex; flex-direction: column; gap: 6px; padding: 10px 12px; border-radius: var(--radius-md); background: var(--surface-alt, rgba(15, 23, 42, 0.04)); border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.25)); font-size: 0.76rem;">
        ${
          isBlockedAntigravity
            ? `
              <div>⛔ <b>Policy block</b>${p.blockType === 'policy' ? ' (không tự hết hạn theo thời gian)' : ''}</div>
              ${p.blockReason ? `<div>Lý do: ${esc(p.blockReason)}</div>` : ''}
              ${blockedAtText ? `<div>Bị chặn lúc: ${esc(blockedAtText)}</div>` : ''}
              ${nextProbeText ? `<div>Probe nền kế tiếp: ${esc(nextProbeText)}</div>` : ''}
              ${appealText ? `<div>Đã gửi kháng nghị: ${esc(appealText)}</div>` : '<div>Chưa gửi kháng nghị</div>'}
            `
            : `<div>Trạng thái: ${p.isUsingFallback ? 'Đang chạy qua transport dự phòng' : 'Bình thường'}</div>`
        }
        ${p.isUsingFallback ? `<div>🔀 Đang định tuyến qua: <b>${esc(p.effectiveProfile || '')}</b></div>` : ''}
        ${p.fallbackProfile ? `<div>Transport dự phòng: <b>${esc(p.fallbackProfile)}</b>${p.fallbackReason ? ` — ${esc(p.fallbackReason)}` : ''}</div>` : ''}
        <label class="field-label" for="inspector-fallback-select" style="font-size: 0.72rem; margin-top: 4px;">Transport dự phòng khi cổng bị chặn</label>
        <select id="inspector-fallback-select" class="input-control" style="font-size: 0.78rem; padding: 6px 8px;" onchange="setPortFallback(decodeURIComponent('${safeProfile}'), this.value)">
          ${fallbackOptionsHtml}
        </select>
      </div>
      `
          : ''
      }

      <div class="inspector-section-title">Điều khiển cổng</div>
      <div class="inspector-actions">
        ${
          isExt
            ? `
              <button class="btn btn-primary" onclick="goToProviderSettings('${esc(p.profile.replace(/^ext:/, ''))}')" style="display: flex; align-items: center; justify-content: center; gap: 6px;">
                ⚙️ Mở Quản Lý Dịch Vụ Này
              </button>
              <button class="btn" onclick="testProviderDirect('${esc(p.profile.replace(/^ext:/, ''))}')">
                🧪 Test Ping &amp; Kết Nối Live
              </button>
            `
            : ''
        }
        ${
          p.isBlockedAntigravity && (p.type === 'oauth' || p.type === 'token')
            ? `<button class="btn btn-primary" onclick="upgradeToWebMode(decodeURIComponent('${safeProfile}'))">Chuyển sang Gemini Web Mode</button>`
            : ''
        }
        ${
          isBlockedAntigravity
            ? `<button class="btn" onclick="recheckAntigravity(decodeURIComponent('${safeProfile}'))">🔄 Kiểm tra lại</button>
               ${!p.appealSubmittedAt ? `<button class="btn" onclick="markPortAppealed(decodeURIComponent('${safeProfile}'))">📨 Đã gửi kháng nghị</button>` : ''}
               ${!p.isUpgradingWeb && !p.isDisabled ? `<button class="btn" onclick="recoverPort(decodeURIComponent('${safeProfile}'))">⚡ Phục hồi Web Mode (nền)</button>` : ''}`
            : ''
        }
        ${
          p.type === 'web_session' && p.originalType
            ? `<button class="btn" onclick="restoreOauthMode(decodeURIComponent('${safeProfile}'))">↩️ Khôi phục ${String(p.originalType).toUpperCase()} gốc</button>`
            : ''
        }
        <button type="button" class="btn btn-primary" onclick="pinFixedPort(decodeURIComponent('${safeProfile}'))">📌 Ghim Cố Định Cổng Này</button>
        <button type="button" class="btn" onclick="switchActiveProfile(decodeURIComponent('${safeProfile}'))">Đặt làm cổng mặc định</button>
        ${!isExt ? `<button class="btn" onclick="runPingSingle(decodeURIComponent('${safeProfile}'))">Ping kiểm tra kết nối thực tế</button>` : ''}
        <button class="btn" onclick="toggleSwitchPort(decodeURIComponent('${safeProfile}'), ${!p.isDisabled})">
          ${p.isDisabled ? 'Cắm lại cáp (Kích hoạt)' : 'Rút cáp (Tạm ngắt cổng)'}
        </button>
        ${!isExt ? `<button class="btn btn-danger" onclick="deleteAccount(decodeURIComponent('${safeProfile}'))">Xóa tài khoản khỏi Switch</button>` : ''}
      </div>

      ${
        !isExt
          ? (() => {
              const dp = p.deviceProfile || {};
              const osVal = dp.osType || 'darwin';
              const archVal = dp.arch || 'arm64';
              const clVal = dp.changelist || '';
              const uaVal = dp.userAgent || '';
              const proxyVal = dp.proxyUrl || '';
              const hasProxy = Boolean(proxyVal.trim());
              return `
      <div class="inspector-section-title" style="display: flex; align-items: center; justify-content: space-between; gap: 6px;">
        <span>🛡️ Vân tay Thiết bị &amp; Proxy IP Riêng</span>
        <span class="badge ${hasProxy ? 'badge-success' : 'badge-neutral'}" style="font-size: 0.68rem;">${hasProxy ? 'PROXY ON' : 'IP MẶC ĐỊNH'}</span>
      </div>
      <div style="display: flex; flex-direction: column; gap: 8px; padding: 10px 12px; border-radius: var(--radius-md); background: var(--surface-alt, rgba(15, 23, 42, 0.04)); border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.25));">
        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px;">
          <div>
            <label class="field-label" for="dp-os-type" style="font-size: 0.72rem;">Hệ điều hành (OS)</label>
            <select id="dp-os-type" class="input-control" style="font-size: 0.78rem; padding: 6px 8px;" onchange="markInspectorDirty()">
              <option value="darwin" ${osVal === 'darwin' ? 'selected' : ''}>macOS (darwin)</option>
              <option value="win32" ${osVal === 'win32' ? 'selected' : ''}>Windows (win32)</option>
              <option value="linux" ${osVal === 'linux' ? 'selected' : ''}>Linux (linux)</option>
            </select>
          </div>
          <div>
            <label class="field-label" for="dp-arch" style="font-size: 0.72rem;">Kiến trúc CPU</label>
            <select id="dp-arch" class="input-control" style="font-size: 0.78rem; padding: 6px 8px;" onchange="markInspectorDirty()">
              <option value="arm64" ${archVal === 'arm64' ? 'selected' : ''}>ARM64 (Apple Silicon / ARM)</option>
              <option value="x64" ${archVal === 'x64' ? 'selected' : ''}>x64 (Intel / AMD)</option>
            </select>
          </div>
        </div>

        <div>
          <label class="field-label" for="dp-changelist" style="font-size: 0.72rem;">Build Changelist (CL)</label>
          <input type="text" id="dp-changelist" class="input-control input-mono" style="font-size: 0.76rem; padding: 6px 8px;" placeholder="Ví dụ: 996823801 (để trống = tự động)" value="${esc(clVal)}" oninput="markInspectorDirty()" />
        </div>

        <div>
          <label class="field-label" for="dp-user-agent" style="font-size: 0.72rem;">User-Agent tùy biến (tùy chọn)</label>
          <input type="text" id="dp-user-agent" class="input-control input-mono" style="font-size: 0.74rem; padding: 6px 8px;" placeholder="Mặc định tự ghép từ OS / CPU / CL ở trên" value="${esc(uaVal)}" oninput="markInspectorDirty()" />
        </div>

        <div>
          <label class="field-label" for="dp-proxy-url" style="font-size: 0.72rem;">Proxy IP Riêng (HTTP / HTTPS)</label>
          <input type="text" id="dp-proxy-url" class="input-control input-mono" style="font-size: 0.76rem; padding: 6px 8px;" placeholder="http://user:pass@ip:port, ip:port hoặc ip:port:user:pass" value="${esc(proxyVal)}" oninput="markInspectorDirty()" />
        </div>

        <div id="dp-proxy-test-result" style="display: none; font-size: 0.74rem; padding: 6px 8px; border-radius: 6px;"></div>

        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 6px; margin-top: 2px;">
          <button type="button" class="btn btn-sm" onclick="randomizeDeviceProfileFields()">🎲 Sinh Ngẫu Nhiên</button>
          <button type="button" class="btn btn-sm" id="btn-auto-free-proxy" onclick="autoAssignFreeProxyForPort(decodeURIComponent('${safeProfile}'))">⚡ Tự Tìm Free Proxy</button>
        </div>
        <button type="button" class="btn btn-sm" id="btn-test-port-proxy" style="width: 100%;" onclick="testPortDeviceProxy(decodeURIComponent('${safeProfile}'))">🌐 Test IP Proxy Hiện Tại</button>
        <button type="button" class="btn btn-primary btn-sm" id="btn-save-device-profile" style="width: 100%;" onclick="savePortDeviceProfile(decodeURIComponent('${safeProfile}'))">💾 Lưu Thiết Bị &amp; Proxy Cổng Này</button>
      </div>
              `;
            })()
          : ''
      }

      ${
        p.type === 'agy_acp'
          ? `
      <div class="inspector-section-title" style="display:flex; justify-content:space-between; align-items:center;">
        <span>Antigravity ACP Chính Chủ (T3 Code)</span>
        <span class="badge badge-success" style="font-size:0.65rem;">Persistent ACP</span>
      </div>
      <div style="display: flex; flex-direction: column; gap: 8px; padding: 10px; border: 1px solid var(--border-default); border-radius: var(--radius-md); background: var(--bg-surface); margin-bottom: 10px;">
        <div style="font-size: 0.75rem; color: var(--text-secondary);">
          ${p.deviceProfile && p.deviceProfile.agyUseDefaultSystem ? 'Đang dùng phiên <code>agy</code> mặc định trên máy.' : 'Thư mục cô lập riêng (<code>--app-data-dir</code>), an toàn đa tài khoản.'}
        </div>
        <div id="acp-inspector-usage-box" style="font-size: 0.75rem; color: var(--text-secondary);">
          Bấm <strong>Kiểm Tra Hạn Mức Thực</strong> để đọc quota 5h &amp; Tuần trực tiếp từ <code>agy usage --json</code>.
        </div>
        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 6px;">
          <button type="button" class="btn btn-sm" onclick="inspectAgyAcpUsage(decodeURIComponent('${safeProfile}'))">📊 Kiểm Tra Hạn Mức Thực</button>
          <button type="button" class="btn btn-sm" onclick="loginAgyAcpAccount(decodeURIComponent('${safeProfile}'))">🔑 Đăng Nhập Lại ACP</button>
        </div>
      </div>
          `
          : ''
      }

      <div class="inspector-section-title">Giao dịch gần đây của cổng</div>
      <div style="display: flex; flex-direction: column; gap: 6px;">
        ${
          portLogs.length === 0
            ? `<div style="font-size: 0.78rem; color: var(--text-muted);">Chưa ghi nhận giao dịch nào cho cổng này.</div>`
            : portLogs
                .map(
                  (l) => `
                <div class="activity-row">
                  <div class="activity-main">
                    <div class="activity-model">${esc(l.model)}</div>
                    <div class="activity-sub">${esc(new Date(l.timestamp).toLocaleTimeString())}</div>
                  </div>
                  <div class="activity-right">
                    <div style="font-weight: 700;">${window.SG.formatTokens(l.totalTokens || 0)} tok</div>
                    <div style="color: ${Number(l.statusCode) === 200 ? 'var(--status-up)' : 'var(--status-err)'};">${esc(l.statusCode)}</div>
                  </div>
                </div>
              `
                )
                .join('')
        }
      </div>
    `;
  }

  window.refreshPortInspectorIfOpen = function () {
    if (window.SG && window.SG.inspectedProfile) renderPortInspector();
  };

  window.goToProviderSettings = function (providerId) {
    window.closePortInspector?.();
    if (typeof window.navigateTab === 'function') {
      window.navigateTab('providers');
    }
    setTimeout(() => {
      if (typeof window.openProviderModal === 'function') {
        window.openProviderModal(providerId);
      }
    }, 150);
  };

  /* --- Rack Controls (Single / Dual Tier & Scroll) --- */
  function applyRackViewMode() {
    const deck = document.getElementById('rack-ports-container');
    const label = document.getElementById('rack-view-mode-label');
    if (!deck) return;

    if (currentRackViewMode === 'dual') {
      deck.classList.add('dual-tier-matrix');
      if (label) label.textContent = '2 Hàng';
    } else {
      deck.classList.remove('dual-tier-matrix');
      if (label) label.textContent = '1 Hàng';
    }
    setTimeout(updateRackScrollButtons, 60);
  }

  window.toggleRackViewMode = function () {
    currentRackViewMode = currentRackViewMode === 'single' ? 'dual' : 'single';
    localStorage.setItem('switch_ports_view_mode', currentRackViewMode);
    applyRackViewMode();
  };

  window.scrollRackPorts = function (direction) {
    const deck = document.getElementById('rack-ports-container');
    if (!deck) return;
    const amount = Math.max(320, Math.floor(deck.clientWidth * 0.75));
    deck.scrollBy({ left: direction * amount, behavior: 'smooth' });
    setTimeout(updateRackScrollButtons, 320);
  };

  function updateRackScrollButtons() {
    const deck = document.getElementById('rack-ports-container');
    const btnLeft = document.getElementById('rack-scroll-left');
    const btnRight = document.getElementById('rack-scroll-right');
    if (!deck || !btnLeft || !btnRight) return;

    const maxScroll = deck.scrollWidth - deck.clientWidth;
    if (maxScroll <= 4) {
      btnLeft.classList.add('disabled');
      btnRight.classList.add('disabled');
    } else {
      btnLeft.classList.toggle('disabled', deck.scrollLeft <= 5);
      btnRight.classList.toggle('disabled', deck.scrollLeft >= maxScroll - 5);
    }
  }

  window.jumpToActivePort = function () {
    const deck = document.getElementById('rack-ports-container');
    if (!deck) return;
    const target =
      deck.querySelector('.ether-port.ether-live') ||
      deck.querySelector('.ether-port:not(.state-down)');
    if (target) {
      target.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
    }
    setTimeout(updateRackScrollButtons, 320);
  };

  window.initRackScrollEvents = function () {
    const deck = document.getElementById('rack-ports-container');
    if (!deck) return;
    deck.addEventListener('scroll', updateRackScrollButtons, { passive: true });
    deck.addEventListener(
      'wheel',
      (e) => {
        if (deck.scrollWidth > deck.clientWidth && e.deltaY !== 0 && e.deltaX === 0) {
          e.preventDefault();
          deck.scrollLeft += e.deltaY;
          updateRackScrollButtons();
        }
      },
      { passive: false }
    );
    window.addEventListener('resize', () => {
      updateRackScrollButtons();
      if (window.SG.cachedPorts.length > 0) {
        window.drawSvgCables(window.SG.cachedPorts, window.SG.cachedActiveProfile);
      }
    });
    applyRackViewMode();
  };

  /* --- Live Account-to-AI Topology Map --- */
  function renderAiTopology(ports, servingData) {
    const container = document.getElementById('topo-accounts-list');
    const pathsGroup = document.getElementById('svg-paths-group');
    if (!container || !pathsGroup) return;

    if (!ports || ports.length === 0) {
      container.innerHTML = `<div style="padding: 16px; font-size: 0.78rem; color: var(--text-muted);">Chưa có tài khoản định tuyến.</div>`;
      pathsGroup.innerHTML = '';
      return;
    }

    const activePort =
      ports.find((p) => p.isServingNow) ||
      (servingData?.account ? ports.find((p) => p.profile === servingData.account) : null) ||
      ports.find((p) => p.isActiveDefault) ||
      ports[0];

    const activeProfile = activePort ? activePort.profile : null;
    window.SG.cachedActiveProfile = activeProfile;

    const topoSig = JSON.stringify({
      activeProfile,
      strategy: window.SG.activeStrategy || '',
      ports: ports.map((p) => [
        p.profile,
        p.portNumber,
        p.email,
        p.isActiveDefault,
        p.isDisabled,
        p.linkStatus,
        p.cooldownRemainingSeconds,
        p.totalTokens,
        window.SG.realHealthResults[p.profile]?.latencyMs ?? null,
        window.SG.realHealthResults[p.profile]?.ok ?? null
      ])
    });

    if (topoSig !== lastTopoSignature) {
      lastTopoSignature = topoSig;
      const esc = window.SG.escapeHtml;
      const fmt = window.SG.formatTokens;

      container.innerHTML = ports
        .map((p, idx) => {
          const isActive = p.profile === activeProfile;
          const isDown = p.isDisabled;
          const health = window.SG.realHealthResults[p.profile];
          const safeProfile = window.SG.encodeArg(p.profile);
          const portCode = String(p.portNumber).padStart(2, '0');
          const shortName = esc((p.email || p.profile).split('@')[0]);

          let healthText = 'Chưa ping';
          let healthColor = 'var(--text-muted)';
          if (health) {
            healthText = health.ok ? `${health.latencyMs}ms` : 'Lỗi';
            healthColor = health.ok ? 'var(--status-up)' : 'var(--status-err)';
          }

          const nodeClass = isActive ? 'active-routing' : isDown ? 'node-disabled' : '';
          const statusBadgeClass = isDown
            ? 'badge-neutral'
            : p.linkStatus === 'banned'
              ? 'badge-danger'
              : p.linkStatus === 'cooldown'
                ? 'badge-warning'
                : isActive
                  ? 'badge-primary'
                  : 'badge-neutral';
          const statusBadgeText = isDown
            ? 'OFF'
            : p.linkStatus === 'banned'
              ? 'BANNED'
              : p.linkStatus === 'cooldown'
                ? `COOL ${p.cooldownRemainingSeconds}s`
                : isActive
                  ? 'ACTIVE'
                  : 'READY';

          return `
            <div class="topo-node ${nodeClass}" id="topo-node-${idx}" onclick="openPortInspector(decodeURIComponent('${safeProfile}'))">
              <div class="topo-node-left">
                <div class="topo-node-title" title="${esc(p.email || p.profile)}">P${portCode}: ${shortName}</div>
                <div class="topo-node-meta">
                  <span>${fmt(p.totalTokens || 0)} tok</span>
                  <span>·</span>
                  <span style="color: ${healthColor}; font-weight: 700;">${esc(healthText)}</span>
                </div>
              </div>
              <span class="badge ${statusBadgeClass}">${statusBadgeText}</span>
              <div class="topo-pin ${isActive ? 'active' : ''}" id="topo-pin-${idx}"></div>
            </div>
          `;
        })
        .join('');
    }

    const activeNameEl = document.getElementById('topo-active-account-name');
    if (activeNameEl && activePort) {
      const code = String(activePort.portNumber).padStart(2, '0');
      const short = (activePort.email || activePort.profile).split('@')[0];
      activeNameEl.textContent = `P${code}: ${short}`;
      activeNameEl.title = activePort.email || activePort.profile;
    }

    const totalTokens = ports.reduce((acc, p) => acc + (p.totalTokens || 0), 0);
    const totalEl = document.getElementById('topo-total-ai-tokens');
    if (totalEl) totalEl.textContent = `${window.SG.formatTokens(totalTokens)} tok`;

    setTimeout(() => window.drawSvgCables(ports, activeProfile), 50);
  }

  window.drawSvgCables = function (ports) {
    const wrap = document.getElementById('topo-cable-wrap');
    const pathsGroup = document.getElementById('svg-paths-group');
    if (!wrap || !pathsGroup) return;

    const wrapRect = wrap.getBoundingClientRect();
    if (wrapRect.width === 0 || wrapRect.height === 0) return;

    const W = wrapRect.width;
    const H = wrapRect.height;
    const targetY = H / 2;

    let pathsHtml = '';
    let badgesHtml = '';
    const live = window.SG.liveTrafficData;

    ports.forEach((p, idx) => {
      const pinEl = document.getElementById(`topo-pin-${idx}`);
      if (!pinEl) return;
      const pinRect = pinEl.getBoundingClientRect();
      const startY = pinRect.top + pinRect.height / 2 - wrapRect.top;
      const cp1x = W * 0.45;
      const cp2x = W * 0.55;
      const d = `M 0,${startY} C ${cp1x},${startY} ${cp2x},${targetY} ${W},${targetY}`;

      const isDown = p.isDisabled;
      const health = window.SG.realHealthResults[p.profile];
      const isError = health && !health.ok;
      const isTransmitting =
        live &&
        live.isTransmitting &&
        (live.account === p.profile || live.account === p.email);

      if (isTransmitting) {
        const tokVal = live.tokens || 100;
        const strokeWidth = Math.min(6.5, Math.max(2.5, 2 + Math.log10(tokVal) * 1.1)).toFixed(1);
        const animDuration = Math.max(0.35, Math.min(0.75, 1.1 - Math.log10(tokVal) * 0.18)).toFixed(2);
        pathsHtml += `<path d="${d}" class="cable-transmitting" stroke="url(#grad-laser-flow)" stroke-width="${strokeWidth}" style="animation-duration: ${animDuration}s;" />`;

        const midX = W * 0.5;
        const midY = (startY + targetY) / 2;
        const badgeText = `+${window.SG.formatTokens(tokVal)} tok`;
        const badgeWidth = Math.max(88, badgeText.length * 7.2);

        badgesHtml += `
          <g transform="translate(${midX - badgeWidth / 2}, ${midY - 12})">
            <rect width="${badgeWidth}" height="24" class="laser-badge-rect" />
            <text x="${badgeWidth / 2}" y="12" class="laser-badge-text">${window.SG.escapeHtml(badgeText)}</text>
          </g>
        `;
      } else if (isDown) {
        pathsHtml += `<path d="${d}" class="cable-disabled" />`;
      } else if (isError) {
        pathsHtml += `<path d="${d}" class="cable-error" />`;
      } else {
        pathsHtml += `<path d="${d}" class="cable-idle" />`;
      }
    });

    pathsGroup.innerHTML = pathsHtml + badgesHtml;
  };

  /* --- Port & Account Actions --- */
  window.runPingAllPorts = async function () {
    const btn = document.getElementById('btn-ping-all');
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Đang Ping...';
    }
    window.SG.toast('Đang gửi tín hiệu kiểm tra kết nối tới Google API...');

    try {
      const res = await fetch('/api/ports/ping', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({})
      });
      const data = await res.json();
      if (data.results) {
        window.SG.realHealthResults = data.results;
        window.SG.toast('Đã cập nhật trạng thái kết nối thực tế');
        if (window.SG.cachedPorts.length > 0) {
          renderAiTopology(window.SG.cachedPorts, null);
          window.refreshPortInspectorIfOpen();
        }
      }
    } catch (err) {
      window.SG.toast(`Lỗi khi ping: ${err.message}`, 'error');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = 'Ping Kiểm Tra';
      }
    }
  };

  window.runPingSingle = async function (profile) {
    window.SG.toast(`Đang ping cổng [${profile}]...`);
    try {
      const res = await fetch('/api/ports/ping', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profile })
      });
      const data = await res.json();
      if (data.results && data.results[profile]) {
        const info = data.results[profile];
        window.SG.realHealthResults[profile] = info;
        window.SG.toast(
          `${info.ok ? 'OK' : 'Lỗi'} [${profile}]: ${info.message} (${info.latencyMs}ms)`,
          info.ok ? 'info' : 'error'
        );
        if (window.SG.cachedPorts.length > 0) {
          renderAiTopology(window.SG.cachedPorts, null);
          window.refreshPortInspectorIfOpen();
        }
      }
    } catch (err) {
      window.SG.toast(`Lỗi ping: ${err.message}`, 'error');
    }
  };

  window.setPortFallback = async function (profile, fallbackProfile) {
    try {
      const res = await fetch(`/api/profiles/${encodeURIComponent(profile)}/fallback`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fallbackProfile: fallbackProfile || null })
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        window.SG.toast(data.message || `Đã cập nhật transport dự phòng cho [${profile}]`);
        await window.fetchSwitchStatus();
        if (window.SG.inspectedProfile === profile) renderPortInspector(true);
      } else {
        window.SG.toast(data.error || `Không thể cập nhật transport dự phòng (HTTP ${res.status})`, 'error');
        await window.fetchSwitchStatus();
        if (window.SG.inspectedProfile === profile) renderPortInspector(true);
      }
    } catch (err) {
      window.SG.toast(`Lỗi cập nhật transport dự phòng: ${err.message}`, 'error');
    }
  };

  window.markPortAppealed = async function (profile) {
    try {
      const res = await fetch(`/api/profiles/${encodeURIComponent(profile)}/appeal`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        window.SG.toast(data.message || `Đã ghi nhận kháng nghị cho [${profile}]`);
        await window.fetchSwitchStatus();
        if (window.SG.inspectedProfile === profile) renderPortInspector(true);
      } else {
        window.SG.toast(data.error || `Không thể ghi nhận kháng nghị (HTTP ${res.status})`, 'error');
      }
    } catch (err) {
      window.SG.toast(`Lỗi ghi nhận kháng nghị: ${err.message}`, 'error');
    }
  };

  window.recoverPort = async function (profile) {
    try {
      const res = await fetch(`/api/profiles/${encodeURIComponent(profile)}/recover`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        window.SG.toast(data.message || `Đã kích hoạt phục hồi cho [${profile}]`, data.started ? 'info' : 'error');
        await window.fetchSwitchStatus();
      } else {
        window.SG.toast(data.error || `Không thể phục hồi cổng (HTTP ${res.status})`, 'error');
      }
    } catch (err) {
      window.SG.toast(`Lỗi phục hồi cổng: ${err.message}`, 'error');
    }
  };

  window.recheckAntigravity = async function (profile) {
    window.SG.toast(`Đang kiểm tra lại trạng thái Antigravity của [${profile}]...`);
    try {
      const res = await fetch(`/api/profiles/${encodeURIComponent(profile)}/check-antigravity`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        window.SG.toast(data.message || `Đã kiểm tra lại [${profile}]`, data.isBlockedAntigravity ? 'error' : 'info');
        await window.fetchSwitchStatus();
        if (window.SG.inspectedProfile === profile) renderPortInspector(true);
      } else {
        window.SG.toast(data.error || `Không thể kiểm tra lại (HTTP ${res.status})`, 'error');
      }
    } catch (err) {
      window.SG.toast(`Lỗi kiểm tra lại: ${err.message}`, 'error');
    }
  };

  window.switchActiveProfile = async function (profile) {
    try {
      const res = await fetch('/api/switch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profile })
      });
      if (res.ok) {
        window.SG.toast(`Đã đặt cổng mặc định [${profile}]`);
        await window.fetchSwitchStatus();
      } else if (res.status === 401) {
        window.SG.toast('Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại', 'error');
        if (typeof window.checkAdminAuthGate === 'function') window.checkAdminAuthGate();
      } else {
        const err = await res.json().catch(() => ({}));
        window.SG.toast(err.error || `Không thể đặt cổng mặc định (HTTP ${res.status})`, 'error');
      }
    } catch (err) {
      window.SG.toast(`Lỗi đặt cổng mặc định: ${err.message}`, 'error');
    }
  };

  window.pinFixedPort = async function (profile) {
    try {
      const res = await fetch('/api/switch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profile })
      });
      if (!res.ok) {
        if (res.status === 401) {
          window.SG.toast('Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại', 'error');
          if (typeof window.checkAdminAuthGate === 'function') window.checkAdminAuthGate();
        } else {
          const err = await res.json().catch(() => ({}));
          window.SG.toast(err.error || `Không thể ghim cổng [${profile}]`, 'error');
        }
        return;
      }
      const saved = await window.selectStrategyMode('fixed');
      if (saved === false) {
        // Không báo thành công giả khi lưu chiến lược fixed thất bại
        return;
      }
      window.SG.toast(`📌 Đã ghim Cố Định lưu lượng vào cổng [${profile}]`);
      await window.fetchSwitchStatus();
    } catch (err) {
      window.SG.toast(`Lỗi ghim cố định cổng: ${err.message}`, 'error');
    }
  };

  window.toggleSwitchPort = async function (profile, newDisabledState) {
    try {
      const res = await fetch('/api/ports/toggle', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profile, disabled: newDisabledState })
      });
      if (res.ok) {
        window.SG.toast(`Đã ${newDisabledState ? 'rút cáp' : 'cắm lại cáp'} cổng [${profile}]`);
        window.fetchSwitchStatus();
      }
    } catch (_) {}
  };

  window.deleteAccount = async function (profile) {
    if (!confirm(`Bạn có chắc chắn muốn xóa tài khoản [${profile}] khỏi Switch Google?`)) return;
    try {
      const res = await fetch(`/api/profiles/${encodeURIComponent(profile)}`, { method: 'DELETE' });
      const data = await res.json();
      if (res.ok) {
        window.SG.toast(`Đã xóa tài khoản [${profile}]`);
        delete window.SG.realHealthResults[profile];
        if (window.SG.inspectedProfile === profile) {
          window.closePortInspector();
        }
        window.fetchSwitchStatus();
      } else {
        window.SG.toast(data.error || 'Không thể xóa tài khoản', 'error');
      }
    } catch (err) {
      window.SG.toast(`Lỗi kết nối: ${err.message}`, 'error');
    }
  };

  /* --- Modal: Add Port --- */
  window.openAddModal = function () {
    window.openModalById('modal-add-port');
    window.switchModalTab('acp');
  };

  window.closeAddModal = function () {
    window.closeModalById('modal-add-port');
  };

  window.switchModalTab = function (tabId) {
    ['acp', 'oauth', 'web', 'dsweb', 'key', 'cookie', 'token'].forEach((t) => {
      const pane = document.getElementById(`m-pane-${t}`);
      const btn = document.getElementById(`tab-modal-${t}`);
      if (pane) pane.style.display = t === tabId ? 'flex' : 'none';
      if (btn) btn.classList.toggle('active', t === tabId);
    });
    if (tabId === 'acp') {
      window.refreshAgyAcpModalStatus();
    }
    if (tabId === 'dsweb') {
      window.refreshDeepSeekWebAccounts();
    }
  };

  /** Tải danh sách tài khoản DeepSeek Web (đã mask, không lộ token/cookie) */
  window.refreshDeepSeekWebAccounts = async function () {
    const box = document.getElementById('dsweb-accounts-box');
    if (!box) return;
    const esc = window.SG?.escapeHtml || ((v) => String(v || ''));
    box.textContent = 'Đang tải danh sách tài khoản...';
    try {
      const res = await fetch('/api/providers/deepseek-web/accounts');
      const data = await res.json();
      const accounts = Array.isArray(data.accounts) ? data.accounts : [];
      if (!accounts.length) {
        box.innerHTML = 'Chưa có tài khoản DeepSeek Web nào. Bấm nút đăng nhập ở trên.';
        return;
      }
      box.innerHTML = accounts
        .map((a) => {
          const alive = a.alive
            ? '<span style="color: var(--status-up); font-weight: 600;">Đang hoạt động</span>'
            : '<span style="color: var(--status-err); font-weight: 600;">Hết phiên</span>';
          return `<div style="display:flex; justify-content:space-between; gap:8px; align-items:center; padding:4px 0; border-bottom:1px solid var(--border-default);">
            <span><strong>${esc(a.name)}</strong>${a.email ? ' • ' + esc(a.email) : ''} • ${alive}</span>
            <button class="btn btn-ghost" style="font-size:0.72rem; padding:2px 8px;" onclick="deleteDeepSeekWebAccount('${esc(a.name)}')">Xoá</button>
          </div>`;
        })
        .join('');
    } catch (_) {
      box.textContent = 'Lỗi kết nối khi tải danh sách tài khoản DeepSeek Web.';
    }
  };

  // Huỷ phiên đăng nhập DeepSeek Web đang chờ (Chrome sẽ được đóng ngay lập tức).
  window.cancelDeepSeekWebLogin = async function () {
    try {
      const res = await fetch('/api/providers/deepseek-web/cancel', { method: 'POST' });
      const data = await res.json();
      window.SG.toast(data.message || 'Đã gửi yêu cầu hủy phiên đăng nhập', data.cancelled ? 'success' : 'info');
      return !!data.cancelled;
    } catch (_) {
      window.SG.toast('Lỗi kết nối khi hủy phiên đăng nhập', 'error');
      return false;
    }
  };

  window.executeAddDeepSeekWeb = async function () {
    const btn = document.getElementById('btn-dsweb-login');
    const statusDiv = document.getElementById('dsweb-login-status');
    const nameEl = document.getElementById('m-dsweb-name');
    const setStatus = (text) => {
      if (!statusDiv) return;
      statusDiv.style.display = 'block';
      statusDiv.textContent = text;
    };
    const setMode = (busy, label) => {
      if (!btn) return;
      btn.dataset.busy = busy ? '1' : '0';
      // Luôn bấm được: khi đang chờ thì bấm chính là HỦY.
      btn.disabled = false;
      btn.textContent = busy ? 'Hủy phiên đăng nhập' : (label || 'Đăng Nhập DeepSeek Web');
    };

    // Đang chờ đăng nhập → lần bấm này là hủy, không mở thêm Chrome thứ hai.
    if (btn && btn.dataset.busy === '1') {
      await window.cancelDeepSeekWebLogin();
      return;
    }

    const idleLabel = btn ? btn.textContent : 'Đăng Nhập DeepSeek Web';
    const forceRestart = btn?.dataset.forceRestart === '1';
    if (btn) btn.dataset.forceRestart = '0';
    setMode(true);
    const startedAt = Date.now();
    const render = () => {
      const secs = Math.floor((Date.now() - startedAt) / 1000);
      setStatus(`Đang mở Chrome... Hãy đăng nhập chat.deepseek.com trên cửa sổ vừa mở (đã chờ ${secs}s / tối đa 180s).`);
    };
    render();
    const tick = setInterval(render, 2000);
    window.SG.toast('Đang khởi chạy đăng nhập DeepSeek Web...');
    try {
      const res = await fetch('/api/providers/deepseek-web/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: nameEl?.value.trim() || undefined, forceRestart })
      });
      const raw = await res.text();
      let data = {};
      try { data = raw ? JSON.parse(raw) : {}; } catch (_) { data = { error: raw.slice(0, 200) }; }
      if (res.ok) {
        const acc = data.account || {};
        const label = acc.email || acc.name || '';
        window.SG.toast('Đăng nhập DeepSeek Web thành công' + (label ? ` (${label})` : ''));
        setStatus('Đăng nhập thành công: ' + label);
        window.refreshDeepSeekWebAccounts();
        window.fetchSwitchStatus?.();
        return;
      }
      const code = data.code || '';
      const msg = data.error?.message || data.error || `Đăng nhập DeepSeek Web thất bại (HTTP ${res.status})`;
      if (code === 'deepseek_web_login_cancelled') {
        window.SG.toast('Đã hủy phiên đăng nhập DeepSeek Web');
        setStatus('Đã hủy phiên đăng nhập. Bấm "Đăng Nhập DeepSeek Web" để thử lại.');
      } else if (code === 'deepseek_web_login_timeout') {
        window.SG.toast('Hết thời gian chờ đăng nhập (3 phút)', 'error');
        setStatus('Hết thời gian chờ 180s. Bấm "Đăng Nhập DeepSeek Web" để mở lại Chrome.');
      } else if (res.status === 409 && data.activeSession) {
        // Phiên khác đang mở: lần bấm tới sẽ tự hủy phiên cũ và mở lại.
        if (btn) btn.dataset.forceRestart = '1';
        window.SG.toast(msg, 'error');
        setStatus('Đang có phiên đăng nhập khác mở. Bấm nút để hủy phiên đó và mở lại.');
      } else {
        window.SG.toast(msg, 'error');
        setStatus(msg);
      }
      window.refreshDeepSeekWebAccounts?.();
    } catch (_) {
      const msg = 'Không kết nối được máy chủ switch-google (daemon cổng 1909). Kiểm tra daemon rồi thử lại.';
      window.SG.toast(msg, 'error');
      setStatus(msg);
    } finally {
      clearInterval(tick);
      setMode(false, idleLabel);
    }
  };

  window.deleteDeepSeekWebAccount = async function (name) {
    if (!name) return;
    if (!confirm(`Xoá tài khoản DeepSeek Web [${name}]?`)) return;
    try {
      const res = await fetch(`/api/providers/deepseek-web/accounts/${encodeURIComponent(name)}`, { method: 'DELETE' });
      const data = await res.json();
      if (res.ok) {
        window.SG.toast(`Đã xoá tài khoản [${name}]`);
        window.refreshDeepSeekWebAccounts();
      } else {
        window.SG.toast(data.error?.message || data.error || 'Xoá thất bại', 'error');
      }
    } catch (_) {
      window.SG.toast('Lỗi kết nối khi xoá tài khoản', 'error');
    }
  };

  window.refreshAgyAcpModalStatus = async function () {
    const box = document.getElementById('acp-cli-status-box');
    if (!box) return;
    const esc = window.SG?.escapeHtml || ((s) => String(s || ''));
    try {
      const res = await fetch('/api/providers/agy/status');
      const data = await res.json();
      if (!data.installed) {
        box.innerHTML = `<span style="color: var(--status-err); font-weight: 600;">Chưa tìm thấy binary <code>agy</code>.</span> Vui lòng cài đặt Antigravity CLI rồi mở lại hộp thoại này.`;
        return;
      }
      const u = data.defaultUsage;
      const quotaLine =
        u && u.available
          ? ` • Gemini: <strong>${u.gemini5hPercent ?? '?'}%</strong> (5h) / <strong>${u.geminiWeeklyPercent ?? '?'}%</strong> (Tuần) • Claude: <strong>${u.claude5hPercent ?? '?'}%</strong> (5h) / <strong>${u.claudeWeeklyPercent ?? '?'}%</strong> (Tuần)`
          : '';
      box.innerHTML = `<span style="color: var(--status-up); font-weight: 600;">✓ Đã sẵn sàng</span> (<code>${esc(data.binaryPath)}</code>)${quotaLine}`;
    } catch (_) {
      box.textContent = 'Không thể kiểm tra trạng thái Antigravity CLI.';
    }
  };

  window.executeAddAgyAcp = async function () {
    const nameInput = document.getElementById('m-acp-name');
    const emailInput = document.getElementById('m-acp-email');
    const defCheckbox = document.getElementById('m-acp-default-sys');
    const btn = document.getElementById('btn-add-acp');
    const statusBox = document.getElementById('acp-login-status');
    const esc = window.SG?.escapeHtml || ((s) => String(s || ''));

    const name = (nameInput?.value || '').trim();
    const email = (emailInput?.value || '').trim();
    const isDefaultSystem = Boolean(defCheckbox?.checked);

    if (!name) {
      window.SG.toast('Vui lòng nhập tên cổng Antigravity ACP (vd: acp-pro-1).', 'error');
      return;
    }

    if (btn) btn.disabled = true;
    if (statusBox) {
      statusBox.style.display = 'block';
      statusBox.textContent = isDefaultSystem
        ? 'Đang kết nối và kiểm tra phiên agy mặc định trên máy...'
        : 'Đang tạo thư mục cô lập và khởi chạy `agy acp --login`...';
    }

    try {
      const res = await fetch('/api/providers/agy/accounts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, email, isDefaultSystem, startLogin: !isDefaultSystem })
      });
      const data = await res.json();
      if (!res.ok) {
        window.SG.toast(data.error || 'Không thể tạo cổng Antigravity ACP', 'error');
        if (statusBox) statusBox.textContent = data.error || 'Lỗi tạo cổng ACP.';
        return;
      }

      if (isDefaultSystem) {
        const tierLabel = data.probe?.tier?.name ? ` (${data.probe.tier.name})` : '';
        window.SG.toast(`Đã thêm cổng Antigravity ACP [${name}]${tierLabel}!`);
        if (nameInput) nameInput.value = '';
        if (emailInput) emailInput.value = '';
        window.closeAddModal();
        window.fetchSwitchStatus();
        return;
      }

      window.SG.toast(`Đã tạo cổng ACP [${name}]. Hãy hoàn tất đăng nhập Google trên trình duyệt...`, 'info', 6000);
      if (statusBox) {
        const authLink = data.loginSession?.authUrl
          ? ` <a href="${esc(data.loginSession.authUrl)}" target="_blank" rel="noopener" style="text-decoration: underline;">Mở liên kết đăng nhập</a>`
          : '';
        statusBox.innerHTML = `${esc(data.loginSession?.message || 'Đang chờ đăng nhập Google...')}${authLink}`;
      }

      // Poll trạng thái đăng nhập mỗi 2s tối đa 2 phút
      let attempts = 0;
      const pollTimer = setInterval(async () => {
        attempts += 1;
        try {
          const stRes = await fetch(`/api/providers/agy/accounts/${encodeURIComponent(name)}/login-status`);
          const stData = await stRes.json();
          const ls = stData.loginSession;
          if (!ls || ls.status !== 'running' || attempts >= 60) {
            clearInterval(pollTimer);
            if (ls?.status === 'success') {
              window.SG.toast(`Đăng nhập Antigravity ACP [${name}] thành công!`);
              if (nameInput) nameInput.value = '';
              if (emailInput) emailInput.value = '';
              window.closeAddModal();
              window.fetchSwitchStatus();
            } else if (ls?.status === 'error') {
              window.SG.toast(ls.message || 'Đăng nhập ACP thất bại', 'error');
              if (statusBox) statusBox.textContent = ls.message || 'Đăng nhập thất bại.';
            }
          } else if (ls.authUrl && statusBox) {
            statusBox.innerHTML = `Đang chờ xác thực Google... <a href="${esc(ls.authUrl)}" target="_blank" rel="noopener" style="text-decoration: underline;">Mở liên kết đăng nhập</a>`;
          }
        } catch (_) {
          clearInterval(pollTimer);
        }
      }, 2000);
      window.fetchSwitchStatus();
    } catch (_) {
      window.SG.toast('Lỗi kết nối máy chủ khi tạo cổng Antigravity ACP', 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  };

  window.loginAgyAcpAccount = async function (profileName) {
    try {
      const res = await fetch(`/api/providers/agy/accounts/${encodeURIComponent(profileName)}/login`, {
        method: 'POST'
      });
      const data = await res.json();
      if (res.ok) {
        window.SG.toast(data.loginSession?.message || `Đã mở luồng đăng nhập ACP cho [${profileName}]`, 'info', 6000);
      } else {
        window.SG.toast(data.error || 'Không thể mở luồng đăng nhập ACP', 'error');
      }
    } catch (_) {
      window.SG.toast('Lỗi kết nối máy chủ khi đăng nhập ACP', 'error');
    }
  };

  window.inspectAgyAcpUsage = async function (profileName) {
    const box = document.getElementById('acp-inspector-usage-box');
    if (box) box.textContent = 'Đang đọc quota thực từ agy usage --json & thăm dò ACP...';
    const esc = window.SG?.escapeHtml || ((s) => String(s || ''));
    try {
      const res = await fetch(`/api/providers/agy/accounts/${encodeURIComponent(profileName)}/usage?refresh=1&probe=1`);
      const data = await res.json();
      if (!res.ok) {
        if (box) box.textContent = data.error || 'Không đọc được hạn mức ACP.';
        return;
      }
      const u = data.usage;
      const tier = data.probe?.tier?.name || '';
      if (u && u.available) {
        if (box) {
          box.innerHTML = `
            <div><strong>Gói:</strong> ${esc(tier || 'Antigravity ACP')} ${data.probe?.authenticated ? '• <span style="color:var(--status-up);">Đã xác thực</span>' : ''}</div>
            <div><strong>Gemini:</strong> 5h còn <strong>${u.gemini5hPercent ?? '?'}%</strong> • Tuần còn <strong>${u.geminiWeeklyPercent ?? '?'}%</strong></div>
            <div><strong>Claude/GPT:</strong> 5h còn <strong>${u.claude5hPercent ?? '?'}%</strong> • Tuần còn <strong>${u.claudeWeeklyPercent ?? '?'}%</strong></div>
          `;
        }
        window.fetchSwitchStatus();
      } else if (box) {
        box.textContent = u?.error || data.probe?.error || 'Tài khoản chưa đăng nhập hoặc không lấy được quota.';
      }
    } catch (_) {
      if (box) box.textContent = 'Lỗi kết nối khi kiểm tra hạn mức ACP.';
    }
  };

  window.executeAddOAuth = async function () {
    window.SG.toast('Đang mở trình duyệt đăng nhập Google OAuth...', 'info', 4500);
    try {
      const res = await fetch('/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({})
      });
      const data = await res.json();
      if (res.ok) {
        if (data.isBlockedAntigravity) {
          window.SG.toast(
            `Tài khoản [${data.email}] bị chặn Antigravity — bấm vào cổng trên Switch để chuyển Web Mode.`,
            'error',
            7000
          );
        } else {
          window.SG.toast(`Đăng nhập thành công cổng [${data.email}]`);
        }
        window.closeAddModal();
        window.fetchSwitchStatus();
      } else {
        window.SG.toast(`Lỗi OAuth: ${data.error || 'Không xác định'}`, 'error');
      }
    } catch (_) {
      window.SG.toast('Lỗi kết nối máy chủ khi đăng nhập OAuth', 'error');
    }
  };

  window.executeAddWebAuto = async function () {
    const btn = document.getElementById('btn-web-login');
    const statusDiv = document.getElementById('web-login-status');
    if (btn) btn.disabled = true;
    if (statusDiv) {
      statusDiv.style.display = 'block';
      statusDiv.textContent = 'Đang mở Chrome... Hãy đăng nhập Google trên cửa sổ trình duyệt vừa mở.';
    }
    window.SG.toast('Đang khởi chạy xác thực Google Web Mode...');

    try {
      const res = await fetch('/api/login/web', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({})
      });
      const data = await res.json();
      if (res.ok) {
        window.SG.toast(`${data.message || 'Đăng nhập Web Mode thành công'} (${data.email})`);
        window.closeAddModal();
        window.fetchSwitchStatus();
      } else {
        window.SG.toast(data.error || 'Xác thực Web Mode thất bại', 'error');
      }
    } catch (_) {
      window.SG.toast('Lỗi kết nối server khi đăng nhập Web Mode', 'error');
    } finally {
      if (btn) btn.disabled = false;
      if (statusDiv) statusDiv.style.display = 'none';
    }
  };

  window.executeAddApiKey = async function () {
    const nameEl = document.getElementById('m-key-name');
    const keyEl = document.getElementById('m-key-value');
    const name = nameEl?.value.trim();
    const key = keyEl?.value.trim();
    if (!name || !key) return window.SG.toast('Vui lòng nhập đầy đủ tên cổng và API Key', 'error');

    try {
      const res = await fetch('/api/profiles/apikey', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profile: name, apiKey: key })
      });
      if (res.ok) {
        window.SG.toast(`Đã thêm cổng API Key [${name}]`);
        if (nameEl) nameEl.value = '';
        if (keyEl) keyEl.value = '';
        window.closeAddModal();
        window.fetchSwitchStatus();
      } else {
        const err = await res.json();
        window.SG.toast(err.error || 'Không thể lưu API Key', 'error');
      }
    } catch (_) {
      window.SG.toast('Lỗi kết nối máy chủ', 'error');
    }
  };

  window.executeAddCookie = async function () {
    const nameEl = document.getElementById('m-cookie-name');
    const emailEl = document.getElementById('m-cookie-email');
    const valEl = document.getElementById('m-cookie-value');
    const profile = nameEl?.value.trim();
    const email = emailEl?.value.trim();
    const cookies = valEl?.value.trim();
    if (!profile || !cookies) {
      return window.SG.toast('Vui lòng nhập tên cổng và chuỗi Cookie', 'error');
    }

    try {
      const res = await fetch('/api/profiles/cookie', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profile, email, cookies })
      });
      if (res.ok) {
        window.SG.toast(`Đã thêm cổng Web Cookie [${profile}]`);
        if (nameEl) nameEl.value = '';
        if (emailEl) emailEl.value = '';
        if (valEl) valEl.value = '';
        window.closeAddModal();
        window.fetchSwitchStatus();
      } else {
        const err = await res.json();
        window.SG.toast(err.error || 'Không thể lưu Cookie', 'error');
      }
    } catch (_) {
      window.SG.toast('Lỗi kết nối máy chủ', 'error');
    }
  };

  window.executeAddToken = async function () {
    const nameEl = document.getElementById('m-tok-name');
    const emailEl = document.getElementById('m-tok-email');
    const accessEl = document.getElementById('m-tok-access');
    const refreshEl = document.getElementById('m-tok-refresh');
    const profile = nameEl?.value.trim();
    const email = emailEl?.value.trim();
    const accessToken = accessEl?.value.trim();
    const refreshToken = refreshEl?.value.trim();

    if (!profile || !accessToken) {
      return window.SG.toast('Vui lòng nhập tên cổng và Access Token', 'error');
    }

    try {
      const res = await fetch('/api/profiles/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profile, email, accessToken, refreshToken })
      });
      if (res.ok) {
        window.SG.toast(`Đã lưu cổng Token [${profile}]`);
        if (nameEl) nameEl.value = '';
        if (emailEl) emailEl.value = '';
        if (accessEl) accessEl.value = '';
        if (refreshEl) refreshEl.value = '';
        window.closeAddModal();
        window.fetchSwitchStatus();
      } else {
        const err = await res.json();
        window.SG.toast(err.error || 'Không thể lưu Token', 'error');
      }
    } catch (_) {
      window.SG.toast('Lỗi kết nối máy chủ', 'error');
    }
  };

  /* --- Modal: Upgrade Blocked OAuth to Gemini Web Mode --- */
  window.restoreOauthMode = async function (profile) {
    if (!confirm(`Khôi phục lại transport OAuth/Token gốc cho cổng [${profile}]? (Chỉ dùng sau khi tài khoản đã được kháng nghị / mở khóa)`)) return;
    try {
      const res = await fetch(`/api/profiles/${encodeURIComponent(profile)}/restore-oauth`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        window.SG.toast(data.message || `Đã khôi phục transport gốc cho [${profile}]`);
        window.fetchSwitchStatus();
        if (window.SG.inspectedProfile === profile) renderPortInspector(true);
      } else {
        window.SG.toast(data.error || `Không thể khôi phục transport gốc (HTTP ${res.status})`, 'error');
      }
    } catch (err) {
      window.SG.toast(`Lỗi khôi phục transport gốc: ${err.message}`, 'error');
    }
  };

  window.upgradeToWebMode = function (profile) {
    window.SG.currentUpgradeProfile = profile;
    const titleEl = document.getElementById('web-upgrade-account-title');
    if (titleEl) titleEl.textContent = `Tài khoản: ${profile}`;
    const progress = document.getElementById('auto-web-progress');
    if (progress) progress.style.display = 'none';
    const btn = document.getElementById('btn-start-auto-web');
    if (btn) btn.disabled = false;
    const staleWarning = document.getElementById('web-capture-stale-warning');
    if (staleWarning) staleWarning.style.display = 'none';
    const input = document.getElementById('manual-web-cookie');
    if (input) input.value = '';
    window.openModalById('modal-web-upgrade');
    // Kiểm tra ngay xem có phiên Chrome nào đang mở sẵn không
    fetch('/api/login/web/status')
      .then((r) => r.json())
      .then((st) => {
        if (st && st.active && staleWarning) {
          staleWarning.style.display = 'block';
        }
      })
      .catch(() => {});
  };

  window.closeWebUpgradeModal = function () {
    window.closeModalById('modal-web-upgrade');
    window.SG.currentUpgradeProfile = null;
  };

  window.startAutoWebCapture = async function (forceRestart = false) {
    const profile = window.SG.currentUpgradeProfile;
    if (!profile) return;
    const btn = document.getElementById('btn-start-auto-web');
    const progress = document.getElementById('auto-web-progress');
    const statusText = document.getElementById('auto-web-status-text');
    const staleWarning = document.getElementById('web-capture-stale-warning');
    if (staleWarning) staleWarning.style.display = 'none';
    if (btn) btn.disabled = true;
    if (progress) progress.style.display = 'flex';
    if (statusText) {
      statusText.textContent = forceRestart
        ? 'Đang dọn dẹp tiến trình cũ và mở Chrome an toàn...'
        : 'Đang mở Chrome... Hãy đăng nhập và mở gemini.google.com trên cửa sổ vừa xuất hiện.';
    }

    try {
      const res = await fetch(`/api/profiles/${encodeURIComponent(profile)}/upgrade-web`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ forceRestart })
      });
      const data = await res.json();
      if (res.ok) {
        window.SG.toast(data.message || 'Đã chuyển sang Web Mode thành công');
        window.closeWebUpgradeModal();
        window.fetchSwitchStatus();
        window.runPingSingle(profile);
      } else {
        if (staleWarning && (res.status === 409 || (data.error && (data.error.includes('tiến trình') || data.error.includes('Hết thời gian') || data.error.includes('không an toàn'))))) {
          staleWarning.style.display = 'block';
        }
        if (statusText) statusText.textContent = `Lỗi: ${data.error || 'Không thể chuyển đổi'}`;
        if (btn) btn.disabled = false;
        window.SG.toast(data.error || 'Không thể chuyển đổi Web Mode', 'error');
      }
    } catch (err) {
      if (statusText) statusText.textContent = `Lỗi kết nối: ${err.message}`;
      if (btn) btn.disabled = false;
      window.SG.toast(`Lỗi kết nối: ${err.message}`, 'error');
    }
  };

  window.forceRestartAutoWebCapture = async function () {
    return window.startAutoWebCapture(true);
  };

  window.focusManualWebCookie = function () {
    const input = document.getElementById('manual-web-cookie');
    if (input) {
      input.scrollIntoView({ behavior: 'smooth', block: 'center' });
      input.focus();
    }
  };

  window.cancelActiveWebCapture = async function () {
    try {
      const res = await fetch('/api/login/web/cancel', { method: 'POST' });
      const data = await res.json();
      window.SG.toast(data.message || 'Đã hủy phiên đăng nhập.');
      const btn = document.getElementById('btn-start-auto-web');
      const progress = document.getElementById('auto-web-progress');
      const staleWarning = document.getElementById('web-capture-stale-warning');
      if (btn) btn.disabled = false;
      if (progress) progress.style.display = 'none';
      // BUG-02: Sau khi hủy thành công, ẩn cảnh báo treo tiến trình để UX đúng trạng thái sạch
      if (staleWarning) staleWarning.style.display = 'none';
    } catch (err) {
      window.SG.toast(`Lỗi khi hủy phiên: ${err.message}`, 'error');
    }
  };

  window.submitManualWebCookie = async function () {
    const profile = window.SG.currentUpgradeProfile;
    if (!profile) return;
    const cookieVal = document.getElementById('manual-web-cookie')?.value.trim();
    if (!cookieVal) {
      return window.SG.toast('Vui lòng dán chuỗi Cookie hoặc __Secure-1PSID', 'error');
    }

    window.SG.toast('Đang kiểm tra Cookie và kích hoạt Web Mode...');
    try {
      const res = await fetch(`/api/profiles/${encodeURIComponent(profile)}/set-cookies`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cookies: cookieVal })
      });
      const data = await res.json();
      if (res.ok) {
        window.SG.toast(data.message || 'Đã kích hoạt Web Mode thành công');
        window.closeWebUpgradeModal();
        window.fetchSwitchStatus();
        window.runPingSingle(profile);
      } else {
        window.SG.toast(data.error || 'Cookie không hợp lệ', 'error');
      }
    } catch (err) {
      window.SG.toast(`Lỗi kết nối: ${err.message}`, 'error');
    }
  };

  /* --- Per-Port Device Fingerprint & Dedicated Proxy IP --- */
  window.randomizeDeviceProfileFields = function () {
    const presets = [
      { osType: 'darwin', arch: 'arm64' },
      { osType: 'darwin', arch: 'x64' },
      { osType: 'win32', arch: 'x64' },
      { osType: 'linux', arch: 'x64' },
      { osType: 'linux', arch: 'arm64' }
    ];
    const pick = presets[Math.floor(Math.random() * presets.length)];
    const cl = String(996000000 + Math.floor(Math.random() * 2000000));
    const versions = ['1.3.2', '1.3.3', '1.3.4', '1.3.5'];
    const ver = versions[Math.floor(Math.random() * versions.length)];
    const ua = `antigravity/cli/${ver} (aidev_client; os_type=${pick.osType}; arch=${pick.arch}; cl=${cl}; auth_method=consumer)`;

    const osEl = document.getElementById('dp-os-type');
    const archEl = document.getElementById('dp-arch');
    const clEl = document.getElementById('dp-changelist');
    const uaEl = document.getElementById('dp-user-agent');
    if (osEl) osEl.value = pick.osType;
    if (archEl) archEl.value = pick.arch;
    if (clEl) clEl.value = cl;
    if (uaEl) uaEl.value = ua;
    window.markInspectorDirty();
    window.SG.toast(`Đã sinh ngẫu nhiên thiết bị (${pick.osType}/${pick.arch} · CL ${cl}) — bấm Lưu để áp dụng`);
  };

  window.savePortDeviceProfile = async function (profile) {
    const btn = document.getElementById('btn-save-device-profile');
    const osType = document.getElementById('dp-os-type')?.value || 'darwin';
    const arch = document.getElementById('dp-arch')?.value || 'arm64';
    const changelist = document.getElementById('dp-changelist')?.value.trim() || '';
    const userAgent = document.getElementById('dp-user-agent')?.value.trim() || '';
    const proxyUrl = document.getElementById('dp-proxy-url')?.value.trim() || '';

    if (btn) btn.disabled = true;
    try {
      const res = await fetch(`/api/profiles/${encodeURIComponent(profile)}/device`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ osType, arch, changelist, userAgent, proxyUrl })
      });
      const data = await res.json();
      if (res.ok) {
        inspectorDirtyForProfile = null;
        window.SG.toast(
          proxyUrl
            ? `✓ Đã lưu thiết bị (${osType}/${arch}) & Proxy IP riêng cho [${profile}]`
            : `✓ Đã lưu thiết bị (${osType}/${arch}) cho [${profile}]`
        );
        await window.fetchSwitchStatus();
        renderPortInspector(true);
      } else {
        window.SG.toast(data.error || 'Không thể lưu cấu hình thiết bị', 'error');
      }
    } catch (err) {
      window.SG.toast(`Lỗi kết nối: ${err.message}`, 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  };

  window.testPortDeviceProxy = async function (profile) {
    const btn = document.getElementById('btn-test-port-proxy');
    const box = document.getElementById('dp-proxy-test-result');
    const proxyUrl = document.getElementById('dp-proxy-url')?.value.trim() || '';
    window.markInspectorDirty();

    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Đang kiểm tra...';
    }
    if (box) {
      box.style.display = 'block';
      box.style.background = 'rgba(59, 130, 246, 0.1)';
      box.style.color = 'var(--text-secondary)';
      box.textContent = proxyUrl ? 'Đang kiểm tra IP đầu ra qua Proxy...' : 'Đang kiểm tra IP công cộng mặc định...';
    }

    try {
      const res = await fetch(`/api/profiles/${encodeURIComponent(profile)}/device/test-proxy`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ proxyUrl })
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        if (box) {
          box.style.background = 'rgba(16, 185, 129, 0.12)';
          box.style.color = '#10b981';
          box.textContent = `✓ Kết nối OK (${data.latencyMs}ms) · IP đầu ra: ${data.publicIp}${data.viaProxy ? ' (Qua Proxy riêng)' : ' (IP máy chủ)'}`;
        }
        window.SG.toast(`IP đầu ra: ${data.publicIp} (${data.latencyMs}ms)`);
      } else {
        if (box) {
          box.style.background = 'rgba(239, 68, 68, 0.12)';
          box.style.color = '#ef4444';
          box.textContent = `✕ Lỗi Proxy: ${data.error || 'Không kết nối được'}`;
        }
        window.SG.toast(`Lỗi Proxy: ${data.error || 'Không kết nối được'}`, 'error');
      }
    } catch (err) {
      if (box) {
        box.style.background = 'rgba(239, 68, 68, 0.12)';
        box.style.color = '#ef4444';
        box.textContent = `✕ Lỗi kết nối: ${err.message}`;
      }
      window.SG.toast(`Lỗi kết nối: ${err.message}`, 'error');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = '🌐 Test IP Proxy Hiện Tại';
      }
    }
  };

  window.autoAssignFreeProxyForPort = async function (profile) {
    const btn = document.getElementById('btn-auto-free-proxy');
    const box = document.getElementById('dp-proxy-test-result');
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Đang tìm Proxy...';
    }
    if (box) {
      box.style.display = 'block';
      box.style.background = 'rgba(59, 130, 246, 0.1)';
      box.style.color = 'var(--text-secondary)';
      box.textContent = 'Đang tự động quét & kiểm tra Free Proxy sống chưa trùng lặp...';
    }
    try {
      const res = await fetch(`/api/profiles/${encodeURIComponent(profile)}/device/auto-proxy`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ forceNew: true })
      });
      const data = await res.json();
      if (res.ok && data.success && data.deviceProfile?.proxyUrl) {
        inspectorDirtyForProfile = null;
        window.SG.toast(`✓ Đã tự gán Free Proxy: ${data.deviceProfile.proxyUrl}`);
        await window.fetchSwitchStatus();
        renderPortInspector(true);
      } else {
        if (box) {
          box.style.background = 'rgba(239, 68, 68, 0.12)';
          box.style.color = '#ef4444';
          box.textContent = 'Chưa tìm được Free Proxy sống lúc này, vui lòng thử lại sau vài giây.';
        }
        window.SG.toast('Chưa tìm được Free Proxy sống lúc này', 'error');
      }
    } catch (err) {
      window.SG.toast(`Lỗi kết nối: ${err.message}`, 'error');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = '⚡ Tự Tìm Free Proxy';
      }
    }
  };

  /* --- Reset All Banned Ports & Clear Cooldowns --- */
  window.resetAllBannedPorts = async function () {
    const btn = document.getElementById('btn-reset-bans');
    if (btn) btn.disabled = true;
    try {
      window.SG.toast('Đang khôi phục tất cả cổng...');
      const res = await fetch('/api/rotator/reset-bans', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
      });
      const data = await res.json();
      if (res.ok) {
        window.SG.toast(`✓ Đã khôi phục thành công ${data.unbanned?.length || 0} cổng!`);
        await window.fetchSwitchStatus();
      } else {
        window.SG.toast(`Lỗi: ${data.error || 'Không thể khôi phục cổng'}`, 'error');
      }
    } catch (err) {
      window.SG.toast(`Lỗi kết nối: ${err.message}`, 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  };

  /* --- Auto-Model Fallback on 429 Quota Exhaustion --- */
  window.toggleAutoFallback = async function () {
    const btn = document.getElementById('btn-auto-fallback');
    const isCurrentlyOn = btn ? btn.textContent.includes('BẬT') : true;
    const nextState = !isCurrentlyOn;
    try {
      const res = await fetch('/api/settings/fallback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: nextState })
      });
      if (res.ok) {
        window.SG.toast(`Đã ${nextState ? 'BẬT' : 'TẮT'} tự động chuyển Model khi hết Quota`);
        updateAutoFallbackUI(nextState);
      }
    } catch (err) {
      window.SG.toast(`Lỗi: ${err.message}`, 'error');
    }
  };

  function updateAutoFallbackUI(enabled) {
    const btn = document.getElementById('btn-auto-fallback');
    if (!btn) return;
    if (enabled) {
      btn.innerHTML = `<span id="badge-auto-fallback-dot" style="display:inline-block; width:7px; height:7px; border-radius:50%; background:#10b981; margin-right:4px;"></span>Auto-Fallback: BẬT`;
      btn.classList.remove('btn-ghost');
    } else {
      btn.innerHTML = `<span id="badge-auto-fallback-dot" style="display:inline-block; width:7px; height:7px; border-radius:50%; background:#ef4444; margin-right:4px;"></span>Auto-Fallback: TẮT`;
      btn.classList.add('btn-ghost');
    }
  }
})();
