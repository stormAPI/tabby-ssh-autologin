"use strict";
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var __metadata = (this && this.__metadata) || function (k, v) {
    if (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v);
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.SshAutoLoginSettingsTab = void 0;
const common_1 = require("@angular/common");
const core_1 = require("@angular/core");
const hook_1 = require("./hook");
const log_1 = require("./log");
const settings_component_1 = require("./settings.component");
/**
 * 设置页条目。
 * 故意不 extends SettingsTabProvider：tabby-settings 若加载失败时我们仍然
 * 想把插件本体（密码挂接）加载起来，不能让整个插件因为设置页而炸掉。
 * Tabby 只要求实例上有 id/title/getComponentType。
 */
let SshAutoLoginSettingsTab = class SshAutoLoginSettingsTab {
    constructor() {
        this.id = 'ssh-autologin';
        this.title = 'SSH 默认密码';
        this.icon = 'key';
        this.weight = 10;
        this.prioritized = false;
    }
    getComponentType() {
        return settings_component_1.SshAutoLoginSettingsComponent;
    }
};
exports.SshAutoLoginSettingsTab = SshAutoLoginSettingsTab;
exports.SshAutoLoginSettingsTab = SshAutoLoginSettingsTab = __decorate([
    (0, core_1.Injectable)()
], SshAutoLoginSettingsTab);
// 动态解析 tabby-settings，解析不到就不注册设置页（插件其余功能照常）
let settingsTabToken = null;
try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    settingsTabToken = require('tabby-settings')?.SettingsTabProvider ?? null;
}
catch (e) {
    (0, log_1.log)('load tabby-settings failed', String(e));
}
const providers = [];
if (settingsTabToken) {
    providers.push({
        provide: settingsTabToken,
        useClass: SshAutoLoginSettingsTab,
        multi: true,
    });
}
let SshAutoLoginModule = class SshAutoLoginModule {
    constructor() {
        (0, log_1.rotateLog)();
        const status = (0, hook_1.installPasswordHook)();
        (0, log_1.log)('module loaded', status);
    }
};
SshAutoLoginModule = __decorate([
    (0, core_1.NgModule)({
        imports: [
            common_1.CommonModule,
        ],
        declarations: [
            settings_component_1.SshAutoLoginSettingsComponent,
        ],
        providers,
    }),
    __metadata("design:paramtypes", [])
], SshAutoLoginModule);
exports.default = SshAutoLoginModule;
