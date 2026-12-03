import * as path from 'path'
import { log } from './log'
import { passwordStore } from './store'

/**
 * 挂接 Tabby 内置 SSH 插件。
 *
 * 一、PasswordStorageService.loadPassword
 * Tabby 的认证顺序（tabby-ssh 的 SSHSession.init/handleAuth）：
 *   none → publickey(私钥) → agent → profile 里写的密码
 *        → keyboard-interactive → 已保存密码 → 弹框让用户输入
 * 「已保存密码」由 populateStoredPasswordsForResolvedUsername() 通过
 * passwordStorage.loadPassword() 取回，并插到「弹框输入」之前。
 * 所以在 Tabby 自己没存密码时返回我们的默认密码，就得到：
 *   先免密（私钥/agent）→ 再默认密码 → 最后才提示手输。
 *
 * 二、SSHSession
 * 服务器同时支持 password 和 keyboard-interactive 时，handleAuth 会先挑中
 * keyboard-interactive（它在 allAuthMethods 里更靠前）。虽然密码已经被填进
 * responses，tabby-ssh 仍然会 emitKeyboardInteractivePrompt() 把面板推给 UI
 * 并 await 用户点确认 —— 这就是「密码明明对了却还弹窗」的原因。修正两处：
 *   1. emitKeyboardInteractivePrompt：所有问题都已有答案时不再推给 UI，直接
 *      respond()；顺带补上 Tabby 只认英文 /password/ 的预填逻辑（中文提示）。
 *   2. populateStoredPasswordsForResolvedUsername：把 saved-password 挪到
 *      keyboard-interactive 之前，服务器支持 password 时优先走纯密码认证。
 *
 * SSHSession 没有导出，但 SSHTabComponent 有，于是在 setupOneSession 返回
 * 会话时拿到它的原型来改；拿不到时再从调用栈兜底。
 *
 * 三、连接成功后执行命令
 * SSHTabComponent.initializeSessionMaybeMultiplex() 内部会创建 SSHShellSession
 * 并 await 它的 start()（openShellChannel + requestShell 全部完成），返回时
 * 终端已经可以接收输入。在这里读 profile 匹配到的命令，延迟一小会儿写进
 * shell —— 避免命令被 MOTD / 登录横幅吞掉。
 */

export interface HookStatus {
    ok: boolean
    message: string
}

const PATCH_MARK = '__tabbySshAutologinPatched'
const EMIT_PATCH = '__tabbySshAutologinEmitPatched'
const POPULATE_PATCH = '__tabbySshAutologinPopulatePatched'
const TAB_PATCH = '__tabbySshAutologinTabPatched'
const INIT_PATCH = '__tabbySshAutologinInitPatched'
const POST_RAN = '__tabbySshAutologinPostRan'

/** 等 MOTD / 登录横幅输出完再发命令，避免被吞 */
const POST_CONNECT_DELAY = 600

let cachedStatus: HookStatus | null = null
let sessionPatched = false
let retryCount = 0

export function getHookStatus (): HookStatus {
    return cachedStatus ?? { ok: false, message: '尚未初始化' }
}

export function installPasswordHook (): HookStatus {
    const status = installOnce()
    cachedStatus = status
    // 用户插件有可能先于内置插件加载，这时 tabby-ssh 还没进 require 缓存。
    // 失败后延迟重试几次，成功即接管。
    if (!status.ok && retryCount < 3) {
        retryCount++
        setTimeout(() => installPasswordHook(), 2500 * retryCount)
    }
    return status
}

function installOnce (): HookStatus {
    const mod = loadSshModule()
    if (!mod) {
        const message = '无法加载内置 SSH 模块（tabby-ssh），默认密码不会生效'
        log('hook: cannot load tabby-ssh module')
        cachedStatus = { ok: false, message }
        return cachedStatus
    }

    const Service = mod?.PasswordStorageService
    const proto = Service?.prototype
    if (!proto || typeof proto.loadPassword !== 'function') {
        const message = '内置 SSH 模块中没有 PasswordStorageService.loadPassword（Tabby 版本可能不同）'
        log('hook: service missing', { keys: mod ? Object.keys(mod).slice(0, 40) : null })
        cachedStatus = { ok: false, message }
        return cachedStatus
    }

    if (proto[PATCH_MARK]) {
        cachedStatus = { ok: true, message: '默认密码已接管（重复初始化）' }
        log('hook: already patched')
        return cachedStatus
    }

    const originalLoad = proto.loadPassword

    proto.loadPassword = async function (profile: any, username?: string): Promise<any> {
        // 若 tab 组件那条路没赶上（例如会话复用），这里再从调用栈兜一次
        ensureSessionPatched()

        let saved: any = null
        try {
            saved = await originalLoad.call(this, profile, username)
        } catch (e) {
            log('hook: original loadPassword threw', String(e))
            saved = null
        }

        // Tabby 自己存过密码（keytar / vault）就用它的，优先级更高
        if (saved) {
            return saved
        }

        const host = profile?.options?.host
        if (!host) {
            return saved
        }

        const port = Number(profile?.options?.port) > 0 ? Number(profile.options.port) : 22
        const user = username ?? profile?.options?.user ?? ''
        const entry = passwordStore.lookup(host, port, user)
        if (!entry) {
            return saved
        }

        passwordStore.markHit(entry.id)
        log('hook: using default password', {
            host,
            port,
            user,
            entry: `${entry.host}${entry.port ? ':' + entry.port : ''}${entry.user ? '@' + entry.user : ''}`,
        })
        return entry.password
    }

    proto[PATCH_MARK] = true
    log('hook: installed', { file: passwordStore.getFilePath() })

    const tabPatched = patchTabComponent(mod)

    cachedStatus = {
        ok: true,
        message: tabPatched
            ? '已接管：默认密码 + 键盘交互静默应答 + 连接后命令'
            : '已接管：默认密码（键盘交互与连接后命令需连接时再挂接）',
    }
    log('hook: tab component patched', tabPatched)
    return cachedStatus
}

