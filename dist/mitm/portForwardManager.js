"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.PortForwardManager = void 0;
const os = __importStar(require("os"));
class PortForwardManager {
    /**
     * Sinh lệnh cấu hình port forwarding (chuyển hướng cổng srcPort -> targetPort)
     * tương ứng với từng hệ điều hành.
     *
     * @param srcPort Cổng nguồn (mặc định 443 - HTTPS chuẩn)
     * @param targetPort Cổng đích (mặc định 8443 - MITM Server)
     * @param platformOverride Tùy chọn override platform (phục vụ unit test)
     */
    static getEnableCommand(srcPort = 443, targetPort = 8443, platformOverride) {
        const platform = platformOverride || os.platform();
        if (platform === 'darwin') {
            // macOS Packet Filter (PF):
            // Bắt buộc nạp /etc/pf.conf để rdr-anchor "com.apple/*" hoạt động,
            // bật IPv4 + IPv6 forwarding và chuyển hướng cả 127.0.0.1 lẫn ::1 (tránh bỏ lọt lưu lượng IPv6 của Antigravity/Go).
            const pfRules = [
                `rdr pass on lo0 inet proto tcp from any to 127.0.0.1 port ${srcPort} -> 127.0.0.1 port ${targetPort}`,
                `rdr pass on lo0 inet6 proto tcp from any to ::1 port ${srcPort} -> ::1 port ${targetPort}`
            ].join('\\n');
            return [
                'sudo sysctl -w net.inet.ip.forwarding=1',
                '(sudo sysctl -w net.inet6.ip6.forwarding=1 2>/dev/null || true)',
                '(sudo pfctl -ef /etc/pf.conf 2>/dev/null || sudo pfctl -e 2>/dev/null || true)',
                `printf '${pfRules}\\n' | sudo pfctl -a com.apple/switchgoogle -f -`
            ].join(' && ');
        }
        if (platform === 'win32') {
            // Windows: Đảm bảo dịch vụ iphlpsvc đang chạy, xóa rule cũ rồi thêm netsh interface portproxy cho cả IPv4 và IPv6 trong 1 lần UAC
            const inner = `Start-Service iphlpsvc -ErrorAction SilentlyContinue; netsh interface portproxy delete v4tov4 listenport=${srcPort} listenaddress=127.0.0.1; netsh interface portproxy add v4tov4 listenport=${srcPort} listenaddress=127.0.0.1 connectport=${targetPort} connectaddress=127.0.0.1; netsh interface portproxy delete v6tov6 listenport=${srcPort} listenaddress=::1; netsh interface portproxy add v6tov6 listenport=${srcPort} listenaddress=::1 connectport=${targetPort} connectaddress=::1`;
            return `powershell -NoProfile -Command "Start-Process powershell -Verb RunAs -ArgumentList '-NoProfile', '-Command', '${inner}'"`;
        }
        // Linux: Sử dụng iptables + ip6tables NAT redirect cho loopback (PREROUTING + OUTPUT)
        return [
            'sudo sysctl -w net.ipv4.ip_forward=1',
            `sudo iptables -t nat -A PREROUTING -p tcp -d 127.0.0.1 --dport ${srcPort} -j REDIRECT --to-ports ${targetPort}`,
            `sudo iptables -t nat -A OUTPUT -p tcp -o lo -d 127.0.0.1 --dport ${srcPort} -j REDIRECT --to-ports ${targetPort}`,
            `(sudo ip6tables -t nat -A PREROUTING -p tcp -d ::1 --dport ${srcPort} -j REDIRECT --to-ports ${targetPort} 2>/dev/null || true)`,
            `(sudo ip6tables -t nat -A OUTPUT -p tcp -o lo -d ::1 --dport ${srcPort} -j REDIRECT --to-ports ${targetPort} 2>/dev/null || true)`
        ].join(' && ');
    }
    static getWindowsDisableScript(srcPort = 443) {
        return `netsh interface portproxy delete v4tov4 listenport=${srcPort} listenaddress=127.0.0.1; netsh interface portproxy delete v6tov6 listenport=${srcPort} listenaddress=::1`;
    }
    /**
     * Sinh lệnh hủy cấu hình (Rollback) port forwarding.
     *
     * @param srcPort Cổng nguồn (mặc định 443)
     * @param targetPort Cổng đích (mặc định 8443)
     * @param platformOverride Tùy chọn override platform (phục vụ unit test)
     */
    static getDisableCommand(srcPort = 443, targetPort = 8443, platformOverride) {
        const platform = platformOverride || os.platform();
        if (platform === 'darwin') {
            // macOS: Xả sạch toàn bộ rule trong anchor com.apple/switchgoogle mà không ảnh hưởng rule hệ thống
            return 'sudo pfctl -a com.apple/switchgoogle -F all';
        }
        if (platform === 'win32') {
            // Windows: Gộp xóa cả v4tov4 và v6tov6 trong 1 lần nâng quyền UAC duy nhất
            return `powershell -NoProfile -Command "Start-Process powershell -Verb RunAs -ArgumentList '-NoProfile', '-Command', '${this.getWindowsDisableScript(srcPort)}'"`;
        }
        // Linux: Xóa các rule redirect tương ứng
        return [
            `sudo iptables -t nat -D PREROUTING -p tcp -d 127.0.0.1 --dport ${srcPort} -j REDIRECT --to-ports ${targetPort} 2>/dev/null || true`,
            `sudo iptables -t nat -D OUTPUT -p tcp -o lo -d 127.0.0.1 --dport ${srcPort} -j REDIRECT --to-ports ${targetPort} 2>/dev/null || true`,
            `sudo ip6tables -t nat -D PREROUTING -p tcp -d ::1 --dport ${srcPort} -j REDIRECT --to-ports ${targetPort} 2>/dev/null || true`,
            `sudo ip6tables -t nat -D OUTPUT -p tcp -o lo -d ::1 --dport ${srcPort} -j REDIRECT --to-ports ${targetPort} 2>/dev/null || true`
        ].join('; ');
    }
}
exports.PortForwardManager = PortForwardManager;
