"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.CostCalculator = exports.DEFAULT_PRICING_CONFIG = void 0;
exports.resolveServiceIdFromModelSpec = resolveServiceIdFromModelSpec;
const SETTING_PRICING_CONFIG = 'hub_pricing_config';
exports.DEFAULT_PRICING_CONFIG = {
    usdToVndRate: 25500,
    defaultInputPer1MVnd: 6000,
    defaultOutputPer1MVnd: 18000,
    serviceRates: {
        opencode_free: { inputPer1MVnd: 0, outputPer1MVnd: 0, isFree: true, label: 'OpenCode Free' },
        ollama_local: { inputPer1MVnd: 0, outputPer1MVnd: 0, isFree: true, label: 'Ollama Local' },
        lm_studio_local: { inputPer1MVnd: 0, outputPer1MVnd: 0, isFree: true, label: 'LM Studio Local' },
        google_ai_studio: { inputPer1MVnd: 0, outputPer1MVnd: 0, isFree: true, label: 'Google AI Studio Free' },
        nvidia_nim: { inputPer1MVnd: 0, outputPer1MVnd: 0, isFree: true, label: 'NVIDIA NIM Free Tier' },
        kiro_ai: { inputPer1MVnd: 0, outputPer1MVnd: 0, isFree: true, label: 'Kiro AI Free Tier' },
        github_models: { inputPer1MVnd: 0, outputPer1MVnd: 0, isFree: true, label: 'GitHub Models Free' },
        agy_acp: { inputPer1MVnd: 8000, outputPer1MVnd: 24000, label: 'Antigravity ACP Pool' },
        google_official: { inputPer1MVnd: 7500, outputPer1MVnd: 25000, label: 'Google Official API' },
        google_cloudcode: { inputPer1MVnd: 9000, outputPer1MVnd: 9000, label: 'Google CloudCode' },
        deepseek: { inputPer1MVnd: 7000, outputPer1MVnd: 28000, label: 'DeepSeek Official' },
        deepseek_web: { inputPer1MVnd: 0, outputPer1MVnd: 0, isFree: true, label: 'DeepSeek Web' },
        sandbase_ai: { inputPer1MVnd: 4000, outputPer1MVnd: 15000, label: 'SandBase AI' },
        openrouter: { inputPer1MVnd: 15000, outputPer1MVnd: 45000, label: 'OpenRouter' }
    }
};
function resolveServiceIdFromModelSpec(modelSpec) {
    const raw = String(modelSpec || '').trim();
    const lower = raw.toLowerCase();
    if (!raw)
        return 'google_cloudcode';
    if (lower.startsWith('agy::') || lower.startsWith('agy_acp::'))
        return 'agy_acp';
    if (lower.startsWith('deepseek_web::'))
        return 'deepseek_web';
    const sep = raw.indexOf('::');
    if (sep > 0) {
        return raw.slice(0, sep).trim();
    }
    return 'google_cloudcode';
}
class CostCalculator {
    static getConfig(sqlite) {
        try {
            const raw = sqlite.getSetting(SETTING_PRICING_CONFIG);
            if (!raw) {
                return {
                    ...exports.DEFAULT_PRICING_CONFIG,
                    serviceRates: { ...exports.DEFAULT_PRICING_CONFIG.serviceRates }
                };
            }
            const parsed = JSON.parse(raw);
            return {
                usdToVndRate: Math.max(1000, Number(parsed.usdToVndRate) || exports.DEFAULT_PRICING_CONFIG.usdToVndRate),
                defaultInputPer1MVnd: Math.max(0, Number(parsed.defaultInputPer1MVnd ?? exports.DEFAULT_PRICING_CONFIG.defaultInputPer1MVnd)),
                defaultOutputPer1MVnd: Math.max(0, Number(parsed.defaultOutputPer1MVnd ?? exports.DEFAULT_PRICING_CONFIG.defaultOutputPer1MVnd)),
                serviceRates: {
                    ...exports.DEFAULT_PRICING_CONFIG.serviceRates,
                    ...(parsed.serviceRates && typeof parsed.serviceRates === 'object' ? parsed.serviceRates : {})
                }
            };
        }
        catch {
            return {
                ...exports.DEFAULT_PRICING_CONFIG,
                serviceRates: { ...exports.DEFAULT_PRICING_CONFIG.serviceRates }
            };
        }
    }
    static saveConfig(sqlite, patch) {
        const cur = this.getConfig(sqlite);
        const mergedRates = { ...cur.serviceRates };
        if (patch.serviceRates && typeof patch.serviceRates === 'object') {
            for (const [k, v] of Object.entries(patch.serviceRates)) {
                if (!v)
                    continue;
                mergedRates[k] = {
                    inputPer1MVnd: Math.max(0, Number(v.inputPer1MVnd) || 0),
                    outputPer1MVnd: Math.max(0, Number(v.outputPer1MVnd) || 0),
                    isFree: Boolean(v.isFree),
                    label: v.label || mergedRates[k]?.label || k
                };
            }
        }
        const next = {
            usdToVndRate: Math.max(1000, Number(patch.usdToVndRate ?? cur.usdToVndRate)),
            defaultInputPer1MVnd: Math.max(0, Number(patch.defaultInputPer1MVnd ?? cur.defaultInputPer1MVnd)),
            defaultOutputPer1MVnd: Math.max(0, Number(patch.defaultOutputPer1MVnd ?? cur.defaultOutputPer1MVnd)),
            serviceRates: mergedRates
        };
        sqlite.setSetting(SETTING_PRICING_CONFIG, JSON.stringify(next));
        return next;
    }
    static resolveRate(cfg, modelSpec, serviceId) {
        const raw = String(modelSpec || '').trim();
        const lower = raw.toLowerCase();
        const svc = serviceId || resolveServiceIdFromModelSpec(raw);
        // Nếu model rõ ràng là free tier (vd :free)
        if (lower.endsWith(':free') || lower.includes(':free')) {
            return { inputPer1MVnd: 0, outputPer1MVnd: 0, isFree: true };
        }
        if (cfg.serviceRates[raw]) {
            return cfg.serviceRates[raw];
        }
        if (cfg.serviceRates[svc]) {
            return cfg.serviceRates[svc];
        }
        // Heuristic theo dòng model nếu chưa cấu hình dịch vụ riêng
        if (lower.includes('claude-opus')) {
            return { inputPer1MVnd: 95000, outputPer1MVnd: 450000 };
        }
        if (lower.includes('claude')) {
            return { inputPer1MVnd: 60000, outputPer1MVnd: 280000 };
        }
        if (lower.includes('deepseek')) {
            return { inputPer1MVnd: 4000, outputPer1MVnd: 15000 };
        }
        if (lower.includes('flash') || lower.includes('lite') || lower.includes('mini')) {
            return { inputPer1MVnd: 4000, outputPer1MVnd: 15000 };
        }
        if (lower.includes('pro') || lower.includes('neon') || lower.includes('argon') || lower.includes('gpt-4')) {
            return { inputPer1MVnd: 25000, outputPer1MVnd: 75000 };
        }
        return {
            inputPer1MVnd: cfg.defaultInputPer1MVnd,
            outputPer1MVnd: cfg.defaultOutputPer1MVnd
        };
    }
    static calculateCost(sqlite, usage) {
        const cfg = this.getConfig(sqlite);
        const serviceId = usage.serviceId || resolveServiceIdFromModelSpec(usage.model);
        const rate = this.resolveRate(cfg, usage.model, serviceId);
        let pTok = Math.max(0, Number(usage.promptTokens || 0));
        let cTok = Math.max(0, Number(usage.completionTokens || 0));
        const total = Math.max(0, Number(usage.totalTokens || 0));
        if (pTok === 0 && cTok === 0 && total > 0) {
            pTok = Math.round(total * 0.4);
            cTok = total - pTok;
        }
        const rawVnd = (pTok / 1_000_000) * (rate.inputPer1MVnd || 0) +
            (cTok / 1_000_000) * (rate.outputPer1MVnd || 0);
        const costVnd = Math.round(rawVnd * 100) / 100;
        const costUsd = Math.round((costVnd / cfg.usdToVndRate) * 1_000_000) / 1_000_000;
        return {
            costVnd,
            costUsd,
            inputPer1MVnd: rate.inputPer1MVnd || 0,
            outputPer1MVnd: rate.outputPer1MVnd || 0,
            serviceId
        };
    }
}
exports.CostCalculator = CostCalculator;
