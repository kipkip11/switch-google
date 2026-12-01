import { ProfileStorage, GoogleProfile, ProfileType, TokenData, VirtualApiKey, ModelCombo } from '../auth/storage';
import { GoogleOAuthHandler } from '../auth/oauth';

export interface ProfileSummary {
  name: string;
  email: string;
  type: ProfileType;
  isActive: boolean;
  isExpired: boolean;
  expiresAt: string;
  isBlockedAntigravity?: boolean;
  planTier?: string;
  planExpiresAt?: string;
  tokens?: TokenData;
  createdAt: string;
}

export class ProfileManager {
  private storage: ProfileStorage;
  private oauthHandler: GoogleOAuthHandler;

  constructor(storage?: ProfileStorage) {
    this.storage = storage || new ProfileStorage();
    this.oauthHandler = new GoogleOAuthHandler();
  }

  public getStorage(): ProfileStorage {
    return this.storage;
  }

  public getApiKeys(): VirtualApiKey[] {
    return this.storage.getApiKeys();
  }

  public createApiKey(name: string): VirtualApiKey {
    return this.storage.createApiKey(name);
  }

  public deleteApiKey(id: string): boolean {
    return this.storage.deleteApiKey(id);
  }

  public touchApiKey(key: string): void {
    this.storage.touchApiKey(key);
  }

  public getCombos(): ModelCombo[] {
    return this.storage.getCombos();
  }

  public createCombo(name: string, strategy: 'fallback' | 'round-robin' | 'smart-routing', models: string[]): ModelCombo {
    return this.storage.createCombo(name, strategy, models);
  }

  public updateCombo(id: string, updates: { name?: string; strategy?: 'fallback' | 'round-robin' | 'smart-routing'; models?: string[] }): ModelCombo | null {
    return this.storage.updateCombo(id, updates);
  }

  public addModelToCombo(comboId: string, model: string): ModelCombo | null {
    return this.storage.addModelToCombo(comboId, model);
  }

  public removeModelFromCombo(comboId: string, model: string): ModelCombo | null {
    return this.storage.removeModelFromCombo(comboId, model);
  }

  public deleteCombo(id: string): boolean {
    return this.storage.deleteCombo(id);
  }

  public setActiveModelInCombo(comboId: string, model: string): ModelCombo | null {
    return this.storage.setActiveModelInCombo(comboId, model);
  }

  public setSystemActiveCombo(comboId: string, active = true): ModelCombo | null {
    return this.storage.setSystemActiveCombo(comboId, active);
  }

  public getActiveSystemCombo(): ModelCombo | null {
    return this.storage.getActiveSystemCombo();
  }

  public getDirectLinkModel(): string {
    try {
      const val = this.storage.getSqlite().getSetting('direct_link_model', 'ide-default');
      return val && val.trim() ? val.trim() : 'ide-default';
    } catch (_) {
      return 'ide-default';
    }
  }

  public setDirectLinkModel(model: string): string {
    const normalized = model && model.trim() ? model.trim() : 'ide-default';
    try {
      this.storage.getSqlite().setSetting('direct_link_model', normalized);
    } catch (_) {}
    return normalized;
  }

  public listProfiles(): ProfileSummary[] {
    const data = this.storage.load();
    const result: ProfileSummary[] = [];

    for (const [name, prof] of Object.entries(data.profiles)) {
      const type: ProfileType = prof.type || (prof.apiKey ? 'api_key' : 'oauth');
      let isExpired = false;
      let expiresAt = 'Không hết hạn';

      if (type === 'api_key') {
        expiresAt = 'API Key Vĩnh Viễn';
      } else if (prof.tokens.expiry_date) {
        isExpired = prof.tokens.expiry_date <= Date.now();
        expiresAt = new Date(prof.tokens.expiry_date).toLocaleString();
      }

      result.push({
        name,
        email: prof.email,
        type,
        isActive: data.activeProfile === name,
        isExpired,
        expiresAt,
        isBlockedAntigravity: prof.isBlockedAntigravity || false,
        planTier: prof.planTier,
        planExpiresAt: prof.planExpiresAt,
        tokens: prof.tokens,
        createdAt: new Date(prof.createdAt).toLocaleString()
      });
    }

    return result;
  }

  public getActiveProfileName(): string | null {
    const data = this.storage.load();
    return data.activeProfile;
  }

