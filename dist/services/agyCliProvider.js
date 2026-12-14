"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.DEFAULT_AGY_MODELS = void 0;
exports.toAcpModelId = toAcpModelId;
exports.parseAgyModelSpec = parseAgyModelSpec;
exports.resolveAgyBinaryPath = resolveAgyBinaryPath;
exports.formatMessagesForAgyPrompt = formatMessagesForAgyPrompt;
exports.parseAgyStreamJsonLine = parseAgyStreamJsonLine;
exports.checkAgyCliStatus = checkAgyCliStatus;
exports.clearAgyStatusCacheForTesting = clearAgyStatusCacheForTesting;
exports.runAgyCliCompletion = runAgyCliCompletion;
const fs_1 = __importDefault(require("fs"));
const os_1 = __importDefault(require("os"));
const path_1 = __importDefault(require("path"));
const child_process_1 = require("child_process");
/**
 * Ghép lại modelId chuẩn ACP (vd: gemini-4-neon + high -> gemini-4-neon-high) mà không thay đổi cấu trúc AgyModelSpec cũ.
 */
function toAcpModelId(spec) {
    if (!spec.effort)
        return spec.model;
    const suffix = `-${spec.effort}`;
    return spec.model.toLowerCase().endsWith(suffix) ? spec.model : `${spec.model}${suffix}`;
}
exports.DEFAULT_AGY_MODELS = [
    'gemini-4-neon-high',
    'gemini-4-neon-medium',
    'gemini-4-carbon-high',
    'gemini-4-hydrogen-high',
    'claude-sonnet-5-5-high',
    'claude-opus-5-5-high'
];
const EFFORT_SUFFIXES = ['xhigh', 'high', 'medium', 'low', 'max'];
let cachedStatus = null;
const STATUS_CACHE_TTL_MS = 30_000;
/**
 * Tách spec dạng "agy::gemini-4-neon" hoặc "agy::gemini-4-neon-high" / "agy_cli::claude-sonnet-5-5"
 * thành { isAgy, model, effort }.
 */
function parseAgyModelSpec(spec) {
    const raw = String(spec || '').trim();
    const match = raw.match(/^(?:agy|agy_cli|antigravity_cli|agy_acp)::(.+)$/i);
    if (!match) {
        return { isAgy: false, model: raw, rawSpec: raw };
    }
    let modelPart = match[1].trim();
    let effort;
    for (const suffix of EFFORT_SUFFIXES) {
        if (modelPart.toLowerCase().endsWith(`-${suffix}`)) {
            const base = modelPart.slice(0, -(suffix.length + 1)).trim();
            if (base) {
                modelPart = base;
                effort = suffix;
            }
            break;
        }
    }
    return {
        isAgy: true,
        model: modelPart || 'gemini-4-neon',
        effort,
        rawSpec: raw
    };
}
/**
 * Tìm đường dẫn binary chính chủ `agy` trên máy (ưu tiên AGY_BIN_PATH -> các vị trí chuẩn -> PATH).
 */
function resolveAgyBinaryPath() {
    const envPath = process.env.AGY_BIN_PATH?.trim();
    if (envPath && fs_1.default.existsSync(envPath)) {
        return envPath;
    }
    const exeName = process.platform === 'win32' ? 'agy.exe' : 'agy';
    const home = os_1.default.homedir();
    const candidates = [
        path_1.default.join(home, '.local', 'bin', exeName),
        path_1.default.join(home, '.gemini', 'bin', exeName),
        path_1.default.join('/opt/homebrew/bin', exeName),
        path_1.default.join('/usr/local/bin', exeName)
    ];
    if (process.platform === 'win32') {
        const localAppData = process.env.LOCALAPPDATA || path_1.default.join(home, 'AppData', 'Local');
        const appData = process.env.APPDATA || path_1.default.join(home, 'AppData', 'Roaming');
        candidates.push(path_1.default.join(localAppData, 'Programs', 'antigravity', 'bin', exeName), path_1.default.join(localAppData, 'antigravity', 'bin', exeName), path_1.default.join(appData, 'npm', exeName));
    }
    const pathEnv = process.env.PATH || '';
    for (const dir of pathEnv.split(path_1.default.delimiter)) {
        const trimmed = dir.trim();
        if (trimmed) {
            candidates.push(path_1.default.join(trimmed, exeName));
        }
    }
    for (const candidate of candidates) {
        try {
            if (fs_1.default.existsSync(candidate) && fs_1.default.statSync(candidate).isFile()) {
                return candidate;
            }
        }
        catch (_) { }
    }
    return null;
}
/**
 * Chuyển đổi mảng messages chuẩn OpenAI thành prompt có cấu trúc gọn gửi vào stdin của `agy --print`.
 */
