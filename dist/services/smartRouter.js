"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SmartRouter = void 0;
class SmartRouter {
    static traces = [];
    static MAX_TRACES = 100;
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
    // Bộ từ điển nhận diện theo cụm ý định (Intent Clusters)
    static CODE_PATTERNS = [
        /```[\s\S]*?```/,
        /\b(function|class|interface|import|export|const|let|var|return|def|fn|async|await|struct|enum|impl|pub|type|typedef)\b/,
        /\b(algorithm|refactor|optimize|architecture|database|mutex|deadlock|concurrency|race condition|memory leak|pointer|polymorphism|unit test|benchmark|stacktrace|syntaxerror|typeerror|uncaught|exception|panic)\b/i,
        /\b(lập trình|thuật toán|tối ưu|kiến trúc|cơ sở dữ liệu|bộ nhớ|sửa lỗi|bắt lỗi|ngoại lệ|hàm|lớp|đối tượng|phân tích lỗi|sửa bug|refactor|viết test|kiểm thử|code|debug|sửa code|viết code)\b/i
    ];
    static REASONING_PLANNING_PATTERNS = [
        /\b(reasoning|step[- ]by[- ]step|prove|proof|deduce|derivation|analyze deeply|chain of thought|root cause|tradeoff|architect|architecture|design pattern)\b/i,
        /\b(suy luận|chứng minh|từng bước|phân tích logic|phân tích sâu|tại sao|nguyên nhân gốc|giải thích chi tiết|đánh giá rủi ro|so sánh|ưu nhược điểm|kế hoạch|phân tích dự án|lên kế hoạch|độ chính xác|chính xác cao|logic cao|thiết kế hệ thống)\b/i
    ];
    static isSmartModel(modelName) {
        const m = modelName.toLowerCase();
        return (m.includes('neon') ||
            m.includes('hydrogen') ||
            m.includes('carbon') ||
            m.includes('argon') ||
            m.includes('pro') ||
            m.includes('sonnet') ||
            m.includes('opus') ||
            m.includes('r1') ||
            m.includes('reasoning') ||
            m.includes('thinking') ||
            m.includes('o1') ||
            m.includes('o3') ||
            m.includes('claude'));
    }
    static isFastModel(modelName) {
        const m = modelName.toLowerCase();
        // Tránh nhầm lẫn 'gemini' chứa 'mini'
        return (m.includes('flash') ||
            m.includes('haiku') ||
            m.includes('nano') ||
            m.includes('turbo') ||
            /\bmini\b/.test(m) ||
            m.endsWith('-mini'));
    }
    static calculateComplexity(messages, tools) {
        let score = 0;
        const reasons = [];
        // 1. Trích xuất nội dung tin nhắn cuối cùng của User (và tin nhắn cuối cùng trong mảng để bắt kết quả tool lỗi nếu có)
        let lastUserText = '';
        if (Array.isArray(messages)) {
            for (let i = messages.length - 1; i >= 0; i--) {
                const msg = messages[i];
                if (!msg)
                    continue;
                const role = msg.role || '';
                if (role === 'user') {
                    if (typeof msg.content === 'string') {
                        lastUserText = msg.content;
                    }
                    else if (Array.isArray(msg.content)) {
                        lastUserText = msg.content.map((p) => p?.text || '').join('\n');
                    }
                    else if (Array.isArray(msg.parts)) {
                        lastUserText = msg.parts.map((p) => p?.text || '').join('\n');
                    }
                    break;
                }
            }
        }
        // Nếu tin nhắn có wrapper "[Discussion: ...]" của phòng chat, chỉ lấy phần sau "New messages in this thread" để không chấm điểm nhầm System Prompt
        let targetText = lastUserText;
        const threadMarker = 'New messages in this thread since your last turn';
        const markerIdx = targetText.indexOf(threadMarker);
        if (markerIdx >= 0) {
            targetText = targetText.slice(markerIdx);
        }
        if (targetText) {
            let codeMatches = 0;
            for (const pattern of this.CODE_PATTERNS) {
                if (pattern.test(targetText)) {
                    codeMatches++;
                }
            }
            let planMatches = 0;
            for (const pattern of this.REASONING_PLANNING_PATTERNS) {
                if (pattern.test(targetText)) {
                    planMatches++;
                }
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
            // Đánh giá thêm nếu tin nhắn gần đây có chứa kết quả gọi Tool hoặc block code
            if (Array.isArray(messages) && messages.length > 2) {
                const recentMessages = messages.slice(-4);
                const hasToolActivity = recentMessages.some((m) => m && (m.role === 'tool' || (m.role === 'assistant' && m.tool_calls)));
                if (hasToolActivity && (codeMatches > 0 || planMatches > 0)) {
                    score += 15;
                    reasons.push('Đang trong quy trình thực thi Tool/Code liên hoàn');
                }
            }
            if (targetText.length > 2000) {
                score += 25;
                reasons.push(`Yêu cầu dài (${targetText.length} ký tự)`);
            }
            else if (targetText.length > 700) {
                score += 15;
            }
        }
        // 2. Chỉ cộng điểm Tools khi bản thân yêu cầu đã có dấu hiệu kỹ thuật hoặc suy luận
        if (tools && tools.length > 0 && score >= 20) {
            score += 15;
            reasons.push(`${tools.length} Tools tích hợp`);
        }
        // Ngưỡng phân loại thông minh: score >= 35 là tác vụ phức tạp cần model reasoning/code cao cấp
        const isComplex = score >= 35;
        return {
            isComplex,
            score,
            reason: reasons.length > 0 ? reasons.join(' + ') : (isComplex ? 'Độ phức tạp cao' : 'Tác vụ nhanh / điều phối')
        };
    }
    static getSmartTierScore(modelName) {
        const m = modelName.toLowerCase();
        if (m.includes('neon-high') || m.includes('hydrogen-high') || m.includes('sonnet-5-5-high') || m.includes('3-7-sonnet'))
            return 105;
        if (m.includes('neon') || m.includes('hydrogen') || m.includes('carbon') || m.includes('argon-high') || m.includes('thinking'))
            return 95;
        if (m.includes('argon') || m.includes('opus') || m.includes('r1'))
            return 90;
        if (m.includes('pro') || m.includes('sonnet') || m.includes('o1') || m.includes('o3') || m.includes('ernie-5') || m.includes('deepseek-r1') || m.includes('qwen-max'))
            return 80;
        return 50;
    }
    static getFastTierScore(modelName) {
        const m = modelName.toLowerCase();
        if (m === 'gemini-3-flash' || m.includes('3.8-flash-high') || m.includes('3.8-flash'))
            return 100;
        if (m.includes('3.5-flash') || m.includes('2.5-flash'))
            return 95;
        if (m.includes('flash') || m.includes('haiku') || m.includes('mini') || m.includes('turbo') || m.includes('ernie-speed') || m.includes('preview:free'))
            return 85;
        return 50;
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
        // Sắp xếp smartModels (Claude Sonnet 5.5 High -> Argon High) và fastModels (3.8 Flash High -> 2.5 Flash)
        smartModels.sort((a, b) => this.getSmartTierScore(b) - this.getSmartTierScore(a));
        fastModels.sort((a, b) => this.getFastTierScore(b) - this.getFastTierScore(a));
        if (isComplex) {
            // Ưu tiên mô hình thông minh & chất lượng cao trước, các mô hình nhanh chỉ đóng vai trò dự phòng sau cùng
            return [...smartModels, ...neutralModels, ...fastModels];
        }
        else {
            // Ưu tiên mô hình Flash tốc độ cao (~1-2s) trước
            return [...fastModels, ...neutralModels, ...smartModels];
        }
    }
}
exports.SmartRouter = SmartRouter;