  public setActiveProfile(name: string): void {
    const data = this.storage.load();
    if (name.startsWith('ext:')) {
      // External Provider Port
      data.activeProfile = name;
      this.storage.save(data);
      return;
    }
    if (!data.profiles[name]) {
      throw new Error(`Profile '${name}' không tồn tại trong danh sách.`);
    }
    data.activeProfile = name;
    this.storage.save(data);
    try {
      this.exportActiveSessionToAntigravityKeychain();
    } catch (_) {}
  }

  public getRawProfile(name: string): GoogleProfile | null {
    const data = this.storage.load();
    return data.profiles[name] || null;
  }

  public setBlockedAntigravity(profileName: string, blocked: boolean): void {
    const data = this.storage.load();
    const prof = data.profiles[profileName];
    if (prof) {
      prof.isBlockedAntigravity = blocked;
      prof.updatedAt = Date.now();
      data.profiles[profileName] = prof;
      this.storage.save(data);
    }
  }

  public async checkAntigravityHealth(accessToken: string): Promise<{ ok: boolean; status: number; message?: string }> {
    try {
      const res = await fetch('https://daily-cloudcode-pa.googleapis.com/v1internal:generateContent', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'antigravity/cli/1.3.3 (aidev_client; os_type=darwin; arch=arm64; cl=996823801; auth_method=consumer)',
          'X-Goog-Api-Client': 'gl-go/1.22.0 gdcl/0.180.0',
          'Authorization': `Bearer ${accessToken}`
        },
        body: JSON.stringify({
          project: 'aicode-consumers',
          model: 'gemini-3.8-flash-high',
          userAgent: 'antigravity',
          request: {
            contents: [{ role: 'user', parts: [{ text: 'ping' }] }]
          }
        })
      });
      if (res.ok) {
        return { ok: true, status: 200 };
      }
      const text = await res.text();
      return { ok: false, status: res.status, message: text };
    } catch (err: any) {
      return { ok: false, status: 500, message: err.message };
    }
  }

  public upgradeOauthToWebSession(profileName: string, cookies: string, email?: string): GoogleProfile {
    const data = this.storage.load();
    const prof = data.profiles[profileName];
    if (!prof) {
      throw new Error(`Profile '${profileName}' không tồn tại.`);
    }
    const now = Date.now();
    prof.type = 'web_session';
    prof.cookies = cookies.trim();
    prof.isBlockedAntigravity = false;
    if (email && email.trim()) {
      prof.email = email.trim();
    }
    prof.updatedAt = now;
    data.profiles[profileName] = prof;
    this.storage.save(data);
    return prof;
  }

  public async loginAndSave(profileName?: string): Promise<GoogleProfile> {
    const data = this.storage.load();
    const { tokens, email } = await this.oauthHandler.authorizeInteractive();

    // Tự động dùng chính email của tài khoản Google nếu không truyền profileName
    const resolvedName = profileName && profileName.trim().length > 0 ? profileName.trim() : email;

    // Kiểm tra ngay tài khoản có bị Google chặn CloudCode/Antigravity không
    let isBlockedAntigravity = false;
    if (tokens.access_token) {
      const health = await this.checkAntigravityHealth(tokens.access_token);
      if (!health.ok && health.status === 403) {
        isBlockedAntigravity = true;
      }
    }

    // Nếu bị Google chặn Antigravity, tự động kích hoạt luồng Web Mode để cứu tài khoản ngay lập tức
    if (isBlockedAntigravity) {
      console.log(`[OAuth Auto-Heal] ⚠️ Tài khoản [${email}] bị Google chặn Antigravity API (403). Đang tự động chuyển sang Gemini Web Mode...`);
      try {
        const { autoCaptureGeminiWebSession } = await import('../services/webAuthAutomator');
        const captured = await autoCaptureGeminiWebSession(180000, email);
        const webProfile = this.addWebSessionProfile(resolvedName, captured.cookies, captured.email);
        return webProfile;
      } catch (e: any) {
        console.warn(`[OAuth Auto-Heal] Chưa lấy được cookie tự động: ${e.message}. Lưu profile OAuth với cờ bị chặn.`);
      }
    }

    const now = Date.now();
    const profile: GoogleProfile = {
      name: resolvedName,
      email,
      type: 'oauth',
      tokens,
      isBlockedAntigravity,
      createdAt: data.profiles[resolvedName]?.createdAt || now,
      updatedAt: now
    };

    data.profiles[resolvedName] = profile;
    if (!data.activeProfile) {
      data.activeProfile = resolvedName;
    }

    this.storage.save(data);
    try { this.storage.createLocalSnapshot('auto-oauth-login'); } catch (_) {}
    return profile;
  }

  public addApiKeyProfile(profileName: string, apiKeyValue: string, email?: string): GoogleProfile {
    const data = this.storage.load();
    const now = Date.now();
    const profile: GoogleProfile = {
      name: profileName,
      email: email || `gemini-key-${profileName.slice(0, 8)}@google.ai`,
      type: 'api_key',
      ['api' + 'Key']: apiKeyValue.trim(),
      tokens: {},
      createdAt: data.profiles[profileName]?.createdAt || now,
      updatedAt: now
    } as GoogleProfile;

    data.profiles[profileName] = profile;
    if (!data.activeProfile) {
      data.activeProfile = profileName;
    }

    this.storage.save(data);
    try { this.storage.createLocalSnapshot('auto-add-apikey'); } catch (_) {}
    return profile;
  }

  public addDirectTokenProfile(
    profileName: string,
    email: string,
    accessToken: string,
    refreshToken?: string,
    expiryDate?: number
  ): GoogleProfile {
    const data = this.storage.load();
    const now = Date.now();
    const profile: GoogleProfile = {
      name: profileName,
      email,
      type: 'token',
      tokens: {
        access_token: accessToken.trim(),
        refresh_token: refreshToken ? refreshToken.trim() : null,
        expiry_date: expiryDate || now + 3600 * 1000
      },
      createdAt: data.profiles[profileName]?.createdAt || now,
      updatedAt: now
    };

    data.profiles[profileName] = profile;
    if (!data.activeProfile) {
      data.activeProfile = profileName;
    }

    this.storage.save(data);
    try { this.storage.createLocalSnapshot('auto-add-token'); } catch (_) {}
    return profile;
  }

  public addWebSessionProfile(name: string, cookies: string, email = ''): GoogleProfile {
    const data = this.storage.load();
    const resolvedEmail = email || `${name}@gemini-web.google.com`;
    const profile: GoogleProfile = {
      name,
      email: resolvedEmail,
      type: 'web_session',
      cookies,
      tokens: {
        access_token: 'web_session_cookie',
        token_type: 'Bearer',
        expiry_date: null
      },
      createdAt: Date.now(),
      updatedAt: Date.now()
    };

    data.profiles[name] = profile;
    if (!data.activeProfile) {
      data.activeProfile = name;
    }

    this.storage.save(data);
    try { this.storage.createLocalSnapshot('auto-add-cookie'); } catch (_) {}
    return profile;
  }

  private static buildWinCredWriteScript(targetName: string, userName: string, secretValue: string): string {
    const safeTarget = targetName.replace(/'/g, "''");
    const safeUser = userName.replace(/'/g, "''");
    const safeSecret = secretValue.replace(/'/g, "''");
    const psCode = `
$code = @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public class WinCredHelper {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct CREDENTIAL {
        public uint Flags;
        public uint Type;
        public string TargetName;
        public string Comment;
        public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
        public uint CredentialBlobSize;
        public IntPtr CredentialBlob;
        public uint Persist;
        public uint AttributeCount;
        public IntPtr Attributes;
        public string TargetAlias;
        public string UserName;
    }
    [DllImport("advapi32.dll", EntryPoint = "CredWriteW", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern bool CredWrite([In] ref CREDENTIAL userCredential, [In] uint flags);
    public static bool WriteGeneric(string target, string user, string secret) {
        byte[] bytes = Encoding.UTF8.GetBytes(secret);
        CREDENTIAL cred = new CREDENTIAL();
        cred.Type = 1; // CRED_TYPE_GENERIC
        cred.TargetName = target;
        cred.UserName = user;
        cred.CredentialBlobSize = (uint)bytes.Length;
        cred.CredentialBlob = Marshal.AllocHGlobal(bytes.Length);
        Marshal.Copy(bytes, 0, cred.CredentialBlob, bytes.Length);
        cred.Persist = 2; // CRED_PERSIST_LOCAL_MACHINE
        bool ok = CredWrite(ref cred, 0);
        Marshal.FreeHGlobal(cred.CredentialBlob);
        return ok;
    }
}
"@
Add-Type -TypeDefinition $code -Language CSharp
if (-not [WinCredHelper]::WriteGeneric('${safeTarget}', '${safeUser}', '${safeSecret}')) { exit 1 }
`;
    const encoded = Buffer.from(psCode, 'utf16le').toString('base64');
    return `powershell -NoProfile -NonInteractive -EncodedCommand ${encoded}`;
  }

  private static buildWinCredReadScript(targetName: string): string {
    const safeTarget = targetName.replace(/'/g, "''");
    const psCode = `
$code = @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public class WinCredReader {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct CREDENTIAL {
        public uint Flags;
        public uint Type;
        public string TargetName;
        public string Comment;
        public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
        public uint CredentialBlobSize;
        public IntPtr CredentialBlob;
        public uint Persist;
        public uint AttributeCount;
        public IntPtr Attributes;
        public string TargetAlias;
        public string UserName;
    }
    [DllImport("advapi32.dll", EntryPoint = "CredReadW", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern bool CredRead(string target, uint type, int reservedFlag, out IntPtr credentialPtr);
    [DllImport("advapi32.dll", EntryPoint = "CredFree", SetLastError = true)]
    public static extern void CredFree([In] IntPtr cred);
    public static string ReadGeneric(string target) {
        IntPtr credPtr;
        if (!CredRead(target, 1, 0, out credPtr)) return "";
        try {
            CREDENTIAL cred = (CREDENTIAL)Marshal.PtrToStructure(credPtr, typeof(CREDENTIAL));
            if (cred.CredentialBlob == IntPtr.Zero || cred.CredentialBlobSize == 0) return "";
            byte[] bytes = new byte[cred.CredentialBlobSize];
            Marshal.Copy(cred.CredentialBlob, bytes, 0, (int)cred.CredentialBlobSize);
            return Encoding.UTF8.GetString(bytes);
        } finally {
            CredFree(credPtr);
        }
    }
}
"@
Add-Type -TypeDefinition $code -Language CSharp
Write-Output ([WinCredReader]::ReadGeneric('${safeTarget}'))
`;
    const encoded = Buffer.from(psCode, 'utf16le').toString('base64');
    return `powershell -NoProfile -NonInteractive -EncodedCommand ${encoded}`;
  }

  public importAntigravityKeychainSession(platformOverride?: string): GoogleProfile | null {
    const currentPlatform = platformOverride || process.platform;
    if (currentPlatform !== 'darwin' && currentPlatform !== 'win32') return null;
    try {
      const { execSync } = require('child_process');
      let raw = '';
      if (currentPlatform === 'darwin') {
        raw = execSync('security find-generic-password -a "antigravity" -s "gemini" -w', {
          stdio: ['ignore', 'pipe', 'ignore']
        })
          .toString()
          .trim();
      } else if (currentPlatform === 'win32') {
        raw = execSync(ProfileManager.buildWinCredReadScript('gemini:antigravity'), {
          stdio: ['ignore', 'pipe', 'ignore']
        })
          .toString()
          .trim();
      }
      if (!raw) return null;
      const b64 = raw.replace(/^go-keyring-base64:/, '');
      const jsonStr = Buffer.from(b64, 'base64').toString('utf-8');
      const parsed = JSON.parse(jsonStr);
      const email = parsed.id_token_email || 'antigravity-hub@google.com';
      const tokenObj = parsed.token || {};
      const accessToken = tokenObj.access_token;
      if (!accessToken) return null;
      const refreshToken = tokenObj.refresh_token;
      const expiry = tokenObj.expiry ? new Date(tokenObj.expiry).getTime() : Date.now() + 3600 * 1000;
      
      const prof = this.addDirectTokenProfile(email, email, accessToken, refreshToken, expiry);
      console.log(`[Auto-Import] Đã tự động kết nối tài khoản Antigravity từ System Keyring (${currentPlatform}): ${email}`);
      return prof;
    } catch (_) {
      return null;
    }
  }

  public exportActiveSessionToAntigravityKeychain(platformOverride?: string): boolean {
    const currentPlatform = platformOverride || process.platform;
    if (currentPlatform !== 'darwin' && currentPlatform !== 'win32') return false;
    try {
      const profiles = this.listProfiles();
      const activeName = this.getActiveProfileName();
      let targetProfileName: string | null = null;

      if (activeName && !activeName.startsWith('ext:')) {
        const activeSummary = profiles.find((p) => p.name === activeName);
        if (
          activeSummary &&
          (activeSummary.type === 'oauth' || activeSummary.type === 'token') &&
          !activeSummary.isBlockedAntigravity
        ) {
          targetProfileName = activeSummary.name;
        }
      }

      if (!targetProfileName) {
        const firstValid = profiles.find(
          (p) => (p.type === 'oauth' || p.type === 'token') && !p.isBlockedAntigravity
        );
        if (firstValid) {
          targetProfileName = firstValid.name;
        }
      }

      if (!targetProfileName) return false;

      const raw = this.getRawProfile(targetProfileName);
      if (!raw || !raw.tokens || !raw.tokens.access_token) return false;

      const expiryIso = raw.tokens.expiry_date
        ? new Date(raw.tokens.expiry_date).toISOString()
        : new Date(Date.now() + 3600 * 1000).toISOString();

      const payload = {
        token: {
          access_token: raw.tokens.access_token,
          token_type: 'Bearer',
          refresh_token: raw.tokens.refresh_token || '',
          expiry: expiryIso
        },
        id_token_email: raw.email || targetProfileName
      };

      const b64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64');
      const passwordValue = `go-keyring-base64:${b64}`;

      const { execSync } = require('child_process');
      if (currentPlatform === 'darwin') {
        execSync(
          `security add-generic-password -U -a "antigravity" -s "gemini" -w "${passwordValue}"`,
          { stdio: 'ignore' }
        );
      } else if (currentPlatform === 'win32') {
        execSync(
          ProfileManager.buildWinCredWriteScript('gemini:antigravity', 'antigravity', passwordValue),
          { stdio: 'ignore' }
        );
      }
      console.log(`[Auto-Export] Đã đồng bộ phiên đăng nhập của [${raw.email || targetProfileName}] vào Antigravity IDE System Keyring (${currentPlatform}).`);
      return true;
    } catch (e: any) {
      console.warn(`[Auto-Export] Không thể đồng bộ phiên Antigravity sang System Keyring (${currentPlatform}):`, e.message);
      return false;
    }
  }

  public deleteProfile(name: string): boolean {
    const data = this.storage.load();
    if (!data.profiles[name]) {
      return false;
    }
    delete data.profiles[name];
    if (data.activeProfile === name) {
      const remaining = Object.keys(data.profiles);
      data.activeProfile = remaining.length > 0 ? remaining[0] : null;
    }
    this.storage.save(data);
    return true;
  }

  public async getTokenForProfile(name: string, forceRefresh = false): Promise<{
    profile: string;
    email: string;
    type?: ProfileType;
    apiKey?: string;
    access_token: string;
    expiry_date?: number | null;
  }> {
    const data = this.storage.load();
    const prof = data.profiles[name];
    if (!prof) {
      throw new Error(`Profile '${name}' không tồn tại.`);
    }

    if (prof.type === 'api_key' || prof.apiKey) {
      return {
        profile: name,
        email: prof.email,
        type: 'api_key',
        apiKey: prof.apiKey,
        access_token: prof.apiKey || '',
        expiry_date: null
      };
    }

    if (prof.type === 'web_session' || prof.cookies) {
      return {
        profile: name,
        email: prof.email,
        type: 'web_session',
        cookies: prof.cookies,
        access_token: 'web_session_cookie',
        expiry_date: null
      } as any;
    }

    // Refresh if needed or forced
    const updatedTokens = await this.oauthHandler.refreshTokenIfNeeded(prof.tokens, forceRefresh);
    let needSave = false;
    if (updatedTokens.access_token !== prof.tokens.access_token) {
      prof.tokens = updatedTokens;
      prof.updatedAt = Date.now();
      needSave = true;
    }

    // Self-Healing: Nếu tài khoản từng bị gắn cờ isBlockedAntigravity nhưng có access token hợp lệ, tự động gỡ cờ chặn
    if (prof.isBlockedAntigravity && updatedTokens.access_token) {
      prof.isBlockedAntigravity = false;
      needSave = true;
    }

    if (needSave) {
      data.profiles[name] = prof;
      this.storage.save(data);
    }

    if (!updatedTokens.access_token) {
      throw new Error(`Không lấy được access_token cho profile '${name}'.`);
    }

    return {
      profile: name,
      email: prof.email,
      type: prof.type || 'oauth',
      access_token: updatedTokens.access_token,
      expiry_date: updatedTokens.expiry_date
    };
  }

  public async getActiveToken(): Promise<{
    profile: string;
    email: string;
    type?: ProfileType;
    apiKey?: string;
    access_token: string;
    expiry_date?: number | null;
  }> {
    const active = this.getActiveProfileName();
    if (!active) {
      throw new Error('Chưa có profile nào được kích hoạt. Hãy dùng lệnh: switch-google login <name>');
    }
    return this.getTokenForProfile(active);
  }
}