function formatMessagesForAgyPrompt(messages) {
    if (!Array.isArray(messages) || messages.length === 0) {
        return 'Hello';
    }
    const systemParts = [];
    const turns = [];
    for (const msg of messages) {
        if (!msg)
            continue;
        let text = '';
        if (typeof msg.content === 'string') {
            text = msg.content;
        }
        else if (Array.isArray(msg.content)) {
            text = msg.content
                .map((part) => {
                if (typeof part === 'string')
                    return part;
                if (part && typeof part.text === 'string')
                    return part.text;
                return '';
            })
                .filter(Boolean)
                .join('\n');
        }
        else if (msg.content !== null && msg.content !== undefined) {
            text = JSON.stringify(msg.content);
        }
        text = text.trim();
        if (!text)
            continue;
        if (msg.role === 'system' || msg.role === 'developer') {
            systemParts.push(text);
        }
        else {
            turns.push({ role: String(msg.role || 'user').toUpperCase(), text });
        }
    }
    // Nếu chỉ có đúng 1 tin nhắn user và không có system prompt -> gửi nguyên văn
    if (systemParts.length === 0 && turns.length === 1 && turns[0].role === 'USER') {
        return turns[0].text;
    }
    const sections = [];
    if (systemParts.length > 0) {
        sections.push(`[System Instructions]\n${systemParts.join('\n\n')}`);
    }
    if (turns.length > 0) {
        const convo = turns.map((t) => `${t.role}: ${t.text}`).join('\n\n');
        sections.push(convo);
    }
    return sections.join('\n\n').trim() || 'Hello';
}
/**
 * Parse 1 dòng NDJSON từ `agy --print --output-format stream-json`.
 * Hỗ trợ linh hoạt nhiều biến thể schema sự kiện (delta, assistant message, content_block_delta, result, error).
 */
