# Tabby SSH 默认密码（tabby-ssh-autologin）

给 Tabby 的 SSH 连接加一层「按 IP 的默认密码」：

1. 先尝试**免密**（私钥 / SSH Agent）；
2. 免密失败，自动使用该主机配置的**默认密码**；
3. 默认密码也不行，才弹出密码输入框让你手输；
4. 连接成功后，还可以自动执行该主机配置的**登录命令**（可选）。

一个 IP 下可以有多个端口、多个账号，密码按「主机」「主机:端口」「用户名+主机:端口」分级保存，互不串用。

## 原理

Tabby 内置的 `tabby-ssh` 在认证时的顺序是：

```
none → publickey(私钥) → agent → profile 里写的密码
     → keyboard-interactive → 已保存密码 → 弹框输入
```

而「已保存密码」是 `populateStoredPasswordsForResolvedUsername()` 通过
`PasswordStorageService.loadPassword(profile, username)` 取回来的，插在「弹框输入」之前。

本插件只做一件事：**在 Tabby 自己没有存密码时，让 `loadPassword()` 返回这里配置的默认密码**。
于是整个顺序天然变成「先免密 → 默认密码 → 手输」，不需要改 profile、不需要改 config、
也不碰 Tabby 的认证流程本身。

- 只 patch 了 `PasswordStorageService.prototype.loadPassword`
- 如果 Tabby 自己存过密码（keytar / Vault），**优先用 Tabby 的**
- 不改 `profile.options`，不会把密码写进 `config.yaml`

### 为什么第一版还会弹窗（1.0.1 修复）

OpenSSH 服务器通常同时支持 `password` 和 `keyboard-interactive`。Tabby 的
`allAuthMethods` 里 **keyboard-interactive 排在 saved-password 之前**，所以
`handleAuth()` 会先挑中它：

```js
// tabby-ssh: handleAuth()
if (method.type === 'keyboard-interactive') {
    ...
    if (method.savedPassword) { /* 把密码填进 responses */ }
    this.emitKeyboardInteractivePrompt(prompt)   // ← 仍然推给 UI
    responses = await prompt.promise             // ← 仍然等用户点确认
}
```

密码明明已经填好了，面板还是要弹。1.0.1 的做法：

1. **接管 `emitKeyboardInteractivePrompt`**：所有问题都已有答案（纯密码场景）时不推给 UI，
   直接 `respond()`，用户完全看不到面板；只有 OTP / 验证码这类填空题才正常弹出
   （此时密码已预填，只需填验证码）
2. 补上 Tabby 只认英文 `/password/` 的预填缺陷（中文「密码」「口令」也能识别）
3. **调整认证顺序**：把 `saved-password` 挪到 `keyboard-interactive` 之前，服务器支持
   `password` 时直接走纯密码认证

`SSHSession` 没有从 tabby-ssh 导出，所以挂接点选在 `SSHTabComponent.setupOneSession`
（它导出了），在会话创建完成、`connect()` 之前拿到原型改方法；另有调用栈兜底路径。


## 使用

安装后重启 Tabby，打开 **设置 → SSH 默认密码**（插件分组里），填写：

| 字段 | 说明 |
| --- | --- |
| 主机 / IP | 必填，例如 `192.168.1.10` |
| 端口 | 留空 = 该主机所有端口；填了就只对那个端口生效 |
| 用户名 | 留空 = 该主机所有账号；填了就只对那个账号生效 |
| 默认密码 | 与「连接后命令」至少填一项 |
| 连接后命令 | 可选，多行则逐行执行；支持 `%h` 主机、`%r` 用户名、`%p` 端口 |
| 备注 | 可选 |

匹配优先级：`用户名+端口` > `端口` > `用户名` > `仅主机`。

**profile 的认证方式请保持「Automatic」**，否则 Tabby 自己就不会尝试免密/密码的完整序列。

## 连接后执行命令

适合「连上就先 `cd /opt/app` 再看日志」这类固定动作，或者顺手检查磁盘、拉一下代码。

- **时机**：`SSHTabComponent.initializeSessionMaybeMultiplex()` 里 `SSHShellSession.start()`
  已经完成（`requestPTY` + `requestShell` 都成功、`open = true`），再等 0.6 秒让 MOTD /
  登录横幅输出完，才把命令写进 shell，避免被吞掉。
- **每个终端标签执行一次**：新开标签、断线重连都算新会话；同一标签内不会重复。
- **只发一次整段文本**，多行原样写入，由远端 shell 逐行执行（`cd a\nls` 能正常工作）。
- 用密钥登录、没有密码的主机也能单独配命令，密码留空即可。
- 匹配规则与默认密码完全一致，命中的是同一张表的记录。

挂接点和默认密码是两处独立的 patch，互不影响：

```js
SSHTabComponent.prototype.initializeSessionMaybeMultiplex =
  async function (...) {
    const result = await original.apply(this, args)  // 内部已 await session.start()
    schedulePostConnect(this)                        // 0.6s 后 session.write(...)
    return result
  }
```

## 存储

- 数据文件：`%APPDATA%\tabby\ssh-autologin.json`
- 密码用 **AES-256-GCM** 加密；密钥由「计算机名 + 系统用户名 + 固定串」经 PBKDF2(100k, SHA-256) 派生，salt 随机并随文件保存
- 换电脑、改用户名后旧密码无法解密，需要在设置页重新录入
- 文件里不保存明文密码；日志里也不会出现密码

> 这是本机加密（防随手翻看 / 防同步泄露），不是硬件级密钥保护。
> 能读你 `%APPDATA%` 的进程本来也能读 `config.yaml`，请自行评估。

## 排错

- 日志：`%APPDATA%\tabby\ssh-autologin.log`
  - `hook: tabby-ssh loaded <path>` —— 成功挂接
  - `hook: require failed` —— 找不到内置 SSH 模块
  - `hook: using default password {host, port, user, entry}` —— 命中默认密码
  - `post-connect: commands sent {host, port, bytes}` —— 登录命令已发出
  - `post-connect: session closed before sending` —— 还没等到发送就关掉了标签
  - `post-connect: send failed` —— 写 shell 失败（一般是通道已断）
- 设置页顶部有状态条：绿色「默认密码已接管」才说明生效；红色会给出原因。

## 注意（已知行为）

- Tabby 自带的「清除已保存密码」只清它自己的存储，不会删除这里的记录，需要在本插件设置页删除
- 认证失败时 Tabby 会清掉它自己存的密码，但不会影响这里的配置，所以下次连接仍会先试默认密码
- 「命中次数」统计的是「默认密码被取用的次数」，不代表认证成功
