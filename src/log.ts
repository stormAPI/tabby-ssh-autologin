import * as fs from 'fs'
import * as path from 'path'

/**
 * 插件诊断日志。
 * Tabby 渲染进程的 console 不会写进 log.txt，出问题时只能靠独立文件。
 *
 * 文件：%APPDATA%\tabby\ssh-autologin.log
 */

const MAX_SIZE = 512 * 1024

function tabbyDir (): string {
    const roaming = process.env.APPDATA
        ?? path.join(process.env.USERPROFILE ?? '.', 'AppData', 'Roaming')
    return path.join(roaming, 'tabby')
}

export function logPath (): string {
    return path.join(tabbyDir(), 'ssh-autologin.log')
}

/** 启动时调用一次，避免日志无限增长 */
export function rotateLog (): void {
    try {
        const file = logPath()
        if (fs.existsSync(file) && fs.statSync(file).size > MAX_SIZE) {
            fs.renameSync(file, file + '.1')
        }
    } catch {
        // 纯诊断，失败忽略
    }
}

export function log (tag: string, payload?: any): void {
    try {
        let body = ''
        if (payload !== undefined) {
            body = typeof payload === 'string' ? payload : JSON.stringify(payload)
        }
        fs.appendFileSync(logPath(), `${new Date().toISOString()} [${tag}] ${body}\n`)
    } catch {
        // 纯诊断，失败忽略
    }
}
