"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.AgyAcpClient = void 0;
exports.parseAcpToolCallsFromText = parseAcpToolCallsFromText;
exports.buildAcpPromptBlocksFromOpenAIMessages = buildAcpPromptBlocksFromOpenAIMessages;
exports.parseQuotaResetSeconds = parseQuotaResetSeconds;
exports.getAcpModelFamily = getAcpModelFamily;
exports.classifyAcpError = classifyAcpError;
exports.resolveAcpModelId = resolveAcpModelId;
const fs_1 = __importDefault(require("fs"));
const os_1 = __importDefault(require("os"));
const path_1 = __importDefault(require("path"));
const crypto_1 = __importDefault(require("crypto"));
const child_process_1 = require("child_process");
const agyCliProvider_1 = require("./agyCliProvider");
function compactSchemaNode(node, depth = 0) {
    if (!node || typeof node !== 'object' || depth > 4)
        return undefined;
    const out = {};
    if (typeof node.type === 'string')
        out.type = node.type;
    if (Array.isArray(node.enum))
        out.enum = node.enum.slice(0, 20);
    if (Array.isArray(node.required) && node.required.length > 0)
        out.required = node.required;
    if (typeof node.description === 'string' && node.description.trim()) {
        out.description = node.description.trim().slice(0, depth === 0 ? 180 : 100);
    }
    if (node.properties && typeof node.properties === 'object') {
        const props = {};
        for (const [k, v] of Object.entries(node.properties)) {
            const compacted = compactSchemaNode(v, depth + 1);
            props[k] = compacted || { type: 'string' };
        }
        out.properties = props;
    }
    if (node.items && typeof node.items === 'object') {
        const compactedItems = compactSchemaNode(node.items, depth + 1);
        if (compactedItems)
            out.items = compactedItems;
    }
    return Object.keys(out).length > 0 ? out : undefined;
}
function formatOpenAIToolsBridgeInstruction(tools, toolChoice) {
    if (!Array.isArray(tools) || tools.length === 0 || toolChoice === 'none') {
        return '';
    }
    const declarations = [];
    for (const t of tools) {
        if (!t || typeof t !== 'object')
            continue;
        const fn = t.type === 'function' && t.function ? t.function : t.name ? t : null;
        if (!fn || typeof fn.name !== 'string' || !fn.name.trim())
            continue;
        const item = {
            name: fn.name.trim()
        };
        if (typeof fn.description === 'string' && fn.description.trim()) {
            item.description = fn.description.trim().slice(0, 220);
        }
        if (fn.parameters && typeof fn.parameters === 'object') {
            const compacted = compactSchemaNode(fn.parameters, 0);
            if (compacted)
                item.parameters = compacted;
        }
        declarations.push(item);
    }
    if (declarations.length === 0)
        return '';
    let choiceRule = '- If you do NOT need to call any tool to answer the user, reply directly in normal text WITHOUT <sg_tool_calls>.';
    if (toolChoice === 'required') {
        choiceRule = '- You MUST invoke at least one tool from the list below in this turn using <sg_tool_calls>.';
    }
    else if (toolChoice && typeof toolChoice === 'object' && toolChoice.function?.name) {
        choiceRule = `- You MUST invoke the tool "${toolChoice.function.name}" in this turn using <sg_tool_calls>.`;
    }
    return [
        '[External OpenAI Tool-Calling Protocol]',
        'You are serving as an OpenAI-compatible model behind Switch Google Gateway.',
        '- NEVER invoke any built-in/local CLI, filesystem, or shell tools of Antigravity directly; they are disabled.',
        '- Instead, when you want the client to execute one or more external tools from the catalog below, output a single block in this exact format (valid JSON array, no markdown fences around the tag):',
        '<sg_tool_calls>[{"name":"tool_name","arguments":{"param":"value"}}]</sg_tool_calls>',
        choiceRule,
        '- Every "name" MUST exactly match one of the available tools below, and "arguments" MUST be a JSON object matching its parameters.',
        '',
        `Available external tools (${declarations.length}):`,
        JSON.stringify(declarations)
    ].join('\n');
}
/**
 * Tách các lời gọi công cụ chuẩn OpenAI từ phản hồi ACP chứa thẻ `<sg_tool_calls>...</sg_tool_calls>`.
 */
