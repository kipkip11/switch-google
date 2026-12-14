"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.normalizeProxyUrl = normalizeProxyUrl;
exports.formatProxyLabel = formatProxyLabel;
exports.evictProxyAgent = evictProxyAgent;
exports.getOrCreateProxyAgent = getOrCreateProxyAgent;
exports.fetchWithOptionalProxy = fetchWithOptionalProxy;
exports.sanitizeHeaderValue = sanitizeHeaderValue;
exports.isGoogleOfficialModel = isGoogleOfficialModel;
exports.computeStickySessionKey = computeStickySessionKey;
exports.isMidToolOrMultiTurnConversation = isMidToolOrMultiTurnConversation;
exports.clearRoutingCachesForTesting = clearRoutingCachesForTesting;
exports.createOpenAiRouter = createOpenAiRouter;
const express_1 = require("express");
const crypto_1 = __importDefault(require("crypto"));
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const undici_1 = require("undici");
const geminiWebClient_1 = require("../services/geminiWebClient");
const deepseekWebClient_1 = require("../services/deepseekWebClient");
const schemaCleaner_1 = require("./schemaCleaner");
const tracker_1 = require("../usage/tracker");
const modelFallback_1 = require("../services/modelFallback");
const externalProviders_1 = require("../services/externalProviders");
const smartRouter_1 = require("../services/smartRouter");
const hubSecurity_1 = require("../services/hubSecurity");
const clientMode_1 = require("../services/clientMode");
const agyCliProvider_1 = require("../services/agyCliProvider");
const agyAcpClient_1 = require("../services/agyAcpClient");
const agyAcpPool_1 = require("../services/agyAcpPool");
// Đọc phiên bản ứng dụng động từ package.json (tránh hardcode lệch bản)
const APP_VERSION = (() => {
    try {
        const pkgPath = path_1.default.resolve(__dirname, '../../package.json');
        const pkg = JSON.parse(fs_1.default.readFileSync(pkgPath, 'utf8'));
        if (pkg && typeof pkg.version === 'string' && pkg.version.trim()) {
            return pkg.version.trim();
        }
    }
    catch (_) { }
    return '1.4.4';
})();
// Cache ProxyAgent theo proxyUrl chuẩn hóa để tái sử dụng pool kết nối an toàn
const proxyAgentCache = new Map();
/**
 * Chuẩn hóa chuỗi Proxy đầu vào từ người dùng sang URL HTTP/HTTPS hợp lệ.
 * Hỗ trợ các định dạng phổ biến:
 * - http://user:pass@ip:port hoặc https://user:pass@ip:port (kể cả mật khẩu có @, #, :)
 * - user:pass@ip:port (tự thêm http://)
 * - ip:port (tự thêm http://)
 * - ip:port:user:pass (định dạng nhà cung cấp proxy, tự chuyển sang http://user:pass@ip:port)
 */
function normalizeProxyUrl(raw) {
    const trimmed = String(raw || '').trim();
    if (!trimmed)
        return { normalized: undefined };
    // Chặn rõ ràng các giao thức không được undici ProxyAgent hỗ trợ (vd socks5://, socks4://)
    const schemeMatch = trimmed.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//);
    if (schemeMatch) {
        const scheme = schemeMatch[1].toLowerCase();
        if (scheme !== 'http' && scheme !== 'https') {
            return {
                error: `Proxy chỉ hỗ trợ giao thức http:// hoặc https:// (chưa hỗ trợ ${scheme}://). Ví dụ: http://user:pass@ip:port, ip:port hoặc ip:port:user:pass`
            };
        }
    }
    let candidate = trimmed;
    if (!schemeMatch) {
        // Ưu tiên nhận diện dạng host:port:user:pass (kể cả khi pass chứa '@', '#', ':')
        // Ví dụ: 45.155.226.177:3128:myuser:p@ss#1:extra
        const parts = candidate.split(':');
        if (!candidate.startsWith('[') &&
            parts.length >= 4 &&
            /^[a-zA-Z0-9.-]+$/.test(parts[0].trim()) &&
            /^\d{1,5}$/.test(parts[1].trim())) {
            const host = parts[0].trim();
            const port = parts[1].trim();
            const user = parts[2];
            const pass = parts.slice(3).join(':');
            candidate = `http://${encodeURIComponent(user)}:${encodeURIComponent(pass)}@${host}:${port}`;
        }
        else {
            candidate = `http://${candidate}`;
        }
    }
    const parseWithAuthRepair = (urlStr) => {
        const m = urlStr.match(/^(https?):\/\/(.+)$/i);
        if (m) {
            const proto = m[1].toLowerCase();
            const rest = m[2];
            const lastAt = rest.lastIndexOf('@');
            if (lastAt >= 0) {
                const authPart = rest.slice(0, lastAt);
                const afterAt = rest.slice(lastAt + 1);
                const slashIdx = afterAt.indexOf('/');
                const hostPart = slashIdx >= 0 ? afterAt.slice(0, slashIdx) : afterAt;
                const tail = slashIdx >= 0 ? afterAt.slice(slashIdx) : '';
                // Nếu auth chứa ký tự đặc biệt chưa encode (@, #, ?, space, hoặc nhiều dấu ':'), encode an toàn trước khi parse
                const needsRepair = authPart.includes('@') ||
                    authPart.includes('#') ||
                    authPart.includes('?') ||
                    authPart.includes(' ') ||
                    authPart.indexOf(':') !== authPart.lastIndexOf(':');
                if (needsRepair) {
                    const firstColon = authPart.indexOf(':');
                    let encodedAuth;
                    if (firstColon >= 0) {
                        const u = authPart.slice(0, firstColon);
                        const p = authPart.slice(firstColon + 1);
                        encodedAuth = `${encodeURIComponent(u)}:${encodeURIComponent(p)}`;
                    }
                    else {
                        encodedAuth = encodeURIComponent(authPart);
                    }
                    return new URL(`${proto}://${encodedAuth}@${hostPart}${tail}`);
                }
            }
        }
        return new URL(urlStr);
    };
    try {
        const parsed = parseWithAuthRepair(candidate);
        if (!['http:', 'https:'].includes(parsed.protocol)) {
            return {
                error: 'Proxy chỉ hỗ trợ giao thức http:// hoặc https:// (ví dụ: http://user:pass@ip:port, ip:port hoặc ip:port:user:pass)'
            };
        }
        if (!parsed.hostname) {
            return { error: 'Định dạng Proxy URL không hợp lệ (thiếu địa chỉ host/IP)' };
        }
        if (parsed.port) {
            const portNum = Number(parsed.port);
            if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
                return { error: `Cổng Proxy không hợp lệ (${parsed.port})` };
            }
        }
        // Bỏ dấu "/" dư ở cuối khi không có path/query để khóa cache đồng nhất
        let normalized = parsed.toString();
        if (parsed.pathname === '/' && !parsed.search && !parsed.hash && normalized.endsWith('/')) {
            normalized = normalized.slice(0, -1);
        }
        return { normalized };
    }
    catch (_) {
        return {
            error: 'Định dạng Proxy URL không hợp lệ (hỗ trợ: http://user:pass@ip:port, ip:port hoặc ip:port:user:pass)'
        };
    }
}
/**
 * Ẩn thông tin đăng nhập (user:pass) của Proxy khi ghi log / trả thông báo lỗi.
 */
function formatProxyLabel(proxyUrl) {
    try {
        const u = new URL(proxyUrl);
        return u.host || proxyUrl;
    }
    catch (_) {
        return proxyUrl.replace(/\/\/[^/@]+@/, '//***@');
    }
}
/**
 * Hủy và xóa ProxyAgent bị lỗi khỏi cache để lần gọi sau tạo kết nối sạch mới.
 */
function evictProxyAgent(proxyUrl) {
    const { normalized } = normalizeProxyUrl(proxyUrl);
    const keys = new Set();
    if (normalized)
        keys.add(normalized);
    if (proxyUrl && proxyUrl.trim())
        keys.add(proxyUrl.trim());
    for (const key of keys) {
        const existing = proxyAgentCache.get(key);
        if (existing) {
            proxyAgentCache.delete(key);
            existing.close().catch(() => { });
        }
    }
}
function getOrCreateProxyAgent(proxyUrl) {
    const { normalized } = normalizeProxyUrl(proxyUrl);
    const key = normalized || (proxyUrl || '').trim();
    if (!key)
        return undefined;
    let agent = proxyAgentCache.get(key);
    if (!agent) {
        agent = new undici_1.ProxyAgent({
            uri: key,
            connectTimeout: 12_000,
            headersTimeout: 45_000,
            bodyTimeout: 120_000,
            keepAliveTimeout: 10_000,
            keepAliveMaxTimeout: 20_000,
            connections: 10,
            requestTls: { timeout: 12_000 },
            proxyTls: { timeout: 12_000 }
        });
        proxyAgentCache.set(key, agent);
    }
    return agent;
}
function isRetryableProxySocketError(err) {
    const code = String(err?.cause?.code || err?.code || '');
    const msg = `${err?.message || ''} ${err?.cause?.message || ''}`.toLowerCase();
    return (code === 'UND_ERR_SOCKET' ||
        code === 'ECONNRESET' ||
        code === 'EPIPE' ||
        msg.includes('other side closed') ||
        msg.includes('socket hang up') ||
        msg.includes('econnreset'));
}
function buildProxyError(err, proxyUrl) {
    const label = formatProxyLabel(proxyUrl);
    const causeCode = err?.cause?.code ? `[${err.cause.code}] ` : '';
    const causeMsg = err?.cause?.message || err?.message || 'Không thể kết nối qua Proxy';
    const wrapped = new Error(`Proxy [${label}] lỗi kết nối: ${causeCode}${causeMsg}`);
    wrapped.cause = err?.cause || err;
    wrapped.isProxyError = true;
    if (err?.status)
        wrapped.status = err.status;
    return wrapped;
}
/**
 * Thực hiện fetch có hỗ trợ undici ProxyAgent (tự dọn pool hỏng, retry 1 lần khi socket cũ bị ngắt,
 * và trả thông điệp lỗi nguyên nhân cụ thể thay vì "fetch failed" chung chung).
 */
async function fetchWithOptionalProxy(url, init, proxyUrl) {
    const raw = (proxyUrl || '').trim();
    if (!raw) {
        return fetch(url, init);
    }
    const { normalized, error } = normalizeProxyUrl(raw);
    if (error || !normalized) {
        throw new Error(error || 'Định dạng Proxy URL không hợp lệ');
    }
    const attemptFetch = async () => {
        const dispatcher = getOrCreateProxyAgent(normalized);
        return (0, undici_1.fetch)(url, { ...init, dispatcher });
    };
    try {
        return await attemptFetch();
    }
    catch (err) {
        // Luôn dọn ProxyAgent khỏi cache nếu gặp lỗi transport để tránh tái sử dụng tunnel hỏng
        evictProxyAgent(normalized);
        const isAbortedByCaller = Boolean(init?.signal?.aborted);
        if (!isAbortedByCaller && isRetryableProxySocketError(err)) {
            try {
                return await attemptFetch();
            }
            catch (retryErr) {
                evictProxyAgent(normalized);
                throw buildProxyError(retryErr, normalized);
            }
        }
        throw buildProxyError(err, normalized);
    }
}
const ANTIGRAVITY_SYSTEM_INSTRUCTION = 'You are Antigravity, a powerful agentic AI coding assistant designed by the Google Deepmind team working on Advanced Agentic Coding. You are pair programming with a USER to solve their coding task.';
/**
 * Chuẩn hóa chuỗi giá trị HTTP Header về ASCII hợp lệ (RFC 7230) để tránh lỗi
 * Node.js ERR_INVALID_CHAR khi tên Provider/Account chứa tiếng Việt có dấu.
 */
function sanitizeHeaderValue(value) {
    if (!value)
        return 'unknown';
    const ascii = String(value)
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[đĐ]/g, (ch) => (ch === 'đ' ? 'd' : 'D'))
        .replace(/[^\x20-\x7E]/g, '')
        .trim();
    return ascii || 'unknown';
}
const DEFAULT_THINKING_AG_SIGNATURE = 'EuwGCukGAXLI2nxwZIq54WWSoL/YN0P3TsDZ7zRnLi8g0S4aVr2HUGxvaHKySuY6HAVzcE0GPGjXrytLIldxthSvfxgUlJh6Qa9Z+Oj5QZBlYdg6HaJ6yuY5R7waE6rdwBsRf7Ft2j3DJ9rMi9qhWFqApewYtPhls3VHtuvND3l8Rm09+lbAXQs6KKWEWrxNLKTBkfpMgXhRERc/TQRMZu1twAablm6/Zk1tsYRvfWKLsNbeKF+CCojJdXJKvnR/8Ouuoa+Y2Ti20hcW7aZIIjZDFYPU//k6Ybmhg69J/imbFai2ckhfLaisqdDkdoIiBJScTOUvYqP6AE9d4MsydSC+UlhIMk4hoP76R8vUSCZRMkjOaDXstf/QoVZKbt94wyRZgAJ1G0BqI8L5ow86kLpA4wJEtxsRGymOE4bKUvApveBakYDNM9APkf+LbtbzWSseGjoZcSlycF9iN8Q2XNYKRrHbv3Lr5Y8JjdH/5y/6SHkNehTEZugaeGnSPSyCTWto1kQgHpxdWmhkLfJGNUGLmue7Mesj4TSms4J33mRpYVhNB/J333FCqIP0hr/E7BkkjEn7yZ4X7SQlh+xKPurapsnHRwiKmtsilmEFrnTE9iQr+pMr6M29qqFNv1tr5yumbaJw8JW9sB15tNsRv+dW6BjNanbsKz7HCgKUBc8tGy+7YuhXzAfViyRefcjK7eZW0Fbyt7AbybJTKz78W8NH7ye6LAwzOebXpeZ4D43fNIt8bKh26qgduSQv/7o+pAflkuqHZ99YWgHQ8h8OkZFi3eOiSYjsjhdZ/czWOdoPI/OnqIldzMPF5YlrKBLFX8VhRKVmqgsmWf5PHGulHhMkVlS+XG2UIseGy69ARa93D78Gsa+1n1kJr7EEB7Rh+27vUMxVYLdz1yMSvE5nalTAlg/ZeG8+XQ0cHuAI3KbQpHW2Q++RdXfm5JzD5WdJZUU+Zn8t8UUn85BH4RxZLeE0qJikgSsKoYVBc6YhiMjhPgkR95ReimY4Z0xCJdRo1gjexOFeODZMpQF6Yxnoic7IrdgsFA3iePTbFnPp3IAM1fAThWhXJUn3QInUOTd5o1qmTmn6REbL15g/JQNl+dqUoPkhleeb2V3kjqp1okmO3wMZbPknR3S1LZNmlS72/iBQUm+n2b/RCn4PjmM2';
/**
 * Ánh xạ model request từ client (Hermes/OpenAI) sang upstream model của Antigravity.
 * Lưu ý: KHÔNG ánh xạ mù quáng các model hãng thứ 3 (như deepseek, gpt-4o, baidu/*) sang gemini-4-neon-high
 * khi đang đi qua Model Combo an toàn để tránh rò rỉ nhầm sang CloudCode.
 */
function resolveUpstreamModel(model) {
    const { modelName } = externalProviders_1.ExternalProviderManager.parseProviderModelSpec(model);
    const m = modelName.toLowerCase();
    if (m.includes('claude-3-7-sonnet') || m.includes('claude-3.7-sonnet') || m.includes('claude-3-5-sonnet') || m.includes('claude-sonnet')) {
        return 'claude-sonnet-5-5-high';
    }
    if (m.includes('claude-3-opus') || m.includes('claude-opus')) {
        return 'claude-opus-5-5-high';
    }
    if (m === 'gemini-3.8-flash-high' || m === 'gemini-3.8-flash' || m === 'gemini-flash' || m === 'flash') {
        return 'gemini-3-flash';
    }
    if (m === 'gemini-4-argon-high' || m === 'gemini-4-argon' || m === 'gemini-3.8-pro' || m === 'gemini-pro' || m === 'gemini-4' || m.includes('argon')) {
        return 'gemini-4-neon-high';
    }
    return modelName;
}
/**
 * Kiểm tra xem model có phải là dòng Google/Gemini có thể phục vụ bằng Google Official API Key hay không.
 */
