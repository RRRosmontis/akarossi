# Rossi Mail API

Base URL：`https://api.mail.akaros.si`

## 认证与权限

除 `GET /api/health` 外，所有 REST API 和 MCP 请求均使用：

```http
Authorization: Bearer <API_KEY>
```

- 管理员密钥：访问全部邮件、地址、转发规则和 catch-all。
- 子账户密钥：仅访问 `mailbox` 等于自身地址的邮件及附件，仅以自身地址发件，仅管理自身转发规则；不能管理 catch-all 或其他地址。
- 子账户的 `destinations` 响应为空，不能读取全局目标地址清单。
- 子账户密钥在 D1 中仅保存 SHA-256 哈希。

`GET /api/me` 返回当前密钥信息：

```json
{
  "role": "account",
  "account": "shirobana@akaros.si",
  "manage_all_accounts": false,
  "manage_catch_all": false
}
```

管理员的 `role` 为 `admin`，`account` 为 `null`，两个管理权限均为 `true`。

## 通用响应与错误

成功响应为 JSON；附件下载返回二进制。错误格式：

```json
{
  "error": "错误说明",
  "details": {}
}
```

常见状态码：`400` 参数错误、`401` 密钥无效、`403` 权限不足、`404` 对象不存在或不属于当前账户、`409` 操作冲突、`502` SMTP/上游错误、`503` 服务未配置。

## REST API

### 健康检查

`GET /api/health`，无需认证。

### 发件

`POST /api/send`，`Content-Type: application/json`。

```json
{
  "from": "no-reply@akaros.si",
  "from_name": "Rossi Mail",
  "to": ["recipient@example.com"],
  "cc": [],
  "bcc": [],
  "subject": "测试",
  "text": "纯文本正文",
  "html": "<p>可选 HTML 正文</p>",
  "in_reply_to": "<optional-message-id@example.com>",
  "references": "<optional-message-id@example.com>",
  "attachments": [
    {"name": "hello.txt", "type": "text/plain", "data": "aGVsbG8="}
  ]
}
```

字段：

- `from`：可选。管理员默认 `no-reply@akaros.si`；子账户始终只能使用自身地址。
- `to`、`cc`、`bcc`：邮件地址数组，至少一个收件人，总计最多 50 个。
- `subject`：最长 200 字符。
- `text`、`html`：正文，单种正文最大 2 MB。
- `attachments`：最多 10 个，`data` 为不带 data URL 前缀的 base64，总大小不超过 10 MiB。
- `in_reply_to`、`references`：回复邮件时可选的 RFC 5322 邮件头。

成功返回 `201`：

```json
{
  "message": {"id": "uuid", "folder": "sent", "status": "sent"},
  "smtp_response": "250 2.0.0 OK: queued"
}
```

SMTP 失败时返回 `502`，D1 中保留 `failed` 记录。

### 邮件列表

`GET /api/messages?folder=inbox&limit=50`

查询参数：

- `folder`：`inbox`（默认）、`sent`、`failed`、`outbox`、`junk`（垃圾邮件箱）、`trash`（垃圾箱）、`all`。
- `direction`：可选，`in` 或 `out`。
- `q`：可选，按主题、发件人或摘要搜索。
- `limit`：1–100，默认 50。

子账户只能得到自身地址的记录。响应：

```json
{"messages": [{"id": "uuid", "subject": "主题", "snippet": "摘要", "mailbox": "user@akaros.si"}]}
```

### 邮件详情

`GET /api/messages/:id`

返回完整 `text`、`html`、地址、状态、Message-ID 和附件元数据。子账户访问其他邮件返回 `404`。

### 已读与文件夹

`PATCH /api/messages/:id`

```json
{"is_read": true}
```

或：

```json
{"folder": "trash"}
```

`folder` 支持 `inbox`、`trash`、`junk`。发件记录移动到 `inbox` 时自动回到其发件文件夹。

