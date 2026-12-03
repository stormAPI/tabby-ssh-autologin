import * as crypto from 'crypto'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { log } from './log'

/**
 * 默认密码存储。
 *
 * 结构：
 *   %APPDATA%\tabby\ssh-autologin.json
 *   {
 *     version: 1,
 *     salt: <base64>,
 *     entries: [
 *       { id, host, port, user, note, enabled, updatedAt, hitCount, lastUsedAt,
 *         secret: { iv, tag, data } }
 *     ]
 *   }
 *
 * 密码用 AES-256-GCM 加密，密钥由「计算机名 + 系统用户名 + 固定串」经 PBKDF2
 * 派生（salt 随机、随文件保存）。换机器或改用户名后旧密码无法解密，需要重录。
 */

export interface PasswordEntry {
    id: string
    host: string
    port: number | null
    user: string | null
    password: string
    /** 连接成功后自动发送的命令（多行用 \n 分隔，可含 %h/%r/%p 变量） */
    postConnect: string
    note: string
    enabled: boolean
    updatedAt: number
    hitCount: number
    lastUsedAt: number
    /** 文件里存在但当前机器解不出来 */
    decryptError?: boolean
}

export interface SecretBlob {
    iv: string
    tag: string
    data: string
}

const STORE_VERSION = 1
const PBKDF2_ROUNDS = 100000

export function defaultStoreFile (): string {
    const roaming = process.env.APPDATA
        ?? path.join(process.env.USERPROFILE ?? '.', 'AppData', 'Roaming')
    return path.join(roaming, 'tabby', 'ssh-autologin.json')
}

/** 主机名归一化：去空白、去 IPv6 方括号、统一小写、去末尾点 */
export function normHost (host: string): string {
    let h = (host ?? '').trim()
    if (h.startsWith('[') && h.endsWith(']')) {
        h = h.slice(1, -1)
    }
    if (h.endsWith('.')) {
        h = h.slice(0, -1)
    }
    return h.toLowerCase()
}

function normUser (user: string | null | undefined): string {
    return (user ?? '').trim().toLowerCase()
}

function safeUserName (): string {
    try {
        return os.userInfo().username ?? ''
    } catch {
        return process.env.USERNAME ?? ''
    }
}

/**
 * 给一条记录打分：分值越高越精确。
 * 返回 null 表示这条记录不适用于当前主机/端口/用户。
 */
function scoreEntry (entry: PasswordEntry, targetHost: string, targetPort: number, targetUser: string): number | null {
    if (normHost(entry.host) !== targetHost) {
        return null
    }

    let score = 0
    if (entry.port) {
        if (Number(entry.port) !== targetPort) {
            return null
        }
        score += 1
    }
    if (entry.user) {
        if (!targetUser || normUser(entry.user) !== targetUser) {
            return null
        }
        score += 2
    }
    return score
}

/**
 * 按「用户名+端口 > 端口 > 用户名 > 仅主机」的优先级挑一条记录。
 * 显式写了用户名/端口的条目不会跨用户名/端口误用。
 */
function pickBest (
    entries: PasswordEntry[],
    host: string,
    port: number | null | undefined,
    user: string | null | undefined,
    usable: (entry: PasswordEntry) => boolean,
): PasswordEntry | null {
    const targetHost = normHost(host)
    if (!targetHost) {
        return null
    }
    const targetPort = Number(port) > 0 ? Number(port) : 22
    const targetUser = normUser(user)

    let best: PasswordEntry | null = null
    let bestScore = -1

    for (const entry of entries) {
        if (!entry.enabled || !usable(entry)) {
            continue
        }
        const score = scoreEntry(entry, targetHost, targetPort, targetUser)
        if (score === null) {
            continue
        }
        if (score > bestScore || (score === bestScore && best && entry.updatedAt > best.updatedAt)) {
            best = entry
            bestScore = score
        }
    }

    return best
}

/** 取默认密码：只认真正带密码的条目 */
export function pickEntry (entries: PasswordEntry[], host: string, port?: number | null, user?: string | null): PasswordEntry | null {
    return pickBest(entries, host, port, user, e => !!e.password)
}

/** 取连接后命令：密码可以为空（密钥登录的主机也能只配命令） */
export function pickCommandEntry (entries: PasswordEntry[], host: string, port?: number | null, user?: string | null): PasswordEntry | null {
    return pickBest(entries, host, port, user, e => !!(e.postConnect ?? '').trim())
}

export class PasswordStore {
    private entries: PasswordEntry[] = []
    private salt: Buffer = Buffer.alloc(0)
    private key: Buffer | null = null
    private saveTimer: any = null

    constructor (private file: string = defaultStoreFile()) {
        this.load()
    }

    getFilePath (): string {
        return this.file
    }

    list (): PasswordEntry[] {
        return this.entries.slice().sort((a, b) => {
            const ha = normHost(a.host)
            const hb = normHost(b.host)
            if (ha !== hb) {
                return ha < hb ? -1 : 1
            }
            return (a.port ?? 0) - (b.port ?? 0)
        })
    }