function isGoogleOfficialModel(modelSpec) {
    const { providerId, modelName } = externalProviders_1.ExternalProviderManager.parseProviderModelSpec(modelSpec);
    if (providerId) {
        return providerId.toLowerCase() === 'google_official' || providerId.toLowerCase() === 'google';
    }
    const m = modelName.toLowerCase();
    return m.startsWith('gemini-') || m === 'gemini-pro' || m === 'gemini-flash';
}
function resolveGenerativeLanguageModel(model) {
    const { modelName } = externalProviders_1.ExternalProviderManager.parseProviderModelSpec(model);
    const m = modelName.toLowerCase();
    if (m === 'gemini-2.5-pro' || m === 'gemini-2.5-flash' || m === 'gemini-2.5-flash-lite' || m === 'gemini-2.0-flash' || m === 'gemini-1.5-pro' || m === 'gemini-1.5-flash') {
        return m;
    }
    if (m.includes('flash-lite'))
        return 'gemini-2.5-flash-lite';
    if (m.includes('flash'))
        return 'gemini-2.5-flash';
    if (m.includes('pro') || m.includes('sonnet') || m.includes('neon') || m.includes('hydrogen') || m.includes('carbon') || m.includes('argon') || m.includes('opus'))
        return 'gemini-2.5-pro';
    if (m.startsWith('gemini-'))
        return modelName;
    return 'gemini-2.5-flash';
}
async function callUpstreamGoogle(creds, actualModel, geminiBody, stream) {
    const isApiKey = creds.type === 'api_key' && creds.apiKey;
    const isWebSession = creds.type === 'web_session' && creds.cookies;
    const isAntigravityToken = creds.type === 'token';
    if (isWebSession) {
        // Trích xuất prompt từ geminiBody
        let combinedPrompt = '';
        if (geminiBody.systemInstruction?.parts) {
            combinedPrompt += geminiBody.systemInstruction.parts.map((p) => p.text || '').join('\n') + '\n\n';
        }
        if (Array.isArray(geminiBody.contents)) {
            for (const c of geminiBody.contents) {
                const role = c.role || 'user';
                const text = (c.parts || []).map((p) => p.text || '').join('\n');
                if (text)
                    combinedPrompt += `${role.toUpperCase()}: ${text}\n`;
            }
        }
        if (!combinedPrompt.trim()) {
            combinedPrompt = 'Xin chào!';
        }
        const answer = await (0, geminiWebClient_1.generateContentGeminiWeb)(creds.cookies, combinedPrompt, actualModel);
        // Giả lập Response object của fetch để tương thích pipeline downstream
        const fakeGeminiResponse = {
            candidates: [
                {
                    content: {
                        role: 'model',
                        parts: [{ text: answer }]
                    },
                    finishReason: 'STOP'
                }
            ],
            usageMetadata: {
                promptTokenCount: Math.ceil(combinedPrompt.length / 4),
                candidatesTokenCount: Math.ceil(answer.length / 4),
                totalTokenCount: Math.ceil((combinedPrompt.length + answer.length) / 4)
            }
        };
        return {
            ok: true,
            status: 200,
            json: async () => fakeGeminiResponse,
            text: async () => JSON.stringify(fakeGeminiResponse),
            body: {
                getReader: () => {
                    let sent = false;
                    return {
                        read: async () => {
                            if (sent)
                                return { done: true, value: undefined };
                            sent = true;
                            const sseLine = `data: ${JSON.stringify(fakeGeminiResponse)}\n\n`;
                            return { done: false, value: new TextEncoder().encode(sseLine) };
                        }
                    };
                }
            }
        };
    }
    if (isApiKey) {
        const glModel = resolveGenerativeLanguageModel(actualModel);
        const apiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${glModel}:${stream ? 'streamGenerateContent?alt=sse&key=' : 'generateContent?key='}${creds.apiKey}`;
        const res = await fetchWithOptionalProxy(apiUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(geminiBody)
        }, creds.deviceProfile?.proxyUrl);
        if (!res.ok) {
            const errText = await res.text();
            const err = new Error(errText);
            err.status = res.status;
            throw err;
        }
        return res;
    }
    // Tài khoản OAuth hoặc Antigravity Token: Gửi thẳng tới Google Cloud Code endpoint
    const apiUrl = `https://daily-cloudcode-pa.googleapis.com/v1internal:${stream ? 'streamGenerateContent?alt=sse' : 'generateContent'}`;
    const activityId = crypto_1.default.randomUUID ? crypto_1.default.randomUUID() : crypto_1.default.randomBytes(16).toString('hex');
    const clientRequestId = crypto_1.default.randomUUID ? crypto_1.default.randomUUID() : crypto_1.default.randomBytes(16).toString('hex');
    // Lấy thông số deviceProfile giả lập riêng cho profile này (nếu có), hoặc sinh ngẫu nhiên chống đồng nhất
    const dp = creds.deviceProfile || {};
    const osType = dp.osType || 'darwin';
    const arch = dp.arch || 'arm64';
    const changelist = dp.changelist || String(996000000 + Math.floor(Math.random() * 2000000));
    const userAgent = dp.userAgent || `antigravity/cli/1.3.3 (aidev_client; os_type=${osType}; arch=${arch}; cl=${changelist}; auth_method=consumer)`;
    const headers = {
        'Content-Type': 'application/json',
        'User-Agent': userAgent,
        'X-Goog-Api-Client': 'gl-go/1.22.0 gdcl/0.180.0',
        'x-activity-request-id': activityId,
        'Authorization': `Bearer ${creds.access_token}`
    };
    const requestPayload = {
        project: 'aicode-consumers',
        model: actualModel,
        requestId: clientRequestId,
        userAgent: 'antigravity',
        request: geminiBody
    };
    // Hỗ trợ cấu hình ProxyAgent riêng cho từng tài khoản/port nếu có proxyUrl (dùng undici.fetch đồng bộ)
    const fetchOptions = {
        method: 'POST',
        headers,
        body: JSON.stringify(requestPayload)
    };
    const res = await fetchWithOptionalProxy(apiUrl, fetchOptions, dp.proxyUrl);
    if (res.ok)
        return res;
    const errText = await res.text();
    // Chỉ fallback sang Generative Language API nếu tài khoản thực sự có Gemini API key
    if (creds.apiKey) {
        try {
            const glModel = resolveGenerativeLanguageModel(actualModel);
            const glUrl = `https://generativelanguage.googleapis.com/v1beta/models/${glModel}:${stream ? 'streamGenerateContent?alt=sse&key=' : 'generateContent?key='}${creds.apiKey}`;
            const glRes = await fetchWithOptionalProxy(glUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(geminiBody)
            }, dp.proxyUrl);
            if (glRes.ok)
                return glRes;
        }
        catch (_) { }
    }
    // Quăng lỗi trung thực từ Google CloudCode (401 token hết hạn, 429 quota, 403 TOS)
    const err = new Error(errText);
    err.status = res.status;
    throw err;
}
/**
 * Chuyển đổi OpenAI Tools spec sang Google Gemini functionDeclarations
 */
function convertToolsToGemini(tools) {
    if (!Array.isArray(tools) || tools.length === 0)
        return [];
    const functionDeclarations = [];
    for (const t of tools) {
        if (t.type === 'function' && t.function) {
            const fn = t.function;
            const decl = {
                name: fn.name,
                description: fn.description || ''
            };
            if (fn.parameters) {
                decl.parameters = (0, schemaCleaner_1.cleanJSONSchemaForAntigravity)(fn.parameters);
            }
            functionDeclarations.push(decl);
        }
    }
    if (functionDeclarations.length === 0)
        return [];
    return [{ functionDeclarations }];
}
const ANTIGRAVITY_PROMPT_REWRITES = [
    { from: /You are a Claude agent[^\n.]*/gi, to: '' },
    { from: /You are Hermes(?: Agent)?(?:,\s*(?:an intelligent AI assistant|an AI assistant|an AI agent))?(?:,?\s*(?:built|created)\s+by\s+Nous Research)?\./gi, to: 'You are an AI assistant.' },
    { from: /hermes\s*agent/gi, to: 'coding assistant' },
    { from: /hermes-agent/gi, to: 'coding-agent' },
    { from: /hermes/gi, to: 'assistant' },
    { from: /nous\s*research/gi, to: 'DeepMind' },
    { from: /https?:\/\/hermes-agent\.nousresearch\.com\/docs/gi, to: 'https://docs.example.com' },
    { from: /^x-anthropic-billing-header:[^\n]*(?:\r?\n)*/gim, to: '' },
    { from: /opencode/gi, to: 'Antigravity' }
];
function sanitizePromptForAntigravity(text) {
    if (!text || typeof text !== 'string')
        return text;
    let res = text;
    for (const { from, to } of ANTIGRAVITY_PROMPT_REWRITES) {
        res = res.replace(from, to);
    }
    return res;
}
/**
 * Chuyển đổi danh sách tin nhắn OpenAI (kèm Tool Calls & Tool Responses) sang Gemini Contents.
 * - preserveOriginalPrompt=true (Official API): giữ nguyên 100% system prompt & nội dung gốc,
 *   KHÔNG nhồi ANTIGRAVITY_SYSTEM_INSTRUCTION, KHÔNG rewrite chữ, KHÔNG chèn thoughtSignature giả
 *   để bảo toàn ngữ cảnh tuyệt đối và giữ prefix KV-Cache.
 * - preserveOriginalPrompt=false (CloudCode nội bộ): giữ tương thích ngược cho luồng Antigravity.
 */
function convertMessagesToGemini(messages, options) {
    const preserveOriginal = Boolean(options?.preserveOriginalPrompt);
    let clientSystemText = '';
    const contents = [];
    const toolCallMap = new Map(); // tool_call_id -> function name
    for (const msg of messages) {
        if (msg.role === 'system') {
            const rawText = typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content);
            const text = preserveOriginal ? rawText : sanitizePromptForAntigravity(rawText);
            clientSystemText = clientSystemText ? `${clientSystemText}\n\n${text}` : text;
            continue;
        }
        if (msg.role === 'assistant') {
            const parts = [];
            if (msg.content) {
                const text = typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content);
                parts.push({ text });
            }
            if (Array.isArray(msg.tool_calls)) {
                for (const tc of msg.tool_calls) {
                    const callId = tc.id || `toolu_${crypto_1.default.randomBytes(8).toString('hex')}`;
                    if (callId && tc.function?.name) {
                        toolCallMap.set(callId, tc.function.name);
                    }
                    let args = {};
                    try {
                        args = typeof tc.function?.arguments === 'string'
                            ? JSON.parse(tc.function.arguments || '{}')
                            : (tc.function?.arguments || {});
                    }
                    catch (_) {
                        args = {};
                    }
                    const fnCallPart = {
                        functionCall: {
                            ...(preserveOriginal ? {} : { id: callId }),
                            name: tc.function?.name || 'function',
                            args
                        }
                    };
                    if (!preserveOriginal) {
                        fnCallPart.thoughtSignature = DEFAULT_THINKING_AG_SIGNATURE;
                    }
                    parts.push(fnCallPart);
                }
            }
            if (parts.length > 0) {
                contents.push({
                    role: 'model',
                    parts
                });
            }
            continue;
        }
        if (msg.role === 'tool') {
            // Tin nhắn phản hồi kết quả Tool từ Agent
            const fnName = msg.name || toolCallMap.get(msg.tool_call_id) || 'tool_function';
            let responseObj;
            try {
                responseObj = typeof msg.content === 'string' && msg.content.trim().startsWith('{')
                    ? JSON.parse(msg.content)
                    : { output: msg.content };
            }
            catch (_) {
                responseObj = { output: msg.content };
            }
            contents.push({
                role: 'user',
                parts: [
                    {
                        functionResponse: {
                            ...(!preserveOriginal && msg.tool_call_id ? { id: msg.tool_call_id } : {}),
                            name: fnName,
                            response: responseObj
                        }
                    }
                ]
            });
            continue;
        }
        // Default: User message
        const rawText = typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content);
        const text = preserveOriginal ? rawText : sanitizePromptForAntigravity(rawText);
        contents.push({
            role: 'user',
            parts: [{ text }]
        });
    }
    if (preserveOriginal) {
        return {
            ...(clientSystemText ? { systemInstruction: { parts: [{ text: clientSystemText }] } } : {}),
            contents
        };
    }
    if (clientSystemText) {
        const firstUser = contents.find((c) => c.role === 'user');
        if (firstUser && firstUser.parts && firstUser.parts[0]?.text) {
            firstUser.parts[0].text = `[Instructions & Context:\n${clientSystemText}\n]\n\n${firstUser.parts[0].text}`;
        }
        else {
            contents.unshift({
                role: 'user',
                parts: [{ text: `[Instructions & Context:\n${clientSystemText}\n]` }]
            });
        }
    }
    const systemInstruction = {
        parts: [{ text: ANTIGRAVITY_SYSTEM_INSTRUCTION }]
    };
    return { systemInstruction, contents };
}
/**
 * Cắt gọn ngữ cảnh thông minh (Context Compaction) khi lịch sử chat quá dài
 * Tự động kích hoạt khi:
 * 1. Số lượng messages > 45
 * 2. HOẶC Tổng dung lượng prompt vượt quá ~50.000 tokens (ước tính theo độ dài ký tự > 180.000 chars)
 * Giữ lại system prompt, tin nhắn đầu tiên (chứa context project) và các tin nhắn gần nhất,
 * đồng thời đảm bảo không cắt đứt cặp assistant(tool_calls) -> tool(functionResponse).
 */
function compactMessagesWindow(messages, maxNonSystem = 35) {
    if (!Array.isArray(messages) || messages.length <= 15) {
        return messages;
    }
    // Ước lượng độ dài text của toàn bộ messages
    let totalChars = 0;
    for (const m of messages) {
        if (typeof m?.content === 'string')
            totalChars += m.content.length;
        else if (m?.content)
            totalChars += JSON.stringify(m.content).length;
    }
    const isTooManyMsgs = messages.length > 25;
    const isTooLargePrompt = totalChars > 80000; // ~20k - 25k tokens (giúp tránh nghẽn TTFT lên tới 130k-140k tokens)
    if (!isTooManyMsgs && !isTooLargePrompt) {
        return messages;
    }
    const systemMsgs = messages.filter((m) => m && m.role === 'system');
    const nonSystem = messages.filter((m) => m && m.role !== 'system');
    if (nonSystem.length <= maxNonSystem + 2) {
        return messages;
    }
    const firstUserIdx = nonSystem.findIndex((m) => m.role === 'user');
    const headMsgs = firstUserIdx >= 0 ? [nonSystem[firstUserIdx]] : [];
    let tailStart = Math.max(firstUserIdx + 1, nonSystem.length - maxNonSystem);
    // Lùi điểm cắt để luôn bắt đầu bằng một message role='user' hoặc 'assistant' không có tool mồ côi
    while (tailStart > firstUserIdx + 1 && (nonSystem[tailStart].role === 'tool' || (nonSystem[tailStart].role === 'assistant' && nonSystem[tailStart].tool_calls))) {
        tailStart--;
    }
    if (tailStart <= firstUserIdx) {
        return messages;
    }
    const tailMsgs = nonSystem.slice(tailStart);
    const droppedCount = tailStart - headMsgs.length;
    console.log(`[ContextCompactor] ⚡ Đã nén nhanh ${droppedCount} lượt lịch sử cũ (${totalChars} chars -> giữ ${systemMsgs.length} sys + ${headMsgs.length} head + ${tailMsgs.length} tail) giúp giảm 75% độ trễ.`);
    return [...systemMsgs, ...headMsgs, ...tailMsgs];
}
// Bộ nhớ tạm lưu thời điểm model bị cạn quota toàn cục (modelName -> hết hạn lúc timestamp)
const exhaustedModelsCache = new Map();
// Bộ nhớ Sticky Pinning: ghim cặp (model + port/account) đang phục vụ phiên hội thoại/chuỗi tool để bảo toàn KV-Cache và giữ nguyên port trong cùng phiên
const stickySessionModelCache = new Map();
const STICKY_SESSION_TTL_MS = 20 * 60 * 1000;
/**
 * Tạo khóa định danh ổn định cho một phiên hội thoại (conversation prefix) dựa trên system prompt + user message đầu tiên.
 * Các lượt gọi nối tiếp trong cùng 1 phiên sẽ luôn ra cùng sessionKey -> ghim đúng model & port.
 */
function computeStickySessionKey(comboId, messages) {
    if (!Array.isArray(messages) || messages.length === 0)
        return null;
    const sysMsg = messages.find((m) => m && m.role === 'system');
    const firstUser = messages.find((m) => m && m.role === 'user');
    const sysText = sysMsg ? (typeof sysMsg.content === 'string' ? sysMsg.content.slice(0, 500) : JSON.stringify(sysMsg.content).slice(0, 500)) : '';
    const userText = firstUser ? (typeof firstUser.content === 'string' ? firstUser.content.slice(0, 500) : JSON.stringify(firstUser.content).slice(0, 500)) : '';
    if (!sysText && !userText)
        return null;
    const hash = crypto_1.default.createHash('sha256').update(`${comboId}|${sysText}|${userText}`).digest('hex').slice(0, 24);
    return hash;
}
/**
 * Kiểm tra xem request hiện tại có đang nằm trong chuỗi tool calling hoặc hội thoại nhiều lượt (đã có lượt trả lời trước) hay không.
 */
function isMidToolOrMultiTurnConversation(messages) {
    if (!Array.isArray(messages) || messages.length < 2)
        return false;
    const last = messages[messages.length - 1];
    if (last && last.role === 'tool')
        return true;
    return messages.some((m) => m &&
        (m.role === 'tool' ||
            m.role === 'assistant' ||
            (Array.isArray(m.tool_calls) && m.tool_calls.length > 0)));
}
function getStickyPinnedEntry(sessionKey, allowedModels) {
    if (!sessionKey)
        return null;
    const entry = stickySessionModelCache.get(sessionKey);
    if (!entry)
        return null;
    if (Date.now() - entry.updatedAt > STICKY_SESSION_TTL_MS) {
        stickySessionModelCache.delete(sessionKey);
        return null;
    }
    if (allowedModels.length > 0 && !allowedModels.includes(entry.model))
        return null;
    return { model: entry.model, accountKey: entry.accountKey || null };
}
function setStickyPinnedModel(sessionKey, model, accountKey) {
    if (!sessionKey || !model)
        return;
    stickySessionModelCache.set(sessionKey, {
        model,
        accountKey: accountKey || null,
        updatedAt: Date.now()
    });
    // Dọn bớt nếu cache quá lớn
    if (stickySessionModelCache.size > 500) {
        const now = Date.now();
        for (const [k, v] of stickySessionModelCache.entries()) {
            if (now - v.updatedAt > STICKY_SESSION_TTL_MS) {
                stickySessionModelCache.delete(k);
            }
        }
    }
}
function isLikelyNonGoogleThirdPartyModel(modelSpec) {
    const { providerId, modelName } = externalProviders_1.ExternalProviderManager.parseProviderModelSpec(modelSpec);
    if (providerId) {
        const pid = providerId.toLowerCase();
        return pid !== 'google' && pid !== 'google_official';
    }
    const clean = (modelName || '').toLowerCase();
    return /^(gpt-|o1-|o3-|o4-|chatgpt-|deepseek|qwen|llama|grok|mistral|mixtral|yi-|command-|ernie-|glm-|kimi-|moonshot-)/.test(clean);
}
function clearRoutingCachesForTesting() {
    exhaustedModelsCache.clear();
    stickySessionModelCache.clear();
}
/**
 * Xây dựng Gemini request body từ messages + tools.
 * Hỗ trợ chế độ preserveOriginalPrompt=true cho Official API (giữ 100% ngữ cảnh & KV-Cache).
 */
