import { CommonModule } from '@angular/common'
import { Injectable, NgModule } from '@angular/core'
import { installPasswordHook } from './hook'
import { log, rotateLog } from './log'
import { SshAutoLoginSettingsComponent } from './settings.component'

/**
 * 设置页条目。
 * 故意不 extends SettingsTabProvider：tabby-settings 若加载失败时我们仍然
 * 想把插件本体（密码挂接）加载起来，不能让整个插件因为设置页而炸掉。
 * Tabby 只要求实例上有 id/title/getComponentType。
 */
@Injectable()
export class SshAutoLoginSettingsTab {
    id = 'ssh-autologin'
    title = 'SSH 默认密码'
    icon = 'key'
    weight = 10
    prioritized = false

    getComponentType (): any {
        return SshAutoLoginSettingsComponent
    }
}

// 动态解析 tabby-settings，解析不到就不注册设置页（插件其余功能照常）
let settingsTabToken: any = null
try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    settingsTabToken = require('tabby-settings')?.SettingsTabProvider ?? null
} catch (e) {
    log('load tabby-settings failed', String(e))
}

const providers: any[] = []
if (settingsTabToken) {
    providers.push({
        provide: settingsTabToken,
        useClass: SshAutoLoginSettingsTab,
        multi: true,
    })
}

@NgModule({
    imports: [
        CommonModule,
    ],
    declarations: [
        SshAutoLoginSettingsComponent,
    ],
    providers,
})
export default class SshAutoLoginModule {
    constructor () {
        rotateLog()
        const status = installPasswordHook()
        log('module loaded', status)
    }
}
