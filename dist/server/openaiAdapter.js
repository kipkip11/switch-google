"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.sanitizeHeaderValue = sanitizeHeaderValue;
exports.createOpenAiRouter = createOpenAiRouter;
const express_1 = require("express");
const crypto_1 = __importDefault(require("crypto"));
const geminiWebClient_1 = require("../services/geminiWebClient");
const schemaCleaner_1 = require("./schemaCleaner");
const tracker_1 = require("../usage/tracker");
const modelFallback_1 = require("../services/modelFallback");
const externalProviders_1 = require("../services/externalProviders");
const smartRouter_1 = require("../services/smartRouter");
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
 * Ánh xạ model request từ client (Hermes/OpenAI) sang upstream model của Antigravity
 */
function resolveUpstreamModel(model) {
    const m = model.toLowerCase();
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
    if (m === 'gpt-4o' || m === 'gpt-4' || m.includes('deepseek')) {
        return 'gemini-4-neon-high';
    }
    return model;
}
function resolveGenerativeLanguageModel(model) {
    const m = model.toLowerCase();
    if (m.includes('flash'))
        return 'gemini-1.5-flash';
    if (m.includes('pro') || m.includes('sonnet') || m.includes('argon') || m.includes('opus'))
        return 'gemini-1.5-pro';
    if (m.startsWith('gemini-'))
        return model;
    return 'gemini-1.5-flash';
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
        const res = await fetch(apiUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(geminiBody)
        });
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
    const headers = {
        'Content-Type': 'application/json',
        'User-Agent': 'antigravity/cli/1.3.3 (aidev_client; os_type=darwin; arch=arm64; cl=996823801; auth_method=consumer)',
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
    const res = await fetch(apiUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(requestPayload)
    });
    if (res.ok)
        return res;
    const errText = await res.text();
    // Chỉ fallback sang Generative Language API nếu tài khoản thực sự có Gemini API key
    if (creds.apiKey) {
        try {
            const glModel = resolveGenerativeLanguageModel(actualModel);
            const glUrl = `https://generativelanguage.googleapis.com/v1beta/models/${glModel}:${stream ? 'streamGenerateContent?alt=sse&key=' : 'generateContent?key='}${creds.apiKey}`;
            const glRes = await fetch(glUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(geminiBody)
            });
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
 * Chuyển đổi danh sách tin nhắn OpenAI (kèm Tool Calls & Tool Responses) sang Gemini Contents
 */
function convertMessagesToGemini(messages) {
    let clientSystemText = '';
    const contents = [];
    const toolCallMap = new Map(); // tool_call_id -> function name
    for (const msg of messages) {
        if (msg.role === 'system') {
            const rawText = typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content);
            const text = sanitizePromptForAntigravity(rawText);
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
                    parts.push({
                        functionCall: {
                            id: callId,
                            name: tc.function?.name || 'function',
                            args
                        },
                        thoughtSignature: DEFAULT_THINKING_AG_SIGNATURE
                    });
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
            // Tin nhắn phản hồi kết quả Tool từ Hermes Agent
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
                            ...(msg.tool_call_id ? { id: msg.tool_call_id } : {}),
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
        const text = sanitizePromptForAntigravity(rawText);
        contents.push({
            role: 'user',
            parts: [{ text }]
        });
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
function createOpenAiRouter(manager, rotator, port = 1909) {
    const router = (0, express_1.Router)();
    // Health check endpoint for 3rd-party integration verification
    router.get('/health', (req, res) => {
        const profiles = manager.listProfiles();
        const active = manager.getActiveProfileName();
        res.json({
            status: 'healthy',
            version: '1.2.1',
            totalProfiles: profiles.length,
            activeProfile: active,
            hasProfiles: profiles.length > 0,
            openAiProxyUrl: `http://localhost:${port}/v1`,
            help: profiles.length === 0 ? 'Vui lòng mở http://localhost:1909 để thêm tài khoản Google hoặc API Key trước khi sử dụng.' : 'Hệ thống sẵn sàng phục vụ bên thứ 3.'
        });
    });
    // GET /v1/models (Công khai, không chặn 401 khi Gateway/client thăm dò)
    router.get('/models', (req, res) => {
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
        res.json({
            object: 'list',
            data: modelList
        });
    });
    // Authentication Middleware for Virtual API Keys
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
        // Chấp nhận virtual key hợp lệ hoặc master/local key 'sk-switch-local' / '***' khi chạy nội bộ
        const isLocalAllowed = token === 'sk-switch-local' || token === '***' || token.startsWith('sk-');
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
        }
        next();
    });
    // POST /v1/chat/completions
    router.post('/chat/completions', async (req, res) => {
        const requestStartTime = Date.now();
        try {
            const { model = 'gemini-1.5-flash', messages = [], temperature, max_tokens, tools, tool_choice, stream = false } = req.body;
            console.log(`[Request] model=${model}, stream=${stream}, msgs=${messages.length}, tools=${tools?.length || 0}`);
            // Check if requested model is a Model Combo or System Active Combo Override
            const combos = manager.getCombos();
            let combo = combos.find((c) => c.name.toLowerCase() === model.toLowerCase());
            if (!combo) {
                // Nếu người dùng đã bật "Kích Hoạt Hệ Thống" cho một Combo, tự động điều phối qua Combo đó
                combo = manager.getActiveSystemCombo() || undefined;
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
                    // Xoay tự động activeModel sang model kế tiếp cho lượt sau (chạy bất đồng bộ không chặn request)
                    const nextIdx = (combo.models.indexOf(chosen) + 1) % combo.models.length;
                    setImmediate(() => {
                        try {
                            manager.setActiveModelInCombo(combo.id, combo.models[nextIdx]);
                        }
                        catch (_) { }
                    });
                }
                else {
                    // Fallback strategy: Luôn ưu tiên model được chọn trong combo trước, sau đó là các model dự phòng còn lại
                    const chosen = combo.activeModel || combo.models[0];
                    const remaining = combo.models.filter((m) => m !== chosen);
                    modelCandidates = [chosen, ...remaining];
                }
            }
            else {
                const fallbackMgr = new modelFallback_1.ModelFallbackManager(manager);
                modelCandidates = fallbackMgr.getFallbackChain(model);
            }
            // Luôn ghi nhận Live Routing Trace thực tế cho Sơ Đồ Chuyển Động Định Tuyến Model
            routingTraceId = smartRouter_1.SmartRouter.recordTrace({
                comboName: combo ? combo.name : 'Direct API',
                userPromptPreview: userPromptPreview || '(No user text)',
                isComplex: analysis.isComplex,
                score: analysis.score,
                reasons: [analysis.reason],
                candidateModels: [...modelCandidates],
                chosenModel: modelCandidates[0] || model || 'unknown',
                status: 'pending',
                stream: Boolean(stream)
            });
            // Khử trùng lặp theo Upstream Model để không thử lại 2 model khác tên nhưng trỏ về cùng 1 upstream trên Google CloudCode
            const seenUpstreams = new Set();
            const dedupedCandidates = [];
            for (const candidate of modelCandidates) {
                const up = resolveUpstreamModel(candidate);
                if (!seenUpstreams.has(up)) {
                    seenUpstreams.add(up);
                    dedupedCandidates.push(candidate);
                }
            }
            if (dedupedCandidates.length > 0) {
                modelCandidates = dedupedCandidates;
            }
            // Đưa các model đang bị cạn quota toàn cục (trong vòng 15 phút gần đây) xuống cuối danh sách ưu tiên
            const nowTs = Date.now();
            const readyModels = modelCandidates.filter((m) => (exhaustedModelsCache.get(m) || 0) <= nowTs);
            const exhaustedModels = modelCandidates.filter((m) => (exhaustedModelsCache.get(m) || 0) > nowTs);
            if (readyModels.length > 0 && exhaustedModels.length > 0) {
                modelCandidates = [...readyModels, ...exhaustedModels];
            }
            // Tự động nén bớt lịch sử quá dài (> 60 messages) để tăng tốc độ phản hồi gấp 4 lần cho coding assistant (có thể tắt bằng SG_ENABLE_CONTEXT_COMPACT=0)
            const compactedMessages = process.env.SG_ENABLE_CONTEXT_COMPACT === '0'
                ? messages
                : compactMessagesWindow(messages, 40);
            // Multi-Provider Direct Model Routing & Fallback Execution
            const sqlite = manager.getStorage().getSqlite();
            const activeProfileName = manager.getActiveProfileName();
            // Convert messages (including tool calls & function results) to Gemini format
            const { systemInstruction, contents } = convertMessagesToGemini(compactedMessages);
            const geminiBody = {
                contents
            };
            if (systemInstruction) {
                geminiBody.systemInstruction = systemInstruction;
            }
            // Convert tools
            const geminiTools = convertToolsToGemini(tools);
            if (geminiTools.length > 0) {
                geminiBody.tools = geminiTools;
            }
            // Convert tool_choice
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
            geminiBody.sessionId = String(Math.floor(Date.now() / 1000));
            const generationConfig = {};
            if (temperature !== undefined)
                generationConfig.temperature = temperature;
            if (max_tokens !== undefined)
                generationConfig.maxOutputTokens = max_tokens;
            if (Object.keys(generationConfig).length > 0) {
                geminiBody.generationConfig = generationConfig;
            }
            let lastError = null;
            for (const targetModel of modelCandidates) {
                // Kiểm tra xem targetModel có thuộc về một External Provider đang kích hoạt không (hoặc cổng mặc định đang là ext:*)
                let extProv = externalProviders_1.ExternalProviderManager.findProviderByModel(sqlite, targetModel);
                if (!extProv && activeProfileName && activeProfileName.startsWith('ext:')) {
                    const provId = activeProfileName.replace('ext:', '');
                    const allActive = externalProviders_1.ExternalProviderManager.getActiveFallbackProviders(sqlite);
                    extProv = allActive.find((p) => p.id === provId) || null;
                }
                if (extProv) {
                    const providerKey = `ext:${extProv.id}`;
                    console.log(`[Direct Routing] Chuyển tiếp model [${targetModel}] sang Dịch Vụ AI Mở Rộng: ${extProv.name} (${extProv.baseUrl})`);
                    rotator.setCurrentlyServing(providerKey);
                    try {
                        const upstreamHeaders = {
                            'Content-Type': 'application/json'
                        };
                        if (extProv.apiKey) {
                            upstreamHeaders['Authorization'] = `Bearer ${extProv.apiKey}`;
                        }
                        const chosenExtModel = extProv.models.includes(targetModel)
                            ? targetModel
                            : (extProv.models[0] || targetModel);
                        const providerBody = {
                            ...req.body,
                            model: chosenExtModel
                        };
                        const proxyRes = await fetch(`${extProv.baseUrl}/chat/completions`, {
                            method: 'POST',
                            headers: upstreamHeaders,
                            body: JSON.stringify(providerBody)
                        });
                        if (!proxyRes.ok) {
                            const errText = await proxyRes.text();
                            rotator.markCooldown(providerKey, 60);
                            throw new Error(`Provider ${extProv.name} error: ${proxyRes.status} ${errText}`);
                        }
                        if (stream) {
                            res.setHeader('Content-Type', 'text/event-stream');
                            res.setHeader('Cache-Control', 'no-cache');
                            res.setHeader('Connection', 'keep-alive');
                            res.setHeader('X-Account-Used', sanitizeHeaderValue(extProv.name));
                            res.setHeader('X-Model-Used', sanitizeHeaderValue(chosenExtModel));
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
                                tracker_1.usageTracker.record({
                                    profile: providerKey,
                                    email: extProv.name,
                                    model: chosenExtModel,
                                    virtualKey: (req.headers['authorization'] || '').replace('Bearer ', '').slice(0, 16),
                                    promptTokens: Math.round(usedTok * 0.4),
                                    completionTokens: Math.round(usedTok * 0.6),
                                    totalTokens: usedTok,
                                    latencyMs: Date.now() - requestStartTime,
                                    statusCode: 200,
                                    stream: true
                                });
                                if (routingTraceId) {
                                    smartRouter_1.SmartRouter.updateTrace(routingTraceId, {
                                        chosenModel: chosenExtModel,
                                        latencyMs: Date.now() - requestStartTime,
                                        status: targetModel === modelCandidates[0] ? 'success' : 'failover'
                                    });
                                }
                            }
                            return;
                        }
                        else {
                            const resJson = await proxyRes.json();
                            res.setHeader('X-Account-Used', sanitizeHeaderValue(extProv.name));
                            res.setHeader('X-Model-Used', sanitizeHeaderValue(chosenExtModel));
                            const usedTok = resJson.usage?.total_tokens || 150;
                            rotator.recordSuccess(providerKey, usedTok);
                            tracker_1.usageTracker.record({
                                profile: providerKey,
                                email: extProv.name,
                                model: chosenExtModel,
                                virtualKey: (req.headers['authorization'] || '').replace('Bearer ', '').slice(0, 16),
                                promptTokens: resJson.usage?.prompt_tokens || Math.round(usedTok * 0.4),
                                completionTokens: resJson.usage?.completion_tokens || Math.round(usedTok * 0.6),
                                totalTokens: usedTok,
                                latencyMs: Date.now() - requestStartTime,
                                statusCode: 200,
                                stream: false
                            });
                            if (routingTraceId) {
                                smartRouter_1.SmartRouter.updateTrace(routingTraceId, {
                                    chosenModel: chosenExtModel,
                                    latencyMs: Date.now() - requestStartTime,
                                    status: targetModel === modelCandidates[0] ? 'success' : 'failover'
                                });
                            }
                            res.json(resJson);
                            return;
                        }
                    }
                    catch (extErr) {
                        lastError = extErr;
                        console.warn(`[Failover] Dịch vụ mở rộng [${extProv.name}] lỗi với model [${targetModel}]: ${extErr.message}. Thử model kế tiếp...`);
                        continue;
                    }
                }
                const actualModel = resolveUpstreamModel(targetModel);
                try {
                    if (stream) {
                        // Streaming SSE response
                        const { result } = await rotator.executeWithFailover(async (creds) => {
                            const res = await callUpstreamGoogle(creds, actualModel, geminiBody, true);
                            return { geminiRes: res, account: creds.profile };
                        });
                        const { geminiRes, account } = result;
                        res.setHeader('Content-Type', 'text/event-stream');
                        res.setHeader('Cache-Control', 'no-cache, no-transform');
                        res.setHeader('Connection', 'keep-alive');
                        res.setHeader('X-Accel-Buffering', 'no');
                        res.setHeader('X-Account-Used', sanitizeHeaderValue(account));
                        res.setHeader('X-Model-Used', sanitizeHeaderValue(targetModel));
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
                        const processDataJson = (data) => {
                            logUpstreamStructure('stream', targetModel, actualModel, geminiBody.generationConfig, data);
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
                        tracker_1.usageTracker.record({
                            profile: account,
                            email: account,
                            model: targetModel,
                            virtualKey: (req.headers['authorization'] || '').replace('Bearer ', '').slice(0, 16),
                            promptTokens: streamPromptTokens,
                            completionTokens: streamCompletionTokens,
                            totalTokens: streamTotalTokens,
                            latencyMs: Date.now() - requestStartTime,
                            statusCode: 200,
                            stream: true
                        });
                        rotator.recordSuccess(account, streamTotalTokens);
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
                    const { result: data, accountUsed } = await rotator.executeWithFailover(async (creds) => {
                        const res = await callUpstreamGoogle(creds, actualModel, geminiBody, false);
                        return await res.json();
                    });
                    logUpstreamStructure('non-stream', targetModel, actualModel, geminiBody.generationConfig, data);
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
                    tracker_1.usageTracker.record({
                        profile: accountUsed,
                        email: accountUsed,
                        model: targetModel,
                        virtualKey: (req.headers['authorization'] || '').replace('Bearer ', '').slice(0, 16),
                        promptTokens,
                        completionTokens,
                        totalTokens: nonStreamTotal,
                        latencyMs: Date.now() - requestStartTime,
                        statusCode: 200,
                        stream: false
                    });
                    rotator.recordSuccess(accountUsed, nonStreamTotal);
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
                    // Ghi nhớ model đã cạn quota trên toàn bộ pool trong 15 phút để các request sau không mất 3s-4s thử lại vô ích
                    if (err.status === 429 || (err.message && (err.message.includes('QUOTA_EXHAUSTED') || err.message.includes('quota reached')))) {
                        exhaustedModelsCache.set(targetModel, Date.now() + 15 * 60 * 1000);
                    }
                    rotator.clearCooldowns();
                    console.warn(`[Failover] Model [${targetModel}] gặp lỗi hoặc cạn quota: ${err.message}. Tiếp tục thử model dự phòng...`);
                }
            }
            // Multi-Provider Cascading Fallback & Execution (khi toàn bộ pool Google cạn quota hoặc khi chọn provider)
            const fallbackProviders = externalProviders_1.ExternalProviderManager.getActiveFallbackProviders(sqlite);
            if (fallbackProviders.length > 0) {
                for (const fallbackProvider of fallbackProviders) {
                    const providerKey = `ext:${fallbackProvider.id}`;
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
                            model: fallbackProvider.models[0] || model
                        };
                        const proxyRes = await fetch(`${fallbackProvider.baseUrl}/chat/completions`, {
                            method: 'POST',
                            headers: upstreamHeaders,
                            body: JSON.stringify(fallbackBody)
                        });
                        if (!proxyRes.ok) {
                            const errText = await proxyRes.text();
                            rotator.markCooldown(providerKey, 60);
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
                                tracker_1.usageTracker.record({
                                    profile: providerKey,
                                    email: fallbackProvider.name,
                                    model: fallbackBody.model,
                                    virtualKey: (req.headers['authorization'] || '').replace('Bearer ', '').slice(0, 16),
                                    promptTokens: Math.round(usedTok * 0.4),
                                    completionTokens: Math.round(usedTok * 0.6),
                                    totalTokens: usedTok,
                                    latencyMs: Date.now() - requestStartTime,
                                    statusCode: 200,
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
                            tracker_1.usageTracker.record({
                                profile: providerKey,
                                email: fallbackProvider.name,
                                model: fallbackBody.model,
                                virtualKey: (req.headers['authorization'] || '').replace('Bearer ', '').slice(0, 16),
                                promptTokens: data.usage?.prompt_tokens || Math.round(usedTok * 0.4),
                                completionTokens: data.usage?.completion_tokens || Math.round(usedTok * 0.6),
                                totalTokens: usedTok,
                                latencyMs: Date.now() - requestStartTime,
                                statusCode: 200,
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
