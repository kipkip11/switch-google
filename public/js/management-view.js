/* ==========================================================================
   Switch Google — Model Combos, Virtual API Keys, MITM Integration & System
   ========================================================================== */

(function () {
  const AVAILABLE_MODELS = [
    {
      group: '🛡 Google Official API Key (An Toàn Tuyệt Đối)',
      models: [
        { id: 'google_official::gemini-2.5-pro', label: 'google_official::gemini-2.5-pro (Gemini 2.5 Pro - Official API)' },
        { id: 'google_official::gemini-2.5-flash', label: 'google_official::gemini-2.5-flash (Gemini 2.5 Flash - Official API)' },
        { id: 'google_official::gemini-2.5-flash-lite', label: 'google_official::gemini-2.5-flash-lite (Gemini 2.5 Flash Lite - Official API)' }
      ]
    },
    {
      group: 'Google Gemini & Argon (CloudCode)',
      models: [
        { id: 'gemini-4-neon-high', label: 'gemini-4-neon-high (Gemini 4 Neon High - Tư duy sâu)' },
        { id: 'gemini-4-neon-medium', label: 'gemini-4-neon-medium (Gemini 4 Neon Medium)' },
        { id: 'gemini-4-hydrogen-high', label: 'gemini-4-hydrogen-high (Gemini 4 Hydrogen High)' },
        { id: 'gemini-4-carbon-high', label: 'gemini-4-carbon-high (Gemini 4 Carbon High)' },
        { id: 'gemini-3-flash', label: 'gemini-3-flash (Gemini 3 Flash - Siêu Tốc)' },
        { id: 'gemini-3.5-flash-lite', label: 'gemini-3.5-flash-lite (Flash Lite Nhẹ & Nhanh)' },
        { id: 'gemini-2.5-pro', label: 'gemini-2.5-pro' },
        { id: 'gemini-2.5-flash', label: 'gemini-2.5-flash' },
        { id: 'gemini-1.5-pro', label: 'gemini-1.5-pro' },
        { id: 'gemini-1.5-flash', label: 'gemini-1.5-flash' }
      ]
    },
    {
      group: 'Anthropic Claude (CloudCode)',
      models: [
        { id: 'claude-sonnet-5-5-high', label: 'claude-sonnet-5-5-high (Sonnet 5.5 High)' },
        { id: 'claude-3-7-sonnet', label: 'claude-3-7-sonnet (Claude 3.7 Pro)' },
        { id: 'claude-3-7-sonnet-thinking', label: 'claude-3-7-sonnet-thinking' },
        { id: 'claude-3-5-sonnet', label: 'claude-3-5-sonnet' }
      ]
    }
  ];

  function getModelPickerOptionsHtml(placeholder = '-- Chọn model thêm vào --') {
    const esc = window.SG.escapeHtml;
    let html = `<option value="">${esc(placeholder)}</option>`;
    AVAILABLE_MODELS.forEach((grp) => {
      html += `<optgroup label="${esc(grp.group)}">`;
      grp.models.forEach((m) => {
        html += `<option value="${esc(m.id)}">${esc(m.label)}</option>`;
      });
      html += `</optgroup>`;
    });
    html += `<option value="__custom__">+ Nhập model tùy chỉnh...</option>`;
    return html;
  }

  /* ========================================================================
     MODEL COMBOS
     ======================================================================== */
  function syncCombosToMitmSelect(combosList, preferredValue) {
    const combosOptGroup = document.getElementById('mitm-model-combos-optgroup');
    const modelSelect = document.getElementById('mitm-model-select');
    if (!combosOptGroup) return;

    const list = Array.isArray(combosList) ? combosList : [];
    const esc = window.SG?.escapeHtml || ((s) => String(s || ''));
    const prevValue = preferredValue || (window.SG?.mitmInfo?.directLinkModel) || (modelSelect ? modelSelect.value : '');

    if (list.length === 0) {
      combosOptGroup.innerHTML = '<option disabled>Chưa có Model Combo nào</option>';
    } else {
      combosOptGroup.innerHTML = list
        .map((c) => `<option value="combo:${esc(c.id)}">📦 Combo: ${esc(c.name)} (${esc(c.strategy)})</option>`)
        .join('');
    }

    if (modelSelect && prevValue) {
      modelSelect.value = prevValue;
    }
  }

  window.fetchCombos = async function () {
    try {
      // 1. Nạp danh sách model từ /api/models/available trước khi render
      await loadAvailableExternalModels();

      const res = await fetch('/api/combos');
      if (!res.ok) return;
      const data = await res.json();
      const combosList = data.combos || [];
      if (window.SG) window.SG.cachedCombosList = combosList;
      window.SG_ALL_COMBOS = combosList;
      renderCombosDeck(combosList);
      syncCombosToMitmSelect(combosList);
    } catch (_) { }
  };

  async function loadAvailableExternalModels() {
    try {
      const res = await fetch('/api/models/available');
      if (!res.ok) return;
      const data = await res.json();
      const extModels = data.external || [];
      const agyModels = data.agy || [];

      // Cập nhật nhóm Antigravity ACP Chính Chủ (Kiểu T3 Code) vào dropdown / picker
      const agyGroupIdx = AVAILABLE_MODELS.findIndex((g) => g.group.includes('Antigravity ACP'));
      if (agyModels.length > 0) {
        const agyGroup = {
          group: '⚡ Antigravity ACP Chính Chủ (Kiểu T3 Code - Ổn Định)',
          models: agyModels.map((id) => ({
            id,
            label: `${id.replace(/^agy::/i, '')} [Antigravity ACP]`
          }))
        };
        if (agyGroupIdx >= 0) {
          AVAILABLE_MODELS[agyGroupIdx] = agyGroup;
        } else {
          AVAILABLE_MODELS.unshift(agyGroup);
        }
      } else if (agyGroupIdx >= 0) {
        AVAILABLE_MODELS.splice(agyGroupIdx, 1);
      }

      // Cập nhật vào mảng AVAILABLE_MODELS cho dropdown / picker (đưa Dịch Vụ AI Mở Rộng lên đầu)
      const extGroupIdx = AVAILABLE_MODELS.findIndex(g => g.group.includes('Dịch Vụ AI Mở Rộng') || g.group.includes('AI Mở Rộng'));
      if (extModels.length > 0) {
        const newGroup = {
          group: '🌐 Dịch Vụ AI Mở Rộng & Dự Phòng (An Toàn)',
          models: extModels.map(m => ({
            id: m.qualifiedId || m.id,
            label: `${m.rawModel || m.id} [${m.providerName}${m.isFree ? ' - Free' : ''}]`
          }))
        };
        if (extGroupIdx >= 0) {
          AVAILABLE_MODELS[extGroupIdx] = newGroup;
        } else {
          AVAILABLE_MODELS.unshift(newGroup);
        }
      } else if (extGroupIdx >= 0) {
        AVAILABLE_MODELS.splice(extGroupIdx, 1);
      }

      // Ẩn/hiện badge trạng thái Google Official API Key trong picker để người dùng biết trước khi thêm
      const hasOfficialApiKey = Boolean(data.hasOfficialApiKey);
      const googleOfficialGroup = AVAILABLE_MODELS.find((g) => g.group.includes('Google Official API Key'));
      if (googleOfficialGroup) {
        googleOfficialGroup.group = hasOfficialApiKey
          ? '🛡 Google Official API Key (An Toàn Tuyệt Đối)'
          : '🛡 Google Official API Key (Cần thêm cổng API Key trước)';
      }

      // Render danh sách chip cho khối tạo Combo nhanh phía trên (gộp cả ACP + External)
      const agyChipItems = agyModels.map((id) => ({
        qualifiedId: id,
        rawModel: id.replace(/^agy::/i, ''),
        providerId: 'agy',
        providerName: 'Antigravity ACP (T3 Code)'
      }));
      renderExternalModelChips([...agyChipItems, ...extModels]);
    } catch (_) {}
  }

  function renderExternalModelChips(extModels) {
    const rowEl = document.getElementById('external-models-chips-row');
    const container = document.getElementById('external-models-chips-container');
    if (!rowEl || !container) return;

    if (!extModels || extModels.length === 0) {
      rowEl.style.display = 'none';
      container.innerHTML = '';
      return;
    }

    const esc = window.SG?.escapeHtml || ((s) => String(s || ''));
    rowEl.style.display = 'flex';
    container.innerHTML = extModels
      .map((m) => {
        const val = m.qualifiedId || m.id;
        const display = m.rawModel ? `${m.providerId}::${m.rawModel}` : val;
        return `
          <span class="model-toggle-chip" onclick="toggleModelChip(this)" title="${esc(m.providerName)}">
            <span>${esc(display)}</span>
            <input type="checkbox" value="${esc(val)}" class="combo-box" hidden />
          </span>
        `;
      })
      .join('');
  }

  function getModelTagColor(model) {
    if (!model) return 'var(--brand)';
    const m = model.toLowerCase();
    if (m.includes('claude')) return '#c084fc';
    if (m.includes('flash')) return '#38bdf8';
    if (m.includes('argon') || m.includes('pro')) return '#fbbf24';
    if (m.includes('gpt')) return '#34d399';
    if (m.includes('deepseek')) return '#818cf8';
    return 'var(--brand)';
  }

  // Trạng thái chế độ "Chọn nhiều" theo từng combo: comboId -> Set(model đã chọn)
  const comboBulkState = new Map();

  function renderCombosDeck(combos) {
    const deck = document.getElementById('combos-grid-deck');
    if (!deck) return;
    if (!combos || combos.length === 0) {
      deck.innerHTML = `<div style="grid-column: 1 / -1; padding: 24px; text-align: center; color: var(--text-muted); border: 1px dashed var(--border-default); border-radius: var(--radius-md);">Chưa có Model Combo nào. Dùng khối tạo nhanh phía trên hoặc chọn một Preset.</div>`;
      return;
    }

    const esc = window.SG.escapeHtml;
    deck.innerHTML = combos
      .map((c) => {
        const safeId = window.SG.encodeArg(c.id);
        const safeName = window.SG.encodeArg(c.name);
        const isSystemActive = Boolean(c.isActive);
        const isStickyPinning = c.stickyPinning !== false;
        const activeModelName = c.activeModel || (c.models && c.models.length > 0 ? c.models[0] : null);
        const diagMap = new Map((c.modelDiagnostics || []).map((d) => [d.model, d]));
        const bulkSelection = comboBulkState.get(c.id) || null;
        const isBulkMode = Boolean(bulkSelection);

        const modelsHtml = (c.models || [])
          .map((m) => {
            const isSelected = m === activeModelName;
            const safeM = window.SG.encodeArg(m);
            const mColor = getModelTagColor(m);
            const diag = diagMap.get(m);
            let routeBadge = '';
            if (diag) {
              if (diag.route === 'agy_acp') {
                routeBadge = `<span class="badge badge-success" style="font-size: 0.62rem; padding: 1px 5px;" title="${esc(diag.providerName)}">⚡ ACP Chính Chủ</span>`;
              } else if (diag.safeOfficial) {
                routeBadge = `<span class="badge badge-success" style="font-size: 0.62rem; padding: 1px 5px;" title="${esc(diag.providerName)}">🌐 ${esc(diag.providerId || 'Official')}</span>`;
              } else if (diag.route === 'provider_disabled') {
                const disabledLabel =
                  diag.providerId === 'google_official'
                    ? '⚠ CHƯA CÓ API KEY'
                    : diag.providerId === 'agy'
                      ? '⚠ CHƯA CÀI AGY'
                      : '⚠ TẮT PROVIDER';
                routeBadge = `<span class="badge badge-danger" style="font-size: 0.62rem; padding: 1px 5px;" title="${esc(diag.providerName)}">${disabledLabel}</span>`;
              } else {
                routeBadge = `<span class="badge badge-neutral" style="font-size: 0.62rem; padding: 1px 5px;" title="${esc(diag.providerName)}">Google</span>`;
              }
            }

            if (isBulkMode) {
              const isChecked = bulkSelection.has(m);
              return `
              <label class="combo-model-row bulk-mode ${isChecked ? 'bulk-checked' : ''}">
                <div class="combo-model-meta" style="flex-wrap: wrap; gap: 5px;">
                  <input type="checkbox" class="combo-bulk-checkbox" data-bulk-combo="${esc(c.id)}" data-model="${esc(m)}" ${isChecked ? 'checked' : ''} onchange="toggleComboBulkItem(decodeURIComponent('${safeId}'), decodeURIComponent('${safeM}'), this.checked)" />
                  <span class="combo-model-name" style="color: ${isSelected ? mColor : 'var(--text-primary)'}; font-weight: ${isSelected ? '700' : '500'};">${esc(m)}</span>
                  ${routeBadge}
                  ${isSelected ? `<span class="badge badge-success" style="font-size: 0.65rem; padding: 2px 6px;">✓ ĐANG DÙNG</span>` : ''}
                </div>
              </label>
            `;
            }

            return `
              <div class="combo-model-row ${isSelected ? 'active-model-row' : ''}" onclick="selectModelInCombo(decodeURIComponent('${safeId}'), decodeURIComponent('${safeM}'))" title="Bấm để chọn sử dụng model này">
                <div class="combo-model-meta" style="flex-wrap: wrap; gap: 5px;">
                  <span class="combo-radio-indicator ${isSelected ? 'checked' : ''}"></span>
                  <span class="combo-model-name" style="color: ${isSelected ? mColor : 'var(--text-primary)'}; font-weight: ${isSelected ? '700' : '500'};">${esc(m)}</span>
                  ${routeBadge}
                  ${isSelected ? `<span class="badge badge-success" style="font-size: 0.65rem; padding: 2px 6px;">✓ ĐANG DÙNG</span>` : `<span class="combo-select-prompt">Bấm chọn</span>`}
                </div>
                <button class="model-chip-remove" onclick="event.stopPropagation(); removeModelFromCombo(decodeURIComponent('${safeId}'), decodeURIComponent('${safeM}'))" aria-label="Xóa ${esc(m)}" title="Xóa model khỏi combo">×</button>
              </div>
            `;
          })
          .join('');

        return `
          <div class="combo-card ${isSystemActive ? 'active-system-combo' : ''}">
            <div style="display: flex; align-items: flex-start; justify-content: space-between; gap: 8px;">
              <div>
                <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
                  <strong style="font-size: 1rem; color: var(--text-primary);">${esc(c.name)}</strong>
                  ${isSystemActive ? `<span class="badge badge-success" style="font-weight: 700;">⚡ HỆ THỐNG ĐANG DÙNG</span>` : ''}
                  ${isStickyPinning ? `<span class="badge badge-neutral" style="font-size: 0.68rem;" title="Ghim 1 model xuyên suốt phiên hội thoại/tool để giữ KV-Cache">📌 STICKY KV</span>` : ''}
                </div>
                <div style="font-size: 0.72rem; color: var(--text-muted); margin-top: 3px;">
                  Model đang chọn: <strong style="color: ${getModelTagColor(activeModelName)}; font-family: var(--font-mono);">${esc(activeModelName || 'Chưa chọn')}</strong>
                </div>
              </div>
              <div style="display: flex; align-items: center; gap: 6px;">
                <span class="badge ${c.strategy === 'smart-routing' ? 'badge-primary' : 'badge-neutral'}">${esc(c.strategy === 'smart-routing' ? 'THÔNG MINH' : c.strategy === 'round-robin' ? 'XOAY VÒNG' : 'DỰ PHÒNG')}</span>
                <button class="btn btn-xs" onclick="openEditComboModal(decodeURIComponent('${safeId}'))">Sửa</button>
              </div>
            </div>

            <div class="combo-models-section">
              <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px; gap: 6px;">
                <span style="font-size: 0.75rem; font-weight: 600; color: var(--text-secondary);">Model Trong Combo (${(c.models || []).length}):</span>
                ${(c.models || []).length > 1
                  ? `<button type="button" class="btn btn-xs ${isBulkMode ? 'btn-primary' : ''}" aria-pressed="${isBulkMode}" onclick="toggleComboBulkMode(decodeURIComponent('${safeId}'))">${isBulkMode ? 'Xong' : '☑ Chọn nhiều'}</button>`
                  : `<span style="font-size: 0.7rem; color: var(--text-muted);">Bấm model để chọn dùng</span>`}
              </div>
              ${isBulkMode ? `
              <div class="combo-bulk-toolbar" role="toolbar" aria-label="Thao tác hàng loạt cho ${esc(c.name)}">
                <button type="button" class="btn btn-xs" onclick="comboBulkSelectAll(decodeURIComponent('${safeId}'), true)">Chọn tất cả</button>
                <button type="button" class="btn btn-xs" onclick="comboBulkSelectAll(decodeURIComponent('${safeId}'), false)">Bỏ chọn</button>
                <button type="button" class="btn btn-xs" onclick="bulkRemoveComboModels(decodeURIComponent('${safeId}'), 'keep-active')" title="Xóa tất cả, chỉ giữ lại model đang dùng">Chỉ giữ model đang dùng</button>
                <button type="button" class="btn btn-danger btn-xs" id="combo-bulk-delete-${esc(c.id)}" ${bulkSelection.size === 0 ? 'disabled' : ''} onclick="bulkRemoveComboModels(decodeURIComponent('${safeId}'), 'selected')">Xóa đã chọn (<span id="combo-bulk-count-${esc(c.id)}">${bulkSelection.size}</span>)</button>
              </div>` : ''}
              <div class="combo-model-list">
                ${modelsHtml || '<div style="padding: 10px; text-align: center; color: var(--text-muted); font-size: 0.75rem;">Chưa có model nào. Thêm model bên dưới.</div>'}
              </div>
            </div>

            <div style="display: flex; gap: 6px; align-items: center;">
              <button type="button" class="btn btn-primary btn-sm" style="flex: 1;" onclick="openModelPicker(decodeURIComponent('${safeId}'))">＋ Thêm model (chọn nhiều / dán danh sách)</button>
            </div>

            <div style="display: flex; gap: 8px; padding-top: 10px; margin-top: auto; border-top: 1px solid var(--border-subtle); align-items: center;">
              <button class="btn ${isSystemActive ? 'btn-ghost' : 'btn-primary'} btn-sm" style="flex: 1.2;" onclick="toggleActivateCombo(decodeURIComponent('${safeId}'), ${!isSystemActive})">
                ${isSystemActive ? 'Tắt Kích Hoạt' : '⚡ Kích Hoạt Hệ Thống'}
              </button>
              <button class="btn btn-sm" onclick="copyPlain(decodeURIComponent('${safeName}'))" title="Sao chép tên combo">Copy tên</button>
              <button class="btn btn-danger btn-sm" onclick="removeCombo(decodeURIComponent('${safeId}'))">Xóa</button>
            </div>
          </div>
        `;
      })
      .join('');
  }

  window.selectModelInCombo = async function (comboId, model) {
    try {
      const res = await fetch(`/api/combos/${encodeURIComponent(comboId)}/select-model`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model })
      });
      if (res.ok) {
        window.SG.toast(`✓ Đã chọn sử dụng model [${model}]`);
        window.fetchCombos();
        // Đồng bộ ngay nhãn model trên Switch LCM & Topology Hub
        const lcmModelEl = document.getElementById('lcm-model-name');
        const topoModelBadge = document.getElementById('topo-active-model-badge');
        if (lcmModelEl) lcmModelEl.textContent = model;
        if (topoModelBadge) topoModelBadge.textContent = model;
      } else {
        const err = await res.json();
        window.SG.toast(err.error || 'Không thể chọn model', 'error');
      }
    } catch (err) {
      window.SG.toast(`Lỗi kết nối: ${err.message}`, 'error');
    }
  };

  window.toggleActivateCombo = async function (comboId, active) {
    try {
      const res = await fetch(`/api/combos/${encodeURIComponent(comboId)}/activate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ active })
      });
      if (res.ok) {
        window.SG.toast(active ? '⚡ Đã kích hoạt Combo cho Antigravity IDE & Gateway!' : 'Đã tắt kích hoạt Combo');
        window.fetchCombos();
      } else {
        const err = await res.json();
        window.SG.toast(err.error || 'Không thể đổi trạng thái combo', 'error');
      }
    } catch (err) {
      window.SG.toast(`Lỗi kết nối: ${err.message}`, 'error');
    }
  };

  window.toggleModelChip = function (chipEl) {
    const cb = chipEl.querySelector('.combo-box');
    if (!cb) return;
    cb.checked = !cb.checked;
    chipEl.classList.toggle('active', cb.checked);
  };

  window.applySmartPreset = function (presetKey) {
    const titleInput = document.getElementById('combo-title');
    const modeSelect = document.getElementById('combo-mode');
    const strictEl = document.getElementById('combo-strict-official');
    const stickyEl = document.getElementById('combo-sticky-pinning');
    const chips = document.querySelectorAll('.model-toggle-chip');
    chips.forEach((chip) => {
      const cb = chip.querySelector('.combo-box');
      if (cb) cb.checked = false;
      chip.classList.remove('active');
    });

    let targetModels = [];
    if (presetKey === 'safe-official') {
      if (titleInput) titleInput.value = 'Safe Official Agent';
      if (modeSelect) modeSelect.value = 'smart-routing';
      if (strictEl) strictEl.checked = true;
      if (stickyEl) stickyEl.checked = true;
      const extBoxes = Array.from(document.querySelectorAll('#external-models-chips-container .combo-box')).map((el) => el.value);
      targetModels = extBoxes.length > 0
        ? extBoxes.slice(0, 6)
        : ['google_official::gemini-2.5-pro', 'google_official::gemini-2.5-flash'];
    } else if (presetKey === 'smart-pro') {
      if (titleInput) titleInput.value = 'Smart Coder';
      if (modeSelect) modeSelect.value = 'smart-routing';
      if (strictEl) strictEl.checked = false;
      if (stickyEl) stickyEl.checked = true;
      targetModels = ['gemini-4-neon-high', 'gemini-4-hydrogen-high', 'gemini-3-flash', 'claude-sonnet-5-5-high'];
    } else if (presetKey === 'fast-pro') {
      if (titleInput) titleInput.value = 'Pro Fast';
      if (modeSelect) modeSelect.value = 'fallback';
      if (strictEl) strictEl.checked = false;
      if (stickyEl) stickyEl.checked = true;
      targetModels = ['gemini-3-flash', 'gemini-3.5-flash-lite', 'gemini-2.5-flash'];
    } else if (presetKey === 'claude') {
      if (titleInput) titleInput.value = 'Claude Chain';
      if (modeSelect) modeSelect.value = 'smart-routing';
      if (strictEl) strictEl.checked = false;
      if (stickyEl) stickyEl.checked = true;
      targetModels = ['claude-sonnet-5-5-high', 'claude-3-7-sonnet', 'gemini-4-neon-high', 'gemini-4-carbon-high'];
    }

    chips.forEach((chip) => {
      const cb = chip.querySelector('.combo-box');
      if (cb && targetModels.includes(cb.value)) {
        cb.checked = true;
        chip.classList.add('active');
      }
    });
    window.SG.toast(`Đã áp dụng Preset: ${titleInput?.value || presetKey}`);
  };

  window.submitCreateCombo = async function () {
    const nameEl = document.getElementById('combo-title');
    const modeEl = document.getElementById('combo-mode');
    const stickyEl = document.getElementById('combo-sticky-pinning');
    const name = nameEl?.value.trim();
    const strategy = modeEl?.value || 'fallback';
    const strictOfficialOnly = false;
    const stickyPinning = stickyEl ? Boolean(stickyEl.checked) : true;
    const checked = Array.from(document.querySelectorAll('.combo-box:checked')).map((el) => el.value);

    if (!name || checked.length === 0) {
      return window.SG.toast('Vui lòng nhập tên Combo và chọn ít nhất 1 model', 'error');
    }

    try {
      const res = await fetch('/api/combos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, strategy, models: checked, strictOfficialOnly, stickyPinning })
      });
      if (res.ok) {
        window.SG.toast(`Đã lưu Model Combo [${name}]`);
        if (nameEl) nameEl.value = '';
        window.fetchCombos();
      } else {
        const err = await res.json();
        window.SG.toast(err.error || 'Không thể tạo combo', 'error');
      }
    } catch (_) {
      window.SG.toast('Lỗi kết nối máy chủ', 'error');
    }
  };

  window.handleComboModelSelectChange = function (comboId, selectEl) {
    const customRow = document.getElementById(`custom-model-row-${comboId}`);
    if (!customRow) return;
    if (selectEl.value === '__custom__') {
      customRow.style.display = 'flex';
      document.getElementById(`input-custom-model-${comboId}`)?.focus();
    } else {
      customRow.style.display = 'none';
    }
  };

  window.submitAddModelFromSelect = async function (comboId) {
    const select = document.getElementById(`select-add-model-${comboId}`);
    if (!select) return;
    const model = select.value.trim();
    if (!model) return window.SG.toast('Vui lòng chọn một model', 'error');
    if (model === '__custom__') return window.submitCustomModel(comboId);
    await executeAddModelApi(comboId, model);
    select.value = '';
  };

  window.submitCustomModel = async function (comboId) {
    const input = document.getElementById(`input-custom-model-${comboId}`);
    const model = input?.value.trim();
    if (!model) return window.SG.toast('Vui lòng nhập tên model tùy chỉnh', 'error');
    await executeAddModelApi(comboId, model);
    if (input) input.value = '';
    const customRow = document.getElementById(`custom-model-row-${comboId}`);
    if (customRow) customRow.style.display = 'none';
    const select = document.getElementById(`select-add-model-${comboId}`);
    if (select) select.value = '';
  };

  async function executeAddModelApi(comboId, model) {
    try {
      const res = await fetch(`/api/combos/${encodeURIComponent(comboId)}/models`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model })
      });
      if (res.ok) {
        window.SG.toast(`Đã thêm [${model}] vào combo`);
        window.fetchCombos();
      } else {
        const err = await res.json();
        window.SG.toast(err.error || 'Không thể thêm model', 'error');
      }
    } catch (err) {
      window.SG.toast(`Lỗi kết nối: ${err.message}`, 'error');
    }
  }

  // Xóa nhanh 1 model: không hỏi confirm(), thay bằng nút "Hoàn tác" (HIG: alerts.md › Best practices)
  window.removeModelFromCombo = async function (comboId, model) {
    const combo = getCachedCombo(comboId);
    if (!combo) return;
    const prevModels = [...(combo.models || [])];
    const prevActive = combo.activeModel;
    const next = prevModels.filter((m) => m !== model);
    if (next.length === 0) {
      window.SG.toast('Combo phải còn ít nhất 1 model. Dùng nút "Xóa" của Combo nếu muốn xóa cả Combo.', 'error');
      return;
    }
    const ok = await persistComboModels(comboId, next);
    if (ok) {
      showUndoToast(`Đã xóa [${model}] khỏi [${combo.name}]`, () =>
        persistComboModels(comboId, prevModels, { restoreActiveModel: prevActive, silent: true })
      );
    }
  };

  /* ========================================================================
     BULK EDIT: Chọn nhiều, xóa hàng loạt, thêm nhiều model, hoàn tác
     ======================================================================== */
  function getCachedCombo(comboId) {
    return (window.SG.cachedCombosList || []).find((c) => c.id === comboId) || null;
  }

  function normalizeModelList(list) {
    const seen = new Set();
    const out = [];
    for (const raw of list || []) {
      const m = String(raw || '').trim();
      if (m && !seen.has(m)) {
        seen.add(m);
        out.push(m);
      }
    }
    return out;
  }

  // Tách danh sách model dán vào (phân cách bằng xuống dòng, dấu phẩy hoặc chấm phẩy), tự bỏ trùng
  function parsePastedModelList(text) {
    return normalizeModelList(String(text || '').split(/[\n,;]+/));
  }
  if (window.SG) window.SG.parsePastedModelList = parsePastedModelList;

  function showUndoToast(message, onUndo, duration = 6000) {
    const container = document.getElementById('toast-container');
    if (!container) {
      window.SG.toast(message);
      return;
    }
    const item = document.createElement('div');
    item.className = 'toast-item toast-with-action';
    item.setAttribute('role', 'status');
    const text = document.createElement('span');
    text.textContent = message;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'toast-action-btn';
    btn.textContent = 'Hoàn tác';
    let used = false;
    const dismiss = () => {
      if (!item.isConnected) return;
      item.style.opacity = '0';
      item.style.transition = 'opacity 0.2s ease';
      setTimeout(() => item.remove(), 220);
    };
    btn.addEventListener('click', async () => {
      if (used) return;
      used = true;
      btn.disabled = true;
      dismiss();
      const ok = await onUndo();
      if (ok) window.SG.toast('Đã hoàn tác thay đổi');
    });
    item.append(text, btn);
    container.appendChild(item);
    setTimeout(dismiss, duration);
  }

  // Lưu toàn bộ danh sách model của combo trong 1 request PUT duy nhất
  async function persistComboModels(comboId, models, opts = {}) {
    const combo = getCachedCombo(comboId);
    if (!combo) {
      window.SG.toast('Không tìm thấy Model Combo', 'error');
      return false;
    }
    const clean = normalizeModelList(models);
    if (clean.length === 0) {
      window.SG.toast('Combo phải có ít nhất 1 model', 'error');
      return false;
    }
    try {
      const res = await fetch(`/api/combos/${encodeURIComponent(comboId)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: combo.name,
          strategy: combo.strategy,
          models: clean,
          strictOfficialOnly: Boolean(combo.strictOfficialOnly),
          stickyPinning: combo.stickyPinning !== false
        })
      });
      if (!res.ok) {
        let msg = 'Không thể lưu danh sách model';
        try {
          msg = (await res.json()).error || msg;
        } catch (_) {}
        window.SG.toast(msg, 'error');
        return false;
      }
      if (opts.restoreActiveModel && clean.includes(opts.restoreActiveModel)) {
        await fetch(`/api/combos/${encodeURIComponent(comboId)}/select-model`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: opts.restoreActiveModel })
        }).catch(() => {});
      }
      await window.fetchCombos();
      return true;
    } catch (err) {
      window.SG.toast(`Lỗi kết nối: ${err.message}`, 'error');
      return false;
    }
  }

  function updateComboBulkToolbar(comboId) {
    const sel = comboBulkState.get(comboId);
    const countEl = document.getElementById(`combo-bulk-count-${comboId}`);
    const delBtn = document.getElementById(`combo-bulk-delete-${comboId}`);
    if (countEl) countEl.textContent = String(sel ? sel.size : 0);
    if (delBtn) delBtn.disabled = !sel || sel.size === 0;
  }

  window.toggleComboBulkMode = function (comboId, on) {
    const enable = on === undefined ? !comboBulkState.has(comboId) : Boolean(on);
    if (enable) comboBulkState.set(comboId, new Set());
    else comboBulkState.delete(comboId);
    renderCombosDeck(window.SG.cachedCombosList || []);
  };

  window.toggleComboBulkItem = function (comboId, model, checked) {
    const sel = comboBulkState.get(comboId);
    if (!sel) return;
    if (checked) sel.add(model);
    else sel.delete(model);
    document.querySelectorAll(`.combo-bulk-checkbox[data-bulk-combo="${comboId}"]`).forEach((cb) => {
      if (cb.dataset.model === model) cb.closest('.combo-model-row')?.classList.toggle('bulk-checked', checked);
    });
    updateComboBulkToolbar(comboId);
  };

  window.comboBulkSelectAll = function (comboId, selectAll) {
    const sel = comboBulkState.get(comboId);
    const combo = getCachedCombo(comboId);
    if (!sel || !combo) return;
    sel.clear();
    if (selectAll) (combo.models || []).forEach((m) => sel.add(m));
    document.querySelectorAll(`.combo-bulk-checkbox[data-bulk-combo="${comboId}"]`).forEach((cb) => {
      cb.checked = Boolean(selectAll);
      cb.closest('.combo-model-row')?.classList.toggle('bulk-checked', Boolean(selectAll));
    });
    updateComboBulkToolbar(comboId);
  };

  window.bulkRemoveComboModels = async function (comboId, mode = 'selected') {
    const combo = getCachedCombo(comboId);
    if (!combo) return;
    const prevModels = [...(combo.models || [])];
    const prevActive = combo.activeModel;
    const keepModel = combo.activeModel || prevModels[0];
    const toRemove =
      mode === 'keep-active'
        ? prevModels.filter((m) => m !== keepModel)
        : [...(comboBulkState.get(comboId) || [])];
    if (toRemove.length === 0) {
      window.SG.toast(mode === 'keep-active' ? 'Combo chỉ còn model đang dùng' : 'Chưa chọn model nào', 'error');
      return;
    }
    const next = prevModels.filter((m) => !toRemove.includes(m));
    if (next.length === 0) {
      window.SG.toast('Phải giữ lại ít nhất 1 model trong Combo', 'error');
      return;
    }
    comboBulkState.delete(comboId);
    const ok = await persistComboModels(comboId, next);
    if (ok) {
      showUndoToast(`Đã xóa ${toRemove.length} model khỏi [${combo.name}]`, () =>
        persistComboModels(comboId, prevModels, { restoreActiveModel: prevActive, silent: true })
      );
    } else {
      comboBulkState.set(comboId, new Set(toRemove));
    }
  };

  /* Bộ chọn nhiều model (dùng chung cho thẻ Combo và hộp thoại Sửa) */
  let modelPickerCtx = null;

  function renderModelPickerList() {
    const listEl = document.getElementById('model-picker-list');
    if (!listEl || !modelPickerCtx) return;
    const esc = window.SG.escapeHtml;
    listEl.innerHTML = AVAILABLE_MODELS.map((grp, gi) => {
      const items = grp.models
        .map((m) => {
          const exists = modelPickerCtx.existing.has(m.id);
          const checked = exists || modelPickerCtx.selected.has(m.id);
          return `
            <label class="model-picker-item ${exists ? 'is-existing' : ''}" data-search="${esc((m.id + ' ' + m.label).toLowerCase())}">
              <input type="checkbox" data-model="${esc(m.id)}" ${checked ? 'checked' : ''} ${exists ? 'disabled' : ''} />
              <span class="model-picker-label">${esc(m.label)}</span>
              ${exists ? '<span class="badge badge-neutral" style="font-size: 0.62rem;">Đã có</span>' : ''}
            </label>`;
        })
        .join('');
      return `
        <div class="model-picker-group" data-group-idx="${gi}">
          <div class="model-picker-group-header">
            <span>${esc(grp.group)}</span>
            <button type="button" class="btn btn-xs" data-select-group="${gi}">Chọn cả nhóm</button>
          </div>
          ${items}
        </div>`;
    }).join('');
    applyModelPickerFilter();
    updateModelPickerCount();
  }

  function applyModelPickerFilter() {
    const q = (document.getElementById('model-picker-search')?.value || '').trim().toLowerCase();
    document.querySelectorAll('#model-picker-list .model-picker-group').forEach((groupEl) => {
      let visible = 0;
      groupEl.querySelectorAll('.model-picker-item').forEach((itemEl) => {
        const match = !q || (itemEl.dataset.search || '').includes(q);
        itemEl.style.display = match ? '' : 'none';
        if (match) visible += 1;
      });
      groupEl.style.display = visible > 0 ? '' : 'none';
    });
  }

  function getModelPickerPendingList() {
    if (!modelPickerCtx) return [];
    const pasted = parsePastedModelList(document.getElementById('model-picker-paste')?.value || '');
    return normalizeModelList([...modelPickerCtx.selected, ...pasted]).filter((m) => !modelPickerCtx.existing.has(m));
  }

  function updateModelPickerCount() {
    const n = getModelPickerPendingList().length;
    const btn = document.getElementById('model-picker-submit');
    const countEl = document.getElementById('model-picker-count');
    if (countEl) countEl.textContent = String(n);
    if (btn) btn.disabled = n === 0;
  }

  function openModelPickerWith(ctx, title) {
    modelPickerCtx = ctx;
    const titleEl = document.getElementById('modal-model-picker-title');
    if (titleEl) titleEl.textContent = title;
    const searchEl = document.getElementById('model-picker-search');
    const pasteEl = document.getElementById('model-picker-paste');
    if (searchEl) searchEl.value = '';
    if (pasteEl) pasteEl.value = '';
    renderModelPickerList();
    window.openModalById('modal-model-picker');
  }

  window.openModelPicker = async function (comboId) {
    const combo = getCachedCombo(comboId);
    if (!combo) return;
    await loadAvailableExternalModels();
    openModelPickerWith(
      { mode: 'combo', comboId, selected: new Set(), existing: new Set(combo.models || []) },
      `Thêm model vào [${combo.name}]`
    );
  };

  window.openModelPickerForEditModal = function () {
    const combo = window.SG.currentEditingCombo;
    if (!combo) return;
    openModelPickerWith(
      { mode: 'edit', comboId: combo.id, selected: new Set(), existing: new Set(combo.models || []) },
      `Thêm model vào [${combo.name}]`
    );
  };

  window.closeModelPicker = function () {
    window.closeModalById('modal-model-picker');
    modelPickerCtx = null;
  };

  window.submitModelPicker = async function () {
    if (!modelPickerCtx) return;
    const picked = getModelPickerPendingList();
    if (picked.length === 0) return window.SG.toast('Chưa chọn model nào', 'error');
    const ctx = modelPickerCtx;

    if (ctx.mode === 'edit') {
      const combo = window.SG.currentEditingCombo;
      if (!combo) return window.closeModelPicker();
      combo.models = normalizeModelList([...combo.models, ...picked]);
      renderEditComboModalChips();
      window.closeModelPicker();
      window.SG.toast(`Đã thêm ${picked.length} model (bấm "Lưu Thay Đổi" để lưu)`);
      return;
    }

    const combo = getCachedCombo(ctx.comboId);
    if (!combo) return window.closeModelPicker();
    const prevModels = [...(combo.models || [])];
    const prevActive = combo.activeModel;
    const btn = document.getElementById('model-picker-submit');
    if (btn) btn.disabled = true;
    const ok = await persistComboModels(ctx.comboId, [...prevModels, ...picked]);
    if (ok) {
      window.closeModelPicker();
      showUndoToast(`Đã thêm ${picked.length} model vào [${combo.name}]`, () =>
        persistComboModels(ctx.comboId, prevModels, { restoreActiveModel: prevActive, silent: true })
      );
    } else if (btn) {
      btn.disabled = false;
    }
  };

  document.addEventListener('change', (e) => {
    const t = e.target;
    if (!modelPickerCtx || !(t instanceof HTMLInputElement) || !t.closest('#model-picker-list')) return;
    const model = t.dataset.model;
    if (!model) return;
    if (t.checked) modelPickerCtx.selected.add(model);
    else modelPickerCtx.selected.delete(model);
    updateModelPickerCount();
  });

  document.addEventListener('click', (e) => {
    const btn = e.target instanceof Element ? e.target.closest('[data-select-group]') : null;
    if (!btn || !modelPickerCtx) return;
    const groupEl = btn.closest('.model-picker-group');
    if (!groupEl) return;
    const boxes = [...groupEl.querySelectorAll('.model-picker-item input[type="checkbox"]:not(:disabled)')].filter(
      (cb) => cb.closest('.model-picker-item').style.display !== 'none'
    );
    const allChecked = boxes.length > 0 && boxes.every((cb) => cb.checked);
    boxes.forEach((cb) => {
      cb.checked = !allChecked;
      if (cb.checked) modelPickerCtx.selected.add(cb.dataset.model);
      else modelPickerCtx.selected.delete(cb.dataset.model);
    });
    updateModelPickerCount();
  });

  document.addEventListener('input', (e) => {
    if (!modelPickerCtx || !(e.target instanceof Element)) return;
    if (e.target.id === 'model-picker-search') applyModelPickerFilter();
    if (e.target.id === 'model-picker-paste') updateModelPickerCount();
  });

  window.removeCombo = async function (id) {
    if (!confirm('Xóa toàn bộ Model Combo này?')) return;
    try {
      const res = await fetch(`/api/combos/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (res.ok) {
        window.SG.toast('Đã xóa Model Combo');
        window.fetchCombos();
      }
    } catch (_) { }
  };

  /* Edit Combo Modal */
  window.openEditComboModal = function (comboId) {
    const combo = (window.SG.cachedCombosList || []).find((c) => c.id === comboId);
    if (!combo) return;
    window.SG.currentEditingCombo = JSON.parse(JSON.stringify(combo));

    const nameEl = document.getElementById('edit-combo-name');
    const stratEl = document.getElementById('edit-combo-strategy');
    const strictEl = document.getElementById('edit-combo-strict-official');
    const stickyEl = document.getElementById('edit-combo-sticky-pinning');
    const pickerEl = document.getElementById('edit-combo-model-picker');
    const customRow = document.getElementById('edit-combo-custom-row');

    if (nameEl) nameEl.value = window.SG.currentEditingCombo.name;
    if (stratEl) stratEl.value = window.SG.currentEditingCombo.strategy || 'fallback';
    if (strictEl) strictEl.checked = Boolean(window.SG.currentEditingCombo.strictOfficialOnly);
    if (stickyEl) stickyEl.checked = window.SG.currentEditingCombo.stickyPinning !== false;
    if (pickerEl) {
      pickerEl.innerHTML = getModelPickerOptionsHtml('-- Chọn model để thêm --');
      pickerEl.value = '';
    }
    if (customRow) customRow.style.display = 'none';

    renderEditComboModalChips();
    window.openModalById('modal-edit-combo');
  };

  window.closeEditComboModal = function () {
    window.closeModalById('modal-edit-combo');
    window.SG.currentEditingCombo = null;
  };

  function renderEditComboModalChips() {
    const combo = window.SG.currentEditingCombo;
    if (!combo) return;
    const container = document.getElementById('edit-combo-chips-container');
    const countEl = document.getElementById('edit-combo-count');
    if (countEl) countEl.textContent = `${combo.models.length} model`;
    if (!container) return;

    if (combo.models.length === 0) {
      container.innerHTML = `<span style="color: var(--text-muted); font-size: 0.78rem;">Chưa có model nào. Chọn thêm bên dưới.</span>`;
      return;
    }

    const esc = window.SG.escapeHtml;
    const total = combo.models.length;
    container.innerHTML = combo.models
      .map((m, idx) => {
        const safeM = encodeURIComponent(m);
        return `
          <div class="edit-combo-model-row">
            <span class="edit-combo-model-index" aria-hidden="true">${idx + 1}</span>
            <span class="edit-combo-model-name" title="${esc(m)}">${esc(m)}</span>
            <div class="edit-combo-model-actions">
              <button type="button" class="edit-combo-icon-btn" ${idx === 0 ? 'disabled' : ''} onclick="moveModelInEditModal(decodeURIComponent('${safeM}'), -1)" aria-label="Đưa ${esc(m)} lên trước" title="Đưa lên (ưu tiên cao hơn)">↑</button>
              <button type="button" class="edit-combo-icon-btn" ${idx === total - 1 ? 'disabled' : ''} onclick="moveModelInEditModal(decodeURIComponent('${safeM}'), 1)" aria-label="Đưa ${esc(m)} xuống sau" title="Đưa xuống (ưu tiên thấp hơn)">↓</button>
              <button type="button" class="edit-combo-icon-btn danger" onclick="removeModelInEditModal(decodeURIComponent('${safeM}'))" aria-label="Xóa ${esc(m)}" title="Xóa khỏi combo">×</button>
            </div>
          </div>
        `;
      })
      .join('');
  }

  window.moveModelInEditModal = function (model, delta) {
    const combo = window.SG.currentEditingCombo;
    if (!combo) return;
    const idx = combo.models.indexOf(model);
    const target = idx + delta;
    if (idx < 0 || target < 0 || target >= combo.models.length) return;
    const list = [...combo.models];
    [list[idx], list[target]] = [list[target], list[idx]];
    combo.models = list;
    renderEditComboModalChips();
    // Giữ tiêu điểm bàn phím trên đúng nút vừa bấm sau khi render lại
    const rows = document.querySelectorAll('#edit-combo-chips-container .edit-combo-model-row');
    const btn = rows[target]?.querySelectorAll('.edit-combo-icon-btn')[delta < 0 ? 0 : 1];
    if (btn && !btn.disabled) btn.focus();
    else rows[target]?.querySelector('.edit-combo-icon-btn:not(:disabled)')?.focus();
  };

  window.clearAllModelsInEditModal = function () {
    const combo = window.SG.currentEditingCombo;
    if (!combo || combo.models.length === 0) return;
    combo.models = [];
    renderEditComboModalChips();
    window.SG.toast('Đã xóa toàn bộ model trong bản nháp. Thêm model mới hoặc bấm "Hủy" để khôi phục.');
  };

  window.removeModelInEditModal = function (model) {
    if (!window.SG.currentEditingCombo) return;
    window.SG.currentEditingCombo.models = window.SG.currentEditingCombo.models.filter((m) => m !== model);
    renderEditComboModalChips();
  };

  window.handleEditModalSelectChange = function (selectEl) {
    const customRow = document.getElementById('edit-combo-custom-row');
    if (!customRow) return;
    if (selectEl.value === '__custom__') {
      customRow.style.display = 'flex';
      document.getElementById('edit-combo-custom-input')?.focus();
    } else {
      customRow.style.display = 'none';
    }
  };

  window.submitAddModelInEditModal = function () {
    const combo = window.SG.currentEditingCombo;
    const picker = document.getElementById('edit-combo-model-picker');
    if (!combo || !picker) return;
    const val = picker.value.trim();
    if (!val) return window.SG.toast('Vui lòng chọn một model', 'error');
    if (val === '__custom__') return window.submitAddCustomModelInEditModal();
    if (combo.models.includes(val)) return window.SG.toast(`Model [${val}] đã có trong combo`);
    combo.models.push(val);
    picker.value = '';
    renderEditComboModalChips();
  };

  window.submitAddCustomModelInEditModal = function () {
    const combo = window.SG.currentEditingCombo;
    const input = document.getElementById('edit-combo-custom-input');
    const val = input?.value.trim();
    if (!combo || !val) return window.SG.toast('Vui lòng nhập tên model tùy chỉnh', 'error');
    if (combo.models.includes(val)) return window.SG.toast(`Model [${val}] đã có trong combo`);
    combo.models.push(val);
    input.value = '';
    const customRow = document.getElementById('edit-combo-custom-row');
    if (customRow) customRow.style.display = 'none';
    const picker = document.getElementById('edit-combo-model-picker');
    if (picker) picker.value = '';
    renderEditComboModalChips();
  };

  window.saveEditComboModal = async function () {
    const combo = window.SG.currentEditingCombo;
    if (!combo) return;
    const name = document.getElementById('edit-combo-name')?.value.trim();
    const strategy = document.getElementById('edit-combo-strategy')?.value || 'fallback';
    const strictOfficialOnly = false;
    const stickyEl = document.getElementById('edit-combo-sticky-pinning');
    const stickyPinning = stickyEl ? Boolean(stickyEl.checked) : true;
    if (!name) return window.SG.toast('Tên Combo không được để trống', 'error');
    if (combo.models.length === 0) return window.SG.toast('Combo phải có ít nhất 1 model', 'error');

    try {
      const res = await fetch(`/api/combos/${encodeURIComponent(combo.id)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, strategy, models: combo.models, strictOfficialOnly, stickyPinning })
      });
      if (res.ok) {
        window.SG.toast(`Đã lưu thay đổi cho Combo [${name}]`);
        window.closeEditComboModal();
        window.fetchCombos();
      } else {
        const err = await res.json();
        window.SG.toast(err.error || 'Không thể lưu thay đổi', 'error');
      }
    } catch (err) {
      window.SG.toast(`Lỗi kết nối: ${err.message}`, 'error');
    }
  };

  /* ========================================================================
     VIRTUAL API KEYS
     ======================================================================== */
  window.fetchApiKeys = async function () {
    try {
      const res = await fetch('/api/keys');
      if (!res.ok) return;
      const data = await res.json();
      const keys = data.keys || [];
      const badge = document.getElementById('badge-key-count');
      if (badge) badge.textContent = keys.length;
      renderKeysGrid(keys);
    } catch (_) { }
  };

  function renderKeysGrid(keys) {
    const tbody = document.getElementById('keys-grid-body');
    if (!tbody) return;
    if (!keys || keys.length === 0) {
      tbody.innerHTML = `<tr><td colspan="6" class="table-empty">Chưa có Virtual API Key nào. Tạo key đầu tiên phía trên.</td></tr>`;
      return;
    }

    const esc = window.SG.escapeHtml;
    tbody.innerHTML = keys
      .map((k) => {
        const masked =
          k.key && k.key.length > 20 ? `${k.key.slice(0, 14)}••••${k.key.slice(-6)}` : k.key || '';
        const lastUsed = k.lastUsedAt ? new Date(k.lastUsedAt).toLocaleString() : 'Chưa sử dụng';
        const safeKey = window.SG.encodeArg(k.key || '');
        const safeId = window.SG.encodeArg(k.id);
        const allowToken = Boolean(k.allowTokenBroker);

        return `
          <tr>
            <td><strong>${esc(k.name)}</strong></td>
            <td>
              <div style="display: flex; align-items: center; gap: 8px;">
                <code class="mono-num" style="color: var(--brand-text); font-size: 0.78rem;">${esc(masked)}</code>
                <button class="btn btn-xs" onclick="copyPlain(decodeURIComponent('${safeKey}'))">Copy</button>
              </div>
            </td>
            <td>
              <label style="display: inline-flex; align-items: center; gap: 6px; font-size: 0.76rem; cursor: pointer;">
                <input type="checkbox" ${allowToken ? 'checked' : ''} onchange="toggleApiKeyTokenBroker(decodeURIComponent('${safeId}'), this.checked)" />
                <span class="badge ${allowToken ? 'badge-success' : 'badge-neutral'}">${allowToken ? 'Được lấy Token' : 'Chỉ AI (/v1)'}</span>
              </label>
            </td>
            <td style="color: var(--text-muted); font-size: 0.78rem;">${esc(new Date(k.createdAt).toLocaleDateString())}</td>
            <td style="color: var(--text-muted); font-size: 0.78rem;">${esc(lastUsed)}</td>
            <td>
              <button class="btn btn-danger btn-xs" onclick="removeApiKey(decodeURIComponent('${safeId}'))">Xóa</button>
            </td>
          </tr>
        `;
      })
      .join('');
  }

  window.toggleApiKeyTokenBroker = async function (id, allowTokenBroker) {
    try {
      const res = await fetch(`/api/keys/${encodeURIComponent(id)}/scope`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ allowTokenBroker: Boolean(allowTokenBroker) })
      });
      if (res.ok) {
        window.SG.toast(allowTokenBroker ? 'Đã bật quyền Token Broker cho Key' : 'Đã tắt quyền Token Broker cho Key');
        window.fetchApiKeys();
      }
    } catch (_) {}
  };

  window.submitCreateApiKey = async function () {
    const input = document.getElementById('new-key-label');
    const brokerCb = document.getElementById('new-key-token-broker');
    const label = input?.value.trim();
    if (!label) return window.SG.toast('Vui lòng nhập tên nhãn cho API Key', 'error');

    try {
      const res = await fetch('/api/keys', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: label, allowTokenBroker: Boolean(brokerCb?.checked) })
      });
      if (res.ok) {
        window.SG.toast(`Đã tạo Virtual Key [${label}]`);
        if (input) input.value = '';
        if (brokerCb) brokerCb.checked = false;
        window.fetchApiKeys();
      }
    } catch (_) { }
  };

  window.removeApiKey = async function (id) {
    if (!confirm('Xóa Virtual API Key này?')) return;
    try {
      const res = await fetch(`/api/keys/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (res.ok) {
        window.SG.toast('Đã xóa API Key');
        window.fetchApiKeys();
      }
    } catch (_) { }
  };

  /* ========================================================================
     MÁY CHỦ / MÁY CLIENT HUB & BẢO MẬT ADMIN
     ======================================================================== */
  window.handleHubModeChange = function (mode) {
    const serverBox = document.getElementById('hub-server-fields');
    const clientBox = document.getElementById('hub-client-fields');
    if (serverBox) serverBox.style.display = mode === 'server' ? 'flex' : 'none';
    if (clientBox) clientBox.style.display = mode === 'client' ? 'flex' : 'none';
  };

  let cachedServicesCatalog = [];
  let cachedCombosCatalog = [];
  let cachedHubUsersList = [];
  let currentEditingUserId = null;

  async function ensureHubCatalogsLoaded() {
    try {
      const [catRes, priceRes] = await Promise.all([fetch('/api/hub/services-catalog'), fetch('/api/hub/pricing')]);
      if (catRes.ok) {
        const catData = await catRes.json();
        cachedServicesCatalog = catData.services || [];
        cachedCombosCatalog = catData.combos || [];
      }
      if (priceRes.ok) {
        const priceData = await priceRes.json();
        renderHubPricingGrid(priceData.pricing || {});
      }
    } catch (_) {}
  }

  function renderDefaultRegServicesBox(policy) {
    const box = document.getElementById('hub-reg-default-services-box');
    if (!box) return;
    const esc = window.SG.escapeHtml;
    const defs = Array.isArray(policy?.defaultAllowedServices) ? policy.defaultAllowedServices : ['*'];
    const isAll = defs.includes('*');
    const items = cachedServicesCatalog.map((s) => {
      const checked = isAll || defs.includes(s.id);
      return `<label style="display:inline-flex;align-items:center;gap:5px;padding:4px 8px;border:1px solid var(--border-default);border-radius:var(--radius-sm);background:var(--bg-surface);font-size:0.75rem;cursor:pointer;">` +
        `<input type="checkbox" class="hub-reg-svc-cb" value="${esc(s.id)}" ${checked ? 'checked' : ''} />` +
        `<span>${esc(s.name)}</span></label>`;
    });
    box.innerHTML =
      `<label style="display:inline-flex;align-items:center;gap:5px;padding:4px 8px;border:1px solid var(--brand-border);border-radius:var(--radius-sm);background:var(--brand-soft);font-size:0.75rem;font-weight:600;cursor:pointer;">` +
      `<input type="checkbox" id="hub-reg-svc-all" ${isAll ? 'checked' : ''} onchange="document.querySelectorAll('.hub-reg-svc-cb').forEach(cb=>cb.checked=this.checked)" />` +
      `<span>Tất cả dịch vụ (*)</span></label>` +
      items.join('');
  }

  function renderHubMachinesTable(machines) {
    const tbody = document.getElementById('hub-machines-tbody');
    const badge = document.getElementById('hub-machines-summary-badge');
    if (!tbody) return;
    const list = Array.isArray(machines) ? machines : [];
    const totalCost = Math.round(list.reduce((a, m) => a + (m.costVnd || 0), 0));
    const onlineCnt = list.filter((m) => m.status === 'online').length;
    if (badge) badge.textContent = `${list.length} máy (${onlineCnt} online) · ${totalCost.toLocaleString('vi-VN')} đ`;

    if (list.length === 0) {
      tbody.innerHTML = '<tr><td colspan="6" class="table-empty">Chưa ghi nhận máy nào gọi dịch vụ.</td></tr>';
      return;
    }
    const esc = window.SG.escapeHtml;
    tbody.innerHTML = list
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
            <td><strong>${esc(m.username || '—')}</strong><br/><span style="font-size:0.7rem;color:var(--text-muted);">${esc(m.keyName || m.keyId)}</span></td>
            <td style="font-family:var(--font-mono);font-size:0.74rem;">${esc(m.lastModel || m.lastPath || '—')}</td>
            <td>${window.SG.formatTokens(m.totalTokens || 0)}<br/><span style="font-size:0.68rem;color:var(--text-muted);">In: ${window.SG.formatTokens(m.promptTokens || 0)} · Out: ${window.SG.formatTokens(m.completionTokens || 0)} (${m.requestCount || 0} req)</span></td>
            <td><strong style="color:var(--brand);">${Math.round(m.costVnd || 0).toLocaleString('vi-VN')} đ</strong><br/><span style="font-size:0.68rem;color:var(--text-muted);">~$${Number(m.costUsd || 0).toFixed(4)}</span></td>
          </tr>
        `;
      })
      .join('');
  }

  function renderHubPricingGrid(pricing) {
    const grid = document.getElementById('hub-pricing-grid');
    if (!grid) return;
    const rates = pricing.serviceRates || {};
    const esc = window.SG.escapeHtml;
    const rows = cachedServicesCatalog.length > 0
      ? cachedServicesCatalog.map((s) => ({ id: s.id, label: s.name, ...(rates[s.id] || { inputPer1MVnd: s.inputPer1MVnd, outputPer1MVnd: s.outputPer1MVnd }) }))
      : Object.entries(rates).map(([id, r]) => ({ id, label: r.label || id, ...r }));

    grid.innerHTML = rows
      .map(
        (r) => `
          <div style="padding:8px 10px;border:1px solid var(--border-subtle);border-radius:var(--radius-sm);background:var(--bg-subtle);display:flex;flex-direction:column;gap:6px;">
            <strong style="font-size:0.76rem;color:var(--text-primary);">${esc(r.label || r.id)}</strong>
            <div style="display:flex;gap:6px;align-items:center;">
              <label style="font-size:0.7rem;color:var(--text-muted);flex:1;">In (đ/1M):
                <input type="number" class="input-control input-sm hub-price-in" data-svc="${esc(r.id)}" min="0" step="500" value="${Number(r.inputPer1MVnd || 0)}" style="width:100%;margin-top:2px;" />
              </label>
              <label style="font-size:0.7rem;color:var(--text-muted);flex:1;">Out (đ/1M):
                <input type="number" class="input-control input-sm hub-price-out" data-svc="${esc(r.id)}" min="0" step="500" value="${Number(r.outputPer1MVnd || 0)}" style="width:100%;margin-top:2px;" />
              </label>
            </div>
          </div>`
      )
      .join('');
  }

  window.fetchHubConfig = async function () {
    try {
      await ensureHubCatalogsLoaded();
      const res = await fetch('/api/hub/config');
      if (!res.ok) return;
      const data = await res.json();

      const modeSel = document.getElementById('hub-node-mode');
      const modeBadge = document.getElementById('hub-mode-badge');
      const pubUrl = document.getElementById('hub-public-url');
      const remUrl = document.getElementById('hub-remote-url');
      const remKey = document.getElementById('hub-remote-key');
      const fwdCb = document.getElementById('hub-forward-openai');
      const autoSyncCb = document.getElementById('hub-auto-sync-token');

      const mode = data.mode || 'standalone';
      if (modeSel) modeSel.value = mode;
      window.handleHubModeChange(mode);
      if (modeBadge) {
        modeBadge.textContent = mode === 'server' ? 'Máy Chủ (Server Hub)' : mode === 'client' ? 'Máy Client' : 'Độc lập';
        modeBadge.className = `badge ${mode === 'standalone' ? 'badge-neutral' : 'badge-success'}`;
      }
      if (pubUrl) pubUrl.value = data.publicUrl || '';
      if (remUrl) remUrl.value = data.remoteServerUrl || '';
      if (remKey) remKey.value = data.remoteClientKey || '';
      if (fwdCb) fwdCb.checked = data.forwardOpenAiToServer !== false;
      if (autoSyncCb) autoSyncCb.checked = Boolean(data.autoSyncToken);

      const reg = data.registrationPolicy || {};
      const regAllowEl = document.getElementById('hub-reg-allow-self');
      const regAutoEl = document.getElementById('hub-reg-auto-approve');
      const regTokEl = document.getElementById('hub-reg-allow-token');
      const regBudgetEl = document.getElementById('hub-reg-default-budget');
      if (regAllowEl) regAllowEl.checked = reg.allowSelfRegister !== false;
      if (regAutoEl) regAutoEl.checked = reg.autoApprove !== false;
      if (regTokEl) regTokEl.checked = Boolean(reg.defaultAllowTokenBroker);
      if (regBudgetEl) regBudgetEl.value = String(reg.defaultBudgetLimitVnd || 0);
      renderDefaultRegServicesBox(reg);

      renderHubMachinesTable(data.machines || []);

      const authBadge = document.getElementById('hub-admin-auth-badge');
      const bypassCb = document.getElementById('hub-admin-local-bypass');
      const disableBtn = document.getElementById('hub-admin-disable-btn');
      const logoutBtn = document.getElementById('hub-admin-logout-btn');
      const adminAuth = data.adminAuth || {};
      if (authBadge) {
        authBadge.textContent = adminAuth.enabled ? 'Đang bảo vệ' : 'Chưa bật';
        authBadge.className = `badge ${adminAuth.enabled ? 'badge-success' : 'badge-danger'}`;
      }
      if (bypassCb) bypassCb.checked = adminAuth.allowLocalhostBypass !== false;
      if (disableBtn) disableBtn.style.display = adminAuth.enabled ? '' : 'none';
      if (logoutBtn) logoutBtn.style.display = adminAuth.enabled ? '' : 'none';
    } catch (_) {}
  };

  window.saveHubRegistrationPolicy = async function () {
    const allowSelfRegister = Boolean(document.getElementById('hub-reg-allow-self')?.checked);
    const autoApprove = Boolean(document.getElementById('hub-reg-auto-approve')?.checked);
    const defaultAllowTokenBroker = Boolean(document.getElementById('hub-reg-allow-token')?.checked);
    const defaultBudgetLimitVnd = Math.max(0, Number(document.getElementById('hub-reg-default-budget')?.value) || 0);
    const allChecked = Boolean(document.getElementById('hub-reg-svc-all')?.checked);
    const checkedSvcs = [...document.querySelectorAll('.hub-reg-svc-cb:checked')].map((el) => el.value);
    const defaultAllowedServices = allChecked || checkedSvcs.length === 0 ? ['*'] : checkedSvcs;
    try {
      const res = await fetch('/api/hub/registration-policy', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          allowSelfRegister,
          autoApprove,
          defaultAllowTokenBroker,
          defaultBudgetLimitVnd,
          defaultAllowedServices
        })
      });
      if (res.ok) {
        window.SG.toast('Đã lưu chính sách đăng ký & dịch vụ mặc định');
        window.fetchHubConfig();
      } else {
        const err = await res.json();
        window.SG.toast(err.error || 'Không thể lưu chính sách', 'error');
      }
    } catch (err) {
      window.SG.toast(`Lỗi kết nối: ${err.message}`, 'error');
    }
  };

  window.saveHubPricingConfig = async function () {
    const serviceRates = {};
    document.querySelectorAll('.hub-price-in').forEach((inEl) => {
      const svc = inEl.dataset.svc;
      const outEl = document.querySelector(`.hub-price-out[data-svc="${svc}"]`);
      if (svc) {
        const inVal = Math.max(0, Number(inEl.value) || 0);
        const outVal = Math.max(0, Number(outEl?.value) || 0);
        serviceRates[svc] = { inputPer1MVnd: inVal, outputPer1MVnd: outVal, isFree: inVal === 0 && outVal === 0 };
      }
    });
    try {
      const res = await fetch('/api/hub/pricing', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ serviceRates })
      });
      if (res.ok) {
        window.SG.toast('Đã cập nhật bảng đơn giá dịch vụ');
      } else {
        window.SG.toast('Không thể lưu bảng đơn giá', 'error');
      }
    } catch (err) {
      window.SG.toast(`Lỗi kết nối: ${err.message}`, 'error');
    }
  };

  window.saveHubNodeConfig = async function () {
    const mode = document.getElementById('hub-node-mode')?.value || 'standalone';
    const publicUrl = document.getElementById('hub-public-url')?.value.trim() || '';
    const remoteServerUrl = document.getElementById('hub-remote-url')?.value.trim() || '';
    const remoteClientKey = document.getElementById('hub-remote-key')?.value.trim() || '';
    const forwardOpenAiToServer = Boolean(document.getElementById('hub-forward-openai')?.checked);
    const autoSyncToken = Boolean(document.getElementById('hub-auto-sync-token')?.checked);
    try {
      const res = await fetch('/api/hub/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode, publicUrl, remoteServerUrl, remoteClientKey, forwardOpenAiToServer, autoSyncToken })
      });
      if (res.ok) {
        window.SG.toast(`Đã lưu cấu hình chế độ [${mode}]`);
        window.fetchHubConfig();
      } else {
        const err = await res.json();
        window.SG.toast(err.error || 'Không thể lưu cấu hình Hub', 'error');
      }
    } catch (err) {
      window.SG.toast(`Lỗi kết nối: ${err.message}`, 'error');
    }
  };

  window.testHubRemoteConnection = async function () {
    const box = document.getElementById('hub-client-result');
    const remoteServerUrl = document.getElementById('hub-remote-url')?.value.trim() || '';
    const remoteClientKey = document.getElementById('hub-remote-key')?.value.trim() || '';
    if (box) {
      box.style.display = 'block';
      box.textContent = '⏳ Đang kiểm tra kết nối tới Máy Chủ...';
    }
    try {
      const res = await fetch('/api/hub/test-connection', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ remoteServerUrl, remoteClientKey })
      });
      const data = await res.json();
      if (box) {
        box.textContent = data.ok
          ? `✅ Kết nối thành công (${data.latencyMs}ms) — Server v${data.data?.serverVersion || '?'}, Key: ${data.data?.keyName || '?'}, Token Broker: ${data.data?.scopes?.tokenBroker ? 'CÓ' : 'CHƯA BẬT'}`
          : `❌ Thất bại: ${data.error || 'Không kết nối được'}`;
      }
    } catch (err) {
      if (box) box.textContent = `❌ Lỗi: ${err.message}`;
    }
  };

  window.pullHubTokenNow = async function () {
    const box = document.getElementById('hub-client-result');
    const remoteServerUrl = document.getElementById('hub-remote-url')?.value.trim() || '';
    const remoteClientKey = document.getElementById('hub-remote-key')?.value.trim() || '';
    if (box) {
      box.style.display = 'block';
      box.textContent = '⏳ Đang kéo access_token mới nhất từ Máy Chủ...';
    }
    try {
      const res = await fetch('/api/hub/pull-token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ remoteServerUrl, remoteClientKey })
      });
      const data = await res.json();
      if (res.ok && data.token) {
        const tok = data.token;
        const preview = tok.access_token ? `${tok.access_token.slice(0, 18)}••••` : '(trống)';
        if (box) {
          box.textContent = `✅ Đã lấy token từ [${tok.profile}] (${tok.type}) — ${preview} (hết hạn sau ${tok.expiresInSeconds ?? '?'}s)`;
        }
        window.SG.toast(`Đã lấy token từ Máy Chủ [${tok.profile}]`);
      } else if (box) {
        box.textContent = `❌ Không lấy được token: ${data.error || 'Lỗi không xác định'}`;
      }
    } catch (err) {
      if (box) box.textContent = `❌ Lỗi: ${err.message}`;
    }
  };

  window.saveHubAdminPassword = async function () {
    const pwInput = document.getElementById('hub-admin-password-input');
    const bypassCb = document.getElementById('hub-admin-local-bypass');
    const password = pwInput?.value.trim() || '';
    const allowLocalhostBypass = Boolean(bypassCb?.checked);
    try {
      const res = await fetch('/api/auth/password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: password || undefined, allowLocalhostBypass })
      });
      const data = await res.json();
      if (res.ok) {
        if (pwInput) pwInput.value = '';
        window.SG.toast(data.message || 'Đã cập nhật khóa bảo mật Admin');
        window.fetchHubConfig();
      } else {
        window.SG.toast(data.error || 'Không thể lưu mật khẩu Admin', 'error');
      }
    } catch (err) {
      window.SG.toast(`Lỗi kết nối: ${err.message}`, 'error');
    }
  };

  window.disableHubAdminPassword = async function () {
    if (!confirm('Tắt mật khẩu bảo vệ Admin Dashboard? Nếu đang mở tên miền ngoài Internet, mọi người sẽ có thể truy cập trang quản trị.')) return;
    try {
      const res = await fetch('/api/auth/password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: false })
      });
      if (res.ok) {
        window.SG.toast('Đã tắt mật khẩu Admin');
        window.fetchHubConfig();
      }
    } catch (_) {}
  };

  window.logoutHubAdmin = async function () {
    try {
      await fetch('/api/auth/logout', { method: 'POST' });
      window.SG.toast('Đã đăng xuất tài khoản');
      window.checkAdminAuthGate?.();
    } catch (_) {}
  };

  window.copyHubClientCurlSnippet = function () {
    const base = (document.getElementById('hub-remote-url')?.value.trim() || 'https://toke.hoangquoc.click').replace(/\/+$/, '');
    const key = document.getElementById('hub-remote-key')?.value.trim() || 'sk-switch-YOUR-KEY';
    const cmd = `curl -H "Authorization: Bearer ${key}" ${base}/api/client/token`;
    window.copyPlain?.(cmd);
  };

  window.fetchHubUsers = async function () {
    const tbody = document.getElementById('hub-users-tbody');
    if (!tbody) return;
    try {
      const res = await fetch('/api/users');
      if (!res.ok) return;
      const data = await res.json();
      const users = data.users || [];
      cachedHubUsersList = users;
      if (users.length === 0) {
        tbody.innerHTML = '<tr><td colspan="6" class="table-empty">Chưa có tài khoản đăng nhập nào.</td></tr>';
        return;
      }
      const esc = window.SG.escapeHtml;
      tbody.innerHTML = users
        .map((u) => {
          const safeId = window.SG.encodeArg(u.id);
          const svcs = Array.isArray(u.allowedServices) ? u.allowedServices : ['*'];
          const svcLabel = svcs.includes('*') ? 'Tất cả (*)' : `${svcs.length} dịch vụ`;
          const bill = u.billing || {};
          const costStr = `${Math.round(bill.costVnd || 0).toLocaleString('vi-VN')} đ`;
          const limitStr = u.budgetLimitVnd > 0 ? ` / ${Number(u.budgetLimitVnd).toLocaleString('vi-VN')} đ` : '';
          return `
            <tr>
              <td>
                <strong>${esc(u.username)}</strong>
                ${u.linkedKeyPreview ? `<br/><span style="font-family:var(--font-mono);font-size:0.7rem;color:var(--text-muted);">${esc(u.linkedKeyPreview)}</span>` : ''}
              </td>
              <td><span class="badge ${u.role === 'admin' ? 'badge-primary' : 'badge-neutral'}">${esc(u.role)}</span></td>
              <td style="font-size:0.76rem;">
                <span class="badge badge-neutral">${esc(svcLabel)}</span>
                ${u.allowTokenBroker ? ' <span class="badge badge-success" title="Được lấy Token">Token</span>' : ''}
              </td>
              <td style="font-size:0.76rem;">
                <strong style="color:var(--brand);">${costStr}</strong><span style="color:var(--text-muted);">${limitStr}</span>
                <br/><span style="font-size:0.7rem;color:var(--text-muted);">${window.SG.formatTokens(bill.totalTokens || 0)} tok · ${bill.machinesCount || 0} máy</span>
              </td>
              <td>
                <span class="badge ${u.enabled ? 'badge-success' : 'badge-danger'}">${u.enabled ? 'Hoạt động' : 'Đã khóa'}</span>
              </td>
              <td style="display: flex; gap: 4px; flex-wrap: wrap;">
                <button type="button" class="btn btn-xs" onclick="openUserAccessModal(decodeURIComponent('${safeId}'))">Phân quyền</button>
                <button type="button" class="btn btn-xs" onclick="toggleHubUserField(decodeURIComponent('${safeId}'), { enabled: ${!u.enabled} })">${u.enabled ? 'Khóa' : 'Mở'}</button>
                <button type="button" class="btn btn-danger btn-xs" onclick="deleteHubUser(decodeURIComponent('${safeId}'))">Xóa</button>
              </td>
            </tr>
          `;
        })
        .join('');
    } catch (_) {}
  };

  window.openUserAccessModal = async function (userId) {
    await ensureHubCatalogsLoaded();
    const user = cachedHubUsersList.find((u) => u.id === userId);
    if (!user) return;
    currentEditingUserId = userId;
    const esc = window.SG.escapeHtml;
    const titleEl = document.getElementById('modal-user-access-title');
    const budgetEl = document.getElementById('edit-user-budget');
    const tokCb = document.getElementById('edit-user-allow-token');
    const svcBox = document.getElementById('edit-user-services-box');
    const comboBox = document.getElementById('edit-user-combos-box');

    if (titleEl) titleEl.textContent = `Phân quyền dịch vụ — ${user.username}`;
    if (budgetEl) budgetEl.value = String(user.budgetLimitVnd || 0);
    if (tokCb) tokCb.checked = Boolean(user.allowTokenBroker);

    const allowedSvcs = Array.isArray(user.allowedServices) ? user.allowedServices : ['*'];
    const allSvcs = allowedSvcs.includes('*');
    if (svcBox) {
      svcBox.innerHTML =
        `<label style="display:flex;align-items:center;gap:8px;font-size:0.8rem;font-weight:600;cursor:pointer;">` +
        `<input type="checkbox" id="edit-user-svc-all" ${allSvcs ? 'checked' : ''} onchange="document.querySelectorAll('.edit-user-svc-cb').forEach(cb=>cb.checked=this.checked)" />` +
        `<span>Tất cả dịch vụ (*)</span></label>` +
        cachedServicesCatalog
          .map(
            (s) =>
              `<label style="display:flex;align-items:center;gap:8px;font-size:0.78rem;cursor:pointer;">` +
              `<input type="checkbox" class="edit-user-svc-cb" value="${esc(s.id)}" ${allSvcs || allowedSvcs.includes(s.id) ? 'checked' : ''} />` +
              `<span>${esc(s.name)} ${s.ready ? '🟢' : '⚪'}</span></label>`
          )
          .join('');
    }

    const allowedCombos = Array.isArray(user.allowedCombos) ? user.allowedCombos : ['*'];
    const allCombos = allowedCombos.includes('*');
    if (comboBox) {
      comboBox.innerHTML =
        `<label style="display:inline-flex;align-items:center;gap:6px;font-size:0.78rem;font-weight:600;cursor:pointer;">` +
        `<input type="checkbox" id="edit-user-combo-all" ${allCombos ? 'checked' : ''} onchange="document.querySelectorAll('.edit-user-combo-cb').forEach(cb=>cb.checked=this.checked)" />` +
        `<span>Tất cả Combos (*)</span></label>` +
        cachedCombosCatalog
          .map(
            (c) =>
              `<label style="display:inline-flex;align-items:center;gap:6px;font-size:0.78rem;cursor:pointer;">` +
              `<input type="checkbox" class="edit-user-combo-cb" value="${esc(c.id)}" ${allCombos || allowedCombos.includes(c.id) || allowedCombos.includes(c.name) ? 'checked' : ''} />` +
              `<span>${esc(c.name)}</span></label>`
          )
          .join('');
    }

    window.openModalById('modal-user-access');
  };

  window.saveUserAccessModal = async function () {
    if (!currentEditingUserId) return;
    const budgetLimitVnd = Math.max(0, Number(document.getElementById('edit-user-budget')?.value) || 0);
    const allowTokenBroker = Boolean(document.getElementById('edit-user-allow-token')?.checked);
    const allSvcs = Boolean(document.getElementById('edit-user-svc-all')?.checked);
    const pickedSvcs = [...document.querySelectorAll('.edit-user-svc-cb:checked')].map((el) => el.value);
    const allowedServices = allSvcs || pickedSvcs.length === 0 ? ['*'] : pickedSvcs;

    const allCombos = Boolean(document.getElementById('edit-user-combo-all')?.checked);
    const pickedCombos = [...document.querySelectorAll('.edit-user-combo-cb:checked')].map((el) => el.value);
    const allowedCombos = allCombos || pickedCombos.length === 0 ? ['*'] : pickedCombos;

    try {
      const res = await fetch(`/api/users/${encodeURIComponent(currentEditingUserId)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ budgetLimitVnd, allowTokenBroker, allowedServices, allowedCombos })
      });
      const data = await res.json();
      if (res.ok) {
        window.SG.toast('Đã lưu phân quyền & ngân sách User');
        window.closeModalById('modal-user-access');
        window.fetchHubUsers();
      } else {
        window.SG.toast(data.error || 'Không thể lưu phân quyền', 'error');
      }
    } catch (err) {
      window.SG.toast(`Lỗi kết nối: ${err.message}`, 'error');
    }
  };

  window.submitCreateHubUser = async function () {
    const uEl = document.getElementById('new-hub-username');
    const pEl = document.getElementById('new-hub-password');
    const rEl = document.getElementById('new-hub-role');
    const bEl = document.getElementById('new-hub-budget');
    const tEl = document.getElementById('new-hub-allow-token');
    const username = uEl?.value.trim() || '';
    const password = pEl?.value || '';
    const role = rEl?.value || 'user';
    const budgetLimitVnd = Math.max(0, Number(bEl?.value) || 0);
    const allowTokenBroker = Boolean(tEl?.checked);
    if (!username || !password) {
      return window.SG.toast('Vui lòng nhập đầy đủ tên đăng nhập và mật khẩu', 'error');
    }
    try {
      const res = await fetch('/api/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password, role, budgetLimitVnd, allowTokenBroker, autoCreateKey: role === 'user' })
      });
      const data = await res.json();
      if (res.ok) {
        if (uEl) uEl.value = '';
        if (pEl) pEl.value = '';
        if (bEl) bEl.value = '';
        window.SG.toast(`Đã tạo tài khoản [${username}]${data.createdKey ? ' kèm Client Key riêng' : ''}`);
        window.fetchHubUsers();
        window.fetchApiKeys();
        window.fetchHubConfig();
      } else {
        window.SG.toast(data.error || 'Không thể tạo tài khoản', 'error');
      }
    } catch (err) {
      window.SG.toast(`Lỗi kết nối: ${err.message}`, 'error');
    }
  };

  window.toggleHubUserField = async function (id, patch) {
    try {
      const res = await fetch(`/api/users/${encodeURIComponent(id)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch)
      });
      const data = await res.json();
      if (res.ok) {
        window.SG.toast('Đã cập nhật tài khoản');
        window.fetchHubUsers();
        window.fetchApiKeys();
      } else {
        window.SG.toast(data.error || 'Không thể cập nhật tài khoản', 'error');
      }
    } catch (_) {}
  };

  window.deleteHubUser = async function (id) {
    if (!confirm('Xóa tài khoản đăng nhập này (và Client Key gắn kèm nếu có)?')) return;
    try {
      const res = await fetch(`/api/users/${encodeURIComponent(id)}`, { method: 'DELETE' });
      const data = await res.json();
      if (res.ok) {
        window.SG.toast('Đã xóa tài khoản');
        window.fetchHubUsers();
        window.fetchApiKeys();
        window.fetchHubConfig();
      } else {
        window.SG.toast(data.error || 'Không thể xóa tài khoản', 'error');
      }
    } catch (_) {}
  };

  /* ========================================================================
     ANTIGRAVITY DIRECT LINK (MITM)
     ======================================================================== */
  window.checkMitmStatus = async function () {
    try {
      const res = await fetch('/api/mitm/status');
      if (!res.ok) return;
      const info = await res.json();
      window.SG.mitmInfo = info;

      const badge = document.getElementById('mitm-status-badge');
      const portBadge = document.getElementById('mitm-port-badge');
      const modelBadge = document.getElementById('mitm-active-model-badge');
      const modelSelect = document.getElementById('mitm-model-select');
      const btn = document.getElementById('btn-toggle-mitm');
      const mitmBanner = document.querySelector('#pane-integration .mitm-banner');
      const staleDetected = Boolean(info.staleRedirectDetected);

      if (mitmBanner) {
        mitmBanner.classList.remove('mitm-banner--native', 'mitm-banner--active', 'mitm-banner--stale');
        if (info.running) {
          mitmBanner.classList.add('mitm-banner--active');
        } else if (staleDetected) {
          mitmBanner.classList.add('mitm-banner--stale');
        } else {
          mitmBanner.classList.add('mitm-banner--native');
        }
      }

      if (badge && btn) {
        if (info.running && info.directLinkReady) {
          badge.textContent = 'ĐANG BẬT · SWITCH GOOGLE';
          badge.className = 'badge badge-success';
          btn.textContent = 'Dừng Direct Link';
          btn.className = 'btn btn-danger';
        } else if (info.running) {
          badge.textContent = 'ĐANG CHẠY · THIẾU CẤU HÌNH HỆ THỐNG';
          badge.className = 'badge badge-warning';
          btn.textContent = 'Dừng Direct Link';
          btn.className = 'btn btn-danger';
        } else if (staleDetected) {
          badge.textContent = 'TREO CẤU HÌNH · CẦN KHÔI PHỤC';
          badge.className = 'badge badge-danger';
          btn.textContent = 'Kích Hoạt Direct Link';
          btn.className = 'btn btn-primary';
        } else {
          badge.textContent = 'MẶC ĐỊNH · ANTIGRAVITY GỐC';
          badge.className = 'badge badge-neutral';
          btn.textContent = 'Kích Hoạt Direct Link';
          btn.className = 'btn btn-primary';
        }
      }

      if (portBadge) {
        if (info.running && info.port) {
          portBadge.style.display = 'inline-block';
          const stackLabel = info.ipv6Listening ? 'IPv4+IPv6' : 'IPv4';
          if (info.port === 443) {
            portBadge.textContent = `Port 443 (${stackLabel})`;
            portBadge.className = 'badge badge-success';
          } else if (info.portForwardActive) {
            portBadge.textContent = `Port ${info.port} (${stackLabel} · 443 Đã Forward)`;
            portBadge.className = 'badge badge-success';
          } else {
            portBadge.textContent = `Port ${info.port} (${stackLabel} · Cần Forward 443)`;
            portBadge.className = 'badge badge-warning';
          }
        } else {
          portBadge.style.display = 'none';
        }
      }

      // Cập nhật Checklist 4 điều kiện sẵn sàng Direct Link
      const readinessPillsEl = document.getElementById('mitm-readiness-pills');
      if (readinessPillsEl) {
        const makePill = (ok, label, warn) => {
          const cls = ok ? 'badge-success' : warn ? 'badge-warning' : 'badge-neutral';
          const icon = ok ? '✓' : warn ? '!' : '○';
          return `<span class="badge ${cls}" style="font-size: 0.72rem;">${icon} ${label}</span>`;
        };
        const hostsOk = Boolean(info.dnsEnabled && info.ipv6DnsEnabled);
        const hostsPartial = Boolean(info.dnsEnabled && !info.ipv6DnsEnabled);
        const pfOk = Boolean(info.portForwardActive || (info.running && info.port === 443));
        readinessPillsEl.innerHTML = [
          makePill(Boolean(info.running), info.running ? `MITM :${info.port}${info.ipv6Listening ? ' (v4+v6)' : ''}` : 'MITM Đang Tắt', false),
          makePill(Boolean(info.certSynced), info.certSynced ? 'Root CA Tin Cậy' : 'Root CA Chưa Đồng Bộ', Boolean(info.running)),
          makePill(
            hostsOk,
            hostsOk ? 'Hosts (IPv4+IPv6)' : hostsPartial ? 'Hosts Thiếu IPv6 (::1)' : 'Hosts Chưa Bật',
            Boolean(info.running)
          ),
          makePill(pfOk, pfOk ? 'Cổng 443 Sẵn Sàng' : 'Chưa Forward 443→8443', Boolean(info.running))
        ].join('');
      }

      // Cập nhật Model Badge
      if (modelBadge) {
        if (info.running) {
          const displayEff = info.effectiveModel || info.directLinkModel || 'Theo IDE';
          modelBadge.style.display = 'inline-block';
          modelBadge.textContent = `Đang chạy Model: ${displayEff}`;
        } else {
          modelBadge.style.display = 'none';
        }
      }

      // Đồng bộ danh sách Model Combos vào optgroup của mitm-model-select (tự nạp nếu chưa có để tránh race condition)
      if (!Array.isArray(window.SG_ALL_COMBOS)) {
        try {
          const comboRes = await fetch('/api/combos');
          if (comboRes.ok) {
            const comboData = await comboRes.json();
            window.SG_ALL_COMBOS = comboData.combos || [];
            if (window.SG) window.SG.cachedCombosList = window.SG_ALL_COMBOS;
          }
        } catch (_) {}
      }
      syncCombosToMitmSelect(window.SG_ALL_COMBOS || [], info.directLinkModel);

      // Cập nhật giá trị đang chọn trong select
      if (modelSelect && info.directLinkModel) {
        modelSelect.value = info.directLinkModel;
      }

      if (mitmBanner) {
        const esc = window.SG?.escapeHtml || ((s) => String(s || ''));

        // Hộp cảnh báo trạng thái treo cấu hình (MAC-23)
        let staleAlertEl = document.getElementById('mitm-stale-redirect-alert');
        if (!staleAlertEl) {
          staleAlertEl = document.createElement('div');
          staleAlertEl.id = 'mitm-stale-redirect-alert';
          staleAlertEl.className = 'mitm-stale-alert';
          const commandsEl = mitmBanner.querySelector('.mitm-commands');
          if (commandsEl) {
            mitmBanner.insertBefore(staleAlertEl, commandsEl);
          } else {
            mitmBanner.appendChild(staleAlertEl);
          }
        }

        if (staleDetected) {
          const pills = [];
          if (info.hostsRedirectActive) pills.push('/etc/hosts → 127.0.0.1');
          if (info.antigravityInjected) pills.push('settings.json (CA / proxyStrictSSL)');
          if (info.systemCertPemInjected) pills.push('/etc/ssl/cert.pem (Root CA)');
          if (info.keychainInjected) pills.push('Keychain (gemini/antigravity)');

          const pillsHtml = pills.map((p) => `<span class="mitm-stale-pill">${esc(p)}</span>`).join('');
          const needsManualCmd = Boolean(info.hostsRedirectActive || info.systemCertPemInjected);

          staleAlertEl.style.display = 'flex';
          staleAlertEl.innerHTML = `
            <div class="mitm-stale-alert-title">
              <span>⚠️ Phát hiện cấu hình Direct Link còn sót khi Fast-Pipe đang TẮT</span>
            </div>
            <div class="mitm-stale-alert-desc">
              Antigravity IDE có thể bị màn hình trắng hoặc không đăng nhập được vì lưu lượng đang trỏ về <code>127.0.0.1</code> trong khi Direct Link đã dừng. Bấm khôi phục để trả Antigravity IDE về nguyên bản Google 100%.
            </div>
            <div class="mitm-stale-pills">${pillsHtml}</div>
            <div class="mitm-stale-actions">
              <button class="btn btn-primary" onclick="restoreNativeAntigravity()">🧹 Khôi Phục Antigravity Về Mặc Định</button>
              <button class="btn btn-sm" onclick="toggleMitmDirectLink()">⚡ Bật Lại Direct Link</button>
              ${needsManualCmd ? '<button class="btn btn-sm btn-ghost" onclick="copyRestoreAntigravityCommand()">📋 Copy lệnh sudo khôi phục</button>' : ''}
            </div>
          `;
        } else {
          staleAlertEl.style.display = 'none';
          staleAlertEl.innerHTML = '';
        }

        // Chỉ hiển thị cảnh báo lệch Root CA khi Direct Link đang BẬT (tránh làm nhiễu trạng thái Mặc Định)
        let certAlertEl = document.getElementById('mitm-cert-mismatch-alert');
        if (info.running && (info.certMismatch || info.certSynced === false)) {
          if (!certAlertEl) {
            certAlertEl = document.createElement('div');
            certAlertEl.id = 'mitm-cert-mismatch-alert';
            certAlertEl.style.cssText = 'margin-top: 4px; padding: 12px 14px; border-radius: 8px; background: var(--status-err-soft); border: 1px solid var(--status-err-border); display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;';
            const commandsEl = mitmBanner.querySelector('.mitm-commands');
            if (commandsEl) {
              mitmBanner.insertBefore(certAlertEl, commandsEl);
            } else {
              mitmBanner.appendChild(certAlertEl);
            }
          }
          certAlertEl.style.display = 'flex';
          certAlertEl.innerHTML = `
            <div style="flex: 1; min-width: 240px;">
              <div style="font-weight: 700; color: var(--status-err); font-size: 0.86rem;">⚠️ Cảnh báo: Chứng chỉ Root CA chưa đồng bộ với System Keychain</div>
              <div style="font-size: 0.76rem; color: var(--text-secondary); margin-top: 3px;">
                Antigravity IDE (Go crypto/x509) sẽ từ chối kết nối TLS nếu chứng chỉ Root CA trên đĩa (${esc((info.diskFingerprint || '').slice(0, 14))}...) khác với System Keychain (${esc((info.keychainFingerprint || 'Chưa có').slice(0, 14))}...).
              </div>
            </div>
            <div style="display: flex; gap: 8px; align-items: center;">
              <button class="btn btn-primary btn-sm" onclick="syncMitmRootCA()">🔄 Đồng bộ Root CA</button>
              <button class="btn btn-sm" onclick="copyTrustCommand()">Copy lệnh SSL</button>
            </div>
          `;
        } else if (certAlertEl) {
          certAlertEl.style.display = 'none';
        }
      }

      const winRow = document.getElementById('win-oneclick-row');
      if (winRow) {
        winRow.style.display = info.platform === 'win32' ? 'flex' : 'none';
      }
      const unixRow = document.getElementById('unix-oneclick-row');
      if (unixRow) {
        unixRow.style.display = info.platform !== 'win32' && info.unixOneClickAdminCmd ? 'flex' : 'none';
      }
      const restoreOsLabel = document.getElementById('mitm-restore-os-label');
      if (restoreOsLabel) {
        restoreOsLabel.textContent = info.platform === 'win32' ? 'Windows · Run as Admin (1 lần UAC)' : 'macOS / Linux · sudo';
      }
      if (!window.SG.integrationOsUserPicked) {
        window.SG.integrationOsMode = info.platform === 'win32' ? 'win32' : 'unix';
      }
      updateIntegrationOsButtons();
      syncIntegrationSnippets();
    } catch (_) { }
  };

  function getIntegrationOsMode() {
    if (window.SG?.integrationOsMode) return window.SG.integrationOsMode;
    return window.SG?.mitmInfo?.platform === 'win32' ? 'win32' : 'unix';
  }

  function updateIntegrationOsButtons() {
    const mode = getIntegrationOsMode();
    const unixBtn = document.getElementById('integ-os-unix');
    const winBtn = document.getElementById('integ-os-win');
    if (unixBtn) {
      unixBtn.className = mode === 'unix' ? 'btn btn-sm btn-primary' : 'btn btn-sm btn-ghost';
    }
    if (winBtn) {
      winBtn.className = mode === 'win32' ? 'btn btn-sm btn-primary' : 'btn btn-sm btn-ghost';
    }
  }

  window.setIntegrationOsMode = function (mode) {
    window.SG.integrationOsMode = mode === 'win32' ? 'win32' : 'unix';
    window.SG.integrationOsUserPicked = true;
    updateIntegrationOsButtons();
    syncIntegrationSnippets();
  };

  function getIntegrationGatewayInfo() {
    const baseUrl = window.SG?.gatewayBaseUrl || 'http://localhost:1909/v1';
    const apiKey = 'sk-switch-local';
    return { baseUrl, apiKey };
  }

  function syncIntegrationSnippets() {
    const { baseUrl, apiKey } = getIntegrationGatewayInfo();
    const isWin = getIntegrationOsMode() === 'win32';
    const agEl = document.getElementById('integ-antigravity-code');
    if (agEl) {
      agEl.textContent =
        `Provider:  OpenAI Compatible\n` +
        `Base URL:  ${baseUrl}\n` +
        `API Key:   ${apiKey}\n` +
        `Models:    gemini-3-flash, gemini-4-neon-high, claude-sonnet-5-5-high`;
    }
    const cursorEl = document.getElementById('integ-cursor-code');
    if (cursorEl) {
      cursorEl.textContent =
        `Base URL:  ${baseUrl}\n` +
        `API Key:   ${apiKey}\n` +
        `Models:    gemini-3-flash, claude-sonnet-5-5-high`;
    }
    const rooEl = document.getElementById('integ-roocode-code');
    if (rooEl) {
      rooEl.textContent =
        `API Base URL: ${baseUrl}\n` +
        `API Key:      ${apiKey}\n` +
        `Model ID:     gemini-4-neon-high`;
    }
    const cliEl = document.getElementById('integ-cli-code');
    if (cliEl) {
      if (isWin) {
        cliEl.textContent =
          `$env:OPENAI_BASE_URL="${baseUrl}"\n` +
          `$env:OPENAI_API_KEY="${apiKey}"\n` +
          `coding-agent --model gemini-3-flash`;
      } else {
        cliEl.textContent =
          `export OPENAI_BASE_URL="${baseUrl}"\n` +
          `export OPENAI_API_KEY="${apiKey}"\n` +
          `coding-agent --model gemini-3-flash`;
      }
    }
    const curlEl = document.getElementById('integ-curl-code');
    if (curlEl) {
      if (isWin) {
        curlEl.textContent =
          `curl.exe -s ${baseUrl}/chat/completions \`\n` +
          `  -H "Content-Type: application/json" \`\n` +
          `  -H "Authorization: Bearer ${apiKey}" \`\n` +
          `  -d '{\"model\":\"gemini-3-flash\",\"messages\":[{\"role\":\"user\",\"content\":\"Hello\"}]}'`;
      } else {
        curlEl.textContent =
          `curl ${baseUrl}/chat/completions \\\n` +
          `  -H "Content-Type: application/json" \\\n` +
          `  -H "Authorization: Bearer ${apiKey}" \\\n` +
          `  -d '{"model":"gemini-3-flash","messages":[{"role":"user","content":"Hello"}]}'`;
      }
    }
  }

  window.copyRooCodeSnippet = function () {
    const { baseUrl } = getIntegrationGatewayInfo();
    window.SG.copyText(baseUrl, `Đã sao chép Base URL cho Roo-Code: ${baseUrl}`);
  };

  window.copyIntegrationCliCommand = function () {
    const { baseUrl, apiKey } = getIntegrationGatewayInfo();
    const isWin = getIntegrationOsMode() === 'win32';
    const cmd = isWin
      ? `$env:OPENAI_BASE_URL="${baseUrl}"; $env:OPENAI_API_KEY="${apiKey}"`
      : `export OPENAI_BASE_URL="${baseUrl}" && export OPENAI_API_KEY="${apiKey}"`;
    window.SG.copyText(cmd, isWin ? 'Đã sao chép lệnh PowerShell Env (Windows)' : 'Đã sao chép lệnh cấu hình Shell Env');
  };

  window.copyIntegrationCurlCommand = function () {
    const { baseUrl, apiKey } = getIntegrationGatewayInfo();
    const isWin = getIntegrationOsMode() === 'win32';
    const cmd = isWin
      ? `curl.exe -s ${baseUrl}/chat/completions -H "Content-Type: application/json" -H "Authorization: Bearer ${apiKey}" -d "{\\"model\\":\\"gemini-3-flash\\",\\"messages\\":[{\\"role\\":\\"user\\",\\"content\\":\\"Hello\\"}]}"`
      : `curl ${baseUrl}/chat/completions -H "Content-Type: application/json" -H "Authorization: Bearer ${apiKey}" -d '{"model":"gemini-3-flash","messages":[{"role":"user","content":"Hello"}]}'`;
    window.SG.copyText(cmd, isWin ? 'Đã sao chép lệnh curl.exe cho Windows PowerShell' : 'Đã sao chép lệnh cURL Quick Test (kèm API Key)');
  };

  window.testIntegrationGateway = async function () {
    const btn = document.getElementById('btn-test-integ-gateway');
    const origText = btn ? btn.textContent : '⚡ Test Gateway';
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Đang kiểm tra...';
    }
    try {
      const { apiKey } = getIntegrationGatewayInfo();
      const start = performance.now();
      const res = await fetch('/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`
        },
        body: JSON.stringify({
          model: 'gemini-3-flash',
          messages: [{ role: 'user', content: 'Reply OK' }]
        })
      });
      const elapsed = Math.round(performance.now() - start);
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        const usedModel = res.headers.get('X-Model-Used') || data.model || 'gemini-3-flash';
        window.SG.toast(`✓ Gateway hoạt động tốt (${elapsed}ms · ${usedModel})`);
      } else {
        const msg = data?.error?.message || `HTTP ${res.status}`;
        window.SG.toast(`✗ Lỗi Gateway (${res.status}): ${msg}`, 'error', 5000);
      }
    } catch (err) {
      window.SG.toast('✗ Không thể kết nối Gateway: ' + (err.message || err), 'error', 5000);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = origText;
      }
    }
  };

  window.toggleMitmDirectLink = async function () {
    const isCurrentlyRunning = !!(window.SG.mitmInfo && window.SG.mitmInfo.running);
    const willEnable = !isCurrentlyRunning;
    try {
      const res = await fetch('/api/mitm/toggle', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: willEnable })
      });
      const data = await res.json();
      if (data.success) {
        await window.checkMitmStatus();
        if (willEnable) {
          if (window.SG.mitmInfo && window.SG.mitmInfo.directLinkReady) {
            window.SG.toast('Đã kích hoạt và sẵn sàng Antigravity Direct Link');
          } else {
            window.SG.toast(
              'Đã bật MITM Server! Hãy chạy lệnh 1-Click trong Terminal để bật Hosts (IPv4+IPv6) & Forward cổng 443.',
              'warning',
              5200
            );
          }
        } else if (data.restore && data.restore.needsSudo) {
          window.SG.toast('Đã dừng Direct Link. Cần chạy lệnh sudo để gỡ hoàn toàn /etc/hosts.', 'warning');
        } else {
          window.SG.toast('Đã dừng Direct Link và khôi phục Antigravity IDE về mặc định');
        }
      } else {
        window.SG.toast(data.error || 'Không thể đổi trạng thái Direct Link', 'error');
      }
    } catch (err) {
      window.SG.toast('Lỗi kết nối máy chủ: ' + (err.message || err), 'error');
    }
  };

  window.restoreNativeAntigravity = async function (opts = {}) {
    const removeRootCA = Boolean(opts.removeRootCA);
    const resetModel = opts.resetModel !== false;
    window.SG.toast('Đang khôi phục Antigravity IDE & cấu hình Direct Link về ban đầu...');
    try {
      const res = await fetch('/api/mitm/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ resetModel, removeRootCA })
      });
      const data = await res.json();
      if (data.fullyRestored) {
        window.SG.toast(data.message || 'Đã khôi phục Antigravity IDE về mặc định 100%!');
      } else if (data.needsSudo && data.restoreCommand) {
        const isWin = data.platform === 'win32' || window.SG?.mitmInfo?.platform === 'win32';
        window.SG.toast(
          data.message || (isWin ? 'Cần chạy lệnh PowerShell Admin để hoàn tất khôi phục' : 'Cần chạy lệnh sudo trong Terminal để hoàn tất khôi phục'),
          'warning',
          5500
        );
        window.SG.copyText(
          data.restoreCommand,
          isWin
            ? 'Đã sao chép lệnh Windows 1-Click Khôi phục (dán vào PowerShell)'
            : 'Đã sao chép lệnh sudo 1-Click Khôi phục (dán vào Terminal)'
        );
      } else {
        window.SG.toast(data.message || data.error || 'Chưa thể khôi phục hoàn toàn', 'warning', 4500);
      }
      await window.checkMitmStatus();
    } catch (err) {
      window.SG.toast('Lỗi khi khôi phục Antigravity: ' + (err.message || err), 'error');
    }
  };

  window.confirmRestoreDirectLinkFactory = async function () {
    const removeCaCheckbox = document.getElementById('mitm-restore-remove-ca');
    const removeRootCA = Boolean(removeCaCheckbox && removeCaCheckbox.checked);
    const extraNote = removeRootCA
      ? '\n- Gỡ luôn chứng chỉ Switch Google Root CA khỏi máy'
      : '\n- Giữ lại Root CA đã tin cậy (tích ô bên dưới nếu muốn gỡ luôn)';
    const confirmed = window.confirm(
      'Khôi phục Direct Link & Antigravity IDE về trạng thái ban đầu?\n\n' +
        'Hành động này sẽ:\n' +
        '- Dừng Direct Link MITM Server\n' +
        '- Đặt lại Model Direct Link về mặc định (Theo Antigravity IDE)\n' +
        '- Khôi phục settings.json và Keychain / Windows Credential về nguyên bản\n' +
        '- Gỡ chuyển hướng Hosts & Port Forward 443 (sẽ copy lệnh Admin/sudo nếu cần)' +
        extraNote
    );
    if (!confirmed) return;
    await window.restoreNativeAntigravity({ resetModel: true, removeRootCA });
  };

  window.copyFullRestoreCommand = function () {
    const info = window.SG.mitmInfo || {};
    const removeCaCheckbox = document.getElementById('mitm-restore-remove-ca');
    const removeRootCA = Boolean(removeCaCheckbox && removeCaCheckbox.checked);
    const isWin = info.platform === 'win32';
    const cmd = removeRootCA
      ? (info.factoryRestoreCommand || (isWin ? info.winFactoryRestoreAdminCmd : info.unixFactoryRestoreAdminCmd) || info.restoreCommand || info.disableDnsCommand)
      : (info.restoreCommand || (isWin ? info.winRestoreAdminCmd : info.unixRestoreAdminCmd) || info.disableDnsCommand);
    if (!cmd) {
      window.SG.toast('Đang tải lệnh khôi phục, vui lòng thử lại', 'warning');
      return;
    }
    window.SG.copyText(
      cmd,
      isWin
        ? 'Đã sao chép lệnh Windows 1-Click Khôi Phục (Run as Admin)'
        : 'Đã sao chép lệnh macOS/Linux 1-Click Khôi Phục (sudo)'
    );
  };

  window.copyRestoreAntigravityCommand = function () {
    window.copyFullRestoreCommand();
  };

  window.changeMitmDirectLinkModel = async function (selectedModel) {
    if (!selectedModel) return;
    try {
      const res = await fetch('/api/mitm/model', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: selectedModel })
      });
      const data = await res.json();
      if (data.success) {
        window.SG.toast(`Đã đổi Model Direct Link sang: ${data.effectiveModel || data.directLinkModel}`);
        await window.checkMitmStatus();
      } else {
        window.SG.toast(data.error || 'Không thể đổi Model Direct Link', 'error');
      }
    } catch (err) {
      window.SG.toast('Lỗi kết nối máy chủ: ' + (err.message || err), 'error');
    }
  };

  window.syncMitmRootCA = async function () {
    window.SG.toast('Đang đồng bộ chứng chỉ Root CA vào System Keychain...');
    try {
      const res = await fetch('/api/mitm/cert/sync', { method: 'POST' });
      const data = await res.json();
      if (data.synced) {
        window.SG.toast(data.message || 'Đã đồng bộ chứng chỉ Root CA thành công!');
      } else {
        window.SG.toast(data.message || 'Cần chạy lệnh sudo trong Terminal để đồng bộ Root CA', 'warning');
      }
      await window.checkMitmStatus();
    } catch (err) {
      window.SG.toast('Lỗi khi đồng bộ Root CA: ' + (err.message || err), 'error');
    }
  };

  window.copyTrustCommand = function () {
    const cmd =
      window.SG.mitmInfo.trustCommand ||
      'sudo security add-trusted-cert -d -r trustRoot -k /Library/Keychains/System.keychain ~/.config/switch-google/mitm/rootCA.crt';
    window.SG.copyText(cmd, 'Đã sao chép lệnh tin cậy Root CA');
  };

  window.copyHostsCommand = function () {
    const cmd =
      window.SG.mitmInfo.enableDnsCommand ||
      'echo "127.0.0.1 daily-cloudcode-pa.googleapis.com" | sudo tee -a /etc/hosts';
    window.SG.copyText(cmd, 'Đã sao chép lệnh cấu hình Hosts');
  };

  window.copyPortForwardCommand = function () {
    const defaultCmd =
      'sudo sysctl -w net.inet.ip.forwarding=1 && (sudo pfctl -e 2>/dev/null || true) && echo "rdr pass on lo0 inet proto tcp from any to 127.0.0.1 port 443 -> 127.0.0.1 port 8443" | sudo pfctl -a com.apple/switchgoogle -f -';
    const cmd = window.SG.mitmInfo.portForwardCommand || defaultCmd;
    window.SG.copyText(cmd, 'Đã sao chép lệnh Port Forwarding');
  };

  window.copyDisablePortForwardCommand = function () {
    const defaultCmd = 'sudo pfctl -a com.apple/switchgoogle -F all';
    const cmd = window.SG.mitmInfo.disablePortForwardCommand || defaultCmd;
    window.SG.copyText(cmd, 'Đã sao chép lệnh hủy Port Forwarding');
  };

  window.copyUnixOneClickCommand = function () {
    const cmd = (window.SG.mitmInfo && window.SG.mitmInfo.unixOneClickAdminCmd) || '';
    if (cmd) {
      window.SG.copyText(cmd, 'Đã sao chép lệnh 1-Click (SSL + Hosts IPv4/IPv6 + Port Forward)');
    } else {
      window.SG.toast('Đang tải thông số Direct Link, vui lòng thử lại', 'warning');
    }
  };

  window.copyWinOneClickCommand = function () {
    const cmd = (window.SG.mitmInfo && window.SG.mitmInfo.winOneClickAdminCmd) || '';
    if (cmd) {
      window.SG.copyText(cmd, 'Đã sao chép lệnh PowerShell kích hoạt 1-Click cho Windows');
    } else {
      window.SG.toast('Chỉ khả dụng trên hệ điều hành Windows', 'warning');
    }
  };

  /* ========================================================================
     REMOTE & MULTI-DEVICE (TAILSCALE & CLOUDFLARE TUNNEL)
     ======================================================================== */
  let cloudflarePublicUrl = null;

  window.fetchNetworkStatus = async function () {
    try {
      const res = await fetch('/api/network/status');
      if (!res.ok) return;
      const data = await res.json();

      // Cập nhật Tailscale IP
      const tsBadge = document.getElementById('remote-tailscale-badge');
      const tsIpBadge = document.getElementById('remote-ts-ip-badge');
      const tsBox = document.getElementById('remote-ts-base-url');

      if (data.tailscale && data.tailscale.ip) {
        if (tsBadge) { tsBadge.textContent = 'Tailscale Active'; tsBadge.className = 'badge badge-success'; }
        if (tsIpBadge) tsIpBadge.textContent = data.tailscale.ip;
        if (tsBox) tsBox.textContent = `http://${data.tailscale.ip}:1909/v1`;
      } else {
        if (tsBadge) { tsBadge.textContent = 'Tailscale Offline'; tsBadge.className = 'badge badge-neutral'; }
        if (tsIpBadge) tsIpBadge.textContent = 'Chưa kết nối';
      }

      // Cập nhật Cloudflare Tunnel
      const toggle = document.getElementById('toggle-cf-tunnel');
      const cfBox = document.getElementById('remote-cf-url-box');
      const cfCopyBtn = document.getElementById('btn-copy-cf');

      if (data.cloudflare && data.cloudflare.running && data.cloudflare.url) {
        cloudflarePublicUrl = data.cloudflare.url;
        if (toggle) toggle.checked = true;
        if (cfBox) {
          cfBox.textContent = `${data.cloudflare.url}/v1`;
          cfBox.style.color = '#10B981';
        }
        if (cfCopyBtn) cfCopyBtn.disabled = false;
      } else {
        cloudflarePublicUrl = null;
        if (toggle) toggle.checked = false;
        if (cfBox) {
          cfBox.textContent = 'Chưa kích hoạt Cloudflare Tunnel';
          cfBox.style.color = 'var(--text-muted)';
        }
        if (cfCopyBtn) cfCopyBtn.disabled = true;
      }
    } catch (_) {}
  };

  window.toggleCloudflareTunnel = async function (enabled) {
    const cfBox = document.getElementById('remote-cf-url-box');
    const cfCopyBtn = document.getElementById('btn-copy-cf');
    if (cfBox) cfBox.textContent = enabled ? '⏳ Đang khởi tạo đường truyền Cloudflare...' : 'Chưa kích hoạt Cloudflare Tunnel';

    try {
      const res = await fetch('/api/network/cloudflare/toggle', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi bật/tắt Cloudflare Tunnel');

      if (data.running && data.url) {
        cloudflarePublicUrl = data.url;
        if (cfBox) {
          cfBox.textContent = `${data.url}/v1`;
          cfBox.style.color = '#10B981';
        }
        if (cfCopyBtn) cfCopyBtn.disabled = false;
        alert(`🎉 Đã kích hoạt Cloudflare Tunnel thành công!\nURL: ${data.url}`);
      } else {
        cloudflarePublicUrl = null;
        if (cfBox) {
          cfBox.textContent = 'Chưa kích hoạt Cloudflare Tunnel';
          cfBox.style.color = 'var(--text-muted)';
        }
        if (cfCopyBtn) cfCopyBtn.disabled = true;
      }
    } catch (err) {
      alert(`Lỗi: ${err.message}`);
      window.fetchNetworkStatus();
    }
  };

  window.copyCloudflareUrl = function () {
    if (cloudflarePublicUrl) {
      window.SG.copyText(`${cloudflarePublicUrl}/v1`, 'Đã sao chép Cloudflare Public URL');
    }
  };

  /* ========================================================================
     SYSTEM, DAEMON, AUTO-UPDATE & BACKUP/RESTORE
     ======================================================================== */
  window.checkSystemVersion = async function () {
    try {
      const res = await fetch('/api/system/version');
      if (!res.ok) return;
      const data = await res.json();
      window.SG.currentSystemInfo = data;

      const versionText = data.currentVersion ? `v${data.currentVersion}` : 'v1.4.4';
      const vBadge = document.getElementById('app-version-badge');
      const vSys = document.getElementById('sys-current-version');
      if (vBadge) vBadge.textContent = versionText;
      if (vSys) vSys.textContent = versionText;

      const ciBadge = document.getElementById('app-cicd-badge');
      const sysCi = document.getElementById('sys-ci-status');
      if (ciBadge) {
        if (data.ciPassed) {
          ciBadge.style.display = 'inline-block';
          ciBadge.textContent = 'CI OK';
          ciBadge.classList.remove('testing');
          ciBadge.title = data.ciDetails || 'Đã vượt qua bộ lọc CI/CD';
          if (sysCi) {
            sysCi.textContent = 'CI Verified';
            sysCi.className = 'badge badge-success';
          }
        } else if (data.ciStatus === 'in_progress') {
          ciBadge.style.display = 'inline-block';
          ciBadge.textContent = 'CI Testing';
          ciBadge.classList.add('testing');
          if (sysCi) {
            sysCi.textContent = 'CI Testing';
            sysCi.className = 'badge badge-warning';
          }
        } else {
          ciBadge.style.display = 'none';
          if (sysCi) {
            sysCi.textContent = 'Local Build';
            sysCi.className = 'badge badge-neutral';
          }
        }
      }

      const updateBtn = document.getElementById('btn-system-update');
      const updateText = document.getElementById('update-btn-text');
      const sysUpdateBtn = document.getElementById('sys-btn-update-now');
      if (updateBtn) {
        if (data.hasUpdate) {
          updateBtn.style.display = 'inline-flex';
          updateBtn.className = data.ciPassed ? 'btn btn-success btn-sm' : 'btn btn-warning btn-sm';
          if (updateText) {
            updateText.textContent = data.ciPassed
              ? `Cập nhật (${data.latestCommit})`
              : `Bản mới (${data.latestCommit})`;
          }
          if (sysUpdateBtn) sysUpdateBtn.style.display = 'inline-flex';
        } else {
          updateBtn.style.display = 'none';
          if (sysUpdateBtn) sysUpdateBtn.style.display = 'none';
        }
      }

      const autoUpdateBtn = document.getElementById('btn-toggle-autoupdate');
      if (autoUpdateBtn && data.autoUpdate) {
        const enabled = Boolean(data.autoUpdate.enabled);
        autoUpdateBtn.textContent = enabled ? 'Đang BẬT' : 'Đang TẮT';
        autoUpdateBtn.className = enabled ? 'btn btn-primary btn-sm' : 'btn btn-sm';
      }

      const autoStartBtn = document.getElementById('btn-toggle-autostart');
      const daemonBadge = document.getElementById('sys-daemon-running-badge');
      const autoStartMeta = document.getElementById('sys-autostart-meta');
      if (data.daemon) {
        const enabled = Boolean(data.daemon.autoStartEnabled);
        if (autoStartBtn) {
          autoStartBtn.textContent = enabled ? '✓ Đang BẬT (Tự khởi động)' : 'Đang TẮT';
          autoStartBtn.className = enabled ? 'btn btn-primary btn-sm' : 'btn btn-sm';
          autoStartBtn.setAttribute('aria-checked', enabled ? 'true' : 'false');
        }
        if (daemonBadge) {
          if (data.daemon.isRunning && data.daemon.pid) {
            daemonBadge.textContent = `● Đang chạy ngầm · PID ${data.daemon.pid} · :${data.daemon.port || 1909}`;
            daemonBadge.className = 'badge badge-success';
          } else {
            daemonBadge.textContent = `● Trực tuyến · :${data.daemon.port || 1909}`;
            daemonBadge.className = 'badge badge-neutral';
          }
        }
        if (autoStartMeta) {
          const mech = data.daemon.autoStartMechanism || (data.daemon.platform === 'win32' ? 'Windows Startup' : 'macOS LaunchAgent');
          const cfgPath = data.daemon.autoStartPath || '';
          autoStartMeta.textContent = cfgPath ? `${mech} · ${cfgPath}` : mech;
        }
      }
    } catch (_) { }
  };

  window.toggleAutoUpdate = async function () {
    const isEnabled = window.SG.currentSystemInfo?.autoUpdate?.enabled ?? true;
    const willEnable = !isEnabled;
    try {
      const res = await fetch('/api/system/update/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: willEnable })
      });
      const data = await res.json();
      if (data.success) {
        window.SG.toast(`Đã ${willEnable ? 'bật' : 'tắt'} tự động cập nhật ngầm`);
        window.checkSystemVersion();
      }
    } catch (err) {
      window.SG.toast(`Lỗi: ${err.message}`, 'error');
    }
  };

  window.toggleAutoStart = async function () {
    const isEnabled = window.SG.currentSystemInfo?.daemon?.autoStartEnabled || false;
    const willEnable = !isEnabled;
    const btn = document.getElementById('btn-toggle-autostart');
    if (btn) {
      btn.disabled = true;
      btn.textContent = willEnable ? 'Đang bật...' : 'Đang tắt...';
    }
    try {
      const res = await fetch('/api/system/daemon/autostart', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: willEnable })
      });
      const data = await res.json();
      if (data.success) {
        window.SG.toast(data.message || `Đã ${willEnable ? 'bật' : 'tắt'} khởi động cùng máy`);
        await window.checkSystemVersion();
      } else {
        window.SG.toast(data.message || 'Không thể đổi cấu hình khởi động', 'error');
        await window.checkSystemVersion();
      }
    } catch (err) {
      window.SG.toast(`Lỗi kết nối: ${err.message}`, 'error');
      await window.checkSystemVersion();
    } finally {
      if (btn) btn.disabled = false;
    }
  };

  window.triggerSystemUpdate = async function () {
    if (!confirm('Cập nhật Switch Google lên phiên bản mới nhất từ GitHub và tự động build lại?')) return;
    window.SG.toast('Đang tải bản cập nhật từ GitHub và biên dịch lại...');
    try {
      const res = await fetch('/api/system/update', { method: 'POST' });
      const data = await res.json();
      if (data.success) {
        window.SG.toast('Cập nhật thành công! Đang khởi động lại máy chủ để nạp bản mới...');
        try {
          await fetch('/api/system/restart', { method: 'POST' });
        } catch (_) {}
        setTimeout(() => window.location.reload(), 3000);
      } else {
        window.SG.toast(data.message || 'Cập nhật thất bại', 'error');
      }
    } catch (err) {
      window.SG.toast(`Lỗi kết nối: ${err.message}`, 'error');
    }
  };

  window.triggerSystemRestart = async function () {
    if (!confirm('Khởi động lại Switch Google Server? Kết nối sẽ gián đoạn vài giây.')) return;
    window.SG.toast('Đang gửi lệnh khởi động lại máy chủ...');
    try {
      await fetch('/api/system/restart', { method: 'POST' });
      setTimeout(() => window.location.reload(), 3000);
    } catch (_) { }
  };

  window.triggerAutoRecover = async function () {
    window.SG.toast('Đang quét các tài khoản bị chặn Antigravity...');
    try {
      const res = await fetch('/api/auto-recover', { method: 'POST' });
      const data = await res.json();
      if (res.ok) {
        window.SG.toast(data.message || 'Hoàn tất quét tự phục hồi');
        window.fetchSwitchStatus?.();
      } else {
        window.SG.toast(data.error || 'Không thể chạy tự phục hồi', 'error');
      }
    } catch (err) {
      window.SG.toast(`Lỗi kết nối: ${err.message}`, 'error');
    }
  };

  /* Backup & Restore (JSON + SQLite) */
  window.downloadBackup = async function () {
    window.SG.toast('Đang xuất file sao lưu JSON...');
    try {
      const res = await fetch('/api/backup/export');
      if (!res.ok) return window.SG.toast('Lỗi khi xuất file sao lưu', 'error');
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `switch-google-backup-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
      window.SG.toast('Đã tải xuống file sao lưu JSON');
    } catch (_) {
      window.SG.toast('Lỗi mạng khi xuất sao lưu', 'error');
    }
  };

  window.handleBackupFile = function (event) {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async (e) => {
      try {
        const json = JSON.parse(e.target.result);
        const incomingProfiles = json?.storage?.profiles || json?.data?.profiles || json?.profiles || {};
        const incomingCount = Object.keys(incomingProfiles).length;
        if (incomingCount === 0) {
          return window.SG.toast('File sao lưu không chứa tài khoản hợp lệ.', 'error');
        }

        const isClean = confirm(`Phát hiện ${incomingCount} tài khoản trong file sao lưu "${file.name}".\n\n- Bấm OK để THAY THẾ HOÀN TOÀN (chuyển trọn gói sang máy này).\n- Bấm Cancel để GỘP THÊM vào các tài khoản hiện tại.`);
        const mode = isClean ? 'clean' : 'merge';

        window.SG.toast(`Đang nạp ${incomingCount} tài khoản (chế độ ${mode === 'clean' ? 'thay thế' : 'gộp'})...`);
        const res = await fetch(`/api/backup/import?mode=${mode}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...json, mode })
        });
        const data = await res.json();
        if (res.ok) {
          window.SG.toast(data.message || 'Phục hồi sao lưu JSON thành công');
          window.fetchSwitchStatus?.();
          window.fetchApiKeys?.();
          window.fetchCombos?.();
          window.fetchSubscriptionsList?.();
          window.fetchAuditLogs?.();
          window.fetchLocalSnapshots?.();
        } else {
          window.SG.toast(data.error || 'Lỗi phục hồi JSON', 'error');
        }
      } catch (err) {
        window.SG.toast(`File JSON không hợp lệ: ${err.message}`, 'error');
      }
      event.target.value = '';
    };
    reader.readAsText(file);
  };

  window.exportSqliteDatabase = function () {
    window.SG.toast('Đang tải cơ sở dữ liệu SQLite (.sqlite)...');
    window.location.href = '/api/backup/sqlite';
  };

  window.handleSqliteBackupFile = async function (event) {
    const file = event.target.files?.[0];
    if (!file) return;
    if (!confirm(`Phục hồi cơ sở dữ liệu từ file SQLite "${file.name}"? Dữ liệu hiện tại sẽ được cập nhật.`)) {
      event.target.value = '';
      return;
    }

    window.SG.toast('Đang nạp cơ sở dữ liệu SQLite...');
    try {
      const arrayBuffer = await file.arrayBuffer();
      const res = await fetch('/api/backup/sqlite', {
        method: 'POST',
        headers: { 'Content-Type': 'application/vnd.sqlite3' },
        body: arrayBuffer
      });
      const data = await res.json();
      if (res.ok) {
        window.SG.toast('Phục hồi cơ sở dữ liệu SQLite thành công');
        window.fetchSwitchStatus?.();
        window.fetchCombos?.();
        window.fetchApiKeys?.();
        window.fetchAnalyticsData?.();
      } else {
        window.SG.toast(data.error || 'Không thể phục hồi SQLite', 'error');
      }
    } catch (err) {
      window.SG.toast(`Lỗi khi nạp SQLite: ${err.message}`, 'error');
    }
    event.target.value = '';
  };

  /* Encrypted AES-256-GCM Backup & Restore */
  window.downloadEncryptedBackup = async function () {
    const passInput = document.getElementById('backup-passphrase-input');
    const passphrase = passInput ? passInput.value.trim() : '';
    window.SG.toast('Đang mã hóa AES-256-GCM và xuất bản sao lưu tài khoản...');
    try {
      const res = await fetch('/api/backup/export-encrypted', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passphrase })
      });
      if (!res.ok) return window.SG.toast('Lỗi khi xuất file sao lưu mã hóa', 'error');
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `switch-google-accounts-${new Date().toISOString().slice(0, 10)}.enc.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
      window.SG.toast('Đã tải xuống file sao lưu mã hóa AES-256-GCM (.enc.json)');
    } catch (_) {
      window.SG.toast('Lỗi mạng khi xuất sao lưu mã hóa', 'error');
    }
  };

  window.handleEncryptedBackupFile = function (event) {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async (e) => {
      try {
        const rawText = e.target.result;
        const parsed = JSON.parse(rawText);
        const passInput = document.getElementById('backup-passphrase-input');
        let passphrase = passInput ? passInput.value.trim() : '';
        if (parsed.kdf === 'scrypt' && !passphrase) {
          passphrase = prompt('Bản sao lưu này được bảo vệ bằng mật khẩu. Vui lòng nhập mật khẩu giải mã:') || '';
        }
        window.SG.toast('Đang giải mã và khôi phục tài khoản...');
        const res = await fetch('/api/backup/import-encrypted', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ encryptedContent: rawText, passphrase })
        });
        const data = await res.json();
        if (res.ok) {
          window.SG.toast(data.message || 'Khôi phục tài khoản mã hóa thành công');
          window.fetchSwitchStatus?.();
          window.fetchSubscriptionsList?.();
          window.fetchCombos?.();
          window.fetchApiKeys?.();
          window.fetchLocalSnapshots?.();
        } else {
          window.SG.toast(data.error || 'Lỗi giải mã file sao lưu', 'error');
        }
      } catch (err) {
        window.SG.toast(`File sao lưu mã hóa không hợp lệ: ${err.message}`, 'error');
      }
      event.target.value = '';
    };
    reader.readAsText(file);
  };

  /* Local Snapshots Management */
  window.fetchLocalSnapshots = async function () {
    const container = document.getElementById('local-snapshots-list');
    if (!container) return;
    try {
      const res = await fetch('/api/backup/snapshots');
      const data = await res.json();
      const list = data.snapshots || [];
      if (list.length === 0) {
        container.innerHTML = '<div style="padding: 10px; color: var(--text-muted); text-align: center;">Chưa có bản sao lưu tự động nào tại máy chủ. Bấm "+ Tạo Điểm Lưu Ngay" để lưu.</div>';
        return;
      }
      container.innerHTML = list.map((s) => {
        const dt = new Date(s.createdAt).toLocaleString('vi-VN');
        const kb = (s.size / 1024).toFixed(1) + ' KB';
        const safeName = window.SG.escapeHtml(s.filename);
        return `
          <div style="display: flex; justify-content: space-between; align-items: center; padding: 7px 10px; border-bottom: 1px solid var(--border-subtle); gap: 8px;">
            <div style="min-width: 0;">
              <div style="font-weight: 600; color: var(--text-primary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${safeName}</div>
              <div style="font-size: 0.74rem; color: var(--text-muted);">${dt} · <strong>${s.profileCount} tài khoản</strong> · ${kb} · <span class="badge badge-neutral">${window['SG']['escapeHtml'](s.reason)}</span></div>
            </div>
            <div style="display: flex; gap: 6px; flex-shrink: 0;">
              <button class="btn btn-primary btn-sm" onclick="restoreSnapshotByName('${window.SG.encodeArg(s.filename)}')">Khôi phục</button>
              <button class="btn btn-danger btn-sm" onclick="deleteSnapshotByName('${window.SG.encodeArg(s.filename)}')">Xóa</button>
            </div>
          </div>
        `;
      }).join('');
    } catch (_) {
      container.innerHTML = '<div style="padding: 10px; color: var(--status-err);">Không thể tải danh sách bản sao lưu.</div>';
    }
  };

  window.createManualSnapshot = async function () {
    window.SG.toast('Đang tạo điểm khôi phục tài khoản trên máy chủ...');
    try {
      const res = await fetch('/api/backup/snapshots', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'manual-checkpoint' })
      });
      const data = await res.json();
      if (res.ok) {
        window.SG.toast(data.message || 'Đã tạo điểm khôi phục thành công');
        window.fetchLocalSnapshots();
      } else {
        window.SG.toast(data.error || 'Lỗi tạo snapshot', 'error');
      }
    } catch (_) {
      window.SG.toast('Lỗi mạng khi tạo snapshot', 'error');
    }
  };

  window.restoreSnapshotByName = async function (encodedName) {
    const filename = decodeURIComponent(encodedName);
    if (!confirm(`Khôi phục toàn bộ tài khoản từ điểm lưu "${filename}"?`)) return;
    window.SG.toast('Đang khôi phục dữ liệu tài khoản...');
    try {
      const res = await fetch('/api/backup/snapshots/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename })
      });
      const data = await res.json();
      if (res.ok) {
        window.SG.toast(data.message || 'Khôi phục thành công');
        window.fetchSwitchStatus?.();
        window.fetchSubscriptionsList?.();
        window.fetchCombos?.();
        window.fetchApiKeys?.();
      } else {
        window.SG.toast(data.error || 'Khôi phục thất bại', 'error');
      }
    } catch (_) {
      window.SG.toast('Lỗi mạng khi khôi phục snapshot', 'error');
    }
  };

  window.deleteSnapshotByName = async function (encodedName) {
    const filename = decodeURIComponent(encodedName);
    if (!confirm(`Xóa bản sao lưu "${filename}"?`)) return;
    try {
      const res = await fetch(`/api/backup/snapshots/${encodeURIComponent(filename)}`, { method: 'DELETE' });
      if (res.ok) {
        window.SG.toast('Đã xóa bản sao lưu');
        window.fetchLocalSnapshots();
      }
    } catch (_) {}
  };

  /* ========================================================================
     SMART ROUTING TRACES & SIMULATOR
     ======================================================================== */
  /* ========================================================================
     ANIMATED SMART ROUTING TOPOLOGY (REAL-TIME TRAFFIC DRIVEN)
     ======================================================================== */
  window.renderSmartRoutingTopology = function (activeState) {
    const stage = document.getElementById('smart-topo-stage-container');
    const modelsList = document.getElementById('smart-topo-models-list');
    const pathsGroup = document.getElementById('smart-svg-paths-group');
    const decisionBadge = document.getElementById('smart-topo-decision-badge');
    const reasonSummary = document.getElementById('smart-topo-reason-summary');
    const comboNameEl = document.getElementById('smart-topo-combo-name');
    const activeBadgeEl = document.getElementById('smart-topo-active-badge');
    const callerCard = document.getElementById('smart-caller-card');
    const callerPin = document.getElementById('smart-caller-pin');
    const hubPinLeft = document.getElementById('smart-hub-pin-left');
    const hubPinRight = document.getElementById('smart-hub-pin-right');

    if (!stage || !modelsList || !pathsGroup) return;

    // Gộp danh sách model từ combo hiện tại + các model Dịch Vụ AI Mở Rộng đã kết nối
    const combo = window.SG_ALL_COMBOS?.find((c) => c.strategy === 'smart-routing') || window.SG_ALL_COMBOS?.[0];
    const extModelIds = Array.isArray(window.SG_EXTERNAL_MODELS) ? window.SG_EXTERNAL_MODELS.map((em) => em.id) : [];
    const baseModels = (activeState?.models && activeState.models.length > 0)
      ? activeState.models
      : (combo?.models && combo.models.length > 0
          ? combo.models
          : ['gemini-3-flash', 'gemini-3.5-flash-lite', 'gemini-4-neon-high', 'gemini-4-hydrogen-high', 'claude-sonnet-5-5-high']);

    const models = Array.from(new Set([...baseModels, ...extModelIds]));
    if (activeState?.targetModel && !models.includes(activeState.targetModel)) {
      models.unshift(activeState.targetModel);
    }

    const isTransmitting = Boolean(activeState?.isTransmitting);
    const isSimulated = Boolean(activeState?.isSimulated);
    const targetModel = activeState?.targetModel || models[0];
    const isComplex = activeState?.isComplex ?? false;
    const score = activeState?.score ?? (isComplex ? 45 : 0);
    const reason = activeState?.reason || (isTransmitting
      ? (isComplex ? 'Đang truyền tải yêu cầu phức tạp...' : 'Đang truyền tải tác vụ nhanh...')
      : 'Chờ tín hiệu request thực tế từ /v1/chat/completions...');
    const comboName = activeState?.comboName || combo?.name || 'AI';

    if (comboNameEl) comboNameEl.textContent = `${comboName} (Smart-Routing)`;
    if (activeBadgeEl) {
      if (isTransmitting && !isSimulated) {
        activeBadgeEl.className = 'badge badge-success';
        activeBadgeEl.innerHTML = `<span style="display:inline-block;width:6px;height:6px;border-radius:50%;background:#10B981;margin-right:4px;box-shadow:0 0 8px #10B981;"></span>⚡ ĐANG TRUYỀN TẢI REAL-TIME`;
      } else if (isSimulated) {
        activeBadgeEl.className = 'badge badge-warning';
        activeBadgeEl.textContent = '🧪 ĐANG MÔ PHỎNG LUỒNG';
      } else {
        activeBadgeEl.className = 'badge badge-neutral';
        activeBadgeEl.textContent = '⏸ STANDBY (Chờ Request)';
      }
    }

    if (callerCard) callerCard.classList.toggle('active-target', isTransmitting);
    if (callerPin) callerPin.classList.toggle('active', isTransmitting);
    if (hubPinLeft) hubPinLeft.classList.toggle('active', isTransmitting);
    if (hubPinRight) hubPinRight.classList.toggle('active', isTransmitting);

    if (decisionBadge) {
      if (!activeState?.targetModel && !isTransmitting) {
        decisionBadge.className = 'badge badge-neutral';
        decisionBadge.textContent = '⏸ Chờ lưu lượng';
      } else if (isComplex) {
        decisionBadge.className = 'badge badge-warning';
        decisionBadge.textContent = `🔥 Smart Tier (${score}đ)`;
      } else {
        decisionBadge.className = 'badge badge-success';
        decisionBadge.textContent = `⚡ Fast Tier (${score}đ)`;
      }
    }
    if (reasonSummary) reasonSummary.textContent = reason;

    const esc = window.SG?.escapeHtml || ((s) => String(s || ''));

    // Render danh sách nodes model bên phải với phong cách UniFi OS / Cyberpunk HUD
    let modelsHtml = `<div style="font-size: 0.72rem; font-weight: 700; color: var(--text-muted); text-transform: uppercase; letter-spacing: 0.06em; margin-bottom: 2px;">2. Phân Tuyến Model (${models.length} Nodes)</div>`;
    models.forEach((m, idx) => {
      const isTarget = m === targetModel;
      const isLiveNode = isTarget && isTransmitting;
      const extObj = Array.isArray(window.SG_EXTERNAL_MODELS) ? window.SG_EXTERNAL_MODELS.find((em) => em.id === m) : null;
      const tagColor = typeof getModelTagColor === 'function' ? getModelTagColor(m) : 'var(--brand)';
      modelsHtml += `
        <div class="smart-node-card ${isLiveNode ? 'active-target' : (isTarget ? '' : 'bypassed')}" id="smart-node-m-${idx}" style="${isTarget && !isLiveNode ? 'border-color: rgba(20, 212, 182, 0.45); opacity: 0.92;' : ''}">
          <div class="smart-pin-socket pin-left ${isLiveNode ? 'active' : ''}" id="smart-node-pin-${idx}"></div>
          <div style="display: flex; align-items: center; gap: 8px; min-width: 0; flex: 1;">
            <span style="font-size: 0.95rem; flex-shrink: 0;">${isLiveNode ? '🟢' : (isTarget ? '🔵' : '⚪')}</span>
            <div style="min-width: 0; flex: 1;">
              <div style="font-size: 0.78rem; font-family: var(--font-mono); font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: ${tagColor};" title="${esc(m)}">
                ${esc(m)}
              </div>
              <div style="font-size: 0.65rem; color: var(--text-muted); font-family: var(--font-mono); display: flex; align-items: center; gap: 4px;">
                <span>${extObj ? `🌐 ${esc(extObj.providerId)}` : `Priority #${idx + 1}`}</span>
                <span>·</span>
                <span>${isLiveNode ? '⚡ Transmitting' : (isTarget ? 'Last Routed' : 'Standby')}</span>
              </div>
            </div>
          </div>
          ${isLiveNode
            ? '<span class="badge badge-success" style="font-size: 0.62rem; padding: 2px 6px; font-weight: 700; flex-shrink: 0;">⚡ LIVE</span>'
            : (isTarget
                ? '<span class="badge badge-primary" style="font-size: 0.6rem; padding: 2px 5px; flex-shrink: 0;">LAST</span>'
                : `<span class="badge badge-neutral" style="font-size: 0.6rem; padding: 1px 4px; flex-shrink: 0;">#${idx + 1}</span>`)}
        </div>
      `;
    });
    modelsList.innerHTML = modelsHtml;

    // Vẽ cáp quang laser từ Client -> Hub và từ Hub -> Models theo đúng trạng thái thực tế
    setTimeout(() => {
      drawSmartTopologyLaserCables(models, targetModel, isTransmitting);
    }, 40);
  };

  function drawSmartTopologyLaserCables(models, targetModel, isTransmitting = false) {
    const wrapRight = document.getElementById('smart-topo-cables-right-wrap');
    const pathsRightGroup = document.getElementById('smart-svg-paths-group');
    const wrapLeft = document.getElementById('smart-topo-cables-left-wrap');
    const pathsLeftGroup = document.getElementById('smart-svg-left-paths-group');

    // 1. Vẽ cáp quang bên trái: Client Caller -> Hub Left Pin
    if (wrapLeft && pathsLeftGroup) {
      const wrapLeftRect = wrapLeft.getBoundingClientRect();
      const clientPin = document.getElementById('smart-caller-pin');
      const hubLeftPin = document.getElementById('smart-hub-pin-left');
      if (clientPin && hubLeftPin && wrapLeftRect.width > 0) {
        const cPinRect = clientPin.getBoundingClientRect();
        const hPinRect = hubLeftPin.getBoundingClientRect();

        const startX = 0;
        const startY = (cPinRect.top + cPinRect.height / 2) - wrapLeftRect.top;
        const endX = wrapLeftRect.width;
        const endY = (hPinRect.top + hPinRect.height / 2) - wrapLeftRect.top;

        const cp1X = endX * 0.45;
        const cp2X = endX * 0.55;
        const d = `M ${startX},${startY} C ${cp1X},${startY} ${cp2X},${endY} ${endX},${endY}`;

        if (isTransmitting) {
          pathsLeftGroup.innerHTML = `
            <path id="smart-path-left" d="${d}" stroke="rgba(20, 212, 182, 0.22)" stroke-width="7" fill="none" class="smart-cable-laser-pulse" />
            <path d="${d}" class="smart-cable-laser" stroke="url(#grad-laser-flow)" stroke-width="3.2" />
            <!-- Hiệu ứng chuyển động hạt photon truyền dữ liệu Client -> Hub -->
            <circle r="4.5" class="smart-data-packet">
              <animateMotion dur="0.9s" repeatCount="indefinite" path="${d}" />
            </circle>
            <circle r="3" fill="#38bdf8" opacity="0.85">
              <animateMotion dur="0.9s" begin="0.45s" repeatCount="indefinite" path="${d}" />
            </circle>
            <circle cx="${startX}" cy="${startY}" r="5" fill="none" stroke="#14d4b6" class="smart-pulse-wave" />
            <circle cx="${endX}" cy="${endY}" r="5" fill="none" stroke="#38bdf8" class="smart-pulse-wave" />
          `;
        } else {
          pathsLeftGroup.innerHTML = `
            <path d="${d}" class="smart-cable-dim" stroke="rgba(148, 163, 184, 0.25)" stroke-width="2" fill="none" />
          `;
        }
      }
    }

    // 2. Vẽ cáp quang bên phải: Hub Right Pin -> Target Model Node Left Pin
    if (!wrapRight || !pathsRightGroup) return;

    const wrapRect = wrapRight.getBoundingClientRect();
    const width = wrapRect.width || 120;
    const hubRightPin = document.getElementById('smart-hub-pin-right');
    const startY = hubRightPin
      ? (hubRightPin.getBoundingClientRect().top + hubRightPin.getBoundingClientRect().height / 2) - wrapRect.top
      : (wrapRect.height / 2);

    let pathsSvg = '';
    let floatingBadges = '';

    models.forEach((m, idx) => {
      const pinEl = document.getElementById(`smart-node-pin-${idx}`);
      if (!pinEl) return;
      const pinRect = pinEl.getBoundingClientRect();
      const endY = (pinRect.top + pinRect.height / 2) - wrapRect.top;
      const isTarget = m === targetModel;

      const cp1X = width * 0.45;
      const cp2X = width * 0.55;
      const d = `M 0,${startY} C ${cp1X},${startY} ${cp2X},${endY} ${width},${endY}`;

      if (isTarget && isTransmitting) {
        pathsSvg += `
          <path id="smart-path-right-${idx}" d="${d}" stroke="rgba(20, 212, 182, 0.28)" stroke-width="8" fill="none" class="smart-cable-laser-pulse" />
          <path d="${d}" class="smart-cable-laser" stroke="url(#grad-laser-flow)" stroke-width="3.4" />
          <!-- Hiệu ứng chuyển động luồng hạt photon truyền dữ liệu Hub -> Target Model -->
          <circle r="5" class="smart-data-packet">
            <animateMotion dur="0.8s" repeatCount="indefinite" path="${d}" />
          </circle>
          <circle r="3.2" fill="#38bdf8" opacity="0.9">
            <animateMotion dur="0.8s" begin="0.4s" repeatCount="indefinite" path="${d}" />
          </circle>
          <circle cx="0" cy="${startY}" r="5" fill="none" stroke="#14d4b6" class="smart-pulse-wave" />
          <circle cx="${width}" cy="${endY}" r="5" fill="none" stroke="#38bdf8" class="smart-pulse-wave" />
        `;

        // HUD Floating Badge trên đường cáp đang truyền dữ liệu thực tế
        const midX = width * 0.5;
        const midY = (startY + endY) / 2;
        floatingBadges += `
          <g transform="translate(${midX - 40}, ${midY - 11})">
            <rect width="80" height="22" rx="5" fill="#0B132B" stroke="#14d4b6" stroke-width="1.3" style="filter: drop-shadow(0 0 6px rgba(20,212,182,0.4));" />
            <text x="40" y="11.5" font-family="var(--font-mono)" font-size="9.5px" font-weight="700" fill="#14d4b6" text-anchor="middle" dominant-baseline="middle">⚡ TRANSMITTING</text>
          </g>
        `;
      } else if (isTarget && !isTransmitting) {
        // Đường dẫn của request gần nhất ở trạng thái tĩnh (Standby route)
        pathsSvg += `
          <path d="${d}" stroke="rgba(20, 212, 182, 0.35)" stroke-width="2" stroke-dasharray="4 4" fill="none" />
        `;
        const midX = width * 0.5;
        const midY = (startY + endY) / 2;
        floatingBadges += `
          <g transform="translate(${midX - 32}, ${midY - 10})">
            <rect width="64" height="18" rx="4" fill="rgba(15, 23, 42, 0.85)" stroke="rgba(148, 163, 184, 0.4)" stroke-width="1" />
            <text x="32" y="9.5" font-family="var(--font-mono)" font-size="8.5px" font-weight="600" fill="#94a3b8" text-anchor="middle" dominant-baseline="middle">STANDBY</text>
          </g>
        `;
      } else {
        pathsSvg += `
          <path d="${d}" class="smart-cable-dim" />
        `;
      }
    });

    pathsRightGroup.innerHTML = pathsSvg + floatingBadges;
  }

  window.addEventListener('resize', () => {
    if (document.getElementById('smart-topo-stage-container')) {
      window.renderSmartRoutingTopology();
    }
  });

  window.fetchSmartRoutingTraces = async function () {
    const tbody = document.getElementById('smart-traces-table-body');
    const badge = document.getElementById('smart-trace-count-badge');
    if (!tbody) return;

    try {
      const res = await fetch('/api/smart-routing/traces?limit=30');
      if (!res.ok) return;
      const data = await res.json();
      const traces = data.traces || [];

      if (badge) {
        badge.textContent = `${traces.length} requests`;
      }

      // Render sơ đồ chuyển động theo đúng trạng thái thực tế thời gian thực (Real-time traffic)
      if (traces.length > 0) {
        const latest = traces[0];
        const ageMs = Date.now() - (latest.timestamp || 0);
        const isLiveActive = latest.status === 'pending' || ageMs <= 8000;
        window.renderSmartRoutingTopology({
          targetModel: latest.chosenModel,
          models: latest.candidateModels,
          isComplex: latest.isComplex,
          score: latest.score,
          reason: (latest.reasons || []).join(' | '),
          comboName: latest.comboName,
          isTransmitting: isLiveActive,
          isSimulated: false
        });
      } else {
        window.renderSmartRoutingTopology({ isTransmitting: false });
      }

      if (traces.length === 0) {
        tbody.innerHTML = `<tr><td colspan="7" class="table-empty">Chưa có luồng Smart-Routing nào được ghi nhận. Hãy gửi yêu cầu qua OpenAI Gateway để xem trace.</td></tr>`;
        return;
      }

      const esc = window.SG?.escapeHtml || ((s) => String(s || ''));

      tbody.innerHTML = traces
        .map((t) => {
          const timeStr = new Date(t.timestamp).toLocaleTimeString('vi-VN', {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit'
          });

          const isComplexBadge = t.isComplex
            ? `<span class="badge badge-warning" style="font-size: 0.7rem; font-weight: 700;">🔥 Phức Tạp (${t.score}đ)</span>`
            : `<span class="badge badge-success" style="font-size: 0.7rem; font-weight: 700;">⚡ Nhanh / Thường (${t.score}đ)</span>`;

          let statusBadge = '<span class="badge badge-neutral">Đang xử lý</span>';
          if (t.status === 'success') {
            statusBadge = '<span class="badge badge-success">✓ Thành công</span>';
          } else if (t.status === 'failover') {
            statusBadge = '<span class="badge badge-warning">⚠️ Failover</span>';
          } else if (t.status === 'error') {
            statusBadge = `<span class="badge badge-danger" title="${esc(t.errorMessage || '')}">❌ Thất bại</span>`;
          }

          const latencyStr = t.latencyMs ? `${(t.latencyMs / 1000).toFixed(2)}s` : '...';
          const promptShort = esc(t.userPromptPreview || '').replace(/"/g, '&quot;');

          return `
            <tr>
              <td style="font-size: 0.75rem; color: var(--text-muted); font-family: var(--font-mono);">${timeStr}</td>
              <td style="font-weight: 600; font-size: 0.8rem;">${esc(t.comboName)}</td>
              <td>${isComplexBadge}</td>
              <td style="font-size: 0.78rem;">
                <div style="font-weight: 500; color: var(--text-primary); margin-bottom: 2px;">${esc((t.reasons || []).join(' | ') || 'N/A')}</div>
                <div style="font-size: 0.72rem; color: var(--text-muted); font-family: var(--font-mono); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 320px;" title="${promptShort}">
                  "${promptShort}"
                </div>
              </td>
              <td>
                <span style="font-family: var(--font-mono); font-size: 0.8rem; font-weight: 700; color: ${getModelTagColor(t.chosenModel)};">
                  ${esc(t.chosenModel)}
                </span>
              </td>
              <td style="font-size: 0.78rem; font-family: var(--font-mono);">${latencyStr}</td>
              <td>${statusBadge}</td>
            </tr>
          `;
        })
        .join('');
    } catch (_) {
      if (tbody) {
        tbody.innerHTML = `<tr><td colspan="7" class="table-empty" style="color: var(--danger);">Lỗi kết nối khi tải lịch sử Smart-Routing</td></tr>`;
      }
    }
  };

  window.clearSmartRoutingTraces = async function () {
    try {
      const res = await fetch('/api/smart-routing/traces', { method: 'DELETE' });
      if (res.ok) {
        window.SG.toast('Đã xóa toàn bộ nhật ký Smart-Routing');
        window.fetchSmartRoutingTraces();
      }
    } catch (_) {
      window.SG.toast('Lỗi khi xóa logs', 'error');
    }
  };

  window.runSmartRoutingSimulation = async function () {
    const inputEl = document.getElementById('smart-simulate-input');
    const comboEl = document.getElementById('smart-simulate-combo-select');
    const toolsEl = document.getElementById('smart-simulate-tools');
    const resBox = document.getElementById('smart-simulate-result');

    const text = inputEl ? inputEl.value.trim() : '';
    if (!text) {
      return window.SG.toast('Vui lòng nhập nội dung câu hỏi hoặc code để phân tích', 'error');
    }

    const comboId = comboEl ? comboEl.value : '';
    const hasTools = toolsEl ? toolsEl.checked : true;
    const fakeTools = hasTools ? [{ type: 'function', function: { name: 'read_file' } }] : [];

    try {
      const res = await fetch('/api/smart-routing/simulate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, comboId, tools: fakeTools })
      });
      const data = await res.json();
      if (!res.ok) {
        return window.SG.toast(data.error || 'Lỗi khi mô phỏng', 'error');
      }

      if (resBox) {
        resBox.style.display = 'block';
        const esc = window.SG?.escapeHtml || ((s) => String(s || ''));
        const complexityBadge = data.isComplex
          ? `<span class="badge badge-warning" style="font-size: 0.75rem; font-weight: 700;">🔥 TÁC VỤ PHỨC TẠP (${data.score} điểm)</span>`
          : `<span class="badge badge-success" style="font-size: 0.75rem; font-weight: 700;">⚡ TÁC VỤ NHANH / ĐIỀU PHỐI (${data.score} điểm)</span>`;

        const modelsPills = (data.prioritizedModels || [])
          .map((m, idx) => {
            const isTop = idx === 0;
            return `
              <span style="display: inline-flex; align-items: center; gap: 4px; padding: 3px 8px; border-radius: 4px; font-size: 0.75rem; font-family: var(--font-mono); background: ${isTop ? 'var(--brand)' : 'var(--bg-subtle, rgba(0,0,0,0.05))'}; color: ${isTop ? '#fff' : 'var(--text-primary)'}; font-weight: ${isTop ? '700' : 'normal'};">
                ${isTop ? '🥇 ' : `${idx + 1}. `}${esc(m)}
              </span>
            `;
          })
          .join(' ');

        resBox.innerHTML = `
          <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; flex-wrap: wrap; gap: 8px;">
            <div style="display: flex; align-items: center; gap: 8px;">
              ${complexityBadge}
              <span style="font-size: 0.78rem; color: var(--text-muted);">Combo: <strong>${esc(data.comboName)}</strong></span>
            </div>
            <div style="font-size: 0.78rem;">
              Model khuyên dùng ưu tiên 1: <strong style="color: ${getModelTagColor(data.recommendedModel)}; font-family: var(--font-mono);">${esc(data.recommendedModel || 'N/A')}</strong>
            </div>
          </div>
          <div style="font-size: 0.78rem; color: var(--text-secondary); margin-bottom: 10px;">
            <strong>Lý do đánh giá:</strong> ${esc(data.reason || 'N/A')}
          </div>
          <div style="font-size: 0.78rem; color: var(--text-muted); margin-bottom: 6px;">
            <strong>Thứ tự ưu tiên gọi model (Fallback Chain):</strong>
          </div>
          <div style="display: flex; flex-wrap: wrap; gap: 6px;">
            ${modelsPills}
          </div>
        `;

        // Cập nhật luôn sơ đồ chuyển động theo kết quả giả lập trong 6 giây rồi tự quay lại trạng thái thực tế
        window.renderSmartRoutingTopology({
          targetModel: data.recommendedModel,
          models: data.prioritizedModels,
          isComplex: data.isComplex,
          score: data.score,
          reason: data.reason,
          comboName: data.comboName,
          isTransmitting: true,
          isSimulated: true
        });
        setTimeout(() => {
          window.fetchSmartRoutingTraces?.();
        }, 6000);
      }
    } catch (err) {
      window.SG.toast(`Lỗi kết nối: ${err.message}`, 'error');
    }
  };

  // Cập nhật danh sách combo vào dropdown simulator khi tải combo
  const originFetchCombos = window.fetchCombos;
  window.fetchCombos = async function () {
    if (originFetchCombos) await originFetchCombos();
    const select = document.getElementById('smart-simulate-combo-select');
    if (select && window.SG_ALL_COMBOS) {
      const currentVal = select.value;
      let opts = '<option value="">(Tất cả Models)</option>';
      window.SG_ALL_COMBOS.forEach((c) => {
        opts += `<option value="${window.SG.encodeArg(c.id)}">${window.SG.escapeHtml(c.name)} (${c.strategy})</option>`;
      });
      select.innerHTML = opts;
      if (currentVal) select.value = currentVal;
    }
    // Tự động tải trace luôn khi tải combos
    window.fetchSmartRoutingTraces();
  };
})();