`垃圾邮件`（`junk`）与 `垃圾箱`（`trash`）相互独立：`trash` 用于手动删除的邮件；`junk` 用于过滤规则拦截或手动标记的垃圾邮件，可在 Webmail 中查看、恢复（`folder: "inbox"`）或永久删除。

### 删除邮件

- `DELETE /api/messages/:id`：移入垃圾箱（已在垃圾箱中的邮件会被永久删除）。
- `DELETE /api/messages/:id?permanent=1`：永久删除邮件、正文及附件对象。

### 管理员邮箱（外置 IMAP 镜像）

规则命中的 `junk` 邮件和被丢弃（`discard`）/`reject` 的邮件不会投递到管理员邮箱（`admin@akaros.si`，外置 IMAP / Apple Mail 桥账户），桥接口也不会返回这些邮件。`admin_enabled`（设置页的「启用管理员邮箱」复选框）关闭后，新收到的正常来信仍保存在 D1，但不会投递到管理员邮箱（桥列表、按 ID 读取和附件读取均不可见，定时补偿同步也不会拉取）；历史已投递邮件不受影响。

### 下载附件

`GET /api/attachments/:id`，使用 Bearer 认证，返回原始二进制和 `Content-Disposition`。子账户访问其他账户附件返回 `404`。

## Email Routing API

Cloudflare Email Routing 的 catch-all 始终指向 `rossi-mail-api` Worker，Webmail 设置页的「默认转发规则」控制的是 **Worker 内部的外部转发策略**，不会关闭 Cloudflare catch-all。正常留存的邮件先保存到 D1（并按 `admin_enabled` 镜像到管理员邮箱），再按策略通过 `message.forward()` 进行外部转发；转发失败不会删除已保存的副本。

外部转发优先级：先匹配已启用的具体收件地址规则（命中则转发到该规则的目标地址），未命中时执行默认转发策略。

### 路由状态

`GET /api/routing`

返回 `settings`、`default_forwarding`、`admin_enabled`、`catch_all`、`rules`、`destinations`、`cf_routing` 和 `access`。`rules` 保存在 D1，包含各收件地址的外部转发目标与启停状态。子账户只返回自身规则，`catch_all`、`default_forwarding` 和 `admin_enabled` 为 `null`，`destinations` 为 `[]`。

### 新增转发规则

`POST /api/routing/rules`

```json
{
  "address": "user@akaros.si",
  "destination": "verified@example.com",
  "name": "可选名称",
  "enabled": true
}
```

目标地址必须已通过 Cloudflare 验证，不能与收件地址相同，也不能是本域地址（防循环）。规则写入 D1 后立即生效，不改动 Cloudflare 路由规则本身。子账户只能使用自身地址作为 `address`。

### 修改转发规则

`PUT /api/routing/rules/:id`

可提交部分字段：

```json
{"destination": "verified@example.com", "name": "名称", "enabled": false}
```

只能修改当前账户有权管理的规则。

### 删除转发规则

`DELETE /api/routing/rules/:id`

删除对应的 D1 收件地址转发规则。catch-all（默认策略）不使用此接口。

### 配置默认转发策略与管理员邮箱（仅管理员）

`PUT /api/routing/catch-all`

```json
{"enabled": true, "action": "worker"}
```

- 支持部分字段提交，未提交的字段保持当前值。
- `action`：`worker`、`drop` 或 `forward`。
- `enabled: false`：仅留信（正常邮件存入收件箱并按 `admin_enabled` 镜像到管理员邮箱），不进行外部转发。
- `action: "worker"`（按转发规则处理）：按已启用的收件地址规则外部转发；下方规则全部停用时仅留信不转发。
- `action: "forward"`：需要 `destination`（已验证外部地址）。未命中启用地址规则的邮件留信同时额外转发到该地址。
- `action: "drop"`：未命中启用地址规则的邮件直接丢弃（不入库、不同步、不转发）。
- `admin_enabled`（布尔值）：即「启用管理员邮箱」，控制新收到的正常来信是否投递到 `admin@akaros.si`（外置 IMAP）。默认 `true`。
- 子账户调用返回 `403`。