/**
 * 在 SSHTabComponent 上挂两个位置：
 *  - setupOneSession：拿到认证层 SSHSession，patch 键盘交互
 *  - initializeSessionMaybeMultiplex：shell 通道就绪后执行配置的命令
 */
function patchTabComponent (mod: any): boolean {
    const TabComponent = mod?.SSHTabComponent
    const proto = TabComponent?.prototype
    if (!proto) {
        log('hook: SSHTabComponent not found')
        return false
    }

    if (typeof proto.setupOneSession === 'function' && !proto[TAB_PATCH]) {
        const originalSetup = proto.setupOneSession
        proto.setupOneSession = async function (...args: any[]): Promise<any> {
            const session = await originalSetup.apply(this, args)
            patchSessionProto(session)
            return session
        }
        proto[TAB_PATCH] = true
    }

    if (typeof proto.initializeSessionMaybeMultiplex === 'function' && !proto[INIT_PATCH]) {
        const originalInit = proto.initializeSessionMaybeMultiplex
        proto.initializeSessionMaybeMultiplex = async function (...args: any[]): Promise<any> {
            const result = await originalInit.apply(this, args)
            try {
                schedulePostConnect(this)
            } catch (e) {
                log('post-connect: schedule failed', String(e))
            }
            return result
        }
        proto[INIT_PATCH] = true
    }

    return !!proto[TAB_PATCH] || !!proto[INIT_PATCH]
}

/**
 * 连接建立后按主机匹配并发下配置的命令。
 * 每个 shell 会话（每个终端标签）只执行一次。
 */
function schedulePostConnect (tab: any): void {
    const session = tab?.session
    const profile = tab?.profile
    const host = String(profile?.options?.host ?? '').trim()
    if (!session || !host || typeof session.write !== 'function') {
        return
    }
    if (session[POST_RAN]) {
        return
    }
    session[POST_RAN] = true

    const port = Number(profile?.options?.port) > 0 ? Number(profile.options.port) : 22
    const user = String(tab?.sshSession?.authUsername ?? profile?.options?.user ?? '')
    const entry = passwordStore.lookupCommands(host, port, user)
    const payload = expandCommandVars(entry?.postConnect ?? '', host, port, user)
    if (!entry || !payload) {
        return
    }

    setTimeout(() => {
        try {
            if (!session.open) {
                log('post-connect: session closed before sending', { host, port })
                return
            }
            session.write(Buffer.from(`${payload}\n`, 'utf8'))
            log('post-connect: commands sent', {
                host,
                port,
                user,
                entry: entry.id,
                bytes: payload.length,
            })
        } catch (e) {
            log('post-connect: send failed', { host, port, error: String(e) })
        }
    }, POST_CONNECT_DELAY)
}

/**
 * 规整命令文本并把 %h / %r / %p 替换掉。
 * 多行原样保留（shell 会逐行执行），只去掉末尾空白。
 */
export function expandCommandVars (raw: string, host: string, port: number, user: string): string {
    const text = (raw ?? '')
        .replace(/\r\n/g, '\n')
        .replace(/\r/g, '')
        .replace(/%h/g, host)
        .replace(/%r/g, user)
        .replace(/%p/g, String(port))
        .replace(/[ \t]+$/gm, '')
    return text.trim() ? text.replace(/\s+$/, '') : ''
}

/** 从调用栈里找到正在执行认证的 SSHSession 实例（兜底路径） */
function ensureSessionPatched (): void {
    if (sessionPatched) {
        return
    }
    const session = findCallingSession()
    if (session) {
        patchSessionProto(session)
    }
}

