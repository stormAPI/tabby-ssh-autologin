// Tabby 宿主最小的类型声明（只声明本插件真正用到的成员）。
// 运行时的真实实现由 Tabby 的模块桥接提供。

declare module 'tabby-settings' {
    export abstract class SettingsTabProvider {
        id: string
        title: string
        icon: string
        weight: number
        prioritized: boolean
        getComponentType (): any
    }
}

declare module 'tabby-ssh' {
    // Tabby 内置 SSH 插件，用于挂接密码查询
    export const PasswordStorageService: any
}