function parseAcpToolCallsFromText(text, allowedTools) {
    const raw = typeof text === 'string' ? text : '';
    if (!raw || !raw.toLowerCase().includes('<sg_tool_calls>')) {
        return { content: raw, toolCalls: [] };
    }
    const allowedNames = new Set();
    if (Array.isArray(allowedTools)) {
        for (const t of allowedTools) {
            const name = t?.type === 'function' ? t?.function?.name : t?.name;
            if (typeof name === 'string' && name.trim()) {
                allowedNames.add(name.trim());
            }
        }
    }
    const tagRegex = /<sg_tool_calls>\s*([\s\S]*?)\s*<\/sg_tool_calls>/gi;
    const toolCalls = [];
    const matchedSpans = [];
    let match;
    while ((match = tagRegex.exec(raw)) !== null) {
        const fullMatch = match[0];
        let inner = (match[1] || '').trim();
        // Gỡ bỏ markdown code fence nếu model lỡ bọc ```json ... ``` bên trong thẻ
        inner = inner.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
        if (!inner)
            continue;
        let parsedJson;
        try {
            parsedJson = JSON.parse(inner);
        }
        catch (_) {
            continue;
        }
        const items = Array.isArray(parsedJson) ? parsedJson : [parsedJson];
        let addedFromBlock = 0;
        for (const item of items) {
            if (!item || typeof item !== 'object')
                continue;
            const fnName = String(item.name || item.function?.name || '').trim();
            if (!fnName)
                continue;
            if (allowedNames.size > 0 && !allowedNames.has(fnName))
                continue;
            const rawArgs = item.arguments !== undefined ? item.arguments : item.function?.arguments;
            let serializedArgs = '{}';
            if (typeof rawArgs === 'string') {
                const trimmedArgs = rawArgs.trim();
                if (trimmedArgs) {
                    try {
                        JSON.parse(trimmedArgs);
                        serializedArgs = trimmedArgs;
                    }
                    catch (_) {
                        serializedArgs = JSON.stringify({ input: trimmedArgs });
                    }
                }
            }
            else if (rawArgs !== undefined && rawArgs !== null) {
                try {
                    serializedArgs = JSON.stringify(rawArgs);
                }
                catch (_) {
                    serializedArgs = '{}';
                }
            }
            toolCalls.push({
                id: `call_acp_${crypto_1.default.randomBytes(6).toString('hex')}`,
                type: 'function',
                function: {
                    name: fnName,
                    arguments: serializedArgs
                }
            });
            addedFromBlock += 1;
        }
        if (addedFromBlock > 0) {
            matchedSpans.push(fullMatch);
        }
    }
    if (toolCalls.length === 0) {
        return { content: raw, toolCalls: [] };
    }
    let cleanedContent = raw;
    for (const span of matchedSpans) {
        cleanedContent = cleanedContent.replace(span, '');
    }
    cleanedContent = cleanedContent.trim();
    return {
        content: cleanedContent.length > 0 ? cleanedContent : null,
        toolCalls
    };
}
/**
 * Chuyển đổi mảng OpenAI messages thành các khối prompt chuẩn ACP (hỗ trợ text, base64 image và OpenAI tools/tool_calls).
 */
