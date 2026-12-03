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
exports.passwordStore = exports.PasswordStore = void 0;
exports.defaultStoreFile = defaultStoreFile;
exports.normHost = normHost;
exports.pickEntry = pickEntry;
exports.pickCommandEntry = pickCommandEntry;
const crypto = __importStar(require("crypto"));
const fs = __importStar(require("fs"));
const os = __importStar(require("os"));
const path = __importStar(require("path"));
const log_1 = require("./log");
const STORE_VERSION = 1;
const PBKDF2_ROUNDS = 100000;
function defaultStoreFile() {
    const roaming = process.env.APPDATA
        ?? path.join(process.env.USERPROFILE ?? '.', 'AppData', 'Roaming');
    return path.join(roaming, 'tabby', 'ssh-autologin.json');
}
/** 主机名归一化：去空白、去 IPv6 方括号、统一小写、去末尾点 */
function normHost(host) {
    let h = (host ?? '').trim();
    if (h.startsWith('[') && h.endsWith(']')) {
        h = h.slice(1, -1);
    }
    if (h.endsWith('.')) {
        h = h.slice(0, -1);
    }
    return h.toLowerCase();
}
function normUser(user) {
    return (user ?? '').trim().toLowerCase();
}
function safeUserName() {
    try {
        return os.userInfo().username ?? '';
    }
    catch {
        return process.env.USERNAME ?? '';
    }
}
/**
 * 给一条记录打分：分值越高越精确。
 * 返回 null 表示这条记录不适用于当前主机/端口/用户。
 */
function scoreEntry(entry, targetHost, targetPort, targetUser) {
    if (normHost(entry.host) !== targetHost) {
        return null;
    }
    let score = 0;
    if (entry.port) {
        if (Number(entry.port) !== targetPort) {
            return null;
        }
        score += 1;
    }
    if (entry.user) {
        if (!targetUser || normUser(entry.user) !== targetUser) {
            return null;
        }
        score += 2;
    }
    return score;
}
/**
 * 按「用户名+端口 > 端口 > 用户名 > 仅主机」的优先级挑一条记录。
 * 显式写了用户名/端口的条目不会跨用户名/端口误用。
 */
