"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ModelFallbackManager = exports.DEFAULT_MODEL_FALLBACKS = void 0;
exports.normalizeDisplayModel = normalizeDisplayModel;
exports.resolveUpstreamModel = resolveUpstreamModel;
exports.DEFAULT_MODEL_FALLBACKS = {
    // Flash family
    'gemini-3-flash': ['gemini-3-flash', 'gemini-3.5-flash-lite', 'gemini-4-neon-high'],
    'gemini-3.5-flash-lite': ['gemini-3.5-flash-lite', 'gemini-3-flash', 'gemini-4-neon-high'],
    'gemini-2.5-flash': ['gemini-2.5-flash', 'gemini-3-flash', 'gemini-4-neon-high'],
    'gemini-flash': ['gemini-3-flash', 'gemini-4-neon-high', 'claude-sonnet-5-5-high'],
    'flash': ['gemini-3-flash', 'gemini-4-neon-high', 'claude-sonnet-5-5-high'],
    // Gemini 4 Pro / Reasoning family
    'gemini-4-neon-high': ['gemini-4-neon-high', 'gemini-4-hydrogen-high', 'gemini-3-flash'],
    'gemini-4-neon-medium': ['gemini-4-neon-medium', 'gemini-4-neon-high', 'gemini-3-flash'],
    'gemini-4-hydrogen-high': ['gemini-4-hydrogen-high', 'gemini-4-neon-high', 'gemini-3-flash'],
    'gemini-4-carbon-high': ['gemini-4-carbon-high', 'gemini-4-neon-high', 'gemini-3-flash'],
    'gemini-pro': ['gemini-4-neon-high', 'gemini-3-flash', 'claude-sonnet-5-5-high'],
    'gpt-4o': ['gemini-4-neon-high', 'gemini-3-flash', 'claude-sonnet-5-5-high'],
    // Claude family
    'claude-3-7-sonnet': ['claude-3-7-sonnet', 'gemini-4-neon-high', 'gemini-3-flash'],
    'claude-sonnet-5-5-high': ['claude-sonnet-5-5-high', 'gemini-4-neon-high', 'gemini-3-flash'],
    'claude-3-5-sonnet': ['claude-3-7-sonnet', 'gemini-4-neon-high', 'gemini-3-flash'],
    'claude-3-opus': ['claude-3-7-sonnet', 'gemini-4-neon-high', 'gemini-3-flash']
};
class ModelFallbackManager {
    manager;
    constructor(manager) {
        this.manager = manager;
    }
    isAutoFallbackEnabled() {
        const val = this.manager.getStorage().getSqlite().getSetting('auto_model_fallback', 'true');
        return val !== 'false';
    }
    setAutoFallbackEnabled(enabled) {
        this.manager.getStorage().getSqlite().setSetting('auto_model_fallback', enabled ? 'true' : 'false');
    }
    getFallbackChain(model) {
        if (!this.isAutoFallbackEnabled()) {
            return [model];
        }
        const key = model.toLowerCase().trim();
        if (exports.DEFAULT_MODEL_FALLBACKS[key]) {
            return [...exports.DEFAULT_MODEL_FALLBACKS[key]];
        }
        if (key.includes('flash')) {
            return [model, 'gemini-4-neon-high', 'claude-sonnet-5-5-high'];
        }
        if (key.includes('neon') || key.includes('hydrogen') || key.includes('carbon') || key.includes('pro') || key.includes('gpt')) {
            return [model, 'gemini-3-flash', 'claude-sonnet-5-5-high'];
        }
        if (key.includes('claude') || key.includes('sonnet') || key.includes('opus')) {
            return [model, 'gemini-4-neon-high', 'gemini-3-flash'];
        }
        return [model, 'gemini-3-flash', 'gemini-4-neon-high'];
    }
    getUpstreamFallbackChain(upstreamModel) {
        if (!this.isAutoFallbackEnabled()) {
            return [upstreamModel];
        }
        const key = upstreamModel.toLowerCase().trim();
        if (exports.DEFAULT_MODEL_FALLBACKS[key]) {
            return [...exports.DEFAULT_MODEL_FALLBACKS[key]];
        }
        if (key.includes('flash')) {
            return [upstreamModel, 'gemini-4-neon-high', 'claude-sonnet-5-5-high'];
        }
        if (key.includes('neon') || key.includes('hydrogen') || key.includes('carbon') || key.includes('pro')) {
            return [upstreamModel, 'gemini-3-flash', 'claude-sonnet-5-5-high'];
        }
        if (key.includes('claude') || key.includes('sonnet')) {
            return [upstreamModel, 'gemini-4-neon-high', 'gemini-3-flash'];
        }
        return [upstreamModel, 'gemini-3-flash', 'gemini-4-neon-high'];
    }
}
exports.ModelFallbackManager = ModelFallbackManager;
/**
 * Chuẩn hóa tên model hiển thị sạch cho người dùng và dashboard UI
 * (Bao gồm các định danh nội bộ Google CloudCode như -high suffix)
 */
