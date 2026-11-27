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
exports.getHookStatus = getHookStatus;
exports.installPasswordHook = installPasswordHook;
const path = __importStar(require("path"));
const log_1 = require("./log");
const store_1 = require("./store");
const PATCH_MARK = '__tabbySshAutologinPatched';
const EMIT_PATCH = '__tabbySshAutologinEmitPatched';
const POPULATE_PATCH = '__tabbySshAutologinPopulatePatched';
const TAB_PATCH = '__tabbySshAutologinTabPatched';
let cachedStatus = null;
let sessionPatched = false;
let retryCount = 0;
function getHookStatus() {
    return cachedStatus ?? { ok: false, message: '尚未初始化' };
}
function installPasswordHook() {
    const status = installOnce();
    cachedStatus = status;
    // 用户插件有可能先于内置插件加载，这时 tabby-ssh 还没进 require 缓存。
    // 失败后延迟重试几次，成功即接管。
    if (!status.ok && retryCount < 3) {
        retryCount++;
        setTimeout(() => installPasswordHook(), 2500 * retryCount);
    }
    return status;
}
function installOnce() {
    const mod = loadSshModule();
    if (!mod) {
        const message = '无法加载内置 SSH 模块（tabby-ssh），默认密码不会生效';
        (0, log_1.log)('hook: cannot load tabby-ssh module');
        cachedStatus = { ok: false, message };
        return cachedStatus;
    }
    const Service = mod?.PasswordStorageService;
    const proto = Service?.prototype;
    if (!proto || typeof proto.loadPassword !== 'function') {
        const message = '内置 SSH 模块中没有 PasswordStorageService.loadPassword（Tabby 版本可能不同）';
        (0, log_1.log)('hook: service missing', { keys: mod ? Object.keys(mod).slice(0, 40) : null });
        cachedStatus = { ok: false, message };
        return cachedStatus;
    }
    if (proto[PATCH_MARK]) {
        cachedStatus = { ok: true, message: '默认密码已接管（重复初始化）' };
        (0, log_1.log)('hook: already patched');
        return cachedStatus;
    }
    const originalLoad = proto.loadPassword;
    proto.loadPassword = async function (profile, username) {
        // 若 tab 组件那条路没赶上（例如会话复用），这里再从调用栈兜一次
        ensureSessionPatched();
        let saved = null;
        try {
            saved = await originalLoad.call(this, profile, username);
        }
        catch (e) {
            (0, log_1.log)('hook: original loadPassword threw', String(e));
            saved = null;
        }
        // Tabby 自己存过密码（keytar / vault）就用它的，优先级更高
        if (saved) {
            return saved;
        }
        const host = profile?.options?.host;
        if (!host) {
            return saved;
        }
        const port = Number(profile?.options?.port) > 0 ? Number(profile.options.port) : 22;
        const user = username ?? profile?.options?.user ?? '';
        const entry = store_1.passwordStore.lookup(host, port, user);
        if (!entry) {
            return saved;
        }
        store_1.passwordStore.markHit(entry.id);
        (0, log_1.log)('hook: using default password', {
            host,
            port,
            user,
            entry: `${entry.host}${entry.port ? ':' + entry.port : ''}${entry.user ? '@' + entry.user : ''}`,
        });
        return entry.password;
    };
    proto[PATCH_MARK] = true;
    (0, log_1.log)('hook: installed', { file: store_1.passwordStore.getFilePath() });
    const tabPatched = patchTabComponent(mod);
    cachedStatus = {
        ok: true,
        message: tabPatched
            ? '默认密码已接管（loadPassword + 键盘交互静默应答）'
            : '默认密码已接管（loadPassword；键盘交互需连接时再挂接）',
    };
    (0, log_1.log)('hook: tab component patched', tabPatched);
    return cachedStatus;
}
/**
 * 在 SSHTabComponent.setupOneSession 返回会话时挂上会话原型。
 * 这个位置早于 session.connect()，所以首次连接就能生效。
 */