function pickBest(entries, host, port, user, usable) {
    const targetHost = normHost(host);
    if (!targetHost) {
        return null;
    }
    const targetPort = Number(port) > 0 ? Number(port) : 22;
    const targetUser = normUser(user);
    let best = null;
    let bestScore = -1;
    for (const entry of entries) {
        if (!entry.enabled || !usable(entry)) {
            continue;
        }
        const score = scoreEntry(entry, targetHost, targetPort, targetUser);
        if (score === null) {
            continue;
        }
        if (score > bestScore || (score === bestScore && best && entry.updatedAt > best.updatedAt)) {
            best = entry;
            bestScore = score;
        }
    }
    return best;
}
/** 取默认密码：只认真正带密码的条目 */
function pickEntry(entries, host, port, user) {
    return pickBest(entries, host, port, user, e => !!e.password);
}
/** 取连接后命令：密码可以为空（密钥登录的主机也能只配命令） */
function pickCommandEntry(entries, host, port, user) {
    return pickBest(entries, host, port, user, e => !!(e.postConnect ?? '').trim());
}
class PasswordStore {
    constructor(file = defaultStoreFile()) {
        this.file = file;
        this.entries = [];
        this.salt = Buffer.alloc(0);
        this.key = null;
        this.saveTimer = null;
        this.load();
    }
    getFilePath() {
        return this.file;
    }
    list() {
        return this.entries.slice().sort((a, b) => {
            const ha = normHost(a.host);
            const hb = normHost(b.host);
            if (ha !== hb) {
                return ha < hb ? -1 : 1;
            }
            return (a.port ?? 0) - (b.port ?? 0);
        });
    }
    lookup(host, port, user) {
        return pickEntry(this.entries, host, port, user);
    }
    /** 连接成功后要执行的命令，独立于默认密码查找 */
    lookupCommands(host, port, user) {
        return pickCommandEntry(this.entries, host, port, user);
    }
    find(id) {
        return this.entries.find(e => e.id === id) ?? null;
    }
    /** 连接命中后调用，只累加计数，不记录密码本身 */
    markHit(id) {
        const entry = this.find(id);
        if (!entry) {
            return;
        }
        entry.hitCount = (entry.hitCount ?? 0) + 1;
        entry.lastUsedAt = Date.now();
        this.scheduleSave();
    }
    upsert(data) {
        const host = normHost(data.host);
        const port = data.port && Number(data.port) > 0 ? Number(data.port) : null;
        const user = (data.user ?? '').trim() || null;
        let entry = data.id ? this.find(data.id) : null;
        if (!entry) {
            entry = this.entries.find(e => normHost(e.host) === host &&
                (e.port ?? null) === port &&
                normUser(e.user) === normUser(user)) ?? null;
        }
        if (entry) {
            entry.host = host;
            entry.port = port;
            entry.user = user;
            if (data.password !== undefined) {
                entry.password = data.password;
            }
            if (data.postConnect !== undefined) {
                entry.postConnect = data.postConnect;
            }
            entry.note = (data.note ?? '').trim();
            entry.enabled = data.enabled ?? true;
            entry.updatedAt = Date.now();
            entry.decryptError = false;
        }
        else {
            entry = {
                id: crypto.randomBytes(6).toString('hex'),
                host,
                port,
                user,
                password: data.password ?? '',
                postConnect: data.postConnect ?? '',
                note: (data.note ?? '').trim(),
                enabled: data.enabled ?? true,
                updatedAt: Date.now(),
                hitCount: 0,
                lastUsedAt: 0,
            };
            this.entries.push(entry);
        }
        this.persistNow();
        return entry;
    }
    setEnabled(id, enabled) {
        const entry = this.find(id);
        if (!entry) {
            return;
        }
        entry.enabled = enabled;
        entry.updatedAt = Date.now();
        this.persistNow();
    }
    remove(id) {
        const before = this.entries.length;
        this.entries = this.entries.filter(e => e.id !== id);
        if (this.entries.length !== before) {
            this.persistNow();
        }
    }
    // ---- 存取 ----
    load() {
        try {
            if (!fs.existsSync(this.file)) {
                this.salt = crypto.randomBytes(16);
                return;
            }
            const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
            const saltText = typeof raw?.salt === 'string' ? raw.salt : '';
            this.salt = saltText ? Buffer.from(saltText, 'base64') : crypto.randomBytes(16);
            if (!this.salt.length) {
                this.salt = crypto.randomBytes(16);
            }
            const key = this.deriveKey();
            const rows = Array.isArray(raw?.entries) ? raw.entries : [];
            this.entries = rows.map(row => this.decodeEntry(row, key));
            (0, log_1.log)('store loaded', { file: this.file, count: this.entries.length });
        }
        catch (e) {
            (0, log_1.log)('store load failed', String(e));
            if (!this.salt.length) {
                this.salt = crypto.randomBytes(16);
            }
        }
    }
    decodeEntry(row, key) {
        let password = '';
        let decryptError = false;
        if (row?.secret?.data) {
            try {
                password = decryptString(row.secret, key);
            }
            catch (e) {
                decryptError = true;
                (0, log_1.log)('decrypt failed', { host: row?.host, port: row?.port, error: String(e) });
            }
        }
        return {
            id: String(row?.id ?? crypto.randomBytes(6).toString('hex')),
            host: String(row?.host ?? ''),
            port: row?.port ? Number(row.port) : null,
            user: row?.user ? String(row.user) : null,
            password,
            postConnect: String(row?.postConnect ?? ''),
            note: String(row?.note ?? ''),
            enabled: row?.enabled !== false,
            updatedAt: Number(row?.updatedAt ?? 0),
            hitCount: Number(row?.hitCount ?? 0),
            lastUsedAt: Number(row?.lastUsedAt ?? 0),
            decryptError,
        };
    }
    scheduleSave() {
        if (this.saveTimer) {
            return;
        }
        this.saveTimer = setTimeout(() => {
            this.saveTimer = null;
            this.persistNow();
        }, 1500);
    }
    persistNow() {
        try {
            const key = this.deriveKey();
            const payload = {
                version: STORE_VERSION,
                salt: this.salt.toString('base64'),
                entries: this.entries.map(e => ({
                    id: e.id,
                    host: e.host,
                    port: e.port,
                    user: e.user,
                    postConnect: e.postConnect || undefined,
                    note: e.note,
                    enabled: e.enabled,
                    updatedAt: e.updatedAt,
                    hitCount: e.hitCount,
                    lastUsedAt: e.lastUsedAt,
                    secret: e.password ? encryptString(e.password, key) : undefined,
                })),
            };
            fs.mkdirSync(path.dirname(this.file), { recursive: true });
            const tmp = `${this.file}.tmp`;
            fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
            fs.renameSync(tmp, this.file);
        }
        catch (e) {
            (0, log_1.log)('store save failed', String(e));
        }
    }
    deriveKey() {
        if (this.key) {
            return this.key;
        }
        const material = `${os.hostname()}|${safeUserName()}|tabby-ssh-autologin|v1`;
        this.key = crypto.pbkdf2Sync(material, this.salt, PBKDF2_ROUNDS, 32, 'sha256');
        return this.key;
    }
}
exports.PasswordStore = PasswordStore;
function encryptString(plain, key) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return {
        iv: iv.toString('base64'),
        tag: cipher.getAuthTag().toString('base64'),
        data: data.toString('base64'),
    };
}
function decryptString(blob, key) {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(blob.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(blob.tag, 'base64'));
    return Buffer.concat([
        decipher.update(Buffer.from(blob.data, 'base64')),
        decipher.final(),
    ]).toString('utf8');
}
/** 全插件共用同一个实例（hook 与设置页共享内存状态） */
exports.passwordStore = new PasswordStore();