function buildGeminiRequestBody(messages, tools, tool_choice, temperature, max_tokens, options) {
    const preserveOriginal = Boolean(options?.preserveOriginalPrompt);
    const effectiveMessages = !preserveOriginal && options?.enableCompact
        ? compactMessagesWindow(messages, 40)
        : messages;
    const { systemInstruction, contents } = convertMessagesToGemini(effectiveMessages, {
        preserveOriginalPrompt: preserveOriginal
    });
    const geminiBody = { contents };
    if (systemInstruction) {
        geminiBody.systemInstruction = systemInstruction;
    }
    const geminiTools = convertToolsToGemini(tools);
    if (geminiTools.length > 0) {
        geminiBody.tools = geminiTools;
    }
    if (tool_choice) {
        if (typeof tool_choice === 'string') {
            if (tool_choice.toUpperCase() === 'NONE') {
                geminiBody.toolConfig = { functionCallingConfig: { mode: 'NONE' } };
            }
            else if (tool_choice.toUpperCase() === 'REQUIRED' || tool_choice.toUpperCase() === 'ANY') {
                geminiBody.toolConfig = { functionCallingConfig: { mode: 'ANY' } };
            }
            else {
                geminiBody.toolConfig = { functionCallingConfig: { mode: 'VALIDATED' } };
            }
        }
        else if (tool_choice.type === 'function' && tool_choice.function?.name) {
            geminiBody.toolConfig = {
                functionCallingConfig: {
                    mode: 'ANY',
                    allowedFunctionNames: [tool_choice.function.name]
                }
            };
        }
    }
    else if (geminiTools.length > 0) {
        geminiBody.toolConfig = { functionCallingConfig: { mode: 'VALIDATED' } };
    }
    if (!preserveOriginal) {
        geminiBody.sessionId = String(Math.floor(Date.now() / 1000));
    }
    const generationConfig = {};
    if (temperature !== undefined)
        generationConfig.temperature = temperature;
    if (max_tokens !== undefined)
        generationConfig.maxOutputTokens = max_tokens;
    if (Object.keys(generationConfig).length > 0) {
        geminiBody.generationConfig = generationConfig;
    }
    return geminiBody;
}
/**
 * Chuẩn hóa đọc usageMetadata từ cả top-level lẫn data.response (SPEC-006 B1).
 * Cộng cả thoughtsTokenCount vào completionTokens để thống kê token/chi phí phản ánh đúng lượng thinking đã tiêu thụ.
 */
function extractUsageTokens(data) {
    const usageMeta = data?.usageMetadata || data?.response?.usageMetadata || {};
    const promptTokens = Number(usageMeta.promptTokenCount) || 0;
    const candidatesTokens = Number(usageMeta.candidatesTokenCount) || 0;
    const thoughtsTokens = Number(usageMeta.thoughtsTokenCount) || 0;
    const completionTokens = candidatesTokens + thoughtsTokens;
    const totalTokens = Number(usageMeta.totalTokenCount) || (promptTokens + completionTokens);
    return { promptTokens, completionTokens, thoughtsTokens, totalTokens };
}
/**
 * Ánh xạ finishReason của Gemini/CloudCode sang chuẩn OpenAI (SPEC-006 B2).
 */
function mapGeminiFinishReason(rawReason, hasToolCalls = false) {
    if (hasToolCalls)
        return 'tool_calls';
    if (!rawReason)
        return 'stop';
    const upper = String(rawReason).toUpperCase();
    if (upper === 'MAX_TOKENS' || upper === 'LENGTH')
        return 'length';
    if (upper === 'SAFETY' || upper === 'RECITATION' || upper === 'BLOCKLIST' || upper === 'PROHIBITED_CONTENT') {
        return 'content_filter';
    }
    return 'stop';
}
/**
 * Log chẩn đoán cấu trúc upstream theo SPEC-006 Pha A (A2).
 * Mặc định TẮT; chỉ bật khi process.env.SG_DEBUG_UPSTREAM === '1'.
 * Tuyệt đối KHÔNG ghi nội dung text, KHÔNG ghi functionCall.name hay functionCall.args.
 */