function patchSessionProto (session: any): void {
    if (!session) {
        return
    }
    const proto = Object.getPrototypeOf(session)
    if (!proto || typeof proto.emitKeyboardInteractivePrompt !== 'function') {
        return
    }

    if (!proto[EMIT_PATCH]) {
        const originalEmit = proto.emitKeyboardInteractivePrompt
        proto.emitKeyboardInteractivePrompt = function (prompt: any): any {
            try {
                const items: any[] = prompt?.prompts ?? []
                const responses: any[] = prompt?.responses ?? []

                // Tabby 只按 /password/ 英文关键词预填，中文或其他措辞会漏掉。
                // 用当前连接的 savedPassword 兜底填一次：
                //  - 只有一个问题（典型 Password 提示）→ 直接填
                //  - 多个问题时只填文本像密码的那一项
                const kiMethod = (this.allAuthMethods ?? []).find(
                    (m: any) => m?.type === 'keyboard-interactive' && m.savedPassword
                )
                const savedPassword: string = kiMethod?.savedPassword ?? ''
                if (savedPassword) {
                    for (let i = 0; i < items.length; i++) {
                        if (responses[i] || items[i]?.echo) {
                            continue
                        }
                        const text = String(items[i]?.prompt ?? '')
                        if (items.length === 1 || /password|passphrase|密码|口令|pwd/i.test(text)) {
                            responses[i] = savedPassword
                        }
                    }
                }

                if (items.length > 0 && responses.length >= items.length) {
                    const allFilled = responses.every(r => typeof r === 'string' && r.length > 0)
                    if (allFilled) {
                        log('hook: auto-answer keyboard-interactive', { prompts: items.length })
                        setTimeout(() => {
                            try {
                                prompt.respond()
                            } catch (e) {
                                log('hook: auto-answer failed', String(e))
                            }
                        }, 0)
                        return
                    }
                }
            } catch (e) {
                log('hook: auto-answer check failed', String(e))
            }
            return originalEmit.call(this, prompt)
        }
        proto[EMIT_PATCH] = true
    }

    if (!proto[POPULATE_PATCH] && typeof proto.populateStoredPasswordsForResolvedUsername === 'function') {
        const originalPopulate = proto.populateStoredPasswordsForResolvedUsername
        proto.populateStoredPasswordsForResolvedUsername = async function (): Promise<any> {
            const result = await originalPopulate.call(this)
            try {
                const list: any[] = this.allAuthMethods ?? []
                const savedIdx = list.findIndex(m => m.type === 'saved-password')
                const kiIdx = list.findIndex(m => m.type === 'keyboard-interactive')
                if (savedIdx > 0 && kiIdx >= 0 && savedIdx > kiIdx) {
                    const [saved] = list.splice(savedIdx, 1)
                    list.splice(kiIdx, 0, saved)
                    log('hook: auth order adjusted', { saved: savedIdx, keyboardInteractive: kiIdx })
                }
            } catch (e) {
                log('hook: auth order adjust failed', String(e))
            }
            return result
        }
        proto[POPULATE_PATCH] = true
    }

    if (!sessionPatched) {
        log('hook: SSHSession patched')
    }
    sessionPatched = true
}

/** 从调用栈里找到正在执行认证的那个 SSHSession 实例 */
function findCallingSession (): any {
    try {
        const previousPrepare = (Error as any).prepareStackTrace
        const previousLimit = Error.stackTraceLimit
        Error.stackTraceLimit = 60
        ;(Error as any).prepareStackTrace = (_err: any, frames: any[]) => frames
        const frames: any = new Error().stack
        ;(Error as any).prepareStackTrace = previousPrepare
        Error.stackTraceLimit = previousLimit

        if (!Array.isArray(frames)) {
            return null
        }

        for (const frame of frames) {
            let self: any = null
            try {
                self = frame.getThis()
            } catch {
                self = null
            }
            if (self && Array.isArray(self.allAuthMethods) && typeof self.emitKeyboardInteractivePrompt === 'function') {
                return self
            }
        }
    } catch (e) {
        log('hook: stack walk failed', String(e))
    }
    return null
}

/**
 * 拿到 Tabby 正在使用的 tabby-ssh 模块。
 *
 * 先走普通模块解析；不行再按安装目录拼绝对路径。必须落到同一个
 * dist/index.js 上，否则 patch 的是另一份副本，不会影响 Tabby 自己的认证流程。
 */
function loadSshModule (): any {
    const attempts: string[] = ['tabby-ssh']

    try {
        attempts.push(path.join(path.dirname(process.execPath), 'resources', 'builtin-plugins', 'tabby-ssh'))
    } catch {
        // 非 Electron 环境，忽略
    }
    const resourcesPath = (process as any).resourcesPath
    if (resourcesPath) {
        attempts.push(path.join(resourcesPath, 'builtin-plugins', 'tabby-ssh'))
    }

    for (const target of attempts) {
        try {
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const mod = require(target)
            if (mod?.PasswordStorageService) {
                log('hook: tabby-ssh loaded', target)
                return mod
            }
            log('hook: module has no PasswordStorageService', target)
        } catch (e) {
            log('hook: require failed', { target, error: String(e) })
        }
    }
    return null
}