function normalizeDisplayModel(model) {
    if (!model)
        return 'gemini-3-flash';
    const m = model.toLowerCase().trim();
    // Claude models
    if (m === 'claude-sonnet-5-5-high' || m.includes('claude-3-7-sonnet') || m.includes('claude-3.7-sonnet') || m === 'claude-sonnet') {
        return 'claude-3-7-sonnet';
    }
    if (m === 'claude-opus-5-5-high' || m.includes('claude-3-opus') || m === 'claude-opus') {
        return 'claude-3-opus';
    }
    if (m.includes('claude-3-5-sonnet') || m.includes('claude-3.5-sonnet')) {
        return 'claude-3-5-sonnet';
    }
    // Gemini models (chuyển các mã cũ đã gỡ sang mã mới tương ứng)
    if (m === 'gemini-3-flash' || m === 'gemini-3.8-flash-high' || m === 'gemini-3.8-flash' || m === 'gemini-flash' || m === 'flash') {
        return 'gemini-3-flash';
    }
    if (m === 'gemini-4-neon-high' || m === 'gemini-4-argon-high' || m === 'gemini-4-argon' || m === 'gemini-3.8-pro' || m === 'gemini-pro' || m === 'argon') {
        return 'gemini-4-neon-high';
    }
    if (m === 'gemini-2.5-pro' || m === 'gemini-2.5-pro-preview') {
        return 'gemini-2.5-pro';
    }
    if (m === 'gemini-2.5-flash' || m === 'gemini-2.5-flash-preview') {
        return 'gemini-2.5-flash';
    }
    if (m === 'gemini-1.5-pro') {
        return 'gemini-1.5-pro';
    }
    if (m === 'gemini-1.5-flash') {
        return 'gemini-1.5-flash';
    }
    // OpenAI & DeepSeek
    if (m === 'gpt-4o' || m === 'gpt-4' || m === 'gpt-4-turbo') {
        return 'gpt-4o';
    }
    if (m.includes('deepseek-r1')) {
        return 'deepseek-r1';
    }
    if (m.includes('deepseek-v3')) {
        return 'deepseek-v3';
    }
    return model;
}
/**
 * Ánh xạ model người dùng/client chọn sang upstream model của Google CloudCode
 */
function resolveUpstreamModel(model) {
    if (!model)
        return 'gemini-3-flash';
    const m = model.toLowerCase().trim();
    if (m === 'claude-sonnet-5-5-high' || m.includes('claude-3-7-sonnet') || m.includes('claude-3.7-sonnet') || m.includes('claude-3-5-sonnet') || m === 'claude-sonnet') {
        return 'claude-sonnet-5-5-high';
    }
    if (m === 'claude-opus-5-5-high' || m.includes('claude-3-opus') || m === 'claude-opus') {
        return 'claude-opus-5-5-high';
    }
    if (m === 'gemini-3.8-flash-high' || m === 'gemini-3.8-flash' || m === 'gemini-flash' || m === 'flash') {
        return 'gemini-3-flash';
    }
    if (m === 'gemini-4-argon-high' || m === 'gemini-4-argon' || m === 'gemini-3.8-pro' || m === 'gemini-pro' || m.includes('argon')) {
        return 'gemini-4-neon-high';
    }
    if (m === 'gemini-2.5-pro' || m === 'gemini-2.5-pro-preview') {
        return 'gemini-2.5-pro';
    }
    if (m === 'gemini-2.5-flash' || m === 'gemini-2.5-flash-preview') {
        return 'gemini-2.5-flash';
    }
    if (m === 'gemini-1.5-pro') {
        return 'gemini-1.5-pro';
    }
    if (m === 'gemini-1.5-flash') {
        return 'gemini-1.5-flash';
    }
    if (m === 'gpt-4o' || m === 'gpt-4' || m.includes('deepseek')) {
        return 'gemini-4-neon-high';
    }
    return model;
}