function patchTabComponent(mod) {
    const TabComponent = mod?.SSHTabComponent;
    const proto = TabComponent?.prototype;
    if (!proto || typeof proto.setupOneSession !== 'function') {
        (0, log_1.log)('hook: SSHTabComponent.setupOneSession not found');
        return false;
    }
    if (proto[TAB_PATCH]) {
        return true;
    }
    const originalSetup = proto.setupOneSession;
    proto.setupOneSession = async function (...args) {
        const session = await originalSetup.apply(this, args);
        patchSessionProto(session);
        return session;
    };
    proto[TAB_PATCH] = true;
    return true;
}
/** 从调用栈里找到正在执行认证的 SSHSession 实例（兜底路径） */
function ensureSessionPatched() {
    if (sessionPatched) {
        return;
    }
    const session = findCallingSession();
    if (session) {
        patchSessionProto(session);
    }
}
function patchSessionProto(session) {
    if (!session) {
        return;
    }
    const proto = Object.getPrototypeOf(session);
    if (!proto || typeof proto.emitKeyboardInteractivePrompt !== 'function') {
        return;
    }
    if (!proto[EMIT_PATCH]) {
        const originalEmit = proto.emitKeyboardInteractivePrompt;
        proto.emitKeyboardInteractivePrompt = function (prompt) {
            try {
                const items = prompt?.prompts ?? [];
                const responses = prompt?.responses ?? [];
                // Tabby 只按 /password/ 英文关键词预填，中文或其他措辞会漏掉。
                // 用当前连接的 savedPassword 兜底填一次：
                //  - 只有一个问题（典型 Password 提示）→ 直接填
                //  - 多个问题时只填文本像密码的那一项
                const kiMethod = (this.allAuthMethods ?? []).find((m) => m?.type === 'keyboard-interactive' && m.savedPassword);
                const savedPassword = kiMethod?.savedPassword ?? '';
                if (savedPassword) {
                    for (let i = 0; i < items.length; i++) {
                        if (responses[i] || items[i]?.echo) {
                            continue;
                        }
                        const text = String(items[i]?.prompt ?? '');
                        if (items.length === 1 || /password|passphrase|密码|口令|pwd/i.test(text)) {
                            responses[i] = savedPassword;
                        }
                    }
                }
                if (items.length > 0 && responses.length >= items.length) {
                    const allFilled = responses.every(r => typeof r === 'string' && r.length > 0);
                    if (allFilled) {
                        (0, log_1.log)('hook: auto-answer keyboard-interactive', { prompts: items.length });
                        setTimeout(() => {
                            try {
                                prompt.respond();
                            }
                            catch (e) {
                                (0, log_1.log)('hook: auto-answer failed', String(e));
                            }
                        }, 0);
                        return;
                    }
                }
            }
            catch (e) {
                (0, log_1.log)('hook: auto-answer check failed', String(e));
            }
            return originalEmit.call(this, prompt);
        };
        proto[EMIT_PATCH] = true;
    }
    if (!proto[POPULATE_PATCH] && typeof proto.populateStoredPasswordsForResolvedUsername === 'function') {
        const originalPopulate = proto.populateStoredPasswordsForResolvedUsername;
        proto.populateStoredPasswordsForResolvedUsername = async function () {
            const result = await originalPopulate.call(this);
            try {
                const list = this.allAuthMethods ?? [];
                const savedIdx = list.findIndex(m => m.type === 'saved-password');
                const kiIdx = list.findIndex(m => m.type === 'keyboard-interactive');
                if (savedIdx > 0 && kiIdx >= 0 && savedIdx > kiIdx) {
                    const [saved] = list.splice(savedIdx, 1);
                    list.splice(kiIdx, 0, saved);
                    (0, log_1.log)('hook: auth order adjusted', { saved: savedIdx, keyboardInteractive: kiIdx });
                }
            }
            catch (e) {
                (0, log_1.log)('hook: auth order adjust failed', String(e));
            }
            return result;
        };
        proto[POPULATE_PATCH] = true;
    }
    if (!sessionPatched) {
        (0, log_1.log)('hook: SSHSession patched');
    }
    sessionPatched = true;
}
/** 从调用栈里找到正在执行认证的那个 SSHSession 实例 */
function findCallingSession() {
    try {
        const previousPrepare = Error.prepareStackTrace;
        const previousLimit = Error.stackTraceLimit;
        Error.stackTraceLimit = 60;
        Error.prepareStackTrace = (_err, frames) => frames;
        const frames = new Error().stack;
        Error.prepareStackTrace = previousPrepare;
        Error.stackTraceLimit = previousLimit;
        if (!Array.isArray(frames)) {
            return null;
        }
        for (const frame of frames) {
            let self = null;
            try {
                self = frame.getThis();
            }
            catch {
                self = null;
            }
            if (self && Array.isArray(self.allAuthMethods) && typeof self.emitKeyboardInteractivePrompt === 'function') {
                return self;
            }
        }
    }
    catch (e) {
        (0, log_1.log)('hook: stack walk failed', String(e));
    }
    return null;
}
/**
 * 拿到 Tabby 正在使用的 tabby-ssh 模块。
 *
 * 先走普通模块解析；不行再按安装目录拼绝对路径。必须落到同一个
 * dist/index.js 上，否则 patch 的是另一份副本，不会影响 Tabby 自己的认证流程。
 */
function loadSshModule() {
    const attempts = ['tabby-ssh'];
    try {
        attempts.push(path.join(path.dirname(process.execPath), 'resources', 'builtin-plugins', 'tabby-ssh'));
    }
    catch {
        // 非 Electron 环境，忽略
    }
    const resourcesPath = process.resourcesPath;
    if (resourcesPath) {
        attempts.push(path.join(resourcesPath, 'builtin-plugins', 'tabby-ssh'));
    }
    for (const target of attempts) {
        try {
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const mod = require(target);
            if (mod?.PasswordStorageService) {
                (0, log_1.log)('hook: tabby-ssh loaded', target);
                return mod;
            }
            (0, log_1.log)('hook: module has no PasswordStorageService', target);
        }
        catch (e) {
            (0, log_1.log)('hook: require failed', { target, error: String(e) });
        }
    }
    return null;
}