function buildAcpPromptBlocksFromOpenAIMessages(messages, options) {
    const toolInstruction = options?.tools && options.tools.length > 0
        ? formatOpenAIToolsBridgeInstruction(options.tools, options.toolChoice)
        : '';
    if ((!Array.isArray(messages) || messages.length === 0) && !toolInstruction) {
        return [{ type: 'text', text: 'Hello' }];
    }
    const systemParts = [];
    const turns = [];
    const imageBlocks = [];
    for (const msg of Array.isArray(messages) ? messages : []) {
        if (!msg)
            continue;
        const textParts = [];
        if (typeof msg.content === 'string') {
            textParts.push(msg.content);
        }
        else if (Array.isArray(msg.content)) {
            for (const part of msg.content) {
                if (typeof part === 'string') {
                    textParts.push(part);
                }
                else if (part && typeof part === 'object') {
                    if (part.type === 'text' && typeof part.text === 'string') {
                        textParts.push(part.text);
                    }
                    else if (part.type === 'image_url') {
                        const url = typeof part.image_url === 'string' ? part.image_url : part.image_url?.url;
                        if (typeof url === 'string' && url.startsWith('data:')) {
                            const m = url.match(/^data:([^;]+);base64,(.+)$/i);
                            if (m && m[1] && m[2]) {
                                imageBlocks.push({
                                    type: 'image',
                                    mimeType: m[1].trim(),
                                    data: m[2].trim()
                                });
                            }
                        }
                    }
                    else if (typeof part.text === 'string') {
                        textParts.push(part.text);
                    }
                }
            }
        }
        else if (msg.content !== null && msg.content !== undefined) {
            textParts.push(JSON.stringify(msg.content));
        }
        // Bảo toàn lịch sử gọi tool của assistant để model nắm mạch multi-turn tool loop
        if (msg.role === 'assistant' && Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
            const serializedCalls = msg.tool_calls.map((tc) => {
                let argsObj = {};
                if (typeof tc?.function?.arguments === 'string') {
                    try {
                        argsObj = JSON.parse(tc.function.arguments || '{}');
                    }
                    catch (_) {
                        argsObj = tc.function.arguments;
                    }
                }
                else if (tc?.function?.arguments && typeof tc.function.arguments === 'object') {
                    argsObj = tc.function.arguments;
                }
                return {
                    id: tc?.id,
                    name: tc?.function?.name || 'unknown_tool',
                    arguments: argsObj
                };
            });
            textParts.push(`<sg_tool_calls>${JSON.stringify(serializedCalls)}</sg_tool_calls>`);
        }
        const joined = textParts.join('\n').trim();
        if (!joined)
            continue;
        if (msg.role === 'system' || msg.role === 'developer') {
            systemParts.push(joined);
        }
        else if (msg.role === 'tool') {
            const toolLabel = [
                msg.name ? `name=${msg.name}` : '',
                msg.tool_call_id ? `id=${msg.tool_call_id}` : ''
            ]
                .filter(Boolean)
                .join(', ');
            turns.push({
                role: toolLabel ? `TOOL_RESULT (${toolLabel})` : 'TOOL_RESULT',
                text: joined
            });
        }
        else {
            turns.push({ role: String(msg.role || 'user').toUpperCase(), text: joined });
        }
    }
    if (toolInstruction) {
        systemParts.push(toolInstruction);
    }
    let finalPrompt = 'Hello';
    if (systemParts.length === 0 && turns.length === 1 && turns[0].role === 'USER') {
        finalPrompt = turns[0].text;
    }
    else {
        const sections = [];
        if (systemParts.length > 0) {
            sections.push(`[System Instructions]\n${systemParts.join('\n\n')}`);
        }
        if (turns.length > 0) {
            sections.push(turns.map((t) => `${t.role}: ${t.text}`).join('\n\n'));
        }
        finalPrompt = sections.join('\n\n').trim() || 'Hello';
    }
    const blocks = [{ type: 'text', text: finalPrompt }];
    if (imageBlocks.length > 0) {
        blocks.push(...imageBlocks);
    }
    return blocks;
}
/**
 * Chuẩn hóa lỗi trả về từ ACP JSON-RPC hoặc stderr thành HTTP status code phù hợp cho failover.
 */
/**
 * Đọc thời gian reset hạn mức từ thông báo kiểu "Resets in 2h9m31s" / "reset in 45m" / "resets in 30s".
 * Trả về số giây, hoặc undefined nếu thông báo không chứa thời gian reset.
 */
function parseQuotaResetSeconds(message) {
    const m = String(message || '').match(/resets?\s+in\s+((?:\d+\s*d)?\s*(?:\d+\s*h)?\s*(?:\d+\s*m)?\s*(?:\d+(?:\.\d+)?\s*s)?)/i);
    if (!m || !m[1] || !m[1].trim())
        return undefined;
    const part = (unit) => {
        const r = m[1].match(new RegExp(`(\\d+(?:\\.\\d+)?)\\s*${unit}`, 'i'));
        return r ? parseFloat(r[1]) : 0;
    };
    const total = part('d') * 86400 + part('h') * 3600 + part('m') * 60 + part('s');
    return total > 0 ? Math.ceil(total) : undefined;
}
/**
 * Hạn mức ACP chia theo nhóm model: Claude/GPT dùng chung 1 nhóm, Gemini (neon/carbon/hydrogen/orchestrator) 1 nhóm.
 */