### 添加目标地址

`POST /api/routing/destinations`

```json
{"email": "destination@example.com"}
```

Cloudflare 会向目标邮箱发送验证邮件。Webmail 提供已验证地址自动补全，也可手动输入。

## 过滤与丢弃规则 API

规则按 `position`（再由 `created_at` 排序）**从上到下逐条匹配，命中第一条后停止**；未命中任何规则默认保留到收件箱（implicit keep）。可用来把垃圾邮件移入 `junk`、静默丢弃、SMTP 拒收或设白名单。

规则对象字段：

- `name`：名称（可选，≤80 字符）。
- `mailbox`：作用范围。管理员可填 `"*"`（全部邮箱）或具体 `@akaros.si` 地址；子账户强制为自身地址。
- `enabled`：是否启用（默认 `true`）。
- `match`：`"all"`（满足全部条件，默认）或 `"any"`（满足任一条件）。
- `action`：`"junk"`（移入垃圾邮件箱）、`"discard"`（静默丢弃，不保存不退信）、`"reject"`（SMTP 退信拒收）、`"inbox"`（白名单保留进收件箱并停止后续规则）。
- `conditions`：1–10 个条件对象数组，每个条件含：
  - `field`：`from`（发件人地址，含信封发件人）、`from_name`（发件人名称）、`domain`（发件域名）、`to`（收件地址）、`subject`（主题）、`body`（正文文本与 HTML 纯文本）、`has_attachment`（是否有附件）。
  - `op`：`contains`、`equals`、`not_contains`、`domain_is`（仅 `domain` 字段，匹配该域名及其子域，忽略大小写）。`has_attachment` 固定用 `equals`。
  - `value`：匹配值（1–200 字符，`has_attachment` 为 `"yes"` 或 `"no"`）。

接口列表（子账户只能读写 `mailbox` 等于自身地址的规则，且看不到全局 `*` 规则）：

| 方法与路径 | 用途 |
|---|---|
| `GET /api/filter-rules` | 返回当前账户可见的全部规则（`{ "rules": [...] }`） |
| `POST /api/filter-rules` | 新建规则，返回 `201 { "rule": {...} }` |
| `PUT /api/filter-rules/:id` | 部分字段更新（如 `{"enabled": false}`） |
| `DELETE /api/filter-rules/:id` | 删除规则 |
| `PUT /api/filter-rules/reorder` | 按优先级调整顺序，body 为 `{"ids": ["id1", "id2"]}` |
| `POST /api/filter-rules/preview` | 只读预览测试：提交 `match`、`conditions` 和可选 `mailbox`，返回最近最多 200 封来信的匹配数与前 10 封摘要（基于发件人、主题与 300 字摘要，不修改任何数据） |

## SMTP 发件配置 API（仅管理员）

SMTP 配置由 D1 `settings` 中的覆盖项与 Worker 环境变量默认值合并而成。保存后立即对 REST `/api/send` 和 MCP `send_email` 生效，无需重新部署 Worker。**所有 `/api/smtp` 接口仅限 `role=admin` 调用**（子账户返回 `403`，未认证返回 `401`）。

| 方法与路径 | 用途 |
|---|---|
| `GET /api/smtp` | 返回当前生效的非敏感 SMTP 配置及密码状态（不返回密码原文） |
| `PUT /api/smtp` | 部分字段更新 SMTP 配置；新密码加密后写入 D1 |
| `DELETE /api/smtp` | 清除 D1 覆盖（含自定义密码），恢复 Worker 环境变量默认配置 |
| `POST /api/smtp/reveal` | 按需获取当前正在使用的 SMTP 密码明文（方便配置第三方客户端；仅限管理员，响应带 `Cache-Control: no-store`） |

`GET /api/smtp` 返回的 `smtp` 字段：