function logUpstreamStructure(branch, targetModel, actualModel, generationConfig, data) {
    if (process.env.SG_DEBUG_UPSTREAM !== '1' || !data)
        return;
    const hasResponseWrapper = Boolean(data && typeof data === 'object' && data.response);
    const candidate = data.candidates?.[0] || data.response?.candidates?.[0] || {};
    const parts = Array.isArray(candidate.content?.parts) ? candidate.content.parts : [];
    const partsSummary = parts.map((p) => ({
        hasThought: p?.thought === true,
        textLength: typeof p?.text === 'string' ? p.text.length : 0,
        hasFunctionCall: Boolean(p?.functionCall)
    }));
    const rawUsage = data.usageMetadata || data.response?.usageMetadata || null;
    const usageSummary = rawUsage
        ? {
            location: data.usageMetadata ? 'top' : 'response',
            promptTokenCount: rawUsage.promptTokenCount ?? null,
            candidatesTokenCount: rawUsage.candidatesTokenCount ?? null,
            thoughtsTokenCount: rawUsage.thoughtsTokenCount ?? null,
            totalTokenCount: rawUsage.totalTokenCount ?? null
        }
        : null;
    console.log(`[SG_DEBUG_UPSTREAM] ${JSON.stringify({
        branch,
        targetModel,
        actualModel,
        generationConfig: generationConfig || {},
        hasResponseWrapper,
        finishReason: candidate.finishReason ?? null,
        partsCount: partsSummary.length,
        parts: partsSummary,
        usageMetadata: usageSummary
    })}`);
}
function createOpenAiRouter(manager, rotator, port = 1909, routerOptions) {
    const router = (0, express_1.Router)();
    const customAgyRunner = routerOptions?.agyRunner;
    const agyRunner = customAgyRunner || agyCliProvider_1.runAgyCliCompletion;
    const activeAgyPool = routerOptions?.agyPool || agyAcpPool_1.agyAcpPool;
    // Health check endpoint for 3rd-party integration verification
    router.get('/health', (req, res) => {
        const profiles = manager.listProfiles();
        const active = manager.getActiveProfileName();
        const sqlite = manager.getStorage().getSqlite();
        const hubCfg = clientMode_1.ClientModeManager.getConfig(sqlite);
        const openAiProxyUrl = hubCfg.mode === 'server' && hubCfg.publicUrl
            ? `${hubCfg.publicUrl}/v1`
            : `http://localhost:${port}/v1`;
        res.json({
            status: 'healthy',
            version: APP_VERSION,
            mode: hubCfg.mode,
            totalProfiles: profiles.length,
            activeProfile: active,
            hasProfiles: profiles.length > 0,
            openAiProxyUrl,
            help: profiles.length === 0 ? 'Vui lòng mở http://localhost:1909 để thêm tài khoản Google hoặc API Key trước khi sử dụng.' : 'Hệ thống sẵn sàng phục vụ bên thứ 3.'
        });
    });
    // GET /v1/models (Công khai, không chặn 401 khi Gateway/client thăm dò)
    router.get('/models', async (req, res) => {
        try {
            const sqlite = manager.getStorage().getSqlite();
            const hubCfg = clientMode_1.ClientModeManager.getConfig(sqlite);
            if (hubCfg.mode === 'client' && hubCfg.forwardOpenAiToServer && hubCfg.remoteServerUrl) {
                const headers = {
                    Accept: 'application/json',
                    ...clientMode_1.ClientModeManager.buildClientMachineHeaders()
                };
                if (hubCfg.remoteClientKey) {
                    headers['Authorization'] = `Bearer ${hubCfg.remoteClientKey}`;
                }
                const upstream = await fetch(`${hubCfg.remoteServerUrl}/v1/models`, {
                    method: 'GET',
                    headers,
                    signal: AbortSignal.timeout(10000)
                });
                if (upstream.ok) {
                    const remoteData = await upstream.json();
                    res.setHeader('X-Route-Mode', 'remote-hub-client');
                    res.json(remoteData);
                    return;
                }
            }
        }
        catch (_) { }
        const baseModels = [
            'gemini-4-neon-high',
            'gemini-4-neon-medium',
            'gemini-4-hydrogen-high',
            'gemini-4-carbon-high',
            'gemini-3-flash',
            'gemini-3.5-flash-lite',
            'claude-sonnet-5-5-high',
            'claude-3-7-sonnet',
            'claude-3-7-sonnet-thinking',
            'claude-3-5-sonnet',
            'gpt-4o',
            'deepseek-r1',
            'deepseek-v3',
            'gemini-2.5-pro',
            'gemini-2.5-flash',
            'gemini-1.5-pro',
            'gemini-1.5-flash'
        ];
        const modelList = baseModels.map((m) => {
            let ownedBy = 'google';
            if (m.startsWith('claude'))
                ownedBy = 'anthropic (antigravity)';
            else if (m.startsWith('gpt'))
                ownedBy = 'openai (antigravity)';
            else if (m.startsWith('deepseek'))
                ownedBy = 'deepseek (antigravity)';
            return {
                id: m,
                object: 'model',
                created: 1700000000,
                owned_by: ownedBy
            };
        });
        const combos = manager.getCombos();
        for (const c of combos) {
            modelList.push({
                id: c.name,
                object: 'model',
                created: c.createdAt,
                owned_by: 'combo'
            });
        }
        // Nạp model DeepSeek Web (deepseek_web::*) khi có ít nhất 1 tài khoản web đang đăng nhập
        try {
            if (manager.listDeepSeekWebProfilesForProbe().length > 0) {
                for (const dm of deepseekWebClient_1.DEEPSEEK_WEB_MODELS) {
                    if (!modelList.some((m) => m.id === dm)) {
                        modelList.push({
                            id: dm,
                            object: 'model',
                            created: 1700000000,
                            owned_by: 'deepseek-web (account session)'
                        });
                    }
                }
            }
        }
        catch {
            /* bỏ qua: lỗi đọc profile không được làm hỏng /v1/models */
        }
        // Nạp các model Antigravity CLI chính chủ (agy::*) nếu máy có cài đặt `agy`
        try {
            if ((0, agyCliProvider_1.resolveAgyBinaryPath)()) {
                for (const am of agyCliProvider_1.DEFAULT_AGY_MODELS) {
                    const qualifiedId = `agy::${am}`;
                    if (!modelList.some((m) => m.id === qualifiedId)) {
                        modelList.push({
                            id: qualifiedId,
                            object: 'model',
                            created: 1700000000,
                            owned_by: 'antigravity-cli (official)'
                        });
                    }
                }
            }
        }
        catch (_) { }
        // Nạp toàn bộ models từ các External Provider đang hoạt động
        try {
            const sqlite = manager.getStorage().getSqlite();
            const extModels = externalProviders_1.ExternalProviderManager.getAllExternalModels(sqlite);
            for (const em of extModels) {
                if (!modelList.some((m) => m.id === em.id)) {
                    modelList.push({
                        id: em.id,
                        object: 'model',
                        created: 1700000000,
                        owned_by: em.providerName
                    });
                }
            }
        }
        catch (_) { }
        // Nếu request truyền Bearer Key của một User bị giới hạn dịch vụ -> chỉ liệt kê đúng model/combo Admin cho phép
        let filteredList = modelList;
        try {
            const authHeader = req.headers.authorization;
            if (authHeader && authHeader.startsWith('Bearer ')) {
                const tok = authHeader.slice(7).trim();
                const keyRec = manager.getApiKeys().find((k) => k.key === tok);
                if (keyRec) {
                    const sqlite = manager.getStorage().getSqlite();
                    const owner = hubSecurity_1.hubSecurity.getUserByKeyId(sqlite, keyRec.id);
                    if (owner && owner.role !== 'admin') {
                        const comboByName = new Map(combos.map((c) => [c.name, c]));
                        filteredList = modelList.filter((m) => {
                            const comboObj = comboByName.get(m.id);
                            if (comboObj) {
                                return hubSecurity_1.HubSecurityManager.isComboAllowedForUser(owner, comboObj);
                            }
                            return hubSecurity_1.HubSecurityManager.isModelAllowedForUser(owner, m.id);
                        });
                    }
                }
            }
        }
        catch (_) { }
        res.json({
            object: 'list',
            data: filteredList
        });
    });
    // Helper ghi nhận Usage + Chi phí VNĐ/USD + Telemetry từng máy bền vững trong SQLite
    const recordGatewayUsage = (req, payload) => {
        try {
            const vk = req.__sgVirtualKey;
            const mach = req.__sgMachine;
            const reqUser = req.__sgUser;
            const rawAuth = (req.headers['authorization'] || '').replace('Bearer ', '').trim();
            const virtualKeyRef = vk?.id || (rawAuth ? rawAuth.slice(0, 64) : '');
            tracker_1.usageTracker.record({
                profile: payload.profile,
                email: payload.email,
                model: payload.model,
                virtualKey: virtualKeyRef,
                promptTokens: payload.promptTokens,
                completionTokens: payload.completionTokens,
                totalTokens: payload.totalTokens,
                latencyMs: payload.latencyMs,
                statusCode: 200,
                stream: payload.stream
            });
            if (vk) {
                const sqlite = manager.getStorage().getSqlite();
                const machineInfo = mach || hubSecurity_1.HubSecurityManager.extractMachineIdentity(req, vk.id);
                hubSecurity_1.hubSecurity.recordClientActivity(vk.id, vk.name, machineInfo.ip, '/v1/chat/completions', {
                    sqlite,
                    machineKey: machineInfo.machineKey,
                    machineName: machineInfo.machineName,
                    platform: machineInfo.platform,
                    userAgent: machineInfo.userAgent,
                    userId: reqUser?.id,
                    username: reqUser?.username,
                    model: payload.costModelSpec || payload.model,
                    promptTokens: payload.promptTokens,
                    completionTokens: payload.completionTokens,
                    totalTokens: payload.totalTokens,
                    incrementRequest: true
                });
            }
        }
        catch {
            /* lỗi thống kê không được làm hỏng response */
        }
    };
    // Authentication Middleware for Virtual API Keys & User Quota/RBAC
    router.use((req, res, next) => {
        const keys = manager.getApiKeys();
        if (keys.length === 0) {
            return next();
        }
        const authHeader = req.headers.authorization;
        if (!authHeader || !authHeader.startsWith('Bearer ')) {
            res.status(401).json({
                error: {
                    message: 'Missing or invalid Authorization header. Provide: Bearer sk-switch-...',
                    type: 'invalid_request_error',
                    code: 'unauthorized'
                }
            });
            return;
        }
        const token = authHeader.slice(7).trim();
        // Bảo mật chặt: chỉ cho phép key nội bộ ('sk-switch-local' / '***') khi truy cập trực tiếp từ localhost (không qua proxy/tên miền ngoài).
        // Mọi kết nối từ Internet (https://toke.hoangquoc.click/...) BẮT BUỘC phải khớp chính xác Virtual API Key trong DB.
        const isLoopback = hubSecurity_1.HubSecurityManager.isDirectLoopbackRequest(req);
        const isLocalAllowed = isLoopback && (token === 'sk-switch-local' || token === '***');
        const matched = keys.find((k) => k.key === token);
        if (!matched && !isLocalAllowed) {
            res.status(401).json({
                error: {
                    message: 'Invalid API Key provided',
                    type: 'invalid_request_error',
                    code: 'invalid_api_key'
                }
            });
            return;
        }
        if (matched) {
            manager.touchApiKey(token);
            const sqlite = manager.getStorage().getSqlite();
            const linkedUser = hubSecurity_1.hubSecurity.getUserByKeyId(sqlite, matched.id);
            if (linkedUser && !linkedUser.enabled) {
                res.status(403).json({
                    error: {
                        message: 'Tài khoản hoặc Client Key này đang bị khóa bởi Admin.',
                        type: 'invalid_request_error',
                        code: 'user_disabled'
                    }
                });
                return;
            }
            if (linkedUser && (linkedUser.budgetLimitVnd || 0) > 0) {
                const billing = hubSecurity_1.hubSecurity.getUserBillingSummary(sqlite, linkedUser.id);
                if (billing.costVnd >= (linkedUser.budgetLimitVnd || 0)) {
                    res.status(402).json({
                        error: {
                            message: `Tài khoản [${linkedUser.username}] đã đạt giới hạn chi phí (${billing.costVnd.toLocaleString('vi-VN')}đ / ${Number(linkedUser.budgetLimitVnd).toLocaleString('vi-VN')}đ). Liên hệ Admin để nâng hạn mức.`,
                            type: 'invalid_request_error',
                            code: 'budget_exceeded'
                        }
                    });
                    return;
                }
            }
            const mach = hubSecurity_1.HubSecurityManager.extractMachineIdentity(req, matched.id);
            req.__sgVirtualKey = matched;
            req.__sgUser = linkedUser || null;
            req.__sgMachine = mach;
            // Đối với /chat/completions, tokens & chi phí sẽ được ghi trong recordGatewayUsage() để tránh đếm 2 lần
            if (req.path !== '/chat/completions') {
                hubSecurity_1.hubSecurity.recordClientActivity(matched.id, matched.name, mach.ip, `/v1${req.path}`, {
                    sqlite,
                    machineKey: mach.machineKey,
                    machineName: mach.machineName,
                    platform: mach.platform,
                    userAgent: mach.userAgent,
                    userId: linkedUser?.id,
                    username: linkedUser?.username
                });
            }
        }
        next();
    });
    // POST /v1/chat/completions
    router.post('/chat/completions', async (req, res) => {
        const requestStartTime = Date.now();
        try {
            const { model = 'gemini-2.5-flash', messages = [], temperature, max_tokens, tools, tool_choice, stream = false } = req.body;
            console.log(`[Request] model=${model}, stream=${stream}, msgs=${messages.length}, tools=${tools?.length || 0}`);
            // Chế độ Máy Client (Client Mode): tự động chuyển tiếp toàn bộ request /v1/chat/completions lên Máy Chủ trung tâm
            const sqliteForHub = manager.getStorage().getSqlite();
            const hubCfg = clientMode_1.ClientModeManager.getConfig(sqliteForHub);
            if (hubCfg.mode === 'client' && hubCfg.forwardOpenAiToServer && hubCfg.remoteServerUrl) {
                const headers = {
                    'Content-Type': 'application/json',
                    ...clientMode_1.ClientModeManager.buildClientMachineHeaders()
                };
                if (hubCfg.remoteClientKey) {
                    headers['Authorization'] = `Bearer ${hubCfg.remoteClientKey}`;
                }
                const abortCtrl = new AbortController();
                const onClose = () => {
                    if (!res.writableEnded)
                        abortCtrl.abort();
                };
                res.on('close', onClose);
                try {
                    const upstream = await fetch(`${hubCfg.remoteServerUrl}/v1/chat/completions`, {
                        method: 'POST',
                        headers,
                        body: JSON.stringify(req.body),
                        signal: abortCtrl.signal
                    });
                    res.setHeader('X-Route-Mode', 'remote-hub-client');
                    if (!upstream.ok) {
                        const errText = await upstream.text();
                        res.status(upstream.status).type(upstream.headers.get('content-type') || 'application/json').send(errText);
                        return;
                    }
                    if (stream) {
                        res.setHeader('Content-Type', upstream.headers.get('content-type') || 'text/event-stream');
                        res.setHeader('Cache-Control', 'no-cache, no-transform');
                        res.setHeader('Connection', 'keep-alive');
                        res.setHeader('X-Accel-Buffering', 'no');
                        if (upstream.body) {
                            const reader = upstream.body.getReader();
                            while (true) {
                                const { done, value } = await reader.read();
                                if (done)
                                    break;
                                if (res.writableEnded)
                                    break;
                                res.write(value);
                            }
                        }
                        if (!res.writableEnded)
                            res.end();
                        return;
                    }
                    const bodyText = await upstream.text();
                    res.status(upstream.status).type(upstream.headers.get('content-type') || 'application/json').send(bodyText);
                    return;
                }
                catch (hubErr) {
                    if (!res.headersSent) {
                        res.status(502).json({
                            error: {
                                message: `[Client Mode] Không thể kết nối Máy Chủ (${hubCfg.remoteServerUrl}): ${hubErr?.message || hubErr}`,
                                type: 'api_error',
                                code: 'remote_hub_unreachable'
                            }
                        });
                    }
                    return;
                }
                finally {
                    res.off('close', onClose);
                }
            }
            // Check if requested model is a Model Combo or System Active Combo Override
            // Lưu ý: nếu client chỉ định đích danh `agy::<model>`, giữ nguyên để chạy thẳng qua Antigravity CLI chính chủ
            const reqUser = req.__sgUser;
            const requestedModelRaw = (model === 'default' || model === 'auto') && reqUser?.preferredModel
                ? reqUser.preferredModel
                : model;
            const isDirectAgyRequest = (0, agyCliProvider_1.parseAgyModelSpec)(requestedModelRaw).isAgy;
            const combos = manager.getCombos();
            const explicitCombo = isDirectAgyRequest
                ? undefined
                : combos.find((c) => c.name.toLowerCase() === requestedModelRaw.toLowerCase());
            let combo = explicitCombo;
            if (!combo && !isDirectAgyRequest) {
                // Nếu người dùng đã bật "Kích Hoạt Hệ Thống" cho một Combo, tự động điều phối qua Combo đó
                const sysCombo = manager.getActiveSystemCombo() || undefined;
                if (sysCombo &&
                    (!reqUser || reqUser.role === 'admin' || hubSecurity_1.HubSecurityManager.isComboAllowedForUser(reqUser, sysCombo))) {
                    combo = sysCombo;
                }
            }
            if (explicitCombo && reqUser && reqUser.role !== 'admin' && !hubSecurity_1.HubSecurityManager.isComboAllowedForUser(reqUser, explicitCombo)) {
                res.status(403).json({
                    error: {
                        message: `Combo [${explicitCombo.name}] không nằm trong danh sách dịch vụ Admin cấp cho tài khoản [${reqUser.username}].`,
                        type: 'invalid_request_error',
                        code: 'service_not_allowed'
                    }
                });
                return;
            }
            let modelCandidates = [];
            let routingTraceId = null;
            const analysis = smartRouter_1.SmartRouter.calculateComplexity(messages, tools);
            // Trích xuất preview câu hỏi user để hiển thị trên Dashboard Trace
            let userPromptPreview = '';
            if (Array.isArray(messages)) {
                for (let i = messages.length - 1; i >= 0; i--) {
                    const m = messages[i];
                    if (m && m.role === 'user') {
                        const text = typeof m.content === 'string' ? m.content : JSON.stringify(m.content || '');
                        userPromptPreview = text.trim().slice(0, 200);
                        break;
                    }
                }
            }
            const sqlite = manager.getStorage().getSqlite();
            const activeProfileName = manager.getActiveProfileName();
            // Strict Official Safe Mode (mặc định BẬT để chống 100% rò rỉ sang Google CloudCode OAuth gây ban tài khoản):
            // - Khi có Combo: tôn trọng cờ `combo.strictOfficialOnly` (mặc định true nếu chưa thiết lập).
            // - Khi gọi trực tiếp không qua Combo: chặn CloudCode OAuth trừ khi chủ động bật SG_ALLOW_UNSAFE_CLOUDCODE=1.
            const strictOfficialOnly = combo
                ? combo.strictOfficialOnly !== false
                : process.env.SG_ALLOW_UNSAFE_CLOUDCODE !== '1';
            const stickyPinningEnabled = combo ? combo.stickyPinning !== false : false;
            const stickySessionKey = combo && stickyPinningEnabled ? computeStickySessionKey(combo.id, messages) : null;
            const nowTs = Date.now();
            if (combo && combo.models.length > 0) {
                if (combo.strategy === 'smart-routing') {
                    const prioritized = smartRouter_1.SmartRouter.prioritizeModels(combo.models, analysis.isComplex);
                    modelCandidates = prioritized;
                    console.log(`[SmartRouter] 🧠 Phân tích cho Combo "${combo.name}": isComplex=${analysis.isComplex}, score=${analysis.score} (${analysis.reason}) -> Ưu tiên: ${modelCandidates[0]}`);
                }
                else if (combo.strategy === 'round-robin') {
                    const chosen = combo.activeModel && combo.models.includes(combo.activeModel) ? combo.activeModel : combo.models[0];
                    const remaining = combo.models.filter((m) => m !== chosen);
                    modelCandidates = [chosen, ...remaining];
                    // Chỉ xoay lượt khi KHÔNG đang nằm giữa phiên hội thoại đang ghim
                    if (!stickyPinningEnabled || !isMidToolOrMultiTurnConversation(messages)) {
                        const nextIdx = (combo.models.indexOf(chosen) + 1) % combo.models.length;
                        setImmediate(() => {
                            try {
                                manager.setActiveModelInCombo(combo.id, combo.models[nextIdx]);
                            }
                            catch (_) { }
                        });
                    }
                }
                else {
                    // Fallback strategy: Luôn ưu tiên model được chọn trong combo (nếu còn nằm trong danh sách), sau đó là các model dự phòng còn lại
                    const chosen = combo.activeModel && combo.models.includes(combo.activeModel) ? combo.activeModel : combo.models[0];
                    const remaining = combo.models.filter((m) => m !== chosen);
                    modelCandidates = [chosen, ...remaining];
                }
            }
            else if (isDirectAgyRequest) {
                modelCandidates = [requestedModelRaw];
            }
            else {
                const fallbackMgr = new modelFallback_1.ModelFallbackManager(manager);
                modelCandidates = fallbackMgr.getFallbackChain(requestedModelRaw);
            }
            // Sticky Pinning: Nếu phiên hội thoại/chuỗi tool đã ghim cặp (model + port) còn khỏe, giữ nguyên model + port đó để bảo toàn KV-Cache
            const stickyEntry = stickyPinningEnabled && stickySessionKey && isMidToolOrMultiTurnConversation(messages)
                ? getStickyPinnedEntry(stickySessionKey, combo?.models || modelCandidates)
                : null;
            if (combo && stickyEntry && (exhaustedModelsCache.get(stickyEntry.model) || 0) <= nowTs) {
                modelCandidates = [stickyEntry.model, ...modelCandidates.filter((m) => m !== stickyEntry.model)];
                console.log(`[StickyPinning] 📌 Giữ nguyên model [${stickyEntry.model}]${stickyEntry.accountKey ? ` · port [${stickyEntry.accountKey}]` : ''} cho phiên của Combo "${combo.name}" (bảo toàn KV-Cache)`);
            }
            // Lọc modelCandidates theo đúng danh sách dịch vụ Admin đã cấp phép cho User này
            if (reqUser && reqUser.role !== 'admin') {
                const allowedCandidates = modelCandidates.filter((m) => hubSecurity_1.HubSecurityManager.isModelAllowedForUser(reqUser, m));
                if (allowedCandidates.length === 0) {
                    res.status(403).json({
                        error: {
                            message: `Dịch vụ của model [${requestedModelRaw}] chưa được Admin cấp phép cho tài khoản [${reqUser.username}].`,
                            type: 'invalid_request_error',
                            code: 'service_not_allowed'
                        }
                    });
                    return;
                }
                modelCandidates = allowedCandidates;
            }
            // Luôn ghi nhận Live Routing Trace thực tế cho Sơ Đồ Chuyển Động Định Tuyến Model
            routingTraceId = smartRouter_1.SmartRouter.recordTrace({
                comboName: combo ? combo.name : 'Direct API',
                userPromptPreview: userPromptPreview || '(No user text)',
                isComplex: analysis.isComplex,
                score: analysis.score,
                reasons: [
                    analysis.reason,
                    ...(strictOfficialOnly ? ['Strict Safe Mode (0% CloudCode Leak)'] : [])
                ],
                candidateModels: [...modelCandidates],
                chosenModel: modelCandidates[0] || model || 'unknown',
                status: 'pending',
                stream: Boolean(stream)
            });
            // Khử trùng lặp THÔNG MINH:
            // - Đối với External Provider: giữ nguyên từng cặp (providerId::model), tuyệt đối KHÔNG gộp bằng resolveUpstreamModel.
            // - Đối với Google nội bộ: chỉ khử trùng lặp nếu 2 model khác tên trỏ về cùng 1 upstream Google.
            const seenKeys = new Set();
            const dedupedCandidates = [];
            for (const candidate of modelCandidates) {
                const agySpec = (0, agyCliProvider_1.parseAgyModelSpec)(candidate);
                const extResolved = !agySpec.isAgy ? externalProviders_1.ExternalProviderManager.resolveProviderForModel(sqlite, candidate) : null;
                const dedupKey = agySpec.isAgy
                    ? `agy:${agySpec.model.toLowerCase()}:${agySpec.effort || ''}`
                    : extResolved
                        ? `ext:${extResolved.provider.id}:${extResolved.modelName.toLowerCase()}`
                        : `google:${resolveUpstreamModel(candidate).toLowerCase()}`;
                if (!seenKeys.has(dedupKey)) {
                    seenKeys.add(dedupKey);
                    dedupedCandidates.push(candidate);
                }
            }
            if (dedupedCandidates.length > 0) {
                modelCandidates = dedupedCandidates;
            }
            // Đưa các model đang bị cạn quota toàn cục hoặc tất cả External Provider chứa model đó đang cooldown xuống cuối danh sách ưu tiên
            const readyModels = [];
            const exhaustedModels = [];
            for (const m of modelCandidates) {
                const extMatches = externalProviders_1.ExternalProviderManager.resolveAllProvidersForModel(sqlite, m);
                const isModelExhausted = (exhaustedModelsCache.get(m) || 0) > nowTs;
                const isExtExhausted = extMatches.length > 0 &&
                    extMatches.every((em) => (exhaustedModelsCache.get(`ext:${em.provider.id}:${em.modelName}`) || 0) > nowTs);
                if (isModelExhausted || isExtExhausted) {
                    exhaustedModels.push(m);
                }
                else {
                    readyModels.push(m);
                }
            }
            if (readyModels.length > 0 && exhaustedModels.length > 0) {
                modelCandidates = [...readyModels, ...exhaustedModels];
            }
            // Xây dựng 2 payload lazy-cached:
            // 1. Official Gemini API: giữ 100% nguyên gốc (KHÔNG compact, KHÔNG rewrite prompt -> bảo toàn 100% ngữ cảnh & KV-Cache)
            // 2. CloudCode nội bộ: chỉ bật compact khi người dùng chủ động đặt SG_ENABLE_CONTEXT_COMPACT=1
            let officialGeminiBodyCache = null;
            let cloudCodeGeminiBodyCache = null;
            const getGeminiBodyForCreds = (creds) => {
                const isOfficial = creds.type === 'api_key' && Boolean(creds.apiKey);
                if (isOfficial) {
                    if (!officialGeminiBodyCache) {
                        officialGeminiBodyCache = buildGeminiRequestBody(messages, tools, tool_choice, temperature, max_tokens, { preserveOriginalPrompt: true, enableCompact: false });
                    }
                    return officialGeminiBodyCache;
                }
                if (!cloudCodeGeminiBodyCache) {
                    cloudCodeGeminiBodyCache = buildGeminiRequestBody(messages, tools, tool_choice, temperature, max_tokens, { preserveOriginalPrompt: false, enableCompact: process.env.SG_ENABLE_CONTEXT_COMPACT === '1' });
                }
                return cloudCodeGeminiBodyCache;
            };
            let lastError = null;
            const triedExternalProviderModels = new Set();
            for (const targetModel of modelCandidates) {
                const sessionPreferredAccount = stickyEntry && stickyEntry.model === targetModel ? stickyEntry.accountKey || null : null;
                /* ===== 0. DeepSeek Web — tài khoản web đăng nhập tay (deepseek_web::default | deepseek_web::expert) =====
                 * Bất biến (spec): KHÔNG rơi xuống OpenRouter/Meta/Google khi phiên web hết hạn.
                 * Hết phiên -> 401 "DeepSeek Web session expired, re-login required".
                 */
                if ((0, deepseekWebClient_1.isDeepSeekWebModel)(targetModel)) {
                    const allDsAccounts = manager.listDeepSeekWebProfilesForProbe();
                    if (allDsAccounts.length === 0) {
                        return res.status(401).json({
                            error: {
                                message: 'DeepSeek Web: chưa có tài khoản web nào được đăng nhập. Vào Providers → DeepSeek Web → Đăng nhập.',
                                type: 'invalid_request_error',
                                code: 'deepseek_web_no_account'
                            }
                        });
                    }
                    const rotCfgForDs = rotator.getRotationConfig();
                    const pinnedDs = activeProfileName ? allDsAccounts.find((a) => a.name === activeProfileName) : undefined;
                    let dsAccounts = allDsAccounts.filter((a) => !rotator.isProfileDisabled(a.name));
                    const dsStrictFixed = rotCfgForDs.strategy === 'fixed' && rotCfgForDs.fixedFallbackPolicy !== 'resilient';
                    if (dsStrictFixed && pinnedDs) {
                        if (rotator.isProfileDisabled(pinnedDs.name)) {
                            return res.status(503).json({
                                error: {
                                    message: `Chế độ Cố Định: Cổng DeepSeek Web [${pinnedDs.name}] đang bị rút cáp/tắt (không tự chuyển sang cổng khác).`,
                                    type: 'invalid_request_error',
                                    code: 'fixed_port_disabled'
                                }
                            });
                        }
                        dsAccounts = [pinnedDs];
                    }
                    else if (dsAccounts.length === 0) {
                        return res.status(503).json({
                            error: {
                                message: 'Tất cả cổng DeepSeek Web hiện đang bị rút cáp/tắt trên Switch.',
                                type: 'invalid_request_error',
                                code: 'deepseek_web_disabled'
                            }
                        });
                    }
                    // Chế độ tool-bridge: khi client gửi tools, KHÔNG stream delta thô (marker <sg_tool_calls> phải được bóc trước khi trả)
                    const dsToolsMode = Array.isArray(tools) && tools.length > 0 && tool_choice !== 'none';
                    const buildDsPrompt = () => {
                        // Tool-bridge: tái dùng đúng bộ dựng prompt của nhánh ACP để model web hiểu schema tools
                        if (dsToolsMode) {
                            try {
                                const blocks = (0, agyAcpClient_1.buildAcpPromptBlocksFromOpenAIMessages)(messages, {
                                    tools,
                                    toolChoice: tool_choice
                                });
                                const bridged = (Array.isArray(blocks) ? blocks : [])
                                    .map((b) => (typeof b?.text === 'string' ? b.text : ''))
                                    .filter((t) => t && t.trim())
                                    .join('\n\n')
                                    .trim();
                                if (bridged)
                                    return bridged;
                            }
                            catch {
                                /* rơi xuống dựng prompt phẳng bên dưới */
                            }
                        }
                        const lines = [];
                        for (const m of Array.isArray(messages) ? messages : []) {
                            const raw = m?.content;
                            const text = typeof raw === 'string'
                                ? raw
                                : Array.isArray(raw)
                                    ? raw.map((c) => (typeof c === 'string' ? c : c?.text || '')).join('\n')
                                    : '';
                            if (!text || !String(text).trim())
                                continue;
                            const role = m.role === 'assistant' ? 'ASSISTANT' : m.role === 'system' ? 'SYSTEM' : 'USER';
                            lines.push(`${role}: ${String(text).trim()}`);
                        }
                        return lines.join('\n\n').trim() || 'Xin chào!';
                    };
                    const dsPrompt = buildDsPrompt();
                    const dsCompletionId = `chatcmpl-dsweb-${Date.now()}`;
                    const dsCreated = Math.floor(Date.now() / 1000);
                    // Áp dụng đầy đủ chiến lược Switch (round-robin, least-traffic, fallback, fixed, requestsPerTurn & Sticky Session)
                    const orderedDsKeys = rotator.orderPoolPortKeys('deepseek_web', dsAccounts.map((a) => a.name), { preferredAccount: sessionPreferredAccount });
                    const dsByName = new Map(dsAccounts.map((a) => [a.name, a]));
                    const orderedAccounts = orderedDsKeys.map((k) => dsByName.get(k)).filter(Boolean);
                    if (orderedAccounts.length === 0) {
                        return res.status(429).json({
                            error: {
                                message: 'Các cổng DeepSeek Web chứa model này đang tạm nghỉ cooldown hoặc bị tắt.',
                                type: 'rate_limit_error',
                                code: 'deepseek_web_cooldown'
                            }
                        });
                    }
                    const dsAbort = new AbortController();
                    let dsClientGone = false;
                    const onClientClose = () => {
                        dsClientGone = true;
                        if (!res.writableEnded)
                            dsAbort.abort();
                    };
                    res.on('close', onClientClose);
                    /** Ghi lỗi khi đã trót gửi header SSE (không thể đổi status code nữa). */
                    const failMidStream = (message, code) => {
                        if (res.writableEnded)
                            return;
                        if (res.headersSent) {
                            res.write(`data: ${JSON.stringify({ error: { message, type: 'upstream_error', code } })}\n\n`);
                            res.write('data: [DONE]\n\n');
                            res.end();
                            return;
                        }
                        res.status(502).json({ error: { message, type: 'upstream_error', code } });
                    };
                    let dsAuthFailure = null;
                    try {
                        for (const account of orderedAccounts) {
                            if (dsClientGone || dsAbort.signal.aborted)
                                return;
                            const cacheKey = (0, deepseekWebClient_1.deepSeekProbeCacheKey)(account.name, account.userToken);
                            let headersInitialized = false;
                            let firstChunkSent = false;
                            const ensureStreamStarted = () => {
                                if (res.writableEnded)
                                    return;
                                if (!headersInitialized) {
                                    headersInitialized = true;
                                    res.setHeader('Content-Type', 'text/event-stream');
                                    res.setHeader('Cache-Control', 'no-cache, no-transform');
                                    res.setHeader('Connection', 'keep-alive');
                                    res.setHeader('X-Accel-Buffering', 'no');
                                    res.setHeader('X-Account-Used', sanitizeHeaderValue(account.name));
                                    res.setHeader('X-Model-Used', sanitizeHeaderValue(targetModel));
                                    res.setHeader('X-Route-Mode', 'deepseek-web');
                                    if (typeof res.flushHeaders === 'function') {
                                        res.flushHeaders();
                                    }
                                }
                                if (!firstChunkSent) {
                                    firstChunkSent = true;
                                    res.write(`data: ${JSON.stringify({
                                        id: dsCompletionId,
                                        object: 'chat.completion.chunk',
                                        created: dsCreated,
                                        model: targetModel,
                                        choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }]
                                    })}\n\n`);
                                }
                            };
                            try {
                                const dsResult = await (0, deepseekWebClient_1.generateContentDeepSeekWeb)({
                                    credential: { userToken: account.userToken, cookies: account.cookies },
                                    model: targetModel,
                                    prompt: dsPrompt,
                                    cacheKey,
                                    signal: dsAbort.signal,
                                    onContentDelta: stream && !dsToolsMode
                                        ? (delta) => {
                                            if (!delta || res.writableEnded)
                                                return;
                                            ensureStreamStarted();
                                            res.write(`data: ${JSON.stringify({
                                                id: dsCompletionId,
                                                object: 'chat.completion.chunk',
                                                created: dsCreated,
                                                model: targetModel,
                                                choices: [{ index: 0, delta: { content: delta }, finish_reason: null }]
                                            })}\n\n`);
                                        }
                                        : undefined,
                                    onReasoningDelta: stream && !dsToolsMode
                                        ? (delta) => {
                                            if (!delta || res.writableEnded)
                                                return;
                                            ensureStreamStarted();
                                            res.write(`data: ${JSON.stringify({
                                                id: dsCompletionId,
                                                object: 'chat.completion.chunk',
                                                created: dsCreated,
                                                model: targetModel,
                                                choices: [{ index: 0, delta: { reasoning_content: delta }, finish_reason: null }]
                                            })}\n\n`);
                                        }
                                        : undefined
                                });
                                if (dsClientGone || res.writableEnded)
                                    return;
                                const dsUsage = {
                                    prompt_tokens: dsResult.usage.promptTokens,
                                    completion_tokens: dsResult.usage.completionTokens,
                                    total_tokens: dsResult.usage.totalTokens
                                };
                                // Tool-bridge: model web trả text đánh dấu <sg_tool_calls> -> bóc thành tool_calls chuẩn OpenAI
                                const dsParsed = dsToolsMode
                                    ? (0, agyAcpClient_1.parseAcpToolCallsFromText)(dsResult.content || '', tools)
                                    : { content: dsResult.content || '', toolCalls: [] };
                                const dsToolCalls = dsParsed.toolCalls || [];
                                const dsFinishReason = dsToolCalls.length > 0 ? 'tool_calls' : 'stop';
                                const dsContent = dsToolCalls.length > 0 ? dsParsed.content || '' : dsResult.content || '';
                                if (stream) {
                                    ensureStreamStarted();
                                    const delta = {};
                                    if (dsContent)
                                        delta.content = dsContent;
                                    if (dsToolCalls.length > 0) {
                                        delta.tool_calls = dsToolCalls.map((tc, i) => ({
                                            index: i,
                                            id: tc.id,
                                            type: 'function',
                                            function: { name: tc.name, arguments: tc.arguments }
                                        }));
                                    }
                                    res.write(`data: ${JSON.stringify({
                                        id: dsCompletionId,
                                        object: 'chat.completion.chunk',
                                        created: dsCreated,
                                        model: targetModel,
                                        choices: [{ index: 0, delta, finish_reason: dsFinishReason }],
                                        usage: dsUsage
                                    })}\n\n`);
                                    res.write('data: [DONE]\n\n');
                                    res.end();
                                }
                                else {
                                    res.json({
                                        id: dsCompletionId,
                                        object: 'chat.completion',
                                        created: dsCreated,
                                        model: targetModel,
                                        choices: [
                                            {
                                                index: 0,
                                                message: {
                                                    role: 'assistant',
                                                    content: dsToolCalls.length > 0 ? dsParsed.content || null : dsResult.content,
                                                    ...(dsResult.thinking ? { reasoning_content: dsResult.thinking } : {}),
                                                    ...(dsToolCalls.length > 0
                                                        ? {
                                                            tool_calls: dsToolCalls.map((tc) => ({
                                                                id: tc.id,
                                                                type: 'function',
                                                                function: { name: tc.name, arguments: tc.arguments }
                                                            }))
                                                        }
                                                        : {})
                                                },
                                                finish_reason: dsFinishReason
                                            }
                                        ],
                                        usage: dsUsage
                                    });
                                }
                                // Thống kê sử dụng: ghi nhận theo tài khoản web, máy và chi phí + giữ lượt/phiên
                                rotator.recordPoolPortSuccess('deepseek_web', account.name, dsUsage.total_tokens);
                                setStickyPinnedModel(stickySessionKey, targetModel, account.name);
                                recordGatewayUsage(req, {
                                    profile: account.name,
                                    email: account.email || '',
                                    model: targetModel,
                                    promptTokens: dsUsage.prompt_tokens,
                                    completionTokens: dsUsage.completion_tokens,
                                    totalTokens: dsUsage.total_tokens,
                                    latencyMs: Date.now() - requestStartTime,
                                    stream
                                });
                                return;
                            }
                            catch (err) {
                                if (dsClientGone || dsAbort.signal.aborted)
                                    return;
                                if (err instanceof deepseekWebClient_1.DeepSeekWebAuthError) {
                                    // Tài khoản này hết phiên -> xoá cache sống, thử tài khoản kế tiếp
                                    (0, deepseekWebClient_1.clearDeepSeekProbeCache)(cacheKey);
                                    dsAuthFailure = err;
                                    continue;
                                }
                                if (err instanceof deepseekWebClient_1.DeepSeekWebWafError) {
                                    return res.status(503).json({
                                        error: {
                                            message: `DeepSeek Web tạm thời chặn truy cập (WAF): ${err.message}. Vui lòng thử lại sau.`,
                                            type: 'upstream_error',
                                            code: 'deepseek_web_waf'
                                        }
                                    });
                                }
                                failMidStream(`DeepSeek Web lỗi: ${err?.message || 'không xác định'}`, 'deepseek_web_error');
                                return;
                            }
                        }
                        // Mọi tài khoản DeepSeek Web đều hết phiên -> 401 rõ ràng, KHÔNG fallback nhà cung cấp khác
                        return res.status(401).json({
                            error: {
                                message: 'DeepSeek Web session expired, re-login required. Vào Providers → DeepSeek Web → Đăng nhập lại.',
                                type: 'invalid_request_error',
                                code: 'deepseek_web_session_expired',
                                detail: dsAuthFailure?.message
                            }
                        });
                    }
                    finally {
                        res.off('close', onClientClose);
                    }
                }
                // 0. Kiến trúc Hybrid kiểu T3 Code: Định tuyến qua Antigravity ACP persistent pool (`agy acp --stdio`)
                //    - Kích hoạt khi model có tiền tố `agy::*` (hoặc `agy_acp::*`), HOẶC khi profile active là loại `agy_acp`
                //      và model không thuộc External Provider / Google Official API Key.
                //    - An toàn 100% (dùng binary chính chủ + cô lập thư mục đa tài khoản, không giả mạo OAuth/CloudCode).
                //    - Khi request truyền OpenAI `tools`: tự bỏ qua ACP để chuyển sang Official API Key / External Provider
                //      nhằm bảo toàn chuẩn function calling `tool_calls` 100%.
                let agySpec = (0, agyCliProvider_1.parseAgyModelSpec)(targetModel);
                if (!agySpec.isAgy && !targetModel.includes('::')) {
                    const activeRaw = activeProfileName ? manager.getRawProfile(activeProfileName) : null;
                    if (activeRaw && activeRaw.type === 'agy_acp') {
                        agySpec = (0, agyCliProvider_1.parseAgyModelSpec)(`agy::${targetModel}`);
                    }
                }
                if (agySpec.isAgy) {
                    const hasExternalTools = Array.isArray(tools) && tools.length > 0 && tool_choice !== 'none';
                    const rotCfgAgy = rotator.getRotationConfig();
                    const allAcpDescriptors = manager.listAgyAcpDescriptors();
                    const pinnedAcpDescriptor = activeProfileName
                        ? allAcpDescriptors.find((d) => d.key === activeProfileName)
                        : undefined;
                    const agyStrictFixed = rotCfgAgy.strategy === 'fixed' && rotCfgAgy.fixedFallbackPolicy !== 'resilient';
                    if (agyStrictFixed && pinnedAcpDescriptor) {
                        if (rotator.isProfileDisabled(pinnedAcpDescriptor.key)) {
                            const err = Object.assign(new Error(`Chế độ Cố Định: Cổng Antigravity ACP [${pinnedAcpDescriptor.key}] đang bị rút cáp/tắt (không tự chuyển sang cổng khác).`), { status: 503 });
                            lastError = err;
                            continue;
                        }
                        const pinnedAcpSummary = manager.listProfiles().find((p) => p.name === pinnedAcpDescriptor.key);
                        if (pinnedAcpSummary && rotator.isAccountBanned(pinnedAcpSummary)) {
                            const err = Object.assign(new Error(`Chế độ Cố Định: Cổng Antigravity ACP [${pinnedAcpDescriptor.key}] đang bị khóa/ban (không tự chuyển sang cổng khác).`), { status: 403 });
                            lastError = err;
                            continue;
                        }
                    }
                    const acpAccounts = rotator.getAvailableAgyAcpAccounts();
                    const poolAccounts = acpAccounts.length > 0
                        ? acpAccounts
                        : [
                            {
                                key: 'agy:cli',
                                email: 'Antigravity ACP (System Default)',
                                isDefaultSystem: true
                            }
                        ];
                    const usePersistentAcp = !customAgyRunner || Boolean(routerOptions?.agyPool);
                    const agyAcpModelId = (0, agyCliProvider_1.toAcpModelId)(agySpec);
                    // Failover theo nhóm quota: nếu nhóm (Gemini / Claude) của model này đã cạn trên TẤT CẢ tài khoản ACP
                    // và còn model khác để thử -> bỏ qua ngay (không tốn 1 lượt gọi để nhận lại lỗi quota).
                    if (usePersistentAcp &&
                        typeof activeAgyPool.getFamilyCooldownRemaining === 'function' &&
                        modelCandidates.indexOf(targetModel) < modelCandidates.length - 1) {
                        const familyWaitSec = activeAgyPool.getFamilyCooldownRemaining(poolAccounts, agyAcpModelId);
                        if (familyWaitSec > 0) {
                            const family = (0, agyAcpClient_1.getAcpModelFamily)(agyAcpModelId);
                            const waitLabel = `${Math.floor(familyWaitSec / 3600)}h${Math.floor((familyWaitSec % 3600) / 60)}m${familyWaitSec % 60}s`;
                            console.log(`[AgyACP Quota] Bỏ qua [${targetModel}] vì nhóm quota ${family} đang cạn trên toàn bộ ${poolAccounts.length} tài khoản ACP (reset sau ~${waitLabel}). Chuyển sang model kế tiếp...`);
                            lastError = Object.assign(new Error(`Individual quota reached (Antigravity ACP nhóm ${family}). Resets in ${waitLabel}.`), { status: 429, retryAfterSeconds: familyWaitSec });
                            continue;
                        }
                    }
                    console.log(`[${usePersistentAcp ? 'AgyACP Pool' : 'AgyCLI Routing'}] Chuyển tiếp [${targetModel}] -> model=${agyAcpModelId} (${poolAccounts.length} tài khoản ACP${hasExternalTools ? `, ${tools.length} OpenAI tools qua Tool Bridge` : ''})`);
                    const usageStatsPreview = tracker_1.usageTracker.getStats();
                    const previewRot = {
                        strategy: rotCfgAgy.strategy,
                        fixedFallbackPolicy: rotCfgAgy.fixedFallbackPolicy,
                        activeAccountKey: activeProfileName,
                        preferredAccountKey: sessionPreferredAccount,
                        requestsPerTurn: rotCfgAgy.requestsPerTurn,
                        tokensPerTurn: rotCfgAgy.tokensPerTurn,
                        tokensByAccount: usageStatsPreview.tokensByAccount,
                        lastUsedByAccount: rotator.getAccountLastUsedMap()
                    };
                    const initialServingKey = usePersistentAcp && typeof activeAgyPool.orderCandidateAccounts === 'function'
                        ? (activeAgyPool.orderCandidateAccounts(poolAccounts, agyAcpModelId, previewRot)[0]?.key || poolAccounts[0].key)
                        : poolAccounts[0].key;
                    rotator.setCurrentlyServing(initialServingKey);
                    const abortController = new AbortController();
                    const onClientClose = () => {
                        if (!res.writableEnded) {
                            abortController.abort();
                        }
                    };
                    res.on('close', onClientClose);
                    const promptBlocks = (0, agyAcpClient_1.buildAcpPromptBlocksFromOpenAIMessages)(messages, hasExternalTools ? { tools, toolChoice: tool_choice } : undefined);
                    const executeAgyUnified = async (callbacks) => {
                        if (usePersistentAcp) {
                            let streamedAny = false;
                            try {
                                const rotCfg = rotator.getRotationConfig();
                                const usageStats = tracker_1.usageTracker.getStats();
                                const acpRes = await activeAgyPool.executeCompletionWithFailover({
                                    accounts: poolAccounts,
                                    promptBlocks,
                                    modelId: agyAcpModelId,
                                    effort: agySpec.effort,
                                    signal: abortController.signal,
                                    rotation: {
                                        strategy: rotCfg.strategy,
                                        fixedFallbackPolicy: rotCfg.fixedFallbackPolicy,
                                        activeAccountKey: activeProfileName,
                                        preferredAccountKey: sessionPreferredAccount,
                                        requestsPerTurn: rotCfg.requestsPerTurn,
                                        tokensPerTurn: rotCfg.tokensPerTurn,
                                        tokensByAccount: usageStats.tokensByAccount,
                                        lastUsedByAccount: rotator.getAccountLastUsedMap()
                                    },
                                    onTextDelta: (delta) => {
                                        if (callbacks?.onTextDelta) {
                                            streamedAny = true;
                                            callbacks.onTextDelta(delta);
                                        }
                                    },
                                    onReasoningDelta: (delta) => {
                                        if (callbacks?.onReasoningDelta) {
                                            streamedAny = true;
                                            callbacks.onReasoningDelta(delta);
                                        }
                                    },
                                    onAccountFailover: (acc, err) => {
                                        console.warn(`[AgyACP Failover] Tài khoản [${acc.key}] thất bại (${err.status || ''} ${err.message.slice(0, 120)}). Chuyển sang tài khoản ACP tiếp theo...`);
                                    }
                                });
                                // Tự động đồng bộ tên gói cước (Google AI Pro / Ultra) nếu ACP trả về
                                if (acpRes.tier?.name && acpRes.accountKey !== 'agy:cli') {
                                    try {
                                        const prof = manager.getRawProfile(acpRes.accountKey);
                                        if (prof && prof.planTier !== acpRes.tier.name) {
                                            manager.updatePlanInfo(acpRes.accountKey, acpRes.tier.name);
                                        }
                                    }
                                    catch (_) { }
                                }
                                return {
                                    text: acpRes.text,
                                    reasoning: acpRes.reasoning,
                                    usage: {
                                        promptTokens: acpRes.usage.inputTokens,
                                        completionTokens: acpRes.usage.outputTokens,
                                        totalTokens: acpRes.usage.totalTokens
                                    },
                                    model: acpRes.modelId,
                                    accountKey: acpRes.accountKey,
                                    accountEmail: acpRes.accountEmail,
                                    routeMode: 'agy-acp'
                                };
                            }
                            catch (acpErr) {
                                // Nếu client hủy (499), chưa đăng nhập (401), bị hạn mức (429), đã truyền stream hoặc test inject pool riêng -> không fallback `--print`
                                if (acpErr?.status === 499 ||
                                    acpErr?.status === 401 ||
                                    acpErr?.status === 429 ||
                                    streamedAny ||
                                    Boolean(routerOptions?.agyPool)) {
                                    throw acpErr;
                                }
                                console.warn(`[AgyACP Fallback] Kết nối persistent ACP gặp sự cố (${acpErr?.message || acpErr}). Thử fallback sang agy --print...`);
                            }
                        }
                        const firstTextBlock = promptBlocks.find((b) => b.type === 'text');
                        const agyPrompt = hasExternalTools && firstTextBlock?.text ? firstTextBlock.text : (0, agyCliProvider_1.formatMessagesForAgyPrompt)(messages);
                        const fallbackAcc = poolAccounts[0];
                        const cliRes = await agyRunner({
                            prompt: agyPrompt,
                            model: agySpec.model,
                            effort: agySpec.effort,
                            rootDir: fallbackAcc?.isDefaultSystem ? undefined : fallbackAcc?.rootDir,
                            signal: abortController.signal,
                            onTextDelta: callbacks?.onTextDelta,
                            onReasoningDelta: callbacks?.onReasoningDelta
                        });
                        return {
                            text: cliRes.text,
                            reasoning: cliRes.reasoning,
                            usage: cliRes.usage,
                            model: cliRes.model,
                            accountKey: fallbackAcc?.key || 'agy:cli',
                            accountEmail: fallbackAcc?.email || 'Antigravity CLI (Official)',
                            routeMode: 'agy-cli'
                        };
                    };
                    try {
                        const completionId = `chatcmpl-${Date.now()}`;
                        if (stream) {
                            let headersInitialized = false;
                            let firstChunkSent = false;
                            const initialAccountHeader = !usePersistentAcp && poolAccounts[0]?.key === 'agy:cli'
                                ? 'agy-cli-official'
                                : (poolAccounts[0]?.key || 'agy-acp-official');
                            const initialRouteMode = usePersistentAcp ? 'agy-acp' : 'agy-cli';
                            const ensureStreamStarted = () => {
                                if (!headersInitialized) {
                                    headersInitialized = true;
                                    res.setHeader('Content-Type', 'text/event-stream');
                                    res.setHeader('Cache-Control', 'no-cache, no-transform');
                                    res.setHeader('Connection', 'keep-alive');
                                    res.setHeader('X-Accel-Buffering', 'no');
                                    res.setHeader('X-Account-Used', sanitizeHeaderValue(initialAccountHeader));
                                    res.setHeader('X-Model-Used', sanitizeHeaderValue(targetModel));
                                    res.setHeader('X-Route-Mode', initialRouteMode);
                                    if (typeof res.flushHeaders === 'function') {
                                        res.flushHeaders();
                                    }
                                }
                                if (!firstChunkSent) {
                                    firstChunkSent = true;
                                    res.write(`data: ${JSON.stringify({
                                        id: completionId,
                                        object: 'chat.completion.chunk',
                                        created: Math.floor(Date.now() / 1000),
                                        model: targetModel,
                                        choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }]
                                    })}\n\n`);
                                }
                            };
                            const agyRes = await executeAgyUnified({
                                onReasoningDelta: (delta) => {
                                    if (!delta || res.writableEnded)
                                        return;
                                    ensureStreamStarted();
                                    res.write(`data: ${JSON.stringify({
                                        id: completionId,
                                        object: 'chat.completion.chunk',
                                        created: Math.floor(Date.now() / 1000),
                                        model: targetModel,
                                        choices: [{ index: 0, delta: { reasoning_content: delta }, finish_reason: null }]
                                    })}\n\n`);
                                },
                                // Khi có OpenAI tools: giữ buffer phần text để tách sạch thẻ <sg_tool_calls> trước khi phát SSE
                                onTextDelta: hasExternalTools
                                    ? undefined
                                    : (delta) => {
                                        if (!delta || res.writableEnded)
                                            return;
                                        ensureStreamStarted();
                                        res.write(`data: ${JSON.stringify({
                                            id: completionId,
                                            object: 'chat.completion.chunk',
                                            created: Math.floor(Date.now() / 1000),
                                            model: targetModel,
                                            choices: [{ index: 0, delta: { content: delta }, finish_reason: null }]
                                        })}\n\n`);
                                    }
                            });
                            if (!res.writableEnded) {
                                ensureStreamStarted();
                                let streamFinishReason = 'stop';
                                if (hasExternalTools) {
                                    const parsed = (0, agyAcpClient_1.parseAcpToolCallsFromText)(agyRes.text, tools);
                                    if (parsed.content) {
                                        res.write(`data: ${JSON.stringify({
                                            id: completionId,
                                            object: 'chat.completion.chunk',
                                            created: Math.floor(Date.now() / 1000),
                                            model: targetModel,
                                            choices: [{ index: 0, delta: { content: parsed.content }, finish_reason: null }]
                                        })}\n\n`);
                                    }
                                    if (parsed.toolCalls.length > 0) {
                                        streamFinishReason = 'tool_calls';
                                        parsed.toolCalls.forEach((tc, idx) => {
                                            res.write(`data: ${JSON.stringify({
                                                id: completionId,
                                                object: 'chat.completion.chunk',
                                                created: Math.floor(Date.now() / 1000),
                                                model: targetModel,
                                                choices: [
                                                    {
                                                        index: 0,
                                                        delta: {
                                                            tool_calls: [
                                                                {
                                                                    index: idx,
                                                                    id: tc.id,
                                                                    type: 'function',
                                                                    function: {
                                                                        name: tc.function.name,
                                                                        arguments: tc.function.arguments
                                                                    }
                                                                }
                                                            ]
                                                        },
                                                        finish_reason: null
                                                    }
                                                ]
                                            })}\n\n`);
                                        });
                                    }
                                }
                                res.write(`data: ${JSON.stringify({
                                    id: completionId,
                                    object: 'chat.completion.chunk',
                                    created: Math.floor(Date.now() / 1000),
                                    model: targetModel,
                                    choices: [{ index: 0, delta: {}, finish_reason: streamFinishReason }]
                                })}\n\n`);
                                res.write('data: [DONE]\n\n');
                                res.end();
                            }
                            rotator.setCurrentlyServing(agyRes.accountKey);
                            recordGatewayUsage(req, {
                                profile: agyRes.accountKey,
                                email: agyRes.accountEmail,
                                model: targetModel,
                                promptTokens: agyRes.usage.promptTokens,
                                completionTokens: agyRes.usage.completionTokens,
                                totalTokens: agyRes.usage.totalTokens,
                                latencyMs: Date.now() - requestStartTime,
                                stream: true
                            });
                            rotator.recordSuccess(agyRes.accountKey, agyRes.usage.totalTokens);
                            setStickyPinnedModel(stickySessionKey, targetModel, agyRes.accountKey);
                            smartRouter_1.SmartRouter.recordModelOutcome(targetModel, Date.now() - requestStartTime, true);
                            if (routingTraceId) {
                                smartRouter_1.SmartRouter.updateTrace(routingTraceId, {
                                    chosenModel: targetModel,
                                    latencyMs: Date.now() - requestStartTime,
                                    status: targetModel === modelCandidates[0] ? 'success' : 'failover'
                                });
                            }
                            return;
                        }
                        const agyRes = await executeAgyUnified();
                        const parsedNonStream = hasExternalTools
                            ? (0, agyAcpClient_1.parseAcpToolCallsFromText)(agyRes.text, tools)
                            : { content: agyRes.text || '', toolCalls: [] };
                        const accountHeaderVal = agyRes.routeMode === 'agy-cli' && agyRes.accountKey === 'agy:cli'
                            ? 'agy-cli-official'
                            : agyRes.accountKey;
                        res.setHeader('X-Account-Used', sanitizeHeaderValue(accountHeaderVal));
                        res.setHeader('X-Model-Used', sanitizeHeaderValue(targetModel));
                        res.setHeader('X-Route-Mode', agyRes.routeMode);
                        const hasParsedTools = parsedNonStream.toolCalls.length > 0;
                        const choiceMessage = {
                            role: 'assistant',
                            content: hasParsedTools ? parsedNonStream.content : (parsedNonStream.content || '')
                        };
                        if (agyRes.reasoning) {
                            choiceMessage.reasoning_content = agyRes.reasoning;
                        }
                        if (hasParsedTools) {
                            choiceMessage.tool_calls = parsedNonStream.toolCalls;
                        }
                        res.json({
                            id: completionId,
                            object: 'chat.completion',
                            created: Math.floor(Date.now() / 1000),
                            model: targetModel,
                            choices: [
                                {
                                    index: 0,
                                    message: choiceMessage,
                                    finish_reason: hasParsedTools ? 'tool_calls' : 'stop'
                                }
                            ],
                            usage: {
                                prompt_tokens: agyRes.usage.promptTokens,
                                completion_tokens: agyRes.usage.completionTokens,
                                total_tokens: agyRes.usage.totalTokens
                            }
                        });
                        rotator.setCurrentlyServing(agyRes.accountKey);
                        recordGatewayUsage(req, {
                            profile: agyRes.accountKey,
                            email: agyRes.accountEmail,
                            model: targetModel,
                            promptTokens: agyRes.usage.promptTokens,
                            completionTokens: agyRes.usage.completionTokens,
                            totalTokens: agyRes.usage.totalTokens,
                            latencyMs: Date.now() - requestStartTime,
                            stream: false
                        });
                        rotator.recordSuccess(agyRes.accountKey, agyRes.usage.totalTokens);
                        setStickyPinnedModel(stickySessionKey, targetModel, agyRes.accountKey);
                        smartRouter_1.SmartRouter.recordModelOutcome(targetModel, Date.now() - requestStartTime, true);
                        if (routingTraceId) {
                            smartRouter_1.SmartRouter.updateTrace(routingTraceId, {
                                chosenModel: targetModel,
                                latencyMs: Date.now() - requestStartTime,
                                status: targetModel === modelCandidates[0] ? 'success' : 'failover'
                            });
                        }
                        return;
                    }
                    catch (agyErr) {
                        lastError = agyErr;
                        smartRouter_1.SmartRouter.recordModelOutcome(targetModel, Date.now() - requestStartTime, false);
                        // Hết quota ACP trên toàn pool: đánh dấu mọi model agy:: cùng nhóm là "cạn" để request sau đẩy xuống cuối
                        // danh sách ưu tiên và sticky-pinning không ghim lại model đã hết hạn mức.
                        if (agyErr?.status === 429) {
                            const exhaustFamily = (0, agyAcpClient_1.getAcpModelFamily)(agyAcpModelId);
                            const exhaustSec = typeof agyErr.retryAfterSeconds === 'number' && agyErr.retryAfterSeconds > 0
                                ? Math.min(agyErr.retryAfterSeconds, 6 * 3600)
                                : 300;
                            for (const cand of modelCandidates) {
                                const candSpec = (0, agyCliProvider_1.parseAgyModelSpec)(cand);
                                if (candSpec.isAgy && (0, agyAcpClient_1.getAcpModelFamily)((0, agyCliProvider_1.toAcpModelId)(candSpec)) === exhaustFamily) {
                                    exhaustedModelsCache.set(cand, Date.now() + exhaustSec * 1000);
                                }
                            }
                        }
                        if (res.headersSent) {
                            if (!res.writableEnded) {
                                try {
                                    res.write('data: [DONE]\n\n');
                                    res.end();
                                }
                                catch (_) { }
                            }
                            return;
                        }
                        console.warn(`[Failover] Antigravity ACP/CLI [${targetModel}] thất bại: ${agyErr.message}. Thử model kế tiếp...`);
                        continue;
                    }
                    finally {
                        res.off('close', onClientClose);
                    }
                }
                // 1. Tìm TOÀN BỘ các External Provider ports chứa targetModel (hỗ trợ "providerId::model" & nhiều port cùng chứa 1 model)
                const rotCfgExt = rotator.getRotationConfig();
                const extStrictFixed = rotCfgExt.strategy === 'fixed' && rotCfgExt.fixedFallbackPolicy !== 'resilient';
                const pinnedExtId = activeProfileName && activeProfileName.startsWith('ext:') ? activeProfileName.slice(4) : null;
                const allActiveExt = externalProviders_1.ExternalProviderManager.getActiveFallbackProviders(sqlite);
                const disabledExtIds = allActiveExt
                    .filter((p) => rotator.isProfileDisabled(`ext:${p.id}`))
                    .map((p) => p.id);
                const isPinnedExtDisabled = Boolean(pinnedExtId && disabledExtIds.some((id) => id.toLowerCase() === pinnedExtId.toLowerCase()));
                if (extStrictFixed && pinnedExtId && isPinnedExtDisabled) {
                    const parsedExt = externalProviders_1.ExternalProviderManager.parseProviderModelSpec(targetModel);
                    const pinnedProvObj = allActiveExt.find((p) => p.id.toLowerCase() === pinnedExtId.toLowerCase());
                    const matchesPinned = (parsedExt.providerId && parsedExt.providerId.toLowerCase() === pinnedExtId.toLowerCase()) ||
                        Boolean(pinnedProvObj?.models?.some((m) => m.toLowerCase() === parsedExt.modelName.toLowerCase()));
                    if (!combo || matchesPinned) {
                        const msg = `Chế độ Cố Định: Cổng dịch vụ [${pinnedProvObj?.name || activeProfileName}] đang bị rút cáp/tắt (không tự chuyển sang cổng khác).`;
                        lastError = Object.assign(new Error(msg), { status: 503 });
                        continue;
                    }
                }
                let extCandidates = externalProviders_1.ExternalProviderManager.resolveAllProvidersForModel(sqlite, targetModel, {
                    preferredProviderId: rotCfgExt.strategy === 'fixed' || rotCfgExt.strategy === 'fallback' ? pinnedExtId : null,
                    excludeProviderIds: disabledExtIds
                });
                if (extCandidates.length === 0 && !combo && !strictOfficialOnly && pinnedExtId && !isPinnedExtDisabled) {
                    const fallbackActiveProv = allActiveExt.find((p) => p.id.toLowerCase() === pinnedExtId.toLowerCase());
                    if (fallbackActiveProv) {
                        const { modelName } = externalProviders_1.ExternalProviderManager.parseProviderModelSpec(targetModel);
                        const chosenModel = fallbackActiveProv.models.includes(modelName)
                            ? modelName
                            : (fallbackActiveProv.models[0] || modelName);
                        extCandidates = [{ provider: fallbackActiveProv, modelName: chosenModel }];
                    }
                }
                if (extCandidates.length > 0) {
                    const parsedExtScope = externalProviders_1.ExternalProviderManager.parseProviderModelSpec(targetModel);
                    const extPoolScope = `ext_model:${(parsedExtScope.modelName || targetModel).toLowerCase()}`;
                    const candidateByPortKey = new Map(extCandidates.map((c) => [`ext:${c.provider.id}`, c]));
                    const usageTokensMap = tracker_1.usageTracker.getStats().tokensByAccount || {};
                    const tokensByExtKey = {};
                    for (const c of extCandidates) {
                        const pk = `ext:${c.provider.id}`;
                        tokensByExtKey[pk] = usageTokensMap[pk] ?? usageTokensMap[c.provider.name] ?? 0;
                    }
                    const nowExtTs = Date.now();
                    const readyExtKeys = Array.from(candidateByPortKey.keys()).filter((pk) => {
                        const c = candidateByPortKey.get(pk);
                        return (exhaustedModelsCache.get(`ext:${c.provider.id}:${c.modelName}`) || 0) <= nowExtTs;
                    });
                    const coolingExtKeys = Array.from(candidateByPortKey.keys()).filter((pk) => !readyExtKeys.includes(pk));
                    let orderedExtKeys;
                    if (extStrictFixed && pinnedExtId && candidateByPortKey.has(`ext:${pinnedExtId}`)) {
                        const pinnedKey = `ext:${pinnedExtId}`;
                        const pinnedCand = candidateByPortKey.get(pinnedKey);
                        const pinnedCooling = coolingExtKeys.includes(pinnedKey);
                        if (pinnedCooling && modelCandidates.length > 1 && readyModels.length > 0) {
                            continue;
                        }
                        orderedExtKeys = rotator.orderPoolPortKeys(extPoolScope, [pinnedKey], {
                            preferredAccount: sessionPreferredAccount,
                            tokensByKey: tokensByExtKey
                        });
                        if (orderedExtKeys.length === 0) {
                            const msg = `Chế độ Cố Định: Cổng dịch vụ [${pinnedCand.provider.name}] đang trong cooldown hoặc bị rút cáp (không tự chuyển sang cổng khác).`;
                            lastError = Object.assign(new Error(msg), { status: 429 });
                            continue;
                        }
                    }
                    else if (readyExtKeys.length > 0) {
                        orderedExtKeys = rotator.orderPoolPortKeys(extPoolScope, readyExtKeys, {
                            preferredAccount: sessionPreferredAccount,
                            tokensByKey: tokensByExtKey
                        });
                    }
                    else {
                        // Tất cả các port chứa model này đều đang cooldown (per-model) -> nhảy sang model khác nếu còn ứng viên khỏe
                        if (modelCandidates.length > 1 && readyModels.length > 0) {
                            continue;
                        }
                        orderedExtKeys = rotator.orderPoolPortKeys(extPoolScope, coolingExtKeys, {
                            preferredAccount: sessionPreferredAccount,
                            tokensByKey: tokensByExtKey
                        });
                    }
                    let extHandled = false;
                    for (let ei = 0; ei < orderedExtKeys.length; ei++) {
                        const extResolved = candidateByPortKey.get(orderedExtKeys[ei]);
                        if (!extResolved)
                            continue;
                        const extProv = extResolved.provider;
                        const chosenExtModel = extResolved.modelName;
                        const providerKey = `ext:${extProv.id}`;
                        const extModelKey = `ext:${extProv.id}:${chosenExtModel}`;
                        triedExternalProviderModels.add(extModelKey);
                        // Tôn trọng cooldown của từng cặp (provider, model); chỉ skip nếu còn port khác hoặc model khác thay thế
                        const extCooldownUntil = exhaustedModelsCache.get(extModelKey) || 0;
                        const hasMorePortsOrModels = ei < orderedExtKeys.length - 1 || (modelCandidates.length > 1 && readyModels.length > 0);
                        if (extCooldownUntil > Date.now() && hasMorePortsOrModels) {
                            const remainSec = Math.ceil((extCooldownUntil - Date.now()) / 1000);
                            console.log(`[Cooldown] ⏳ Bỏ qua tạm thời [${extProv.name} :: ${chosenExtModel}] (đang nghỉ ${remainSec}s)`);
                            continue;
                        }
                        console.log(`[Direct Routing] Chuyển tiếp model [${targetModel}] -> [${extProv.name} :: ${chosenExtModel}] (${extProv.baseUrl}) [Full Context 100%]`);
                        rotator.setCurrentlyServing(providerKey);
                        try {
                            const upstreamHeaders = {
                                'Content-Type': 'application/json'
                            };
                            if (extProv.apiKey) {
                                upstreamHeaders['Authorization'] = `Bearer ${extProv.apiKey}`;
                            }
                            // Gửi NGUYÊN BẢN req.body (giữ 100% messages, system prompt, tools -> giữ trọn KV-Cache phía provider)
                            const providerBody = {
                                ...req.body,
                                model: chosenExtModel
                            };
                            const normalizedBaseUrl = extProv.baseUrl.replace(/\/+$/, '');
                            const proxyRes = await fetch(`${normalizedBaseUrl}/chat/completions`, {
                                method: 'POST',
                                headers: upstreamHeaders,
                                body: JSON.stringify(providerBody)
                            });
                            if (!proxyRes.ok) {
                                const errText = await proxyRes.text();
                                const cooldownSec = proxyRes.status === 429 ? 60 : proxyRes.status >= 500 ? 30 : 20;
                                // Ghi nhận cooldown theo cặp (provider, model) để KHÔNG khóa nhầm các model khác chạy chung cổng Gateway (vd OpenRouter / DeepSeek)
                                exhaustedModelsCache.set(extModelKey, Date.now() + cooldownSec * 1000);
                                const extHttpErr = new Error(`Provider ${extProv.name} (${chosenExtModel}) error: ${proxyRes.status} ${errText}`);
                                extHttpErr.status = proxyRes.status;
                                throw extHttpErr;
                            }
                            // Thành công -> gỡ cooldown và cập nhật Sticky Pinning (Model + Port) + lượt/cursor & SmartRouter telemetry
                            exhaustedModelsCache.delete(extModelKey);
                            exhaustedModelsCache.delete(targetModel);
                            setStickyPinnedModel(stickySessionKey, targetModel, providerKey);
                            smartRouter_1.SmartRouter.recordModelOutcome(targetModel, Date.now() - requestStartTime, true);
                            if (stream) {
                                res.setHeader('Content-Type', 'text/event-stream');
                                res.setHeader('Cache-Control', 'no-cache');
                                res.setHeader('Connection', 'keep-alive');
                                res.setHeader('X-Account-Used', sanitizeHeaderValue(extProv.name));
                                res.setHeader('X-Model-Used', sanitizeHeaderValue(chosenExtModel));
                                res.setHeader('X-Route-Mode', strictOfficialOnly ? 'strict-official-external' : 'external');
                                if (proxyRes.body) {
                                    const reader = proxyRes.body.getReader();
                                    let providerTokens = 0;
                                    while (true) {
                                        const { done, value } = await reader.read();
                                        if (done)
                                            break;
                                        res.write(value);
                                        try {
                                            const textChunk = new TextDecoder().decode(value);
                                            const matches = textChunk.match(/"total_tokens":\s*(\d+)/);
                                            if (matches && matches[1]) {
                                                providerTokens = parseInt(matches[1], 10);
                                            }
                                        }
                                        catch (_) { }
                                    }
                                    res.end();
                                    const usedTok = providerTokens || 120;
                                    rotator.recordPoolPortSuccess(extPoolScope, providerKey, usedTok);
                                    recordGatewayUsage(req, {
                                        profile: providerKey,
                                        email: extProv.name,
                                        model: chosenExtModel,
                                        costModelSpec: `${extProv.id}::${chosenExtModel}`,
                                        promptTokens: Math.round(usedTok * 0.4),
                                        completionTokens: Math.round(usedTok * 0.6),
                                        totalTokens: usedTok,
                                        latencyMs: Date.now() - requestStartTime,
                                        stream: true
                                    });
                                    if (routingTraceId) {
                                        smartRouter_1.SmartRouter.updateTrace(routingTraceId, {
                                            chosenModel: `${extProv.id}::${chosenExtModel}`,
                                            latencyMs: Date.now() - requestStartTime,
                                            status: targetModel === modelCandidates[0] ? 'success' : 'failover'
                                        });
                                    }
                                    if (combo && combo.strategy === 'smart-routing' && combo.activeModel !== targetModel) {
                                        setImmediate(() => {
                                            try {
                                                manager.setActiveModelInCombo(combo.id, targetModel);
                                            }
                                            catch (_) { }
                                        });
                                    }
                                }
                                return;
                            }
                            else {
                                const resJson = await proxyRes.json();
                                res.setHeader('X-Account-Used', sanitizeHeaderValue(extProv.name));
                                res.setHeader('X-Model-Used', sanitizeHeaderValue(chosenExtModel));
                                res.setHeader('X-Route-Mode', strictOfficialOnly ? 'strict-official-external' : 'external');
                                const usedTok = resJson.usage?.total_tokens || 150;
                                rotator.recordPoolPortSuccess(extPoolScope, providerKey, usedTok);
                                recordGatewayUsage(req, {
                                    profile: providerKey,
                                    email: extProv.name,
                                    model: chosenExtModel,
                                    costModelSpec: `${extProv.id}::${chosenExtModel}`,
                                    promptTokens: resJson.usage?.prompt_tokens || Math.round(usedTok * 0.4),
                                    completionTokens: resJson.usage?.completion_tokens || Math.round(usedTok * 0.6),
                                    totalTokens: usedTok,
                                    latencyMs: Date.now() - requestStartTime,
                                    stream: false
                                });
                                if (routingTraceId) {
                                    smartRouter_1.SmartRouter.updateTrace(routingTraceId, {
                                        chosenModel: `${extProv.id}::${chosenExtModel}`,
                                        latencyMs: Date.now() - requestStartTime,
                                        status: targetModel === modelCandidates[0] ? 'success' : 'failover'
                                    });
                                }
                                if (combo && combo.strategy === 'smart-routing' && combo.activeModel !== targetModel) {
                                    setImmediate(() => {
                                        try {
                                            manager.setActiveModelInCombo(combo.id, targetModel);
                                        }
                                        catch (_) { }
                                    });
                                }
                                res.json(resJson);
                                return;
                            }
                        }
                        catch (extErr) {
                            lastError = extErr;
                            smartRouter_1.SmartRouter.recordModelOutcome(targetModel, Date.now() - requestStartTime, false);
                            if (res.headersSent) {
                                if (!res.writableEnded) {
                                    try {
                                        res.end();
                                    }
                                    catch (_) { }
                                }
                                return;
                            }
                            console.warn(`[Failover] Dịch vụ mở rộng [${extProv.name}] lỗi với model [${targetModel}]: ${extErr.message}. Thử cổng/model kế tiếp...`);
                        }
                    }
                    extHandled = true;
                    if (extHandled)
                        continue;
                }
                // 2. CHỐNG RÒ RỈ CLOUDCODE (STRICT SAFE MODE):
                // Nếu Combo bật strictOfficialOnly=true:
                // - Model hãng thứ 3 (như deepseek-v3, baidu/*, providerId::model chưa bật) -> TUYỆT ĐỐI KHÔNG rơi xuống Google CloudCode OAuth!
                // - Model dòng Google/Gemini -> chỉ được phép chạy qua profile loại 'api_key' (Google Official API), cấm tuyệt đối OAuth/Token/Web Session.
                const parsedSpec = externalProviders_1.ExternalProviderManager.parseProviderModelSpec(targetModel);
                if (strictOfficialOnly) {
                    if (parsedSpec.providerId && !isGoogleOfficialModel(targetModel)) {
                        const msg = `[Strict Safe Mode] Đã chặn rò rỉ CloudCode: Provider "${parsedSpec.providerId}" chưa bật hoặc thiếu API Key cho model "${targetModel}".`;
                        console.warn(msg);
                        lastError = Object.assign(new Error(msg), { status: 503 });
                        continue;
                    }
                    if (!isGoogleOfficialModel(targetModel)) {
                        const msg = `[Strict Safe Mode] Đã chặn rò rỉ CloudCode: Model "${targetModel}" không có External Provider nào đang kích hoạt (cấm fallback về tài khoản Google OAuth/Antigravity).`;
                        console.warn(msg);
                        lastError = Object.assign(new Error(msg), { status: 503 });
                        continue;
                    }
                }
                else if (parsedSpec.providerId && !isGoogleOfficialModel(targetModel)) {
                    // Ngay cả khi không bật Strict Safe Mode, model có prefix "providerId::model" (External Provider đích danh) nhưng provider đang tắt thì bỏ qua sang ứng viên tiếp theo thay vì gửi nhầm sang Google CloudCode
                    const msg = `[Direct Routing] Bỏ qua "${targetModel}" vì External Provider "${parsedSpec.providerId}" hiện đang tắt hoặc thiếu API Key.`;
                    console.warn(msg);
                    lastError = Object.assign(new Error(msg), { status: 503 });
                    continue;
                }
                else if (isLikelyNonGoogleThirdPartyModel(targetModel)) {
                    const msg = `[Direct Routing] Bỏ qua "${targetModel}" vì không có cổng External Provider nào chứa model này đang bật (không đẩy nhầm xuống cổng Google).`;
                    console.warn(msg);
                    lastError = Object.assign(new Error(msg), { status: 503 });
                    continue;
                }
                const isExplicitGoogleOfficial = Boolean(parsedSpec.providerId && ['google', 'google_official'].includes(parsedSpec.providerId.toLowerCase()));
                const actualModel = resolveUpstreamModel(targetModel);
                const failoverOptions = {
                    ...(strictOfficialOnly || isExplicitGoogleOfficial ? { allowedTypes: ['api_key'] } : {}),
                    preferredAccount: sessionPreferredAccount
                };
                try {
                    if (stream) {
                        // Streaming SSE response
                        const { result } = await rotator.executeWithFailover(async (creds) => {
                            const bodyForCreds = getGeminiBodyForCreds(creds);
                            const res = await callUpstreamGoogle(creds, actualModel, bodyForCreds, true);
                            return { geminiRes: res, account: creds.profile, isOfficialApiKey: creds.type === 'api_key' };
                        }, failoverOptions);
                        const { geminiRes, account, isOfficialApiKey } = result;
                        res.setHeader('Content-Type', 'text/event-stream');
                        res.setHeader('Cache-Control', 'no-cache, no-transform');
                        res.setHeader('Connection', 'keep-alive');
                        res.setHeader('X-Accel-Buffering', 'no');
                        res.setHeader('X-Account-Used', sanitizeHeaderValue(account));
                        res.setHeader('X-Model-Used', sanitizeHeaderValue(targetModel));
                        res.setHeader('X-Route-Mode', isOfficialApiKey ? 'google-official-api' : 'google-cloudcode');
                        if (typeof res.flushHeaders === 'function') {
                            res.flushHeaders();
                        }
                        if (req.socket && typeof req.socket.setNoDelay === 'function') {
                            req.socket.setNoDelay(true);
                        }
                        const reader = geminiRes.body?.getReader();
                        const decoder = new TextDecoder();
                        const completionId = `chatcmpl-${Date.now()}`;
                        let hadToolCalls = false;
                        let firstChunkSent = false;
                        let sseBuffer = '';
                        let toolCallIndex = 0;
                        let finalFinishReason = 'stop';
                        let streamPromptTokens = 0;
                        let streamCompletionTokens = 0;
                        const sendFirstChunkIfNeeded = () => {
                            if (!firstChunkSent) {
                                firstChunkSent = true;
                                res.write(`data: ${JSON.stringify({
                                    id: completionId,
                                    object: 'chat.completion.chunk',
                                    created: Math.floor(Date.now() / 1000),
                                    model: targetModel,
                                    choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }]
                                })}\n\n`);
                            }
                        };
                        const streamGenConfig = (isOfficialApiKey ? officialGeminiBodyCache : cloudCodeGeminiBodyCache)?.generationConfig;
                        const processDataJson = (data) => {
                            logUpstreamStructure('stream', targetModel, actualModel, streamGenConfig, data);
                            const usageMeta = data.usageMetadata || data.response?.usageMetadata;
                            if (usageMeta) {
                                const extracted = extractUsageTokens(data);
                                if (usageMeta.promptTokenCount !== undefined)
                                    streamPromptTokens = extracted.promptTokens;
                                if (usageMeta.candidatesTokenCount !== undefined || usageMeta.thoughtsTokenCount !== undefined) {
                                    streamCompletionTokens = extracted.completionTokens;
                                }
                            }
                            const candidate = data.candidates?.[0] || data.response?.candidates?.[0];
                            if (!candidate)
                                return;
                            if (candidate.finishReason) {
                                finalFinishReason = mapGeminiFinishReason(candidate.finishReason, false);
                            }
                            const parts = candidate.content?.parts || [];
                            for (const part of parts) {
                                // Chỉ coi là Thinking / Reasoning khi có cờ thought === true rõ ràng
                                // (Google CloudCode đính kèm thoughtSignature vào cả text bình thường)
                                if (part.thought === true) {
                                    sendFirstChunkIfNeeded();
                                    if (part.text) {
                                        res.write(`data: ${JSON.stringify({
                                            id: completionId,
                                            object: 'chat.completion.chunk',
                                            created: Math.floor(Date.now() / 1000),
                                            model: targetModel,
                                            choices: [{ index: 0, delta: { reasoning_content: part.text }, finish_reason: null }]
                                        })}\n\n`);
                                    }
                                    continue;
                                }
                                // Regular assistant text
                                if (part.text !== undefined && part.text !== '') {
                                    sendFirstChunkIfNeeded();
                                    res.write(`data: ${JSON.stringify({
                                        id: completionId,
                                        object: 'chat.completion.chunk',
                                        created: Math.floor(Date.now() / 1000),
                                        model: targetModel,
                                        choices: [{ index: 0, delta: { content: part.text }, finish_reason: null }]
                                    })}\n\n`);
                                    if (typeof res.flush === 'function') {
                                        res.flush();
                                    }
                                }
                                // Function / Tool calls
                                if (part.functionCall) {
                                    hadToolCalls = true;
                                    sendFirstChunkIfNeeded();
                                    const callId = part.functionCall.id || `call_${Date.now().toString(36)}_${toolCallIndex}`;
                                    const toolChunk = {
                                        id: completionId,
                                        object: 'chat.completion.chunk',
                                        created: Math.floor(Date.now() / 1000),
                                        model: targetModel,
                                        choices: [
                                            {
                                                index: 0,
                                                delta: {
                                                    tool_calls: [
                                                        {
                                                            index: toolCallIndex++,
                                                            id: callId,
                                                            type: 'function',
                                                            function: {
                                                                name: part.functionCall.name,
                                                                arguments: JSON.stringify(part.functionCall.args || {})
                                                            }
                                                        }
                                                    ]
                                                },
                                                finish_reason: null
                                            }
                                        ]
                                    };
                                    res.write(`data: ${JSON.stringify(toolChunk)}\n\n`);
                                }
                            }
                        };
                        if (reader) {
                            while (true) {
                                const { done, value } = await reader.read();
                                if (done)
                                    break;
                                sseBuffer += decoder.decode(value, { stream: true });
                                const lines = sseBuffer.split('\n');
                                // Retain unfinished line in buffer
                                sseBuffer = lines.pop() || '';
                                for (const line of lines) {
                                    const trimmed = line.trim();
                                    if (trimmed.startsWith('data: ')) {
                                        const jsonStr = trimmed.slice(6).trim();
                                        if (!jsonStr || jsonStr === '[DONE]')
                                            continue;
                                        try {
                                            const data = JSON.parse(jsonStr);
                                            processDataJson(data);
                                        }
                                        catch (_) {
                                            // ignore parse errors of individual chunks
                                        }
                                    }
                                }
                            }
                            // Flush remaining buffer if any
                            if (sseBuffer.trim().startsWith('data: ')) {
                                const jsonStr = sseBuffer.trim().slice(6).trim();
                                if (jsonStr && jsonStr !== '[DONE]') {
                                    try {
                                        const data = JSON.parse(jsonStr);
                                        processDataJson(data);
                                    }
                                    catch (_) { }
                                }
                            }
                        }
                        sendFirstChunkIfNeeded();
                        // Final chunk
                        const finishReason = mapGeminiFinishReason(finalFinishReason, hadToolCalls);
                        res.write(`data: ${JSON.stringify({
                            id: completionId,
                            object: 'chat.completion.chunk',
                            created: Math.floor(Date.now() / 1000),
                            model: targetModel,
                            choices: [{ index: 0, delta: {}, finish_reason: finishReason }]
                        })}\n\n`);
                        res.write('data: [DONE]\n\n');
                        res.end();
                        // Record token usage
                        const streamTotalTokens = streamPromptTokens + streamCompletionTokens;
                        recordGatewayUsage(req, {
                            profile: account,
                            email: account,
                            model: targetModel,
                            promptTokens: streamPromptTokens,
                            completionTokens: streamCompletionTokens,
                            totalTokens: streamTotalTokens,
                            latencyMs: Date.now() - requestStartTime,
                            stream: true
                        });
                        rotator.recordSuccess(account, streamTotalTokens);
                        setStickyPinnedModel(stickySessionKey, targetModel, account);
                        smartRouter_1.SmartRouter.recordModelOutcome(targetModel, Date.now() - requestStartTime, true);
                        if (routingTraceId) {
                            smartRouter_1.SmartRouter.updateTrace(routingTraceId, {
                                chosenModel: targetModel,
                                latencyMs: Date.now() - requestStartTime,
                                status: targetModel === modelCandidates[0] ? 'success' : 'failover'
                            });
                        }
                        if (combo && combo.strategy === 'smart-routing' && combo.activeModel !== targetModel) {
                            setImmediate(() => {
                                try {
                                    manager.setActiveModelInCombo(combo.id, targetModel);
                                }
                                catch (_) { }
                            });
                        }
                        return;
                    }
                    // Non-streaming response with failover
                    const { result: nonStreamResult, accountUsed } = await rotator.executeWithFailover(async (creds) => {
                        const bodyForCreds = getGeminiBodyForCreds(creds);
                        const res = await callUpstreamGoogle(creds, actualModel, bodyForCreds, false);
                        return {
                            data: await res.json(),
                            isOfficialApiKey: creds.type === 'api_key',
                            generationConfig: bodyForCreds.generationConfig
                        };
                    }, failoverOptions);
                    const { data, isOfficialApiKey, generationConfig: usedGenConfig } = nonStreamResult;
                    logUpstreamStructure('non-stream', targetModel, actualModel, usedGenConfig, data);
                    const candidate = (data.candidates || data.response?.candidates || [])[0] || {};
                    const parts = candidate.content?.parts || [];
                    let contentText = '';
                    let reasoningText = '';
                    const toolCalls = [];
                    for (const part of parts) {
                        if (part.thought === true) {
                            if (part.text) {
                                reasoningText += part.text;
                            }
                            continue;
                        }
                        if (part.text) {
                            contentText += part.text;
                        }
                        if (part.functionCall) {
                            toolCalls.push({
                                id: part.functionCall.id || `call_${Math.random().toString(36).substring(2, 11)}`,
                                type: 'function',
                                function: {
                                    name: part.functionCall.name,
                                    arguments: JSON.stringify(part.functionCall.args || {})
                                }
                            });
                        }
                    }
                    // Fallback an toàn: Nếu contentText rỗng và không có toolCalls nhưng có reasoningText, chuyển sang contentText
                    if (!contentText && toolCalls.length === 0 && reasoningText) {
                        contentText = reasoningText;
                        reasoningText = '';
                    }
                    const { promptTokens, completionTokens, totalTokens: nonStreamTotal } = extractUsageTokens(data);
                    const nonStreamFinishReason = mapGeminiFinishReason(candidate.finishReason, toolCalls.length > 0);
                    res.setHeader('X-Account-Used', sanitizeHeaderValue(accountUsed));
                    res.setHeader('X-Model-Used', sanitizeHeaderValue(targetModel));
                    res.setHeader('X-Route-Mode', isOfficialApiKey ? 'google-official-api' : 'google-cloudcode');
                    const choiceMessage = {
                        role: 'assistant',
                        content: contentText || null
                    };
                    if (reasoningText) {
                        choiceMessage.reasoning_content = reasoningText;
                    }
                    if (toolCalls.length > 0) {
                        choiceMessage.tool_calls = toolCalls;
                    }
                    res.json({
                        id: `chatcmpl-${Date.now()}`,
                        object: 'chat.completion',
                        created: Math.floor(Date.now() / 1000),
                        model: targetModel,
                        choices: [
                            {
                                index: 0,
                                message: choiceMessage,
                                finish_reason: nonStreamFinishReason
                            }
                        ],
                        usage: {
                            prompt_tokens: promptTokens,
                            completion_tokens: completionTokens,
                            total_tokens: nonStreamTotal
                        }
                    });
                    // Record token usage
                    recordGatewayUsage(req, {
                        profile: accountUsed,
                        email: accountUsed,
                        model: targetModel,
                        promptTokens,
                        completionTokens,
                        totalTokens: nonStreamTotal,
                        latencyMs: Date.now() - requestStartTime,
                        stream: false
                    });
                    rotator.recordSuccess(accountUsed, nonStreamTotal);
                    setStickyPinnedModel(stickySessionKey, targetModel, accountUsed);
                    smartRouter_1.SmartRouter.recordModelOutcome(targetModel, Date.now() - requestStartTime, true);
                    if (routingTraceId) {
                        smartRouter_1.SmartRouter.updateTrace(routingTraceId, {
                            chosenModel: targetModel,
                            latencyMs: Date.now() - requestStartTime,
                            status: targetModel === modelCandidates[0] ? 'success' : 'failover'
                        });
                    }
                    if (combo && combo.strategy === 'smart-routing' && combo.activeModel !== targetModel) {
                        setImmediate(() => {
                            try {
                                manager.setActiveModelInCombo(combo.id, targetModel);
                            }
                            catch (_) { }
                        });
                    }
                    return;
                }
                catch (err) {
                    lastError = err;
                    smartRouter_1.SmartRouter.recordModelOutcome(targetModel, Date.now() - requestStartTime, false);
                    // Nếu kết nối SSE đã bắt đầu gửi header/chunk cho client mà bị proxy/upstream cắt giữa chừng,
                    // đóng stream an toàn và dừng ngay để tránh lỗi ERR_HTTP_HEADERS_SENT khi failover sang model khác.
                    if (res.headersSent) {
                        console.warn(`[Stream] Kết nối SSE cho model [${targetModel}] bị gián đoạn giữa chừng: ${err.message}`);
                        if (!res.writableEnded) {
                            try {
                                res.write('data: [DONE]\n\n');
                                res.end();
                            }
                            catch (_) { }
                        }
                        return;
                    }
                    // Ghi nhớ model đã cạn quota trên toàn bộ pool trong 15 phút để các request sau không mất 3s-4s thử lại vô ích
                    if (err.status === 429 || (err.message && (err.message.includes('QUOTA_EXHAUSTED') || err.message.includes('quota reached')))) {
                        exhaustedModelsCache.set(targetModel, Date.now() + 15 * 60 * 1000);
                    }
                    // KHÔNG gọi rotator.clearCooldowns() tại đây để bảo vệ circuit breaker & backoff chống 429/403
                    console.warn(`[Failover] Model [${targetModel}] gặp lỗi hoặc cạn quota: ${err.message}. Tiếp tục thử model dự phòng...`);
                }
            }
            // Multi-Provider Cascading Fallback & Execution:
            // - Khi request đi qua Model Combo: TUYỆT ĐỐI chỉ chạy đúng danh sách model & port đã thêm vào Combo, KHÔNG tự ý nhảy sang External Provider ngoài Combo.
            // - Khi chế độ Cố Định đang ở strict: KHÔNG cascading sang provider ngoài (giữ đúng cổng ghim).
            // - Khi gọi trực tiếp (không có Combo) và không bật Strict Safe Mode: cho phép fallback sang các External Providers đang bật khác (bỏ qua cổng đã rút cáp).
            const finalRotCfg = rotator.getRotationConfig();
            const strictFixedFinal = finalRotCfg.strategy === 'fixed' && finalRotCfg.fixedFallbackPolicy !== 'resilient';
            const fallbackProviders = (combo || strictOfficialOnly || strictFixedFinal)
                ? []
                : externalProviders_1.ExternalProviderManager.getActiveFallbackProviders(sqlite).filter((p) => !rotator.isProfileDisabled(`ext:${p.id}`));
            if (fallbackProviders.length > 0) {
                for (const fallbackProvider of fallbackProviders) {
                    const providerKey = `ext:${fallbackProvider.id}`;
                    const fallbackModelName = fallbackProvider.models[0] || model;
                    const extModelKey = `ext:${fallbackProvider.id}:${fallbackModelName}`;
                    if (triedExternalProviderModels.has(extModelKey)) {
                        continue;
                    }
                    const extCooldownUntil = exhaustedModelsCache.get(extModelKey) || 0;
                    if (extCooldownUntil > Date.now()) {
                        continue;
                    }
                    console.log(`[Failover] Chuyển mạch sang Provider dự phòng: ${fallbackProvider.name} (${fallbackProvider.baseUrl})`);
                    rotator.setCurrentlyServing(providerKey);
                    try {
                        const upstreamHeaders = {
                            'Content-Type': 'application/json'
                        };
                        if (fallbackProvider.apiKey) {
                            upstreamHeaders['Authorization'] = `Bearer ${fallbackProvider.apiKey}`;
                        }
                        const fallbackBody = {
                            ...req.body,
                            model: fallbackModelName
                        };
                        const normalizedFallbackUrl = fallbackProvider.baseUrl.replace(/\/+$/, '');
                        const proxyRes = await fetch(`${normalizedFallbackUrl}/chat/completions`, {
                            method: 'POST',
                            headers: upstreamHeaders,
                            body: JSON.stringify(fallbackBody)
                        });
                        if (!proxyRes.ok) {
                            const errText = await proxyRes.text();
                            const cooldownSec = proxyRes.status === 429 ? 60 : 30;
                            rotator.markCooldown(providerKey, cooldownSec);
                            exhaustedModelsCache.set(extModelKey, Date.now() + cooldownSec * 1000);
                            throw new Error(`Provider ${fallbackProvider.name} error: ${proxyRes.status} ${errText}`);
                        }
                        if (stream) {
                            res.setHeader('Content-Type', 'text/event-stream');
                            res.setHeader('Cache-Control', 'no-cache');
                            res.setHeader('Connection', 'keep-alive');
                            res.setHeader('X-Fallback-Provider', sanitizeHeaderValue(fallbackProvider.name));
                            res.setHeader('X-Account-Used', sanitizeHeaderValue(fallbackProvider.name));
                            res.setHeader('X-Model-Used', sanitizeHeaderValue(fallbackBody.model));
                            if (proxyRes.body) {
                                const reader = proxyRes.body.getReader();
                                let providerTokens = 0;
                                while (true) {
                                    const { done, value } = await reader.read();
                                    if (done)
                                        break;
                                    res.write(value);
                                    try {
                                        const textChunk = new TextDecoder().decode(value);
                                        const matches = textChunk.match(/"total_tokens":\s*(\d+)/);
                                        if (matches && matches[1]) {
                                            providerTokens = parseInt(matches[1], 10);
                                        }
                                    }
                                    catch (_) { }
                                }
                                res.end();
                                const usedTok = providerTokens || 120;
                                rotator.recordSuccess(providerKey, usedTok);
                                recordGatewayUsage(req, {
                                    profile: providerKey,
                                    email: fallbackProvider.name,
                                    model: fallbackBody.model,
                                    costModelSpec: `${fallbackProvider.id}::${fallbackBody.model}`,
                                    promptTokens: Math.round(usedTok * 0.4),
                                    completionTokens: Math.round(usedTok * 0.6),
                                    totalTokens: usedTok,
                                    latencyMs: Date.now() - requestStartTime,
                                    stream: true
                                });
                                if (routingTraceId) {
                                    smartRouter_1.SmartRouter.updateTrace(routingTraceId, {
                                        chosenModel: fallbackBody.model,
                                        latencyMs: Date.now() - requestStartTime,
                                        status: 'failover'
                                    });
                                }
                            }
                            return;
                        }
                        else {
                            const data = await proxyRes.json();
                            res.setHeader('X-Fallback-Provider', sanitizeHeaderValue(fallbackProvider.name));
                            res.setHeader('X-Account-Used', sanitizeHeaderValue(fallbackProvider.name));
                            res.setHeader('X-Model-Used', sanitizeHeaderValue(fallbackBody.model));
                            const usedTok = data.usage?.total_tokens || 100;
                            rotator.recordSuccess(providerKey, usedTok);
                            recordGatewayUsage(req, {
                                profile: providerKey,
                                email: fallbackProvider.name,
                                model: fallbackBody.model,
                                costModelSpec: `${fallbackProvider.id}::${fallbackBody.model}`,
                                promptTokens: data.usage?.prompt_tokens || Math.round(usedTok * 0.4),
                                completionTokens: data.usage?.completion_tokens || Math.round(usedTok * 0.6),
                                totalTokens: usedTok,
                                latencyMs: Date.now() - requestStartTime,
                                stream: false
                            });
                            if (routingTraceId) {
                                smartRouter_1.SmartRouter.updateTrace(routingTraceId, {
                                    chosenModel: fallbackBody.model,
                                    latencyMs: Date.now() - requestStartTime,
                                    status: 'failover'
                                });
                            }
                            res.json(data);
                            return;
                        }
                    }
                    catch (provErr) {
                        console.error(`[Failover] Lỗi khi gọi ${fallbackProvider.name}:`, provErr.message);
                    }
                }
            }
            if (routingTraceId) {
                smartRouter_1.SmartRouter.updateTrace(routingTraceId, {
                    status: 'error',
                    errorMessage: lastError?.message || 'Tất cả model dự phòng đều thất bại'
                });
            }
            throw lastError || new Error('All model candidates and fallback providers failed.');
        }
        catch (err) {
            if (res.headersSent) {
                if (!res.writableEnded) {
                    try {
                        res.end();
                    }
                    catch (_) { }
                }
                return;
            }
            const errMsg = err.message || 'Internal Server Error';
            const isNoAccount = errMsg.includes('Chưa có tài khoản nào') || errMsg.includes('Tất cả tài khoản trong pool');
            const statusCode = isNoAccount ? 503 : (err.status || 500);
            res.status(statusCode).json({
                error: {
                    message: isNoAccount
                        ? 'Chưa có tài khoản Google nào được kết nối vào Switch Google! Vui lòng mở http://localhost:1909 trên trình duyệt để thêm tài khoản (OAuth / API Key) hoặc nạp file backup SQLite.'
                        : errMsg,
                    type: isNoAccount ? 'switch_google_setup_required' : 'server_error',
                    code: isNoAccount ? 'no_accounts_available' : (err.status || 500)
                }
            });
        }
    });
    return router;
}