    lookup (host: string, port?: number | null, user?: string | null): PasswordEntry | null {
        return pickEntry(this.entries, host, port, user)
    }

    /** 连接成功后要执行的命令，独立于默认密码查找 */
    lookupCommands (host: string, port?: number | null, user?: string | null): PasswordEntry | null {
        return pickCommandEntry(this.entries, host, port, user)
    }

    find (id: string): PasswordEntry | null {
        return this.entries.find(e => e.id === id) ?? null
    }

    /** 连接命中后调用，只累加计数，不记录密码本身 */
    markHit (id: string): void {
        const entry = this.find(id)
        if (!entry) {
            return
        }
        entry.hitCount = (entry.hitCount ?? 0) + 1
        entry.lastUsedAt = Date.now()
        this.scheduleSave()
    }

    upsert (data: {
        id?: string | null
        host: string
        port?: number | null
        user?: string | null
        /** 不传表示保持原密码（编辑时留空） */
        password?: string
        postConnect?: string
        note?: string
        enabled?: boolean
    }): PasswordEntry {
        const host = normHost(data.host)
        const port = data.port && Number(data.port) > 0 ? Number(data.port) : null
        const user = (data.user ?? '').trim() || null

        let entry = data.id ? this.find(data.id) : null
        if (!entry) {
            entry = this.entries.find(e =>
                normHost(e.host) === host &&
                (e.port ?? null) === port &&
                normUser(e.user) === normUser(user)
            ) ?? null
        }

        if (entry) {
            entry.host = host
            entry.port = port
            entry.user = user
            if (data.password !== undefined) {
                entry.password = data.password
            }
            if (data.postConnect !== undefined) {
                entry.postConnect = data.postConnect
            }
            entry.note = (data.note ?? '').trim()
            entry.enabled = data.enabled ?? true
            entry.updatedAt = Date.now()
            entry.decryptError = false
        } else {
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
            }
            this.entries.push(entry)
        }

        this.persistNow()
        return entry
    }

    setEnabled (id: string, enabled: boolean): void {
        const entry = this.find(id)
        if (!entry) {
            return
        }
        entry.enabled = enabled
        entry.updatedAt = Date.now()
        this.persistNow()
    }

    remove (id: string): void {
        const before = this.entries.length
        this.entries = this.entries.filter(e => e.id !== id)
        if (this.entries.length !== before) {
            this.persistNow()
        }
    }

    // ---- 存取 ----

    private load (): void {
        try {
            if (!fs.existsSync(this.file)) {
                this.salt = crypto.randomBytes(16)
                return
            }
            const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'))
            const saltText = typeof raw?.salt === 'string' ? raw.salt : ''
            this.salt = saltText ? Buffer.from(saltText, 'base64') : crypto.randomBytes(16)
            if (!this.salt.length) {
                this.salt = crypto.randomBytes(16)
            }

            const key = this.deriveKey()
            const rows: any[] = Array.isArray(raw?.entries) ? raw.entries : []
            this.entries = rows.map(row => this.decodeEntry(row, key))
            log('store loaded', { file: this.file, count: this.entries.length })
        } catch (e) {
            log('store load failed', String(e))
            if (!this.salt.length) {
                this.salt = crypto.randomBytes(16)
            }
        }
    }

    private decodeEntry (row: any, key: Buffer): PasswordEntry {
        let password = ''
        let decryptError = false
        if (row?.secret?.data) {
            try {
                password = decryptString(row.secret, key)
            } catch (e) {
                decryptError = true
                log('decrypt failed', { host: row?.host, port: row?.port, error: String(e) })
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
        }
    }

    private scheduleSave (): void {
        if (this.saveTimer) {
            return
        }
        this.saveTimer = setTimeout(() => {
            this.saveTimer = null
            this.persistNow()
        }, 1500)
    }

    private persistNow (): void {
        try {
            const key = this.deriveKey()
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
            }

            fs.mkdirSync(path.dirname(this.file), { recursive: true })
            const tmp = `${this.file}.tmp`
            fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8')
            fs.renameSync(tmp, this.file)
        } catch (e) {
            log('store save failed', String(e))
        }
    }

    private deriveKey (): Buffer {
        if (this.key) {
            return this.key
        }
        const material = `${os.hostname()}|${safeUserName()}|tabby-ssh-autologin|v1`
        this.key = crypto.pbkdf2Sync(material, this.salt, PBKDF2_ROUNDS, 32, 'sha256')
        return this.key
    }
}

function encryptString (plain: string, key: Buffer): SecretBlob {
    const iv = crypto.randomBytes(12)
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
    const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
    return {
        iv: iv.toString('base64'),
        tag: cipher.getAuthTag().toString('base64'),
        data: data.toString('base64'),
    }
}

function decryptString (blob: SecretBlob, key: Buffer): string {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(blob.iv, 'base64'))
    decipher.setAuthTag(Buffer.from(blob.tag, 'base64'))
    return Buffer.concat([
        decipher.update(Buffer.from(blob.data, 'base64')),
        decipher.final(),
    ]).toString('utf8')
}

/** 全插件共用同一个实例（hook 与设置页共享内存状态） */
export const passwordStore = new PasswordStore()