function getAcpModelFamily(modelId) {
    const lower = String(modelId || '').toLowerCase();
    return lower.includes('claude') || lower.includes('gpt') ? 'claude' : 'gemini';
}
function classifyAcpError(message, rpcCode) {
    const clean = String(message || 'Antigravity ACP error').trim();
    const lower = clean.toLowerCase();
    const err = new Error(clean);
    if (typeof rpcCode === 'number') {
        err.code = rpcCode;
    }
    if (lower.includes('please sign in') ||
        lower.includes('not signed in') ||
        lower.includes('unauthenticated') ||
        lower.includes('auth required') ||
        lower.includes('login required') ||
        lower.includes('authentication required') ||
        rpcCode === -32000) {
        err.status = 401;
        if (!lower.includes('agy acp --login')) {
            err.message = `${clean} — Tài khoản Antigravity ACP chưa đăng nhập. Hãy mở Terminal/PowerShell chạy "agy acp --login" (hoặc bấm "Đăng nhập ACP" trên Dashboard Switch Google).`;
        }
    }
    else if (lower.includes('429') ||
        lower.includes('quota') ||
        lower.includes('rate limit') ||
        lower.includes('resource_exhausted') ||
        lower.includes('too many requests') ||
        lower.includes('capacity')) {
        err.status = 429;
        const resetSec = parseQuotaResetSeconds(clean);
        if (resetSec) {
            err.retryAfterSeconds = resetSec;
        }
    }
    else if (lower.includes('403') ||
        lower.includes('permission_denied') ||
        lower.includes('forbidden') ||
        lower.includes('tos_violation') ||
        lower.includes('suspended') ||
        lower.includes('banned')) {
        err.status = 403;
    }
    else if (lower.includes('timeout') || lower.includes('timed out')) {
        err.status = 504;
    }
    else {
        err.status = 502;
    }
    return err;
}
/**
 * Khớp model yêu cầu với danh sách availableModels thực tế do `agy acp` trả về.
 */
function resolveAcpModelId(requestedModel, effort, availableModels, fallbackCurrentModel) {
    if (!requestedModel || !requestedModel.trim()) {
        return fallbackCurrentModel;
    }
    const req = requestedModel.trim();
    const reqLower = req.toLowerCase();
    const effortLower = effort ? effort.trim().toLowerCase() : '';
    if (availableModels.length === 0) {
        if (effortLower && !reqLower.endsWith(`-${effortLower}`)) {
            return `${req}-${effortLower}`;
        }
        return req;
    }
    // 1. Khớp chính xác có kèm effort (vd: gemini-4-neon + high -> gemini-4-neon-high)
    if (effortLower) {
        const withEffort = `${reqLower}-${effortLower}`;
        const exactEffort = availableModels.find((m) => m.modelId.toLowerCase() === withEffort);
        if (exactEffort)
            return exactEffort.modelId;
    }
    // 2. Khớp chính xác modelId
    const exact = availableModels.find((m) => m.modelId.toLowerCase() === reqLower);
    if (exact)
        return exact.modelId;
    // 3. Khớp tiền tố ưu tiên -high -> -medium -> -low -> bản đầu tiên khớp
    const preferredSuffixes = ['-high', '-medium', '-low', '-xhigh'];
    for (const suffix of preferredSuffixes) {
        const cand = availableModels.find((m) => m.modelId.toLowerCase() === `${reqLower}${suffix}`);
        if (cand)
            return cand.modelId;
    }
    const prefixMatch = availableModels.find((m) => m.modelId.toLowerCase().startsWith(`${reqLower}-`));
    if (prefixMatch)
        return prefixMatch.modelId;
    return req;
}
/**
 * Persistent JSON-RPC 2.0 stdio client giao tiếp trực tiếp với `agy acp --stdio`
 * theo kiến trúc Provider Harness của T3 Code:
 * - Giữ tiến trình ấm xuyên suốt nhiều lượt gọi (0ms cold-start sau lượt đầu)
 * - Cô lập dữ liệu từng tài khoản qua `--app-data-dir` và `--gemini-dir`
 * - Tuần tự hóa từng lượt trên cùng 1 tài khoản (chống burst song song gây 429)
 * - Từ chối an toàn mọi tool permission callback (chỉ chạy thuần túy như LLM Gateway)
 * - Hỗ trợ streaming realtime (`agent_message_chunk`, `agent_thought_chunk`) & `session/cancel`
 */