- `host`、`port`、`username`、`default_from`、`default_name`：当前生效值。
- `has_password`：是否有可用密码。
- `password_source`：`worker_secret`（使用 `BREVO_SMTP_KEY`）、`d1_encrypted`（使用网页保存的自定义加密密码）、`none`（无密码）、`decrypt_error`（密文解密失败需重输）。
- `customized`：是否存在 D1 覆盖；`password_error`：异常说明；`updated_at`：更新时间。

`PUT /api/smtp` 请求字段（全部可选，部分更新）：

- `host`：SMTP 主机域名或 IP（不带 `https://` 前缀或端口）。
- `port`：仅支持 `465`（隐式 SSL/TLS）或 `587`、`2525`（强制 STARTTLS）。
- `username`：SMTP 用户名。
- `default_from`：默认发件地址，必须是 `@akaros.si` 地址（子账户发件仍强制用自身地址）。
- `default_name`：默认发件人名称（≤80 字符）。
- `password`：新的 SMTP 密码（1–512 字符，不能含换行）。**留空或不传表示不修改密码**。服务端用 `MAIL_API_KEY` 派生的 AES-GCM 密钥加密后存入 D1，接口不会回显明文。
- `use_worker_password: true`：清除自定义密码、恢复使用 Worker Secret `BREVO_SMTP_KEY`（保留其他非密码设置）。

### 按需查看当前密码

`POST /api/smtp/reveal`（无请求体）。仅管理员可调用（子账户返回 `403`）。返回当前生效的密码（无论当前用的是 Worker Secret `BREVO_SMTP_KEY` 还是网页保存的自定义加密密码）：

```json
{"password": "当前生效的密码", "password_source": "worker_secret"}
```

普通 `GET /api/smtp` 仍不返回密码，密码仅在显式调用此接口时按需下发，且响应禁止缓存。

## 地址收发统计 API

`GET /api/address-stats`（需 Bearer 认证）。按地址汇总当前 D1 在库邮件的收件与发件数量（一条聚合 SQL 返回）：

- `stats`：数组，每项 `{ "address": "x@akaros.si", "received": 0, "sent": 0 }`，按 `received + sent` 降序排列。管理员返回全部在库地址；子账户仅返回本人地址。
- `total_received`、`total_sent`：列表合计。
- 口径：`received` 为 `direction='in'` 的全部在库邮件（含 `inbox`/`junk`/`trash`，不含已永久删除）；`sent` 为 `direction='out'` 且 `status='sent'`（成功发出）的邮件，不含失败/排队记录。


示例（拦截某个发件域名及其子域到垃圾邮件箱）：

```json
{
  "name": "拦截示例垃圾域名",
  "mailbox": "*",
  "match": "all",
  "action": "junk",
  "conditions": [
    { "field": "domain", "op": "domain_is", "value": "example-spam.com" }
  ]
}
```

## MCP

端点：`POST https://api.mail.akaros.si/mcp`

使用同一个 Bearer API Key，采用无状态 Streamable HTTP，支持 `initialize`、版本协商、`ping`、`tools/list`、`tools/call` 和通知。支持协议版本：2024-11-05、2025-03-26、2025-06-18、2025-11-25、2026-07-28。

客户端配置示例：

```json
{
  "mcpServers": {
    "rossi-mail": {
      "type": "http",
      "url": "https://api.mail.akaros.si/mcp",
      "headers": {"Authorization": "Bearer <API_KEY>"}
    }
  }
}
```

工具：

- `send_email`：参数与 `POST /api/send` 相同。
- `list_emails`：`folder`（含 `inbox`、`junk`、`trash`、`sent`、`failed`、`outbox`、`all`）、`direction`、`q`、`limit`。
- `get_email`：`id`。
- `get_attachment`：`id`，返回附件元数据和 `data_base64`。

MCP 与 REST 使用完全相同的账户权限。子账户工具调用不会读取或修改其他账户的数据。

## 收件限制

单封接收邮件默认最大 20 MiB，最多 15 个附件。正文与附件在 D1 中分块存储。API 不会返回 Brevo、Cloudflare 或其他账户密钥。`junk` 邮件与普通丢弃规则不会镜像至管理员邮箱 IMAP。
