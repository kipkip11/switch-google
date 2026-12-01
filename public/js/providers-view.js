/* ==========================================================================
   Switch Google — Dịch Vụ AI Mở Rộng & Dedicated Provider Inspector Controller
   ========================================================================== */

(function () {
  let providersCache = [];
  let selectedProviderId = null;

  function esc(str) {
    if (window.SG && typeof window.SG.escapeHtml === 'function') {
      return window.SG.escapeHtml(String(str ?? ''));
    }
    if (typeof window.escapeHtml === 'function') {
      return window.escapeHtml(String(str ?? ''));
    }
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  window.fetchProviders = async function () {
    const container = document.getElementById('providers-catalog-container');
    if (!container) return;

    try {
      const res = await fetch('/api/providers');
      const data = await res.json();
      providersCache = data.providers || [];
      if (selectedProviderId && !providersCache.some((p) => p.id === selectedProviderId)) {
        selectedProviderId = providersCache.length > 0 ? providersCache[0].id : null;
      }
      renderProvidersCatalog(providersCache);
      if (selectedProviderId) {
        renderProviderInspector(selectedProviderId);
      } else {
        const inspector = document.getElementById('provider-inspector-container');
        if (inspector) inspector.style.display = 'none';
      }
      if (typeof window.fetchCombos === 'function') window.fetchCombos();
      if (typeof window.loadDetailedAnalytics === 'function') window.loadDetailedAnalytics();
    } catch (e) {
      container.innerHTML = `<div class="card" style="color: var(--status-err); padding: 20px; background: var(--bg-surface); border: 1.5px solid var(--border-default);">Lỗi tải danh sách dịch vụ: ${esc(e.message)}</div>`;
    }
  };

  function renderProvidersCatalog(providers) {
    const container = document.getElementById('providers-catalog-container');
    if (!container) return;

    if (!providers || providers.length === 0) {
      container.innerHTML = `
        <div class="empty-state" style="padding: 40px; text-align: center; background: var(--bg-surface); border-radius: var(--radius-lg); border: 1.5px dashed var(--border-default);">
          <div style="font-size: 1.1rem; font-weight: 600; color: var(--text-primary); margin-bottom: 6px;">Chưa có dịch vụ nào</div>
          <p style="color: var(--text-muted); font-size: 0.88rem; margin-bottom: 16px;">Bấm nút "Thêm Dịch Vụ Mới" để thêm cấu hình nhà cung cấp AI.</p>
          <button class="btn btn-primary" onclick="openProviderModal()">+ Thêm Dịch Vụ Mới</button>
        </div>
      `;
      return;
    }

    container.innerHTML = `
      <div class="providers-grid">
        ${providers.map((p) => {
          const isConfigured = Boolean(p.isFree || (p.apiKey && p.apiKey.length > 3));
          const isSelected = selectedProviderId === p.id;
          const cardClasses = [
            'card',
            'provider-card',
            p.enabled ? 'provider-card--enabled' : '',
            isSelected ? 'provider-card--selected' : ''
          ].filter(Boolean).join(' ');

          return `
            <div class="${cardClasses}"
                 data-provider-id="${esc(p.id)}"
                 onclick="selectAndManageProvider('${esc(p.id)}', event)"
                 style="background: var(--bg-surface); border: 1.5px solid ${isSelected ? 'var(--brand)' : (p.enabled ? 'var(--brand-border)' : 'var(--border-default)')}; border-radius: var(--radius-lg); box-shadow: var(--shadow-sm); padding: 18px 20px; cursor: pointer; position: relative; overflow: hidden;">
              <div>
                <!-- Khoang 1: Header -->
                <div class="provider-card-header" style="display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 14px; padding-bottom: 12px; border-bottom: 1px solid var(--border-subtle);">
                  <div class="provider-card-identity" style="display: flex; align-items: center; gap: 12px; min-width: 0;">
                    <div class="provider-card-logo" style="width: 44px; height: 44px; border-radius: 10px; background: rgba(20, 212, 182, 0.08); color: var(--brand); border: 1px solid var(--brand-border); display: flex; align-items: center; justify-content: center; font-weight: 700; font-size: 1.2rem; flex-shrink: 0;">
                      ${esc(p.name.charAt(0).toUpperCase())}
                    </div>
                    <div style="min-width: 0;">
                      <div class="provider-card-title" style="font-weight: 600; font-size: 1.05rem; color: var(--text-primary); display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                        <span>${esc(p.name)}</span>
                        ${p.isFree ? '<span class="badge badge-success" style="font-size: 0.7rem; padding: 2px 8px;">Miễn Phí</span>' : '<span class="badge badge-info" style="font-size: 0.7rem; padding: 2px 8px;">API Key</span>'}
                      </div>
                      <div style="font-size: 0.78rem; color: var(--text-muted); margin-top: 3px; display: flex; align-items: center; gap: 8px;">
                        ${isConfigured ? '<span style="color: var(--status-ok); font-weight: 600;">● Sẵn sàng kết nối</span>' : '<span style="color: var(--status-warn); font-weight: 600;">○ Chưa cấu hình Key</span>'}
                        <span>· Ưu tiên #${p.priority || 99}</span>
                      </div>
                    </div>
                  </div>

                  <label class="switch" style="cursor: pointer;" title="Bật/Tắt dịch vụ" onclick="event.stopPropagation()">
                    <input type="checkbox" ${p.enabled ? 'checked' : ''} onchange="toggleProvider('${esc(p.id)}', this.checked)">
                    <span class="slider round"></span>
                  </label>
                </div>

                <!-- Khoang 2: Endpoint Gateway -->
                <div class="provider-endpoint-box" style="background: var(--bg-code); border: 1px solid var(--border-subtle); border-radius: 8px; padding: 10px 12px; margin-bottom: 14px; font-size: 0.82rem;">
                  <div style="color: var(--text-muted); font-size: 0.72rem; text-transform: uppercase; letter-spacing: 0.04em; margin-bottom: 2px; display: flex; justify-content: space-between;">
                    <span>Endpoint Gateway</span>
                    <span style="color: var(--brand); font-weight: 600;">OpenAI Compatible</span>
                  </div>
                  <div class="provider-endpoint-url" style="font-family: var(--font-mono); color: var(--text-primary); word-break: break-all;">
                    ${esc(p.baseUrl)}
                  </div>
                </div>

                <!-- Khoang 3: Models Hỗ Trợ -->
                <div class="provider-models-box" style="margin-bottom: 16px;">
                  <div style="color: var(--text-muted); font-size: 0.74rem; margin-bottom: 6px; display: flex; justify-content: space-between; align-items: center;">
                    <span>Models hỗ trợ (${(p.models || []).length}):</span>
                    <span style="font-size: 0.72rem; color: var(--brand);">Bấm vào ô để quản lý chi tiết ➔</span>
                  </div>
                  <div class="provider-models-chips" style="display: flex; flex-wrap: wrap; gap: 6px;">
                    ${(p.models || []).map((m) => `<span class="provider-model-chip" style="background: var(--bg-subtle); border: 1px solid var(--border-default); border-radius: 6px; padding: 3px 9px; font-size: 0.76rem; font-family: var(--font-mono); color: var(--text-primary);">${esc(m)}</span>`).join('')}
                  </div>
                </div>
              </div>

              <!-- Khoang 4: Footer Thao Tác -->
              <div class="provider-card-footer" style="display: flex; gap: 8px; border-top: 1px solid var(--border-subtle); padding-top: 12px; margin-top: 8px;">
                <button class="btn ${isSelected ? 'btn-primary' : 'btn-secondary'} btn-sm" style="flex: 1; display: flex; align-items: center; justify-content: center; gap: 6px;" onclick="event.stopPropagation(); selectAndManageProvider('${esc(p.id)}', event)">
                  🎛️ ${isSelected ? 'Đang Quản Lý' : 'Bảng Quản Lý'}
                </button>
                <button class="btn btn-secondary btn-sm" style="display: flex; align-items: center; justify-content: center; gap: 4px; padding: 0 10px;" onclick="event.stopPropagation(); openProviderModal('${esc(p.id)}')" title="Mở hộp thoại cấu hình nâng cao">
                  ⚙️ Popup
                </button>
                <button class="btn btn-secondary btn-sm" style="display: flex; align-items: center; justify-content: center; gap: 4px; padding: 0 10px;" onclick="event.stopPropagation(); testProviderDirect('${esc(p.id)}')" title="Test kết nối thực tế tới ${esc(p.name)}">
                  🧪 Test Live
                </button>
                <button class="btn btn-ghost btn-sm" style="color: var(--status-err); padding: 0 8px;" onclick="event.stopPropagation(); deleteProvider('${esc(p.id)}')" title="Xóa dịch vụ">
                  🗑️
                </button>
              </div>
            </div>
          `;
        }).join('')}
      </div>
    `;
  }

  window.selectAndManageProvider = function (providerId, event) {
    if (event && typeof event.stopPropagation === 'function') {
      // Allow card click to trigger selection cleanly
    }
    const p = providersCache.find((x) => x.id === providerId);
    if (!p) return;

    selectedProviderId = providerId;
    renderProvidersCatalog(providersCache);
    renderProviderInspector(providerId);

    const inspector = document.getElementById('provider-inspector-container');
    if (inspector && typeof inspector.scrollIntoView === 'function') {
      inspector.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  };

  window.closeProviderInspector = function () {
    selectedProviderId = null;
    const inspector = document.getElementById('provider-inspector-container');
    if (inspector) {
      inspector.style.display = 'none';
      inspector.innerHTML = '';
    }
    renderProvidersCatalog(providersCache);
  };

  function renderProviderInspector(providerId) {
    const inspector = document.getElementById('provider-inspector-container');
    if (!inspector) return;

    const p = providersCache.find((x) => x.id === providerId);
    if (!p) {
      inspector.style.display = 'none';
      return;
    }

    const firstModel = (p.models && p.models[0]) ? p.models[0] : 'default';
    const hasExistingKey = Boolean(p.apiKey && p.apiKey.length > 0);
    const curlSample = `curl -X POST http://localhost:1909/v1/chat/completions \\
  -H "Content-Type: application/json" \\
  -d '{"model": "${firstModel}", "messages": [{"role": "user", "content": "Xin chào!"}]}'`;

    inspector.style.display = 'block';
    inspector.innerHTML = `
      <div class="provider-inspector" style="background: var(--bg-surface); border: 1.5px solid var(--brand); border-radius: var(--radius-lg); box-shadow: var(--shadow-md); padding: 22px 24px; margin-bottom: 24px;">
        <!-- Phân khu 1: Thanh Trạng Thái & Điều Khiển Nhanh -->
        <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 14px; padding-bottom: 16px; border-bottom: 1px solid var(--border-subtle);">
          <div style="display: flex; align-items: center; gap: 14px;">
            <div style="width: 48px; height: 48px; border-radius: 12px; background: rgba(20, 212, 182, 0.12); border: 1.5px solid var(--brand); color: var(--brand); display: flex; align-items: center; justify-content: center; font-weight: 800; font-size: 1.35rem;">
              ${esc(p.name.charAt(0).toUpperCase())}
            </div>
            <div>
              <div style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap;">
                <span style="font-size: 1.15rem; font-weight: 800; color: var(--text-primary);">Bảng Quản Lý Dịch Vụ: ${esc(p.name)}</span>
                <span class="badge ${p.enabled ? 'badge-success' : 'badge-neutral'}">${p.enabled ? '● Đang Bật (Active)' : '○ Đang Tắt'}</span>
                ${p.isFree ? '<span class="badge badge-success">Miễn Phí</span>' : '<span class="badge badge-info">Yêu Cầu API Key</span>'}
                <span class="badge badge-neutral" style="font-family: var(--font-mono);">ID: ${esc(p.id)}</span>
              </div>
              <div style="font-size: 0.82rem; color: var(--text-muted); margin-top: 4px;">
                Quản lý trực tiếp Endpoint, API Key, danh sách Models hỗ trợ và kiểm thử độ trễ thời gian thực cho <strong>${esc(p.name)}</strong>.
              </div>
            </div>
          </div>

          <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
            <button type="button" class="btn btn-secondary btn-sm" id="btn-inspector-test" onclick="testProviderFromInspector('${esc(p.id)}')">
              🧪 Test Kết Nối &amp; Đo Độ Trễ Live
            </button>
            <button type="button" class="btn btn-secondary btn-sm" onclick="scanModelsForInspector('${esc(p.id)}')">
              🔄 Quét &amp; Nạp Models từ /models
            </button>
            <button type="button" class="btn btn-secondary btn-sm" onclick="openProviderModal('${esc(p.id)}')">
              ⚙️ Cửa Sổ Đầy Đủ
            </button>
            <button type="button" class="btn btn-ghost btn-sm" onclick="closeProviderInspector()" title="Đóng bảng quản lý">
              ✕ Đóng
            </button>
          </div>
        </div>

        <!-- Hộp Kết Quả Test Live Trực Tiếp -->
        <div id="inspector-test-feedback" style="display: none; padding: 12px 16px; border-radius: 8px; font-size: 0.84rem; line-height: 1.5; border: 1px solid var(--border-default); background: var(--bg-subtle); color: var(--text-primary);"></div>

        <!-- Phân khu 2: Quản Lý Xác Thực & Endpoint Trực Tiếp (Inline Quick-Edit) -->
        <div style="background: var(--bg-subtle); border: 1px solid var(--border-default); border-radius: 10px; padding: 16px 18px;">
          <div style="font-size: 0.84rem; font-weight: 700; color: var(--text-primary); margin-bottom: 12px; display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px;">
            <span>🔐 1. Cấu Hình Kết Nối, Xác Thực &amp; Độ Ưu Tiên (Inline Quick-Edit)</span>
            <label style="font-size: 0.8rem; color: var(--text-secondary); display: flex; align-items: center; gap: 6px; cursor: pointer; font-weight: 500;">
              <input type="checkbox" id="inspector-provider-free" ${p.isFree ? 'checked' : ''} onchange="document.getElementById('inspector-provider-key').disabled = this.checked;" />
              Chế độ Miễn Phí (Không yêu cầu API Key)
            </label>
          </div>

          <div class="provider-inspector-grid" style="display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; align-items: end;">
            <div>
              <label style="display: block; font-size: 0.76rem; font-weight: 600; color: var(--text-secondary); margin-bottom: 5px;">Tên Dịch Vụ</label>
              <input type="text" id="inspector-provider-name" class="input-control" value="${esc(p.name)}" style="width: 100%; height: 36px; border: 1px solid var(--border-default); background: var(--bg-surface); color: var(--text-primary); border-radius: 8px; padding: 0 10px;" />
            </div>

            <div>
              <label style="display: block; font-size: 0.76rem; font-weight: 600; color: var(--text-secondary); margin-bottom: 5px;">Endpoint Base URL (Chuẩn OpenAI)</label>
              <input type="text" id="inspector-provider-url" class="input-control input-mono" value="${esc(p.baseUrl)}" style="width: 100%; height: 36px; border: 1px solid var(--border-default); background: var(--bg-surface); color: var(--text-primary); border-radius: 8px; padding: 0 10px; font-family: var(--font-mono); font-size: 0.82rem;" />
            </div>

            <div>
              <label style="display: block; font-size: 0.76rem; font-weight: 600; color: var(--text-secondary); margin-bottom: 5px;">
                API Key ${hasExistingKey ? '<span style="color: var(--status-ok);">(Đã lưu an toàn)</span>' : '<span style="color: var(--status-warn);">(Chưa nhập)</span>'}
              </label>
              <div style="display: flex; gap: 6px;">
                <input type="password" id="inspector-provider-key" class="input-control input-mono" value="${esc(p.apiKey || '')}" placeholder="Nhập sk-... mới hoặc giữ nguyên" ${p.isFree ? 'disabled' : ''} style="flex: 1; height: 36px; border: 1px solid var(--border-default); background: var(--bg-surface); color: var(--text-primary); border-radius: 8px; padding: 0 10px; font-family: var(--font-mono); font-size: 0.82rem;" />
                <button type="button" class="btn btn-secondary btn-sm" onclick="toggleInspectorKeyVisibility()" title="Hiện/Ẩn API Key" style="height: 36px; padding: 0 10px;">
                  👁️
                </button>
              </div>
            </div>

            <div style="display: flex; gap: 8px; align-items: flex-end;">
              <div style="width: 90px;">
                <label style="display: block; font-size: 0.76rem; font-weight: 600; color: var(--text-secondary); margin-bottom: 5px;">Độ ưu tiên</label>
                <input type="number" id="inspector-provider-priority" class="input-control" min="1" max="99" value="${p.priority || 10}" style="width: 100%; height: 36px; border: 1px solid var(--border-default); background: var(--bg-surface); color: var(--text-primary); border-radius: 8px; padding: 0 10px;" />
              </div>
              <button type="button" class="btn btn-primary" onclick="saveProviderFromInspector('${esc(p.id)}')" style="height: 36px; flex: 1; display: flex; align-items: center; justify-content: center; gap: 6px; white-space: nowrap;">
                💾 Lưu Cấu Hình
              </button>
            </div>
          </div>
        </div>

        <!-- Phân khu 3: Quản Lý Danh Sách Models Của Dịch Vụ (Interactive Model Manager) -->
        <div style="background: var(--bg-subtle); border: 1px solid var(--border-default); border-radius: 10px; padding: 16px 18px;">
          <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px; margin-bottom: 12px;">
            <span style="font-size: 0.84rem; font-weight: 700; color: var(--text-primary);">
              🧩 2. Quản Lý Danh Sách Models Của Dịch Vụ (${(p.models || []).length} models)
            </span>
            <span id="inspector-models-status" style="font-size: 0.76rem; color: var(--text-muted);">
              Bấm vào tên model để copy · Bấm <strong>×</strong> để gỡ model khỏi dịch vụ
            </span>
          </div>

          <div id="inspector-models-chips" style="display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 14px;">
            ${(p.models || []).map((m) => `
              <span class="provider-chip-interactive" style="background: var(--bg-surface); border: 1px solid var(--border-default); color: var(--text-primary); padding: 5px 10px; border-radius: 6px; font-family: var(--font-mono); font-size: 0.78rem; display: inline-flex; align-items: center; gap: 8px;">
                <span style="cursor: pointer;" onclick="copyProviderModelName('${esc(m)}')" title="Bấm để copy tên model: ${esc(m)}">${esc(m)}</span>
                <button type="button" class="provider-chip-remove" onclick="removeModelFromProvider('${esc(p.id)}', '${esc(m)}')" title="Xóa model ${esc(m)}" style="background: none; border: none; color: var(--text-muted); cursor: pointer; font-weight: 700; font-size: 0.95rem; padding: 0 2px;">×</button>
              </span>
            `).join('')}
          </div>

          <div style="display: flex; gap: 8px; flex-wrap: wrap;">
            <input type="text" id="inspector-new-model-input" class="input-control input-mono" placeholder="+ Nhập tên model mới cho ${esc(p.name)} (ví dụ: deepseek-reasoner, llama-3.3-70b...)" onkeydown="if(event.key==='Enter'){event.preventDefault();addModelToProvider('${esc(p.id)}');}" style="flex: 1; min-width: 240px; height: 36px; border: 1px solid var(--border-default); background: var(--bg-surface); color: var(--text-primary); border-radius: 8px; padding: 0 12px; font-family: var(--font-mono); font-size: 0.82rem;" />
            <button type="button" class="btn btn-secondary" onclick="addModelToProvider('${esc(p.id)}')" style="height: 36px; padding: 0 16px;">
              + Thêm Model
            </button>
          </div>
        </div>

        <!-- Phân khu 4: Ví Dụ Gọi API Qua Cổng Switch Google (cURL / Endpoint Preview) -->
        <div style="background: var(--bg-code); border: 1px solid var(--border-subtle); border-radius: 10px; padding: 14px 16px;">
          <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px;">
            <span style="font-size: 0.78rem; font-weight: 700; color: var(--text-secondary); text-transform: uppercase; letter-spacing: 0.04em;">
              ⚡ 3. Ví Dụ Gọi API Qua Cổng Switch Google (Model: ${esc(firstModel)})
            </span>
            <button type="button" class="btn btn-secondary btn-sm" onclick="copyProviderCurlPreview('${esc(p.id)}')" style="font-size: 0.74rem; padding: 2px 10px;">
              📋 Copy cURL
            </button>
          </div>
          <pre id="inspector-curl-preview" style="margin: 0; font-family: var(--font-mono); font-size: 0.78rem; color: var(--text-primary); white-space: pre-wrap; word-break: break-all;">${esc(curlSample)}</pre>
        </div>
      </div>
    `;
  }

  window.toggleInspectorKeyVisibility = function () {
    const input = document.getElementById('inspector-provider-key');
    if (!input) return;
    input.type = input.type === 'password' ? 'text' : 'password';
  };

  window.copyProviderModelName = function (modelName) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(modelName);
    }
    if (window.SG && window.SG.toast) {
      window.SG.toast(`📋 Đã copy model: ${modelName}`);
    }
  };

  window.copyProviderCurlPreview = function (providerId) {
    const pre = document.getElementById('inspector-curl-preview');
    if (!pre) return;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(pre.textContent || '');
    }
    if (window.SG && window.SG.toast) {
      window.SG.toast('📋 Đã copy câu lệnh cURL mẫu!');
    }
  };

  window.saveProviderFromInspector = async function (providerId) {
    const p = providersCache.find((x) => x.id === providerId);
    if (!p) return;

    const name = (document.getElementById('inspector-provider-name')?.value || p.name).trim();
    const baseUrl = (document.getElementById('inspector-provider-url')?.value || p.baseUrl).trim();
    const rawKey = (document.getElementById('inspector-provider-key')?.value || '').trim();
    const isFree = Boolean(document.getElementById('inspector-provider-free')?.checked);
    const priority = parseInt(document.getElementById('inspector-provider-priority')?.value || String(p.priority || 10), 10) || 10;

    if (!name || !baseUrl) {
      alert('Vui lòng nhập đầy đủ Tên dịch vụ và Endpoint Base URL.');
      return;
    }

    const payload = {
      name,
      baseUrl,
      isFree,
      priority,
      models: p.models && p.models.length > 0 ? p.models : ['default'],
      enabled: p.enabled
    };

    // Data Safety Guard (MAC-18): Chỉ gửi apiKey mới nếu người dùng thực sự nhập key mới (không phải chuỗi masked •••• hoặc rỗng khi đã có key)
    if (rawKey && !rawKey.includes('••••')) {
      payload.apiKey = rawKey;
    }

    try {
      const res = await fetch(`/api/providers/${providerId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      if (window.SG && window.SG.toast) {
        window.SG.toast(`✓ Đã lưu cấu hình dịch vụ ${name}`);
      }
      await window.fetchProviders();
    } catch (e) {
      alert(`Lỗi lưu cấu hình dịch vụ: ${e.message}`);
    }
  };

  window.addModelToProvider = async function (providerId) {
    const p = providersCache.find((x) => x.id === providerId);
    if (!p) return;

    const input = document.getElementById('inspector-new-model-input');
    if (!input) return;
    const newModels = input.value
      .split(',')
      .map((m) => m.trim())
      .filter(Boolean);

    if (newModels.length === 0) return;

    const mergedModels = Array.from(new Set([...(p.models || []), ...newModels]));
    try {
      await fetch(`/api/providers/${providerId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ models: mergedModels })
      });
      input.value = '';
      if (window.SG && window.SG.toast) {
        window.SG.toast(`✓ Đã thêm model vào ${p.name}`);
      }
      await window.fetchProviders();
    } catch (e) {
      alert(`Không thể thêm model: ${e.message}`);
    }
  };

  window.removeModelFromProvider = async function (providerId, modelName) {
    const p = providersCache.find((x) => x.id === providerId);
    if (!p) return;

    const nextModels = (p.models || []).filter((m) => m !== modelName);
    if (nextModels.length === 0) {
      alert('Mỗi dịch vụ cần ít nhất 1 model hoạt động.');
      return;
    }

    try {
      await fetch(`/api/providers/${providerId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ models: nextModels })
      });
      if (window.SG && window.SG.toast) {
        window.SG.toast(`Đã gỡ model ${modelName} khỏi ${p.name}`);
      }
      await window.fetchProviders();
    } catch (e) {
      alert(`Không thể xóa model: ${e.message}`);
    }
  };

  window.testProviderFromInspector = async function (providerId) {
    const p = providersCache.find((x) => x.id === providerId);
    if (!p) return;

    const baseUrl = (document.getElementById('inspector-provider-url')?.value || p.baseUrl).trim();
    const rawKey = (document.getElementById('inspector-provider-key')?.value || '').trim();
    const feedback = document.getElementById('inspector-test-feedback');
    const btn = document.getElementById('btn-inspector-test');

    if (btn) {
      btn.disabled = true;
      btn.textContent = '⏳ Đang kiểm tra...';
    }
    if (feedback) {
      feedback.style.display = 'block';
      feedback.style.borderColor = 'var(--brand-border)';
      feedback.style.color = 'var(--text-primary)';
      feedback.innerHTML = `⏳ Đang kết nối tới <code>${esc(baseUrl)}</code>...`;
    }

    try {
      const res = await fetch('/api/providers/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: p.id,
          baseUrl,
          apiKey: rawKey,
          model: p.models?.[0] || 'default'
        })
      });
      const data = await res.json();
      if (res.ok && data.success) {
        if (feedback) {
          feedback.style.borderColor = 'var(--status-ok)';
          feedback.innerHTML = `<strong style="color: var(--status-ok);">✓ KẾT NỐI ỔN ĐỊNH:</strong> ${esc(data.message)} | HTTP ${data.statusCode} · Độ trễ: <strong>${data.latencyMs}ms</strong>`;
        }
        if (window.SG && window.SG.toast) {
          window.SG.toast(`✓ [${p.name}] Phản hồi trong ${data.latencyMs}ms`);
        }
      } else {
        if (feedback) {
          feedback.style.borderColor = 'var(--status-err)';
          feedback.innerHTML = `<strong style="color: var(--status-err);">⚠️ KẾT NỐI THẤT BẠI:</strong> ${esc(data.error || 'Không phản hồi')} (HTTP ${data.statusCode || 500})`;
        }
      }
    } catch (err) {
      if (feedback) {
        feedback.style.borderColor = 'var(--status-err)';
        feedback.innerHTML = `<strong style="color: var(--status-err);">⚠️ LỖI:</strong> ${esc(err.message)}`;
      }
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = '🧪 Test Kết Nối & Đo Độ Trễ Live';
      }
    }
  };

  window.scanModelsForInspector = async function (providerId) {
    const p = providersCache.find((x) => x.id === providerId);
    if (!p) return;

    const baseUrl = (document.getElementById('inspector-provider-url')?.value || p.baseUrl).trim();
    const rawKey = (document.getElementById('inspector-provider-key')?.value || '').trim();
    const statusEl = document.getElementById('inspector-models-status');

    if (statusEl) statusEl.textContent = '⏳ Đang quét danh sách model từ /models...';

    try {
      const res = await fetch('/api/providers/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: p.id, baseUrl, apiKey: rawKey, model: 'test' })
      });
      const data = await res.json();
      if (data.modelListSample && data.modelListSample.length > 0) {
        const merged = Array.from(new Set([...(p.models || []), ...data.modelListSample]));
        await fetch(`/api/providers/${providerId}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ models: merged })
        });
        if (window.SG && window.SG.toast) {
          window.SG.toast(`✓ Đã nạp ${data.modelListSample.length} models từ endpoint`);
        }
        await window.fetchProviders();
      } else if (statusEl) {
        statusEl.textContent = '⚠️ Endpoint không trả về danh sách /models tự động. Hãy thêm model thủ công bên dưới.';
      }
    } catch (e) {
      if (statusEl) statusEl.textContent = `⚠️ Lỗi quét models: ${e.message}`;
    }
  };

  window.toggleProvider = async function (id, enabled) {
    try {
      await fetch(`/api/providers/${id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled })
      });
      window.fetchProviders();
    } catch (e) {
      alert(`Không thể cập nhật trạng thái: ${e.message}`);
    }
  };

  window.openProviderModal = function (providerId) {
    const modal = document.getElementById('provider-config-modal');
    if (!modal) return;

    const p = providerId ? providersCache.find((x) => x.id === providerId) : null;

    document.getElementById('modal-provider-id').value = p ? p.id : '';
    document.getElementById('modal-provider-name').value = p ? p.name : '';
    document.getElementById('modal-provider-url').value = p ? p.baseUrl : 'https://api.example.com/v1';
    document.getElementById('modal-provider-key').value = p ? (p.apiKey || '') : '';
    document.getElementById('modal-provider-free').checked = p ? Boolean(p.isFree) : false;
    document.getElementById('modal-provider-key').disabled = p ? Boolean(p.isFree) : false;
    document.getElementById('modal-provider-models').value = p ? (p.models || []).join(', ') : 'default';

    const testBox = document.getElementById('modal-provider-test-result');
    if (testBox) {
      testBox.style.display = 'none';
      testBox.textContent = '';
    }
    const hintBox = document.getElementById('modal-provider-models-hint');
    if (hintBox) hintBox.textContent = '';

    document.getElementById('modal-provider-title').textContent = p ? `Cấu Hình Dịch Vụ: ${p.name}` : 'Thêm Dịch Vụ AI Mới';
    modal.style.display = 'flex';
  };

  window.closeProviderModal = function () {
    const modal = document.getElementById('provider-config-modal');
    if (modal) modal.style.display = 'none';
  };

  window.testProviderFromModal = async function () {
    const id = document.getElementById('modal-provider-id').value;
    const baseUrl = document.getElementById('modal-provider-url').value.trim();
    const apiKey = document.getElementById('modal-provider-key').value.trim();
    const rawModels = document.getElementById('modal-provider-models').value.trim();
    const firstModel = rawModels.split(',')[0]?.trim() || '';

    const testBox = document.getElementById('modal-provider-test-result');
    const btn = document.getElementById('btn-test-provider-modal');
    if (!testBox || !btn) return;

    btn.disabled = true;
    btn.textContent = '⏳ Đang test...';
    testBox.style.display = 'block';
    testBox.style.background = 'rgba(56, 189, 248, 0.1)';
    testBox.style.border = '1px solid rgba(56, 189, 248, 0.3)';
    testBox.style.color = 'var(--text-primary)';
    testBox.innerHTML = `Đang kết nối tới <code>${esc(baseUrl)}</code> và kiểm tra suy luận...`;

    try {
      const res = await fetch('/api/providers/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, baseUrl, apiKey, model: firstModel })
      });
      const data = await res.json();
      if (res.ok && data.success) {
        testBox.style.background = 'rgba(34, 197, 94, 0.15)';
        testBox.style.border = '1px solid rgba(34, 197, 94, 0.4)';
        testBox.style.color = 'var(--status-ok)';
        testBox.innerHTML = `<strong>✓ KẾT NỐI ỔN ĐỊNH:</strong> ${esc(data.message)} | HTTP ${data.statusCode} (Độ trễ: ${data.latencyMs}ms)`;
        if (window.SG && window.SG.toast) window.SG.toast(`✓ Kết nối ổn định: ${data.latencyMs}ms`);
      } else {
        testBox.style.background = 'rgba(239, 68, 68, 0.15)';
        testBox.style.border = '1px solid rgba(239, 68, 68, 0.4)';
        testBox.style.color = 'var(--status-err)';
        testBox.innerHTML = `<strong>⚠️ KẾT NỐI THẤT BẠI:</strong> ${esc(data.error || 'Không phản hồi')} (Mã lỗi: ${data.statusCode || 500})`;
      }
    } catch (err) {
      testBox.style.background = 'rgba(239, 68, 68, 0.15)';
      testBox.style.border = '1px solid rgba(239, 68, 68, 0.4)';
      testBox.style.color = 'var(--status-err)';
      testBox.innerHTML = `<strong>⚠️ LỖI:</strong> ${esc(err.message)}`;
    } finally {
      btn.disabled = false;
      btn.textContent = '🧪 Kiểm Tra Kết Nối';
    }
  };

  window.fetchModelsForCurrentModal = async function () {
    const id = document.getElementById('modal-provider-id').value;
    const baseUrl = document.getElementById('modal-provider-url').value.trim();
    const apiKey = document.getElementById('modal-provider-key').value.trim();
    const hintBox = document.getElementById('modal-provider-models-hint');
    const inputModels = document.getElementById('modal-provider-models');

    if (!baseUrl) {
      alert('Vui lòng nhập Endpoint Base URL trước.');
      return;
    }

    if (hintBox) hintBox.textContent = '⏳ Đang quét danh sách model từ endpoint...';

    try {
      const res = await fetch('/api/providers/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, baseUrl, apiKey, model: 'test' })
      });
      const data = await res.json();
      if (data.modelListSample && data.modelListSample.length > 0) {
        if (hintBox) {
          hintBox.innerHTML = `✓ Phát hiện <strong>${data.modelsCount}</strong> models. Đã nạp danh sách mẫu vào ô bên dưới.`;
        }
        inputModels.value = data.modelListSample.join(', ');
        if (window.SG && window.SG.toast) window.SG.toast(`Đã nạp ${data.modelsCount} models từ API`);
      } else {
        if (hintBox) hintBox.textContent = '⚠️ Không lấy được danh sách model tự động từ /models, vui lòng nhập model bằng tay.';
      }
    } catch (e) {
      if (hintBox) hintBox.textContent = `Lỗi: ${e.message}`;
    }
  };

  window.testProviderDirect = async function (providerId) {
    const p = providersCache.find((x) => x.id === providerId);
    if (!p) return;
    if (window.SG && window.SG.toast) window.SG.toast(`⏳ Đang kiểm tra kết nối tới ${p.name}...`);
    try {
      const res = await fetch('/api/providers/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: p.id, baseUrl: p.baseUrl, model: p.models?.[0] })
      });
      const data = await res.json();
      if (res.ok && data.success) {
        if (window.SG && window.SG.toast) {
          window.SG.toast(`✓ [${p.name}] Hoạt động tốt! Độ trễ ${data.latencyMs}ms`);
        } else {
          alert(`✓ [${p.name}] Hoạt động tốt! Độ trễ ${data.latencyMs}ms`);
        }
      } else {
        const msg = `⚠️ [${p.name}] Lỗi: ${data.error || 'Thất bại'}`;
        if (window.SG && window.SG.toast) window.SG.toast(msg, 'error');
        else alert(msg);
      }
    } catch (e) {
      alert(`Lỗi kiểm tra kết nối: ${e.message}`);
    }
  };

  window.saveProviderFromModal = async function () {
    const rawId = document.getElementById('modal-provider-id').value;
    const isNew = !rawId;
    const id = rawId || `prov_${Date.now()}`;
    const name = document.getElementById('modal-provider-name').value.trim();
    const baseUrl = document.getElementById('modal-provider-url').value.trim();
    const apiKey = document.getElementById('modal-provider-key').value.trim();
    const isFree = document.getElementById('modal-provider-free').checked;
    const rawModels = document.getElementById('modal-provider-models').value.trim();

    if (!name || !baseUrl) {
      alert('Vui lòng nhập Tên dịch vụ và Base URL.');
      return;
    }

    const models = rawModels.split(',').map((m) => m.trim()).filter(Boolean);
    const existing = providersCache.find((x) => x.id === id);

    const payload = {
      name,
      baseUrl,
      isFree,
      models: models.length > 0 ? models : ['default'],
      enabled: existing ? existing.enabled : true
    };

    // Data Safety Guard (MAC-18): Preserve existing stored API Key if input is masked or untouched
    if (isNew || (apiKey && !apiKey.includes('••••'))) {
      payload.apiKey = apiKey;
    }

    try {
      await fetch(`/api/providers/${id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      selectedProviderId = id;
      window.closeProviderModal();
      window.fetchProviders();
    } catch (e) {
      alert(`Lỗi lưu dịch vụ: ${e.message}`);
    }
  };

  window.deleteProvider = async function (id) {
    if (!confirm('Bạn có chắc chắn muốn xóa dịch vụ này khỏi hệ thống?')) return;
    try {
      await fetch(`/api/providers/${id}`, { method: 'DELETE' });
      if (selectedProviderId === id) {
        selectedProviderId = null;
      }
      window.fetchProviders();
    } catch (e) {
      alert(`Lỗi xóa dịch vụ: ${e.message}`);
    }
  };
})();