function parseAgyStreamJsonLine(rawLine) {
    const line = rawLine.trim();
    if (!line)
        return null;
    let obj;
    try {
        obj = JSON.parse(line);
    }
    catch (_) {
        return null;
    }
    if (!obj || typeof obj !== 'object')
        return null;
    const out = {};
    const evtType = String(obj.type || obj.event || '').toLowerCase();
    // Extract usage metadata from common locations
    const rawUsage = obj.usage || obj.usageMetadata || obj.message?.usage || obj.result?.usage || obj.step_update?.usage;
    if (rawUsage && typeof rawUsage === 'object') {
        const promptTokens = Number(rawUsage.input_tokens ?? rawUsage.prompt_tokens ?? rawUsage.promptTokenCount ?? 0) || 0;
        const completionTokens = Number(rawUsage.output_tokens ?? rawUsage.completion_tokens ?? rawUsage.candidatesTokenCount ?? 0) +
            (Number(rawUsage.thoughtsTokenCount ?? rawUsage.reasoning_tokens ?? 0) || 0);
        const totalTokens = Number(rawUsage.total_tokens ?? rawUsage.totalTokenCount ?? (promptTokens + completionTokens)) || 0;
        if (promptTokens > 0 || completionTokens > 0 || totalTokens > 0) {
            out.usage = { promptTokens, completionTokens, totalTokens };
        }
    }
    if (evtType === 'error' || obj.is_error === true) {
        const errMsg = (typeof obj.error === 'string' ? obj.error : obj.error?.message) ||
            obj.message ||
            (typeof obj.result === 'string' ? obj.result : '') ||
            'Antigravity CLI trả về lỗi không xác định.';
        out.errorMessage = String(errMsg);
        return out;
    }
    // agy >= 1.5 stream-json: {"event":"step_update","step_update":{step_type:"agent_response",state:"ACTIVE",text_delta:"..."}}
    if (evtType === 'step_update' && obj.step_update && typeof obj.step_update === 'object') {
        const su = obj.step_update;
        const stepType = String(su.step_type || '').toLowerCase();
        const state = String(su.state || '').toUpperCase();
        if ((stepType === 'agent_response' || stepType === 'agent_thought') && (state === 'ACTIVE' || state === '')) {
            const delta = typeof su.text_delta === 'string' ? su.text_delta : undefined;
            if (delta) {
                if (stepType === 'agent_response')
                    out.textDelta = delta;
                else
                    out.reasoningDelta = delta;
            }
        }
        return Object.keys(out).length > 0 ? out : null;
    }
    // Anthropic/ACP content_block_delta style
    if (evtType === 'content_block_delta' && obj.delta && typeof obj.delta === 'object') {
        const deltaType = String(obj.delta.type || '').toLowerCase();
        if (deltaType === 'thinking_delta' || deltaType === 'reasoning_delta') {
            if (typeof obj.delta.thinking === 'string')
                out.reasoningDelta = obj.delta.thinking;
            else if (typeof obj.delta.text === 'string')
                out.reasoningDelta = obj.delta.text;
        }
        else if (typeof obj.delta.text === 'string') {
            out.textDelta = obj.delta.text;
        }
        return out;
    }
    // Generic delta / chunk / text events
    if (evtType === 'text_delta' || evtType === 'delta' || evtType === 'text' || evtType === 'chunk' || evtType === 'content') {
        const txt = typeof obj.delta === 'string'
            ? obj.delta
            : typeof obj.text === 'string'
                ? obj.text
                : typeof obj.content === 'string'
                    ? obj.content
                    : typeof obj.delta?.text === 'string'
                        ? obj.delta.text
                        : undefined;
        if (txt)
            out.textDelta = txt;
        return out;
    }
    if (evtType === 'thinking' || evtType === 'thought' || evtType === 'reasoning' || evtType === 'thinking_delta') {
        const r = typeof obj.thinking === 'string'
            ? obj.thinking
            : typeof obj.reasoning === 'string'
                ? obj.reasoning
                : typeof obj.text === 'string'
                    ? obj.text
                    : typeof obj.delta === 'string'
                        ? obj.delta
                        : undefined;
        if (r)
            out.reasoningDelta = r;
        return out;
    }
    // Assistant message wrapper (e.g. { type: 'assistant', message: { content: [...] } })
    if (evtType === 'assistant' || evtType === 'message') {
        const content = obj.message?.content ?? obj.content;
        if (typeof content === 'string' && content) {
            out.textDelta = content;
        }
        else if (Array.isArray(content)) {
            let txt = '';
            let rsn = '';
            for (const block of content) {
                if (!block || typeof block !== 'object')
                    continue;
                const bt = String(block.type || '').toLowerCase();
                if (bt === 'thinking' || bt === 'thought' || bt === 'reasoning' || block.thought === true) {
                    rsn += String(block.thinking ?? block.text ?? '');
                }
                else if (typeof block.text === 'string') {
                    txt += block.text;
                }
            }
            if (txt)
                out.textDelta = txt;
            if (rsn)
                out.reasoningDelta = rsn;
        }
        return out;
    }
    // Final result event
    if (evtType === 'result' || evtType === 'done' || evtType === 'final' || evtType === 'turn_complete') {
        out.isResult = true;
        // agy >= 1.5: {"event":"result","result":{"status":"SUCCESS","response":"...","usage":{...}}}
        if (obj.result && typeof obj.result === 'object') {
            const payload = obj.result;
            const status = String(payload.status || '').toUpperCase();
            if (status && status !== 'SUCCESS') {
                const errMsg = (typeof payload.error === 'string' ? payload.error : payload.error?.message) ||
                    (typeof payload.response === 'string' && payload.response) ||
                    `Antigravity CLI kết thúc với trạng thái ${status}`;
                out.errorMessage = String(errMsg);
                return out;
            }
            if (typeof payload.response === 'string')
                out.finalText = payload.response;
            return out;
        }
        const resText = typeof obj.result === 'string'
            ? obj.result
            : typeof obj.text === 'string'
                ? obj.text
                : typeof obj.response === 'string'
                    ? obj.response
                    : typeof obj.output === 'string'
                        ? obj.output
                        : undefined;
        if (resText)
            out.finalText = resText;
        return out;
    }
    // Fallback for objects carrying top-level text/result without explicit type
    if (typeof obj.text === 'string' && obj.text) {
        out.textDelta = obj.text;
        return out;
    }
    if (typeof obj.result === 'string' && obj.result) {
        out.isResult = true;
        out.finalText = obj.result;
        return out;
    }
    return Object.keys(out).length > 0 ? out : null;
}
/**
 * Kiểm tra trạng thái cài đặt & đăng nhập của `agy` CLI chính chủ.
 */
