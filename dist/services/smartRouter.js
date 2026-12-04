"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SmartRouter = void 0;
class SmartRouter {
    static traces = [];
    static MAX_TRACES = 100;
    static modelMetrics = new Map();
    static METRIC_TTL_MS = 15 * 60 * 1000;
    static recordTrace(trace) {
        const id = `srt_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
        const fullTrace = {
            ...trace,
            id,
            timestamp: Date.now()
        };
        this.traces.unshift(fullTrace);
        if (this.traces.length > this.MAX_TRACES) {
            this.traces.pop();
        }
        return id;
    }
    static updateTrace(id, updates) {
        const trace = this.traces.find((t) => t.id === id);
        if (trace) {
            Object.assign(trace, updates);
        }
    }
    static getTraces(limit = 50) {
        return this.traces.slice(0, limit);
    }
    static clearTraces() {
        this.traces = [];
    }
    static recordModelOutcome(modelName, latencyMs, ok) {
        if (!modelName)
            return;
        const key = modelName.toLowerCase().trim();
        const now = Date.now();
        const prev = this.modelMetrics.get(key) || {
            ewmaLatencyMs: 0,
            consecutiveErrors: 0,
            totalSuccess: 0,
            totalErrors: 0,
            lastUpdated: now
        };
        if (ok) {
            const clampedLatency = Math.max(50, Math.min(latencyMs || 1000, 60000));
            prev.ewmaLatencyMs = prev.ewmaLatencyMs > 0
                ? Math.round(0.35 * clampedLatency + 0.65 * prev.ewmaLatencyMs)
                : clampedLatency;
            prev.consecutiveErrors = 0;
            prev.totalSuccess += 1;
        }
        else {
            prev.consecutiveErrors += 1;
            prev.totalErrors += 1;
        }
        prev.lastUpdated = now;
        this.modelMetrics.set(key, prev);
    }
    static getModelMetrics() {
        const result = {};
        for (const [k, v] of this.modelMetrics.entries()) {
            result[k] = { ...v };
        }
        return result;
    }
    static clearMetrics() {
        this.modelMetrics.clear();
    }
    static getModelLatencyAdjustment(modelName) {
        const key = modelName.toLowerCase().trim();
        const metric = this.modelMetrics.get(key);
        if (!metric)
            return 0;
        if (Date.now() - metric.lastUpdated > this.METRIC_TTL_MS)
            return 0;
        let adj = 0;
        if (metric.consecutiveErrors >= 2)
            adj -= 45;
        else if (metric.consecutiveErrors === 1)
            adj -= 18;
        if (metric.ewmaLatencyMs > 0) {
            if (metric.ewmaLatencyMs <= 1500)
                adj += 10;
            else if (metric.ewmaLatencyMs <= 3000)
                adj += 5;
            else if (metric.ewmaLatencyMs >= 15000)
                adj -= 20;
            else if (metric.ewmaLatencyMs >= 8000)
                adj -= 10;
        }
        return adj;
    }
    // Bộ từ điển nhận diện theo cụm ý định (Intent Clusters)
    static CODE_PATTERNS = [
        /```[\s\S]*?```/,
        /\b(function|class|interface|import|export|const|let|var|return|def|fn|async|await|struct|enum|impl|pub|type|typedef)\b/,
        /\b(algorithm|refactor|optimize|architecture|database|schema|migration|sql|query|mutex|deadlock|concurrency|race condition|memory leak|pointer|polymorphism|unit test|benchmark|stacktrace|syntaxerror|typeerror|uncaught|exception|panic|docker|kubernetes|ci\/cd|webhook|oauth|jwt|encryption|xss|csrf)\b/i,
        /\b(lập trình|thuật toán|tối ưu|kiến trúc|cơ sở dữ liệu|bộ nhớ|sửa lỗi|bắt lỗi|ngoại lệ|hàm|lớp|đối tượng|phân tích lỗi|sửa bug|refactor|viết test|kiểm thử|debug|sửa code|viết code|giảm độ trễ|bảo mật|tích hợp api)\b/i
    ];
    static REASONING_PLANNING_PATTERNS = [
        /\b(reasoning|step[- ]by[- ]step|prove|proof|deduce|derivation|analyze deeply|chain of thought|root cause|tradeoff|trade-off|architect|architecture|design pattern|audit|system design|performance bottleneck)\b/i,
        /\b(suy luận|chứng minh|từng bước|phân tích logic|phân tích sâu|tại sao|nguyên nhân gốc|giải thích chi tiết|đánh giá rủi ro|so sánh|ưu nhược điểm|kế hoạch|phân tích dự án|lên kế hoạch|độ chính xác|chính xác cao|logic cao|thiết kế hệ thống|kiểm tra lỗi toàn bộ|tìm giải pháp)\b/i
    ];
    static FOLLOWUP_ACTION_PATTERN = /^(ok|oke|okay|được|tiếp|tiếp tục|làm tiếp|sửa đi|fix đi|fix luôn|triển khai|chạy đi|làm đi|apply|continue|proceed|go ahead|yes|do it)\b/i;
    static isSmartModel(modelName) {
        const raw = (modelName || '').includes('::') ? modelName.slice(modelName.indexOf('::') + 2) : modelName;
        const m = raw.toLowerCase();
        return (m.includes('neon') ||
            m.includes('hydrogen') ||
            m.includes('carbon') ||
            m.includes('argon') ||
            m.includes('pro') ||
            m.includes('sonnet') ||
            m.includes('opus') ||
            m.includes('r1') ||
            m.includes('v3') ||
            m.includes('deepseek-chat') ||
            m.includes('reasoner') ||
            m.includes('reasoning') ||
            m.includes('thinking') ||
            m.includes('o1') ||
            m.includes('o3') ||
            m.includes('claude') ||
            m.includes('codestral') ||
            m.includes('mistral-large') ||
            m.includes('glm-4-plus') ||
            m.includes('kimi-k3') ||
            m.includes('nemotron-3-ultra') ||
            m.includes('nemotron-ultra') ||
            m.includes('nemotron-3.5-super') ||
            m.includes('particle-1') ||
            m.includes('gemma-4-31b') ||
            m.includes('550b') ||
            m.includes('253b') ||
            m.includes('70b') ||
            m.includes('32b') ||
            m === 'gpt-4o' ||
            m.endsWith('/gpt-4o'));
    }
    static isFastModel(modelName) {
        const raw = (modelName || '').includes('::') ? modelName.slice(modelName.indexOf('::') + 2) : modelName;
        const m = raw.toLowerCase();
        // Tránh nhầm lẫn 'gemini' chứa 'mini'
        return (m.includes('flash') ||
            m.includes('lightning') ||
            m.includes('haiku') ||
            m.includes('nano') ||
            m.includes('turbo') ||
            m.includes('lite') ||
            m.includes('small') ||
            m.includes('8b') ||
            /\bmini\b/.test(m) ||
            m.endsWith('-mini'));
    }
    static extractMessageText(msg) {
        if (!msg)
            return '';
        if (typeof msg.content === 'string')
            return msg.content;
        if (Array.isArray(msg.content))
            return msg.content.map((p) => p?.text || '').join('\n');
        if (Array.isArray(msg.parts))
            return msg.parts.map((p) => p?.text || '').join('\n');
        return '';
    }
    static calculateComplexity(messages, tools) {
        let score = 0;
        const reasons = [];
        let lastUserText = '';
        let lastUserIdx = -1;
        if (Array.isArray(messages)) {
            for (let i = messages.length - 1; i >= 0; i--) {
                const msg = messages[i];
                if (!msg)
                    continue;
                if ((msg.role || '') === 'user') {
                    lastUserText = this.extractMessageText(msg);
                    lastUserIdx = i;
                    break;
                }
            }
        }
        // Nếu tin nhắn có wrapper "[Discussion: ...]" của phòng chat, chỉ lấy phần sau "New messages in this thread"
        let targetText = lastUserText.trim();
        const threadMarker = 'New messages in this thread since your last turn';
        const markerIdx = targetText.indexOf(threadMarker);
        if (markerIdx >= 0) {
            targetText = targetText.slice(markerIdx).trim();
        }
        let codeMatches = 0;
        let planMatches = 0;
        if (targetText) {
            for (const pattern of this.CODE_PATTERNS) {
                if (pattern.test(targetText))
                    codeMatches++;
            }
            for (const pattern of this.REASONING_PLANNING_PATTERNS) {
                if (pattern.test(targetText))
                    planMatches++;
            }
            if (planMatches > 0 && codeMatches > 0) {
                score += 55;
                reasons.push('Yêu cầu Phân tích dự án / Kế hoạch & Code logic cao');
            }
            else if (planMatches > 0) {
                score += 40;
                reasons.push('Chứa mẫu Suy luận logic / Lập kế hoạch sâu');
            }
            else if (codeMatches >= 2) {
                score += 45;
                reasons.push('Chứa mẫu logic & code nâng cao');
            }
            else if (codeMatches === 1) {
                score += 25;
                reasons.push('Chứa từ khóa kỹ thuật');
            }
            // Context-Aware Multi-Turn: Nếu user nhắn câu tiếp nối ngắn ("ok", "sửa đi", "làm tiếp") trong luồng code/tool
            if (score < 35 && targetText.length < 70 && Array.isArray(messages) && lastUserIdx > 0) {
                const prevWindow = messages.slice(Math.max(0, lastUserIdx - 4), lastUserIdx);
                const hadComplexContext = prevWindow.some((m) => {
                    if (!m)
                        return false;
                    if (m.role === 'tool' || (m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length > 0)) {
                        return true;
                    }
                    const txt = this.extractMessageText(m);
                    return /```[\s\S]*?```/.test(txt) || this.REASONING_PLANNING_PATTERNS.some((p) => p.test(txt));
                });
                if (hadComplexContext && this.FOLLOWUP_ACTION_PATTERN.test(targetText)) {
                    score += 35;
                    reasons.push('Tiếp nối ngữ cảnh code/tool từ lượt trước');
                }
            }
            // Đánh giá thêm nếu đang trong vòng lặp thực thi Tool liên hoàn
            if (Array.isArray(messages) && messages.length > 2) {
                const recentMessages = messages.slice(-6);
                const toolActivityCount = recentMessages.filter((m) => m && (m.role === 'tool' || (m.role === 'assistant' && m.tool_calls))).length;
                if (toolActivityCount >= 3 && (codeMatches > 0 || planMatches > 0)) {
                    score += 15;
                    reasons.push('Chuỗi thực thi Tool/Code liên hoàn');
                }
            }
            if (targetText.length > 2000) {
                score += 25;
                reasons.push(`Yêu cầu dài (${targetText.length} ký tự)`);
            }
            else if (targetText.length > 700) {
                score += 15;
                reasons.push('Yêu cầu chi tiết (>700 ký tự)');
            }
        }
        // Chỉ cộng điểm Tools khi yêu cầu thực sự có độ phức tạp kỹ thuật (tránh đẩy nhầm câu ngắn có 1 từ khóa lên model nặng)
        if (tools && tools.length > 0 && score >= 25 && (targetText.length >= 80 || codeMatches >= 2 || planMatches > 0)) {
            score += 15;
            reasons.push(`${tools.length} Tools tích hợp`);
        }
        const isComplex = score >= 35;
        return {
            isComplex,
            score,
            reason: reasons.length > 0 ? reasons.join(' + ') : (isComplex ? 'Độ phức tạp cao' : 'Tác vụ nhanh / điều phối')
        };
    }
    static getSmartTierScore(modelName) {
        const raw = (modelName || '').includes('::') ? modelName.slice(modelName.indexOf('::') + 2) : modelName;
        const m = raw.toLowerCase();
        let base = 50;
        // Ưu tiên Gemini 4 Neon / Hydrogen (hạn mức Google 92.5%, ổn định) trên Claude (dễ bị 429 third-party quota)
        if (m.includes('neon-high'))
            base = 115;
        else if (m.includes('hydrogen-high'))
            base = 110;
        else if (m.includes('carbon-high') || m.includes('neon-medium'))
            base = 105;
        else if (m.includes('neon') || m.includes('hydrogen') || m.includes('carbon'))
            base = 100;
        else if (m.includes('sonnet-5-5-high') || m.includes('3-7-sonnet') || m.includes('claude-sonnet-4') || m.includes('claude-3.7-sonnet') || m.includes('kimi-k3'))
            base = 95;
        else if (m.includes('gemini-2.5-pro') || m.includes('argon-high') || m.includes('thinking') || m.includes('opus') || m.includes('r1') || m.includes('reasoner') || m.includes('nemotron-3-ultra') || m.includes('nemotron-ultra') || m.includes('particle-1'))
            base = 92;
        else if (m.includes('pro') || m.includes('sonnet') || m.includes('o1') || m.includes('o3') || m.includes('ernie-5') || m.includes('deepseek-v3') || m.includes('deepseek-chat') || m.includes('qwen-max') || m.includes('gpt-4o') || m.includes('nemotron-3.5-super') || m.includes('gemma-4-31b'))
            base = 82;
        return base + this.getModelLatencyAdjustment(modelName);
    }
    static getFastTierScore(modelName) {
        const raw = (modelName || '').includes('::') ? modelName.slice(modelName.indexOf('::') + 2) : modelName;
        const m = raw.toLowerCase();
        let base = 50;
        if (m === 'gemini-3-flash')
            base = 110;
        else if (m.includes('3.5-flash-lite') || m.includes('3.5-flash'))
            base = 105;
        else if (m.includes('2.5-flash-lite'))
            base = 98;
        else if (m.includes('2.5-flash'))
            base = 95;
        else if (m.includes('flash') || m.includes('haiku') || m.includes('mini') || m.includes('turbo') || m.includes('ernie-speed') || m.includes('preview:free'))
            base = 85;
        return base + this.getModelLatencyAdjustment(modelName);
    }
    static prioritizeModels(models, isComplex) {
        if (!models || models.length === 0)
            return [];
        const smartModels = [];
        const fastModels = [];
        const neutralModels = [];
        for (const m of models) {
            if (this.isFastModel(m)) {
                fastModels.push(m);
            }
            else if (this.isSmartModel(m)) {
                smartModels.push(m);
            }
            else {
                neutralModels.push(m);
            }
        }
        smartModels.sort((a, b) => this.getSmartTierScore(b) - this.getSmartTierScore(a));
        fastModels.sort((a, b) => this.getFastTierScore(b) - this.getFastTierScore(a));
        if (isComplex) {
            return [...smartModels, ...neutralModels, ...fastModels];
        }
        else {
            return [...fastModels, ...neutralModels, ...smartModels];
        }
    }
}
exports.SmartRouter = SmartRouter;
