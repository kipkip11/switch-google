"use strict";
/* ==========================================================================
   Switch Google — Multi-Provider Services & Smart Fallback Manager
   ========================================================================== */
Object.defineProperty(exports, "__esModule", { value: true });
exports.ExternalProviderManager = exports.DEFAULT_PROVIDERS = void 0;
exports.DEFAULT_PROVIDERS = [
    {
        id: 'opencode_free',
        name: 'OpenCode Free (Cộng đồng)',
        baseUrl: 'https://free.opencode.ai/v1',
        apiKey: '',
        enabled: true,
        priority: 1,
        models: ['glm-4-flash', 'deepseek-chat', 'qwen-2.5-coder-32b'],
        isFree: true
    },
    {
        id: 'lm_studio_local',
        name: 'LM Studio / Local Server (Offline)',
        baseUrl: 'http://localhost:1234/v1',
        apiKey: '',
        enabled: false,
        priority: 2,
        models: ['local-model', 'qwen2.5-coder-7b', 'gemma-4-12b'],
        isFree: true
    },
    {
        id: 'ollama_local',
        name: 'Ollama Local (Tự lưu trữ)',
        baseUrl: 'http://localhost:11434/v1',
        apiKey: '',
        enabled: false,
        priority: 3,
        models: ['llama3.3:latest', 'qwen2.5-coder:32b', 'deepseek-r1:latest'],
        isFree: true
    },
    {
        id: 'nvidia_nim',
        name: 'NVIDIA NIM (Build Free Tier - 40 RPM)',
        baseUrl: 'https://integrate.api.nvidia.com/v1',
        apiKey: '',
        enabled: false,
        priority: 4,
        models: [
            'moonshotai/kimi-k3.1-pro',
            'nvidia/nemotron-3-ultra-550b-a55b',
            'nvidia/nemotron-3.5-super-vl-120b-a12b',
            'minimaxai/minimax-m3.1-flash',
            'z-ai/glm-5.3-flash'
        ],
        isFree: false
    },
    {
        id: 'cerebras',
        name: 'Cerebras Cloud (Siêu Tốc 1800+ tok/s)',
        baseUrl: 'https://api.cerebras.ai/v1',
        apiKey: '',
        enabled: false,
        priority: 4,
        models: ['llama-3.3-70b', 'llama3.1-8b', 'qwen-2.5-32b'],
        isFree: false
    },
    {
        id: 'groq',
        name: 'Groq Cloud (Ultra-Fast LPU)',
        baseUrl: 'https://api.groq.com/openai/v1',
        apiKey: '',
        enabled: false,
        priority: 5,
        models: ['llama-3.3-70b-versatile', 'mixtral-8x7b-32768', 'qwen-2.5-coder-32b'],
        isFree: false
    },
    {
        id: 'siliconflow',
        name: 'SiliconFlow (DeepSeek & Qwen Ecosystem)',
        baseUrl: 'https://api.siliconflow.cn/v1',
        apiKey: '',
        enabled: false,
        priority: 6,
        models: ['deepseek-ai/DeepSeek-V3', 'deepseek-ai/DeepSeek-R1', 'Qwen/Qwen2.5-Coder-32B-Instruct'],
        isFree: false
    },
    {
        id: 'deepseek',
        name: 'DeepSeek Official API',
        baseUrl: 'https://api.deepseek.com/v1',
        apiKey: '',
        enabled: false,
        priority: 7,
        models: ['deepseek-chat', 'deepseek-reasoner'],
        isFree: false
    },
    {
        id: 'google_ai_studio',
        name: 'Google AI Studio (Gemini OpenAI Direct)',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
        apiKey: '',
        enabled: false,
        priority: 8,
        models: ['gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-2.5-flash-lite'],
        isFree: true
    },
    {
        id: 'kiro_ai',
        name: 'Kiro AI (Free Quota Tier)',
        baseUrl: 'https://api.kiro.ai/v1',
        apiKey: '',
        enabled: false,
        priority: 9,
        models: ['claude-3-7-sonnet', 'glm-5', 'minimax-m2.5'],
        isFree: true
    },
    {
        id: 'together_ai',
        name: 'Together AI (Open-Source Cloud)',
        baseUrl: 'https://api.together.xyz/v1',
        apiKey: '',
        enabled: false,
        priority: 10,
        models: ['meta-llama/Llama-3.3-70B-Instruct-Turbo', 'deepseek-ai/DeepSeek-R1'],
        isFree: false
    },
    {
        id: 'mistral_ai',
        name: 'Mistral AI Official (Codestral)',
        baseUrl: 'https://api.mistral.ai/v1',
        apiKey: '',
        enabled: false,
        priority: 11,
        models: ['codestral-latest', 'mistral-large-latest', 'mistral-small-latest'],
        isFree: false
    },
    {
        id: 'github_models',
        name: 'GitHub Models / Azure AI (Free GitHub Token)',
        baseUrl: 'https://models.inference.ai.azure.com',
        apiKey: '',
        enabled: false,
        priority: 12,
        models: ['gpt-4o', 'gpt-4o-mini', 'Meta-Llama-3.3-70B-Instruct'],
        isFree: true
    },
    {
        id: 'glm_zhipu',
        name: 'GLM / ZhipuAI BigModel',
        baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
        apiKey: '',
        enabled: false,
        priority: 13,
        models: ['glm-4-plus', 'glm-4-flash', 'glm-4-long'],
        isFree: false
    },
    {
        id: 'openrouter',
        name: 'OpenRouter.ai (Toàn bộ 200+ models & Free Tier)',
        baseUrl: 'https://openrouter.ai/api/v1',
        apiKey: '',
        enabled: false,
        priority: 15,
        models: [
            'nvidia/nemotron-3-ultra-550b-a55b:free',
            'particle-ai/particle-1:free',
            'nvidia/nemotron-3.5-super-vl:free',
            'nvidia/nemotron-3.5-lightning:free',
            'google/gemma-4-31b-it:free',
            'baidu/ernie-5.5-flash-preview:free',
            'openrouter/free'
        ],
        isFree: false
    },
    {
        id: 'sandbase_ai',
        name: 'SandBase AI (Multi-Model OpenAI Gateway)',
        baseUrl: 'https://api.sandbase.ai/v1',
        apiKey: '',
        enabled: false,
        priority: 16,
        models: [
            'deepseek/deepseek-v4-flash',
            'deepseek/deepseek-v4.1-flash',
            'moonshotai/kimi-k3.1-pro',
            'z-ai/glm-5.3-flash',
            'minimax/minimax-m3',
            'x-ai/grok-4.5'
        ],
        isFree: false
    }
];
class ExternalProviderManager {
    static STORAGE_KEY = 'external_providers_config';
    static getProviders(sqlite) {
        try {
            const raw = sqlite.getSetting(this.STORAGE_KEY, '');
            if (!raw) {
                return exports.DEFAULT_PROVIDERS;
            }
            const parsed = JSON.parse(raw);
            // Merge with default if missing or if default was expanded
            const existingMap = new Map();
            for (const p of parsed) {
                existingMap.set(p.id, p);
            }
            for (const def of exports.DEFAULT_PROVIDERS) {
                if (!existingMap.has(def.id)) {
                    existingMap.set(def.id, def);
                }
            }
            const merged = Array.from(existingMap.values()).sort((a, b) => a.priority - b.priority);
            // Phòng vệ: preset API-key `deepseek_web` (nếu còn sót trong settings JSON cũ) không bao giờ được expose lại.
            // DeepSeek Web giờ là provider đăng nhập web riêng (deepseek_web::<model>), không phải external provider.
            return merged.filter((p) => p && p.id !== 'deepseek_web');
        }
        catch {
            return exports.DEFAULT_PROVIDERS;
        }
    }
    static saveProviders(sqlite, providers) {
        sqlite.setSetting(this.STORAGE_KEY, JSON.stringify(providers));
    }
    static getMaskedProviders(sqlite) {
        const list = this.getProviders(sqlite);
        return list.map((p) => ({
            ...p,
            apiKey: p.apiKey ? `${p.apiKey.slice(0, 3)}••••••••${p.apiKey.slice(-3)}` : ''
        }));
    }
    static updateProvider(sqlite, id, patch) {
        const list = this.getProviders(sqlite);
        const idx = list.findIndex((p) => p.id === id);
        if (idx !== -1) {
            // Do not overwrite key with masked stars
            if (patch.apiKey && patch.apiKey.includes('••••')) {
                delete patch.apiKey;
            }
            list[idx] = { ...list[idx], ...patch };
        }
        else if (patch.name && patch.baseUrl) {
            list.push({
                id,
                name: patch.name,
                baseUrl: patch.baseUrl,
                apiKey: patch.apiKey || '',
                enabled: patch.enabled !== undefined ? patch.enabled : true,
                priority: patch.priority || list.length + 1,
                models: patch.models || ['default'],
                isFree: patch.isFree || false
            });
        }
        this.saveProviders(sqlite, list);
        return this.getMaskedProviders(sqlite);
    }
    static deleteProvider(sqlite, id) {
        const list = this.getProviders(sqlite).filter((p) => p.id !== id);
        this.saveProviders(sqlite, list);
        return this.getMaskedProviders(sqlite);
    }
    static getActiveFallbackProviders(sqlite) {
        const list = this.getProviders(sqlite);
        return list
            .filter((p) => p.enabled && (p.isFree || (p.apiKey && p.apiKey.trim().length > 0)))
            .sort((a, b) => (a.priority || 99) - (b.priority || 99));
    }
    static getActiveFallbackProvider(sqlite) {
        const active = this.getActiveFallbackProviders(sqlite);
        return active.length > 0 ? active[0] : null;
    }
    /**
     * Tách định danh model dạng "providerId::modelName" thành { providerId, modelName }.
     * Nếu không có "::", trả về { providerId: null, modelName: raw }.
     */
    static parseProviderModelSpec(spec) {
        const raw = (spec || '').trim();
        const sepIdx = raw.indexOf('::');
        if (sepIdx > 0) {
            return {
                providerId: raw.slice(0, sepIdx).trim(),
                modelName: raw.slice(sepIdx + 2).trim()
            };
        }
        return { providerId: null, modelName: raw };
    }
    /**
     * Tìm Provider thích hợp nhất phục vụ một Model cụ thể.
     * Hỗ trợ 2 cú pháp:
     *  - Đích danh: "providerId::modelName" (ví dụ: "google_ai_studio::gemini-2.5-pro") -> chỉ khớp đúng providerId đang bật.
     *  - Tên thuần: "modelName" -> chỉ khớp chính xác (case-insensitive) hoặc khớp hậu tố sau "/" (vd "deepseek-r1" khớp "deepseek/deepseek-r1"), KHÔNG dùng .includes() lỏng lẻo dễ định tuyến nhầm hãng.
     */
    static resolveAllProvidersForModel(sqlite, modelSpec, options) {
        if (!modelSpec)
            return [];
        const { providerId, modelName } = this.parseProviderModelSpec(modelSpec);
        if (!modelName)
            return [];
        const excluded = new Set((options?.excludeProviderIds || []).map((id) => id.toLowerCase()));
        let activeList = this.getActiveFallbackProviders(sqlite).filter((p) => !excluded.has(p.id.toLowerCase()));
        if (providerId) {
            const exactProvider = activeList.find((p) => p.id.toLowerCase() === providerId.toLowerCase());
            return exactProvider ? [{ provider: exactProvider, modelName }] : [];
        }
        if (options?.preferredProviderId) {
            const prefId = options.preferredProviderId.toLowerCase();
            const idx = activeList.findIndex((p) => p.id.toLowerCase() === prefId);
            if (idx > 0) {
                activeList = [activeList[idx], ...activeList.slice(0, idx), ...activeList.slice(idx + 1)];
            }
        }
        const clean = modelName.toLowerCase();
        const results = [];
        const seenIds = new Set();
        // 1. Khớp chính xác tên model trong mảng models
        for (const p of activeList) {
            if (seenIds.has(p.id))
                continue;
            const matched = (p.models || []).find((m) => m.toLowerCase() === clean);
            if (matched) {
                seenIds.add(p.id);
                results.push({ provider: p, modelName: matched });
            }
        }
        // 2. Khớp chính xác hậu tố sau dấu "/" (ví dụ "deepseek/deepseek-r1" với "deepseek-r1")
        for (const p of activeList) {
            if (seenIds.has(p.id))
                continue;
            const matched = (p.models || []).find((m) => {
                const ml = m.toLowerCase();
                const slashIdx = ml.lastIndexOf('/');
                return slashIdx >= 0 && ml.slice(slashIdx + 1) === clean;
            });
            if (matched) {
                seenIds.add(p.id);
                results.push({ provider: p, modelName: matched });
            }
        }
        return results;
    }
    static resolveProviderForModel(sqlite, modelSpec, options) {
        return this.resolveAllProvidersForModel(sqlite, modelSpec, options)[0] || null;
    }
    /**
     * Tìm Provider thích hợp nhất phục vụ một Model cụ thể (tương thích ngược)
     */
    static findProviderByModel(sqlite, modelName) {
        const resolved = this.resolveProviderForModel(sqlite, modelName);
        return resolved ? resolved.provider : null;
    }
    /**
     * Lấy toàn bộ danh sách Model từ các External Provider đang kích hoạt.
     * Trả kèm cả qualifiedId ("providerId::model") để Model Combo định danh chính xác nhà cung cấp.
     */
    static getAllExternalModels(sqlite) {
        const activeList = this.getActiveFallbackProviders(sqlite);
        const result = [];
        const seen = new Set();
        for (const p of activeList) {
            for (const m of p.models || []) {
                const qualifiedId = `${p.id}::${m}`;
                if (!seen.has(qualifiedId)) {
                    seen.add(qualifiedId);
                    result.push({
                        id: qualifiedId,
                        qualifiedId,
                        rawModel: m,
                        label: `${m} (${p.name}${p.isFree ? ' - Miễn phí' : ''})`,
                        providerName: p.name,
                        providerId: p.id,
                        isFree: Boolean(p.isFree)
                    });
                }
            }
        }
        return result;
    }
}
exports.ExternalProviderManager = ExternalProviderManager;