async function checkAgyCliStatus(options) {
    if (!options?.forceRefresh && !options?.execFileFn && options?.binaryPath === undefined) {
        if (cachedStatus && Date.now() < cachedStatus.expiresAt) {
            return cachedStatus.value;
        }
    }
    const bin = options?.binaryPath !== undefined ? options.binaryPath : resolveAgyBinaryPath();
    if (!bin) {
        const status = {
            installed: false,
            binaryPath: null,
            authenticated: false,
            models: [],
            qualifiedModels: [],
            message: 'Chưa tìm thấy binary Antigravity CLI (agy). Vui lòng cài đặt agy hoặc cấu hình AGY_BIN_PATH.',
            checkedAt: Date.now()
        };
        return status;
    }
    const runner = options?.execFileFn || child_process_1.execFile;
    const status = await new Promise((resolve) => {
        runner(bin, ['models'], { timeout: 8000, windowsHide: true }, (err, stdout, stderr) => {
            const combined = `${stdout || ''}\n${stderr || ''}`;
            const lower = combined.toLowerCase();
            const needsSignIn = lower.includes('please sign in') ||
                lower.includes('not signed in') ||
                lower.includes('unauthenticated') ||
                lower.includes('login required');
            if (err || needsSignIn) {
                resolve({
                    installed: true,
                    binaryPath: bin,
                    authenticated: false,
                    models: [...exports.DEFAULT_AGY_MODELS],
                    qualifiedModels: exports.DEFAULT_AGY_MODELS.map((m) => `agy::${m}`),
                    message: needsSignIn
                        ? 'Antigravity CLI (agy) đã cài đặt nhưng chưa đăng nhập. Hãy mở Terminal và chạy lệnh `agy` để đăng nhập tài khoản Google chính chủ.'
                        : `Không thể kiểm tra danh sách model từ agy CLI: ${(stderr || err?.message || 'Unknown error').trim().slice(0, 180)}`,
                    checkedAt: Date.now()
                });
                return;
            }
            // Trích xuất các tên model hợp lệ từ đầu ra `agy models`
            const parsedModels = [];
            for (const rawLine of String(stdout || '').split(/\r?\n/)) {
                const cleaned = rawLine.replace(/\x1b\[[0-9;]*m/g, '').trim();
                if (!cleaned)
                    continue;
                const m = cleaned.match(/\b((?:gemini|claude)-[a-z0-9._-]+)\b/i);
                if (m && m[1] && !parsedModels.includes(m[1])) {
                    parsedModels.push(m[1]);
                }
            }
            const finalModels = parsedModels.length > 0 ? parsedModels : [...exports.DEFAULT_AGY_MODELS];
            resolve({
                installed: true,
                binaryPath: bin,
                authenticated: true,
                models: finalModels,
                qualifiedModels: finalModels.map((m) => `agy::${m}`),
                message: `Antigravity CLI (agy) sẵn sàng (${finalModels.length} models chính chủ).`,
                checkedAt: Date.now()
            });
        });
    });
    if (!options?.execFileFn && options?.binaryPath === undefined) {
        cachedStatus = { value: status, expiresAt: Date.now() + STATUS_CACHE_TTL_MS };
    }
    return status;
}
function clearAgyStatusCacheForTesting() {
    cachedStatus = null;
}
/**
 * Thực thi 1 lượt hỏi-đáp chính chủ thông qua `agy --print --output-format stream-json`.
 * - Không qua shell (tránh command injection), gửi prompt qua stdin.
 * - Hỗ trợ streaming delta realtime + AbortSignal dọn sạch tiến trình con.
 */
async function runAgyCliCompletion(options) {
    const bin = options.binaryPath || resolveAgyBinaryPath();
    if (!bin) {
        const err = new Error('Không tìm thấy binary Antigravity CLI (agy) trên máy.');
        err.status = 503;
        throw err;
    }
    // agy >= 1.5: `--print` nhận prompt làm giá trị của cờ (--print=<prompt>).
    // Đặt --print sau các cờ khác để tránh nuốt nhầm cờ kế tiếp làm prompt.
    const args = ['--output-format', 'stream-json', '--disable-slash-commands'];
    if (options.model) {
        args.push('--model', options.model);
    }
    if (options.effort) {
        args.push('--effort', options.effort);
    }
    args.push(`--print=${options.prompt}`);
    const spawner = options.spawnFn || child_process_1.spawn;
    const timeoutMs = options.timeoutMs ?? 180_000;
    return new Promise((resolve, reject) => {
        let child;
        const childEnv = { ...process.env };
        if (options.rootDir) {
            childEnv.HOME = options.rootDir;
            if (process.platform === 'win32') {
                childEnv.USERPROFILE = options.rootDir;
                const driveMatch = options.rootDir.match(/^([a-zA-Z]:)(.*)$/);
                if (driveMatch) {
                    childEnv.HOMEDRIVE = driveMatch[1];
                    childEnv.HOMEPATH = driveMatch[2] || '\\';
                }
                childEnv.APPDATA = path_1.default.win32.join(options.rootDir, 'AppData', 'Roaming');
                childEnv.LOCALAPPDATA = path_1.default.win32.join(options.rootDir, 'AppData', 'Local');
            }
        }
        try {
            child = spawner(bin, args, {
                stdio: ['pipe', 'pipe', 'pipe'],
                shell: false,
                windowsHide: true,
                env: childEnv
            });
        }
        catch (spawnErr) {
            const err = new Error(`Không thể khởi chạy agy CLI: ${spawnErr?.message || spawnErr}`);
            err.status = 503;
            reject(err);
            return;
        }
        let settled = false;
        let stdoutBuffer = '';
        let stderrText = '';
        let fullText = '';
        let fullReasoning = '';
        let streamError = null;
        const usage = {
            promptTokens: 0,
            completionTokens: 0,
            totalTokens: 0
        };
        const killChild = () => {
            try {
                if (!child.killed) {
                    child.kill('SIGTERM');
                    setTimeout(() => {
                        try {
                            if (!child.killed)
                                child.kill('SIGKILL');
                        }
                        catch (_) { }
                    }, 1500).unref();
                }
            }
            catch (_) { }
        };
        const cleanup = () => {
            clearTimeout(timer);
            if (options.signal) {
                options.signal.removeEventListener('abort', onAbort);
            }
        };
        const finishError = (err) => {
            if (settled)
                return;
            settled = true;
            cleanup();
            killChild();
            reject(err);
        };
        const finishSuccess = () => {
            if (settled)
                return;
            settled = true;
            cleanup();
            if (usage.totalTokens === 0) {
                usage.promptTokens = usage.promptTokens || Math.max(1, Math.ceil(options.prompt.length / 4));
                usage.completionTokens = usage.completionTokens || Math.max(1, Math.ceil((fullText.length + fullReasoning.length) / 4));
                usage.totalTokens = usage.promptTokens + usage.completionTokens;
            }
            resolve({
                text: fullText,
                reasoning: fullReasoning,
                usage,
                model: options.model
            });
        };
        const onAbort = () => {
            const err = new Error('Client đã ngắt kết nối khi đang chạy Antigravity CLI.');
            err.status = 499;
            finishError(err);
        };
        if (options.signal) {
            if (options.signal.aborted) {
                onAbort();
                return;
            }
            options.signal.addEventListener('abort', onAbort, { once: true });
        }
        const timer = setTimeout(() => {
            const err = new Error(`Antigravity CLI (agy) quá thời gian phản hồi (${Math.round(timeoutMs / 1000)}s).`);
            err.status = 504;
            finishError(err);
        }, timeoutMs);
        if (typeof timer.unref === 'function')
            timer.unref();
        const processLine = (line) => {
            const parsed = parseAgyStreamJsonLine(line);
            if (!parsed)
                return;
            if (parsed.usage) {
                if (parsed.usage.promptTokens)
                    usage.promptTokens = parsed.usage.promptTokens;
                if (parsed.usage.completionTokens)
                    usage.completionTokens = parsed.usage.completionTokens;
                if (parsed.usage.totalTokens)
                    usage.totalTokens = parsed.usage.totalTokens;
            }
            if (parsed.errorMessage) {
                streamError = parsed.errorMessage;
                return;
            }
            if (parsed.reasoningDelta) {
                fullReasoning += parsed.reasoningDelta;
                options.onReasoningDelta?.(parsed.reasoningDelta);
            }
            if (parsed.textDelta) {
                fullText += parsed.textDelta;
                options.onTextDelta?.(parsed.textDelta);
            }
            if (parsed.isResult && parsed.finalText) {
                if (!fullText) {
                    fullText = parsed.finalText;
                    options.onTextDelta?.(parsed.finalText);
                }
                else if (parsed.finalText.startsWith(fullText) && parsed.finalText.length > fullText.length) {
                    const remainder = parsed.finalText.slice(fullText.length);
                    fullText = parsed.finalText;
                    options.onTextDelta?.(remainder);
                }
            }
        };
        child.stdout?.on('data', (chunk) => {
            stdoutBuffer += chunk.toString();
            const lines = stdoutBuffer.split('\n');
            stdoutBuffer = lines.pop() || '';
            for (const line of lines) {
                processLine(line);
            }
        });
        child.stderr?.on('data', (chunk) => {
            stderrText += chunk.toString();
        });
        child.on('error', (err) => {
            const wrapped = new Error(`Lỗi tiến trình agy CLI: ${err?.message || err}`);
            wrapped.status = 502;
            finishError(wrapped);
        });
        child.on('close', (code) => {
            if (stdoutBuffer.trim()) {
                processLine(stdoutBuffer);
                stdoutBuffer = '';
            }
            const combinedErr = `${streamError || ''}\n${stderrText}`.trim();
            const lowerErr = combinedErr.toLowerCase();
            if (lowerErr.includes('please sign in') ||
                lowerErr.includes('not signed in') ||
                lowerErr.includes('unauthenticated')) {
                const err = new Error('Antigravity CLI (agy) chưa đăng nhập tài khoản Google. Vui lòng mở Terminal chạy lệnh `agy` để đăng nhập chính chủ.');
                err.status = 401;
                finishError(err);
                return;
            }
            if (streamError) {
                const err = new Error(`Antigravity CLI lỗi: ${streamError}`);
                err.status = 502;
                finishError(err);
                return;
            }
            if (code !== 0 && !fullText) {
                const err = new Error(`Antigravity CLI kết thúc với mã lỗi ${code}: ${stderrText.trim().slice(0, 300) || 'Không có phản hồi'}`);
                err.status = 502;
                finishError(err);
                return;
            }
            finishSuccess();
        });
        try {
            child.stdin?.end();
        }
        catch (_) { }
    });
}