class AgyAcpClient {
    profileKey;
    options;
    child = null;
    stdoutBuffer = '';
    stderrRing = '';
    nextRpcId = 1;
    pendingRpcs = new Map();
    sessionListeners = new Map();
    initialized = false;
    initPromise = null;
    availableModels = [];
    tierInfo;
    agentVersion;
    idleTimer = null;
    turnQueue = Promise.resolve();
    inFlight = false;
    lastActivityAt = 0;
    constructor(options) {
        this.profileKey = options.profileKey;
        this.options = options;
    }
    isRunning() {
        return Boolean(this.child && !this.child.killed && this.initialized);
    }
    isBusy() {
        return this.inFlight;
    }
    getLastActivityAt() {
        return this.lastActivityAt;
    }
    getCachedModels() {
        return [...this.availableModels];
    }
    getCachedTier() {
        return this.tierInfo ? { ...this.tierInfo } : undefined;
    }
    getAgentVersion() {
        return this.agentVersion;
    }
    resetIdleTimer() {
        if (this.idleTimer) {
            clearTimeout(this.idleTimer);
            this.idleTimer = null;
        }
        const idleMs = this.options.idleTimeoutMs ?? 10 * 60 * 1000;
        if (idleMs <= 0)
            return;
        this.idleTimer = setTimeout(() => {
            if (!this.inFlight && this.pendingRpcs.size === 0) {
                this.shutdown();
            }
        }, idleMs);
        if (typeof this.idleTimer.unref === 'function') {
            this.idleTimer.unref();
        }
    }
    clearIdleTimer() {
        if (this.idleTimer) {
            clearTimeout(this.idleTimer);
            this.idleTimer = null;
        }
    }
    resolveSafeCwd() {
        if (this.options.cwd && fs_1.default.existsSync(this.options.cwd)) {
            return this.options.cwd;
        }
        if (this.options.appDataDir) {
            const workspaceDir = path_1.default.join(path_1.default.dirname(this.options.appDataDir), 'workspace');
            try {
                fs_1.default.mkdirSync(workspaceDir, { recursive: true, mode: 0o700 });
                return workspaceDir;
            }
            catch (_) { }
        }
        return os_1.default.tmpdir();
    }
    async ensureReady() {
        if (this.child && !this.child.killed && this.initialized) {
            this.resetIdleTimer();
            return;
        }
        if (this.initPromise) {
            return this.initPromise;
        }
        this.initPromise = this.spawnAndInitialize().finally(() => {
            this.initPromise = null;
        });
        return this.initPromise;
    }
    async spawnAndInitialize() {
        const bin = this.options.binaryPath || (0, agyCliProvider_1.resolveAgyBinaryPath)();
        if (!bin) {
            const err = new Error('Không tìm thấy binary Antigravity CLI (agy) trên máy.');
            err.status = 503;
            throw err;
        }
        if (this.options.appDataDir) {
            fs_1.default.mkdirSync(this.options.appDataDir, { recursive: true, mode: 0o700 });
        }
        if (this.options.geminiDir) {
            fs_1.default.mkdirSync(this.options.geminiDir, { recursive: true, mode: 0o700 });
        }
        const toRelativeSubdir = (val, fallback) => {
            if (!val || !val.trim())
                return undefined;
            const trimmed = val.trim();
            if (path_1.default.isAbsolute(trimmed) || /^[a-zA-Z]:[\\/]/.test(trimmed)) {
                return path_1.default.basename(trimmed) || fallback;
            }
            return trimmed;
        };
        const args = ['acp', '--stdio', '--include-default-customizations=false'];
        const relAppData = toRelativeSubdir(this.options.appDataDir, 'antigravity-cli');
        if (relAppData) {
            args.push('--app-data-dir', relAppData);
        }
        const relGeminiDir = toRelativeSubdir(this.options.geminiDir, '.gemini');
        if (relGeminiDir) {
            args.push('--gemini-dir', relGeminiDir);
        }
        if (this.options.disableTelemetry !== false) {
            args.push('--disable-telemetry');
        }
        const spawner = this.options.spawnFn || child_process_1.spawn;
        const child = spawner(bin, args, {
            stdio: ['pipe', 'pipe', 'pipe'],
            shell: false,
            windowsHide: true,
            cwd: this.resolveSafeCwd(),
            env: this.options.env || process.env
        });
        this.child = child;
        this.stdoutBuffer = '';
        this.stderrRing = '';
        this.initialized = false;
        child.stdout?.on('data', (chunk) => {
            this.handleStdoutChunk(chunk.toString());
        });
        child.stderr?.on('data', (chunk) => {
            this.stderrRing = (this.stderrRing + chunk.toString()).slice(-4000);
        });
        child.on('error', (err) => {
            this.handleProcessExit(null, `Lỗi khởi chạy agy acp: ${err?.message || err}`);
        });
        child.on('close', (code) => {
            if (this.child === child) {
                this.handleProcessExit(code, this.stderrRing.trim());
            }
        });
        const initResult = await this.sendRpc('initialize', {
            protocolVersion: 1,
            clientCapabilities: {},
            clientInfo: {
                name: 'switch-google-acp-pool',
                version: '1.4.4'
            }
        }, 20_000);
        this.agentVersion = initResult?.agentInfo?.version;
        this.initialized = true;
        this.lastActivityAt = Date.now();
        this.resetIdleTimer();
    }
    handleProcessExit(code, detail) {
        this.clearIdleTimer();
        this.initialized = false;
        this.child = null;
        const msg = detail
            ? `Antigravity ACP [${this.profileKey}] đã dừng (code=${code}): ${detail.slice(0, 300)}`
            : `Antigravity ACP [${this.profileKey}] đã đóng đột ngột (code=${code}).`;
        const err = classifyAcpError(msg);
        for (const [id, pending] of this.pendingRpcs.entries()) {
            clearTimeout(pending.timer);
            this.pendingRpcs.delete(id);
            pending.reject(err);
        }
        this.sessionListeners.clear();
    }
    handleStdoutChunk(text) {
        this.stdoutBuffer += text;
        const lines = this.stdoutBuffer.split('\n');
        this.stdoutBuffer = lines.pop() || '';
        for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line)
                continue;
            let msg;
            try {
                msg = JSON.parse(line);
            }
            catch (_) {
                continue;
            }
            this.dispatchJsonRpcMessage(msg);
        }
    }
    dispatchJsonRpcMessage(msg) {
        if (!msg || typeof msg !== 'object')
            return;
        // 1. Response cho RPC mà client đã gửi
        if (msg.id !== undefined && msg.method === undefined) {
            const pending = this.pendingRpcs.get(Number(msg.id));
            if (!pending)
                return;
            clearTimeout(pending.timer);
            this.pendingRpcs.delete(Number(msg.id));
            if (msg.error) {
                const errMsg = msg.error.message || JSON.stringify(msg.error);
                const dataMsg = msg.error.data ? ` (${typeof msg.error.data === 'string' ? msg.error.data : JSON.stringify(msg.error.data)})` : '';
                pending.reject(classifyAcpError(`${errMsg}${dataMsg}`, msg.error.code));
            }
            else {
                pending.resolve(msg.result);
            }
            return;
        }
        // 2. Notification từ ACP Server (vd: session/update)
        if (msg.method && msg.id === undefined) {
            if (msg.method === 'session/update') {
                this.handleSessionUpdate(msg.params);
            }
            return;
        }
        // 3. Server-initiated request (vd: session/request_permission) -> Từ chối an toàn để Gateway không tự chạy tool/sửa file
        if (msg.method && msg.id !== undefined) {
            if (msg.method === 'session/request_permission') {
                this.writeRaw({
                    jsonrpc: '2.0',
                    id: msg.id,
                    result: { outcome: { outcome: 'cancelled' } }
                });
            }
            else {
                this.writeRaw({
                    jsonrpc: '2.0',
                    id: msg.id,
                    error: {
                        code: -32601,
                        message: `Client method ${msg.method} is disabled in LLM Gateway mode`
                    }
                });
            }
        }
    }
    handleSessionUpdate(params) {
        if (!params || typeof params !== 'object')
            return;
        const sessionId = String(params.sessionId || '');
        const listener = this.sessionListeners.get(sessionId);
        if (!listener)
            return;
        const update = params.update;
        if (!update || typeof update !== 'object')
            return;
        const kind = String(update.sessionUpdate || '');
        if (kind === 'agent_message_chunk') {
            const chunkText = typeof update.content?.text === 'string' ? update.content.text : '';
            if (chunkText) {
                listener.text += chunkText;
                listener.onTextDelta?.(chunkText);
            }
        }
        else if (kind === 'agent_thought_chunk') {
            const thoughtText = typeof update.content?.text === 'string' ? update.content.text : '';
            if (thoughtText) {
                listener.reasoning += thoughtText;
                listener.onReasoningDelta?.(thoughtText);
            }
        }
        else if (kind === 'usage_update') {
            const used = Number(update.used || 0);
            if (used > 0) {
                listener.reportedUsage = {
                    ...(listener.reportedUsage || {}),
                    totalTokens: used
                };
            }
        }
    }
    writeRaw(payload) {
        if (!this.child || !this.child.stdin || this.child.stdin.destroyed) {
            const err = new Error(`Antigravity ACP [${this.profileKey}] stdin không khả dụng.`);
            err.status = 502;
            throw err;
        }
        this.child.stdin.write(`${JSON.stringify(payload)}\n`);
    }
    sendRpc(method, params, timeoutMs) {
        const id = this.nextRpcId++;
        const effectiveTimeout = timeoutMs ?? this.options.requestTimeoutMs ?? 180_000;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pendingRpcs.delete(id);
                const err = new Error(`Antigravity ACP [${this.profileKey}] quá thời gian chờ (${method}, ${Math.round(effectiveTimeout / 1000)}s).`);
                err.status = 504;
                reject(err);
            }, effectiveTimeout);
            if (typeof timer.unref === 'function')
                timer.unref();
            this.pendingRpcs.set(id, { resolve, reject, timer, method });
            try {
                this.writeRaw({ jsonrpc: '2.0', id, method, params });
            }
            catch (writeErr) {
                clearTimeout(timer);
                this.pendingRpcs.delete(id);
                reject(writeErr);
            }
        });
    }
    sendNotification(method, params) {
        try {
            this.writeRaw({ jsonrpc: '2.0', method, params });
        }
        catch (_) { }
    }
    /**
     * Kiểm tra nhanh kết nối, danh sách model và gói cước (tier) thông qua `session/new` rồi đóng ngay.
     */
    async probeCapabilities() {
        return this.enqueueTurn(async () => {
            try {
                await this.ensureReady();
                const sessionRes = await this.sendRpc('session/new', { cwd: this.resolveSafeCwd(), mcpServers: [] }, 20_000);
                const sessionId = String(sessionRes?.sessionId || '');
                const models = Array.isArray(sessionRes?.models?.availableModels)
                    ? sessionRes.models.availableModels
                        .filter((m) => m && typeof m.modelId === 'string')
                        .map((m) => ({ modelId: m.modelId, name: m.name || m.modelId }))
                    : [];
                if (models.length > 0) {
                    this.availableModels = models;
                }
                if (sessionRes?._meta?.antigravity?.tier) {
                    this.tierInfo = sessionRes._meta.antigravity.tier;
                }
                if (sessionId) {
                    this.sendRpc('session/close', { sessionId }, 5000).catch(() => { });
                }
                this.lastActivityAt = Date.now();
                this.resetIdleTimer();
                return {
                    authenticated: true,
                    availableModels: this.availableModels,
                    tier: this.tierInfo,
                    agentVersion: this.agentVersion
                };
            }
            catch (err) {
                return {
                    authenticated: false,
                    availableModels: this.availableModels,
                    tier: this.tierInfo,
                    agentVersion: this.agentVersion,
                    error: err?.message || String(err)
                };
            }
        });
    }
    /**
     * Thực thi 1 lượt prompt thông qua kết nối ACP ấm, tự tuần tự hóa để tránh trùng phiên.
     */
    async runPrompt(options) {
        return this.enqueueTurn(async () => {
            if (options.signal?.aborted) {
                const err = new Error('Client đã ngắt kết nối trước khi chạy Antigravity ACP.');
                err.status = 499;
                throw err;
            }
            await this.ensureReady();
            this.inFlight = true;
            this.clearIdleTimer();
            let sessionId = '';
            let aborted = false;
            const onAbort = () => {
                aborted = true;
                if (sessionId) {
                    this.sendNotification('session/cancel', { sessionId });
                }
            };
            if (options.signal) {
                options.signal.addEventListener('abort', onAbort, { once: true });
            }
            try {
                const sessionRes = await this.sendRpc('session/new', { cwd: this.resolveSafeCwd(), mcpServers: [] }, 20_000);
                sessionId = String(sessionRes?.sessionId || '');
                if (!sessionId) {
                    const err = new Error('Antigravity ACP không trả về sessionId.');
                    err.status = 502;
                    throw err;
                }
                const models = Array.isArray(sessionRes?.models?.availableModels)
                    ? sessionRes.models.availableModels
                        .filter((m) => m && typeof m.modelId === 'string')
                        .map((m) => ({ modelId: m.modelId, name: m.name || m.modelId }))
                    : this.availableModels;
                if (models.length > 0) {
                    this.availableModels = models;
                }
                if (sessionRes?._meta?.antigravity?.tier) {
                    this.tierInfo = sessionRes._meta.antigravity.tier;
                }
                const currentModelId = sessionRes?.models?.currentModelId;
                const resolvedModelId = resolveAcpModelId(options.modelId, options.effort, this.availableModels, currentModelId);
                if (resolvedModelId && resolvedModelId !== currentModelId) {
                    await this.sendRpc('session/set_model', { sessionId, modelId: resolvedModelId }, 15_000);
                }
                if (aborted) {
                    const err = new Error('Client đã ngắt kết nối khi khởi tạo phiên Antigravity ACP.');
                    err.status = 499;
                    throw err;
                }
                const listener = {
                    onTextDelta: options.onTextDelta,
                    onReasoningDelta: options.onReasoningDelta,
                    text: '',
                    reasoning: ''
                };
                this.sessionListeners.set(sessionId, listener);
                const promptRes = await this.sendRpc('session/prompt', {
                    sessionId,
                    prompt: options.promptBlocks
                }, options.timeoutMs ?? this.options.requestTimeoutMs ?? 180_000);
                if (aborted || String(promptRes?.stopReason || '').toLowerCase() === 'cancelled') {
                    const abortErr = new Error('Client đã hủy yêu cầu Antigravity ACP.');
                    abortErr.status = 499;
                    throw abortErr;
                }
                const rawUsage = promptRes?.usage || {};
                const inputTokens = Number(rawUsage.inputTokens ?? 0) || 0;
                const outputTokens = Number(rawUsage.outputTokens ?? 0) || 0;
                const cachedReadTokens = Number(rawUsage.cachedReadTokens ?? 0) || 0;
                const cachedWriteTokens = Number(rawUsage.cachedWriteTokens ?? 0) || 0;
                const thoughtTokens = Number(rawUsage.thoughtTokens ?? 0) || 0;
                const totalTokens = Number(rawUsage.totalTokens ?? 0) ||
                    listener.reportedUsage?.totalTokens ||
                    (inputTokens + outputTokens);
                const estimatedPrompt = options.promptBlocks
                    .map((b) => (b.type === 'text' ? b.text.length : 1024))
                    .reduce((a, b) => a + b, 0);
                const usage = {
                    inputTokens: inputTokens || Math.max(1, Math.ceil(estimatedPrompt / 4)),
                    outputTokens: outputTokens || Math.max(1, Math.ceil((listener.text.length + listener.reasoning.length) / 4)),
                    cachedReadTokens,
                    cachedWriteTokens,
                    thoughtTokens,
                    totalTokens: totalTokens || Math.max(1, Math.ceil((estimatedPrompt + listener.text.length) / 4))
                };
                this.lastActivityAt = Date.now();
                return {
                    text: listener.text,
                    reasoning: listener.reasoning,
                    stopReason: String(promptRes?.stopReason || 'end_turn'),
                    modelId: resolvedModelId || currentModelId || options.modelId || 'gemini-4-neon-high',
                    usage,
                    tier: this.tierInfo,
                    availableModels: [...this.availableModels]
                };
            }
            catch (err) {
                if (aborted) {
                    const abortErr = new Error('Client đã hủy yêu cầu Antigravity ACP.');
                    abortErr.status = 499;
                    throw abortErr;
                }
                throw err;
            }
            finally {
                if (options.signal) {
                    options.signal.removeEventListener('abort', onAbort);
                }
                if (sessionId) {
                    this.sessionListeners.delete(sessionId);
                    // Đóng session cũ để giải phóng bộ nhớ, nhưng GIỮ tiến trình ACP ấm cho lượt sau
                    if (this.child && !this.child.killed) {
                        this.sendRpc('session/close', { sessionId }, 5000).catch(() => { });
                    }
                }
                this.inFlight = false;
                this.resetIdleTimer();
            }
        });
    }
    enqueueTurn(fn) {
        const next = this.turnQueue.then(fn, fn);
        this.turnQueue = next.then(() => undefined, () => undefined);
        return next;
    }
    /**
     * Đóng sạch tiến trình ACP con (tránh zombie process khi tắt server hoặc xóa profile).
     */
    shutdown() {
        this.clearIdleTimer();
        const child = this.child;
        this.child = null;
        this.initialized = false;
        for (const [id, pending] of this.pendingRpcs.entries()) {
            clearTimeout(pending.timer);
            this.pendingRpcs.delete(id);
            const err = new Error(`Antigravity ACP [${this.profileKey}] đã được đóng.`);
            err.status = 503;
            pending.reject(err);
        }
        this.sessionListeners.clear();
        if (child && !child.killed) {
            try {
                child.stdin?.end();
            }
            catch (_) { }
            try {
                child.kill('SIGTERM');
                const killTimer = setTimeout(() => {
                    try {
                        if (!child.killed)
                            child.kill('SIGKILL');
                    }
                    catch (_) { }
                }, 1500);
                if (typeof killTimer.unref === 'function')
                    killTimer.unref();
            }
            catch (_) { }
        }
    }
}
exports.AgyAcpClient = AgyAcpClient;
