"use strict";
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.SshAutoLoginSettingsComponent = void 0;
const core_1 = require("@angular/core");
const hook_1 = require("./hook");
const store_1 = require("./store");
/**
 * 设置 → 插件 → SSH 默认密码
 * 用灰阶半透明配色，深浅两套 Tabby 主题都能正常显示。
 */
let SshAutoLoginSettingsComponent = class SshAutoLoginSettingsComponent {
    constructor() {
        this.entries = [];
        this.reveal = {};
        this.editingId = null;
        this.savedHint = '';
        this.formError = '';
        this.hook = { ok: false, message: '' };
        this.storeFile = '';
        this.draft = {
            host: '',
            portText: '',
            user: '',
            password: '',
            postConnect: '',
            note: '',
        };
    }
    ngOnInit() {
        this.hook = (0, hook_1.getHookStatus)();
        this.storeFile = store_1.passwordStore.getFilePath();
        this.refresh();
    }
    get canSave() {
        if (!this.draft.host.trim()) {
            return false;
        }
        if (this.editingId) {
            return true;
        }
        return !!(this.draft.password || this.draft.postConnect.trim());
    }
    onHost(e) { this.draft.host = e.target.value; }
    onPort(e) { this.draft.portText = e.target.value; }
    onUser(e) { this.draft.user = e.target.value; }
    onPassword(e) { this.draft.password = e.target.value; }
    onPostConnect(e) { this.draft.postConnect = e.target.value; }
    onNote(e) { this.draft.note = e.target.value; }
    toggleReveal(entry) {
        this.reveal[entry.id] = !this.reveal[entry.id];
    }
    toggleEnabled(entry) {
        store_1.passwordStore.setEnabled(entry.id, !entry.enabled);
        this.refresh();
    }
    edit(entry) {
        this.editingId = entry.id;
        this.formError = '';
        this.savedHint = '';
        this.draft = {
            host: entry.host,
            portText: entry.port ? String(entry.port) : '',
            user: entry.user ?? '',
            password: '',
            postConnect: entry.postConnect ?? '',
            note: entry.note ?? '',
        };
    }
    cancelEdit() {
        this.editingId = null;
        this.formError = '';
        this.resetDraft();
    }
    save() {
        this.formError = '';
        this.savedHint = '';
        const host = this.draft.host.trim();
        if (!host) {
            this.formError = '请填写主机或 IP';
            return;
        }
        const portText = this.draft.portText.trim();
        let port = null;
        if (portText) {
            const parsed = Number(portText);
            if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
                this.formError = '端口需为 1 - 65535 的整数，留空表示所有端口';
                return;
            }
            port = parsed;
        }
        let password = this.draft.password;
        if (!password) {
            const existing = this.editingId ? store_1.passwordStore.find(this.editingId) : null;
            if (existing) {
                password = existing.password;
            }
        }
        const postConnect = this.draft.postConnect.trim();
        if (!password && !postConnect) {
            this.formError = '默认密码和连接后命令至少填一项';
            return;
        }
        store_1.passwordStore.upsert({
            id: this.editingId,
            host,
            port,
            user: this.draft.user,
            password,
            postConnect: this.draft.postConnect,
            note: this.draft.note,
            enabled: this.editingId ? (store_1.passwordStore.find(this.editingId)?.enabled ?? true) : true,
        });
        this.savedHint = this.editingId ? '已保存修改' : '已添加';
        this.editingId = null;
        this.resetDraft();
        this.refresh();
    }
    remove(entry) {
        const label = `${entry.host}${entry.port ? ':' + entry.port : ''}${entry.user ? ' (' + entry.user + ')' : ''}`;
        // eslint-disable-next-line no-alert
        if (!window.confirm(`删除「${label}」的配置（默认密码 / 连接后命令）？`)) {
            return;
        }
        store_1.passwordStore.remove(entry.id);
        if (this.editingId === entry.id) {
            this.cancelEdit();
        }
        this.refresh();
    }
    resetDraft() {
        this.draft = { host: '', portText: '', user: '', password: '', postConnect: '', note: '' };
    }
    refresh() {
        this.entries = store_1.passwordStore.list();
        this.storeFile = store_1.passwordStore.getFilePath();
    }
};
exports.SshAutoLoginSettingsComponent = SshAutoLoginSettingsComponent;
exports.SshAutoLoginSettingsComponent = SshAutoLoginSettingsComponent = __decorate([
    (0, core_1.Component)({
        selector: 'ssh-autologin-settings-tab',
        template: `
<div class="sa-root">
  <h3 class="sa-title">SSH 默认密码</h3>
  <p class="sa-desc">
    按主机（IP）或「主机:端口」保存默认密码。连接时 Tabby 会先尝试私钥 / SSH Agent
    免密登录，失败后才使用这里的默认密码，仍然失败才会弹出密码输入框。<br>
    还可以给主机配置「连接成功后自动执行的命令」——用密钥登录的主机同样适用，密码留空即可。
  </p>

  <div class="sa-status" [class.sa-status-bad]="!hook.ok">
    <span class="sa-dot"></span>
    <span>{{ hook.message }}</span>
  </div>

  <div class="sa-card">
    <div class="sa-card-title">{{ editingId ? '编辑记录' : '新增记录' }}</div>
    <div class="sa-form">
      <label class="sa-field">
        <span>主机 / IP <b class="sa-req">*</b></span>
        <input [value]="draft.host" (input)="onHost($event)" placeholder="192.168.1.10 或 example.com">
      </label>
      <label class="sa-field sa-field-sm">
        <span>端口</span>
        <input [value]="draft.portText" (input)="onPort($event)" placeholder="留空=全部">
      </label>
      <label class="sa-field">
        <span>用户名</span>
        <input [value]="draft.user" (input)="onUser($event)" placeholder="留空=全部">
      </label>
      <label class="sa-field">
        <span>默认密码 <b class="sa-req">*</b></span>
        <input type="password" [value]="draft.password" (input)="onPassword($event)" [placeholder]="editingId ? '留空=保持原密码' : '登录密码'">
      </label>
      <label class="sa-field sa-field-wide">
        <span>连接成功后执行命令</span>
        <textarea rows="3" [value]="draft.postConnect" (input)="onPostConnect($event)"
          placeholder="可选。多行则逐行执行，支持 %h=主机 %r=用户名 %p=端口，例如：cd /opt/app"></textarea>
      </label>
      <label class="sa-field sa-field-wide">
        <span>备注</span>
        <input [value]="draft.note" (input)="onNote($event)" placeholder="可选，例如：内网测试机">
      </label>
    </div>
    <div class="sa-actions">
      <button class="sa-btn sa-btn-primary" [disabled]="!canSave" (click)="save()">{{ editingId ? '保存修改' : '添加' }}</button>
      <button class="sa-btn" *ngIf="editingId" (click)="cancelEdit()">取消</button>
      <span class="sa-ok" *ngIf="savedHint">{{ savedHint }}</span>
    </div>
    <div class="sa-error" *ngIf="formError">{{ formError }}</div>
  </div>

  <div class="sa-card">
    <div class="sa-card-title">已保存 {{ entries.length }} 条</div>
    <div class="sa-empty" *ngIf="!entries.length">还没有记录。填一个 IP 和默认密码（或连接后命令）即可。</div>
    <table class="sa-table" *ngIf="entries.length">
      <thead>
        <tr>
          <th>主机</th>
          <th>端口</th>
          <th>用户名</th>
          <th>密码</th>
          <th>登录命令</th>
          <th>命中</th>
          <th>状态</th>
          <th>操作</th>
        </tr>
      </thead>
      <tbody>
        <tr *ngFor="let e of entries" [class.sa-off]="!e.enabled">
          <td class="sa-mono">
            <span>{{ e.host }}</span>
            <div class="sa-note" *ngIf="e.note">{{ e.note }}</div>
          </td>
          <td class="sa-mono">{{ e.port ? e.port : '全部' }}</td>
          <td class="sa-mono">{{ e.user ? e.user : '全部' }}</td>
          <td class="sa-mono sa-pw">
            <span *ngIf="!reveal[e.id]">••••••••</span>
            <span *ngIf="reveal[e.id]">{{ e.password || '（未设置）' }}</span>
            <button class="sa-link" (click)="toggleReveal(e)">{{ reveal[e.id] ? '隐藏' : '显示' }}</button>
          </td>
          <td class="sa-cmd">
            <span *ngIf="e.postConnect" [title]="e.postConnect">已配置</span>
            <span *ngIf="!e.postConnect" class="sa-dim">—</span>
          </td>
          <td class="sa-dim">
            <span *ngIf="e.hitCount">{{ e.hitCount }} 次</span>
            <span *ngIf="!e.hitCount">未使用</span>
          </td>
          <td>
            <span class="sa-chip" [class.sa-chip-on]="e.enabled" (click)="toggleEnabled(e)">{{ e.enabled ? '启用' : '停用' }}</span>
          </td>
          <td class="sa-row-actions">
            <button class="sa-link" (click)="edit(e)">编辑</button>
            <button class="sa-link sa-danger" (click)="remove(e)">删除</button>
          </td>
        </tr>
      </tbody>
    </table>
  </div>

  <div class="sa-tip">
    <b>匹配优先级</b>：用户名+端口 &gt; 端口 &gt; 用户名 &gt; 仅主机。同一主机有多条时取最精确的一条；
    写了用户名/端口的记录不会串用到别的账号或端口上。<br>
    <b>连接后命令</b>：shell 就绪约 0.6 秒后发送，每个终端标签执行一次；多行会逐行执行，
    支持 <code>%h</code> 主机、<code>%r</code> 用户名、<code>%p</code> 端口。<br>
    <b>使用前提</b>：profile 的认证方式请保持「Automatic」，这样才会先试密钥、再试默认密码。<br>
    <b>存储</b>：密码经 AES-256-GCM 加密后保存在 <code>{{ storeFile }}</code>，
    密钥与本机（计算机名 + 系统用户名）绑定，换机或改用户名后需重新录入。<br>
    <b>注意</b>：Tabby 自带的「清除已保存密码」只清它自己的存储，不会动这里的记录；要删除请点上面的「删除」。
  </div>
</div>
`,
        styles: [`
:host { display: block; }
.sa-root { padding: 20px 24px 60px; max-width: 1020px; color: inherit; font-size: 13px; }
.sa-title { font-size: 18px; font-weight: 600; margin: 0 0 6px; }
.sa-desc { opacity: .72; line-height: 1.7; margin: 0 0 14px; }
.sa-status { display: flex; align-items: center; gap: 8px; padding: 8px 12px; border-radius: 6px;
  background: rgba(16, 185, 129, .12); border: 1px solid rgba(16, 185, 129, .35); margin-bottom: 16px; }
.sa-status-bad { background: rgba(239, 68, 68, .12); border-color: rgba(239, 68, 68, .35); }
.sa-dot { width: 8px; height: 8px; border-radius: 50%; background: #10b981; flex: 0 0 8px; }
.sa-status-bad .sa-dot { background: #ef4444; }
.sa-card { border: 1px solid rgba(128, 128, 128, .25); border-radius: 8px; padding: 14px 16px;
  margin-bottom: 16px; background: rgba(128, 128, 128, .06); }
.sa-card-title { font-weight: 600; margin-bottom: 12px; }
.sa-form { display: flex; flex-wrap: wrap; gap: 10px 12px; }
.sa-field { display: flex; flex-direction: column; gap: 5px; flex: 1 1 200px; min-width: 150px; }
.sa-field-sm { flex: 0 0 110px; min-width: 110px; }
.sa-field-wide { flex: 1 1 100%; }
.sa-field > span { font-size: 12px; opacity: .7; }
.sa-req { color: #ef4444; font-weight: 400; }
input, textarea { background: rgba(128, 128, 128, .12); border: 1px solid rgba(128, 128, 128, .3);
  border-radius: 5px; padding: 6px 9px; color: inherit; font-size: 13px; outline: none; width: 100%; box-sizing: border-box; }
textarea { resize: vertical; min-height: 62px; font-family: 'Cascadia Mono', Consolas, 'Courier New', monospace; line-height: 1.5; }
input::placeholder, textarea::placeholder { color: inherit; opacity: .35; }
input:focus, textarea:focus { border-color: #4c8bf5; }
.sa-actions { margin-top: 12px; display: flex; align-items: center; gap: 8px; }
.sa-btn { background: rgba(128, 128, 128, .18); color: inherit; border: 1px solid rgba(128, 128, 128, .3);
  border-radius: 5px; padding: 6px 14px; font-size: 13px; cursor: pointer; }
.sa-btn:hover:enabled { background: rgba(128, 128, 128, .3); }
.sa-btn-primary { background: #3b7ddd; border-color: #3b7ddd; color: #fff; }
.sa-btn-primary:hover:enabled { background: #336fb8; }
.sa-btn:disabled { opacity: .45; cursor: not-allowed; }
.sa-ok { color: #10b981; font-size: 12px; }
.sa-error { margin-top: 8px; color: #ef4444; font-size: 12px; }
.sa-table { width: 100%; border-collapse: collapse; font-size: 13px; }
.sa-table th { text-align: left; font-weight: 600; font-size: 12px; opacity: .6; padding: 6px 8px;
  border-bottom: 1px solid rgba(128, 128, 128, .25); white-space: nowrap; }
.sa-table td { padding: 8px; border-bottom: 1px solid rgba(128, 128, 128, .14); vertical-align: top; }
.sa-mono { font-family: 'Cascadia Mono', Consolas, 'Courier New', monospace; }
.sa-pw { white-space: nowrap; }
.sa-cmd { white-space: nowrap; color: #10b981; }
.sa-dim { opacity: .6; white-space: nowrap; }
.sa-note { font-family: inherit; font-size: 11px; opacity: .55; margin-top: 2px; white-space: normal; }
.sa-off td { opacity: .45; }
.sa-link { background: none; border: none; color: #4c8bf5; cursor: pointer; padding: 0 4px; font-size: 12px; }
.sa-link:hover { text-decoration: underline; }
.sa-danger { color: #ef4444; }
.sa-chip { display: inline-block; padding: 1px 9px; border-radius: 10px; font-size: 11px;
  background: rgba(128, 128, 128, .2); cursor: pointer; user-select: none; white-space: nowrap; }
.sa-chip-on { background: rgba(16, 185, 129, .18); color: #10b981; }
.sa-empty { opacity: .55; padding: 14px 0; }
.sa-tip { font-size: 12px; line-height: 1.9; opacity: .68; border-top: 1px dashed rgba(128, 128, 128, .3); padding-top: 12px; }
.sa-tip code { background: rgba(128, 128, 128, .18); padding: 1px 5px; border-radius: 3px; }
`],
    })
], SshAutoLoginSettingsComponent);
