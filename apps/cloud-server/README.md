# 车间计件 · 多账号云端服务 v0.4.0

这是一个不依赖第三方 npm 包的 Node.js 服务端。一个客户账号代表一个独立车间；账单、客户、员工、型号、快照、审计日志和存储统计均按账号隔离。

## 账号与终端规则

- 不开放公开注册。客户账号只能由平台管理员在 `/platform` 创建或邀请。
- 每个账号有一个共享写入名额：iPad 与安卓客户端互斥。
- 每个账号另有且仅有一个 Windows 只读名额，可与写入终端同时登录。
- Windows 会话在服务端固定为只读，任何上传、修改或删除请求都会被拒绝。
- 设备解绑后旧令牌立即失效，并通过设备代次阻止旧设备重新上传。
- 新账号使用临时密码；首次登录必须先修改密码。
- 账号停用或到期后进入 30 天只读宽限期；期满后不能继续读取。
- 软删除账号保留 30 天，平台管理员可以恢复。
- 草稿永远只保存在客户端本机，不进入云端数据或快照。

## 已实现

- 多租户 SQLite V2 数据库和旧单账号数据自动迁移
- 平台管理后台：创建账号、临时密码、启停、到期日、重置密码
- 设备列表、主动解绑、平台紧急解绑
- 账号级工作区 revision
- 每日北京时间 02:00 为每个有数据的活动账号生成全量快照
- 每个账号独立快照目录，按月归档，每个账号只保留最近 20 个成功快照
- 客户端只显示最近 10 个成功快照，可任选下载
- UTF-8 BOM CSV 导出，不含提交时间
- 账号级审计日志与存储占用统计
- 密码 scrypt 哈希、登录令牌只保存哈希、登录限流
- Docker Compose + Caddy 自动 HTTPS
- 自动化测试覆盖租户隔离、设备名额、只读、宽限期、快照、CSV、软删除和旧库迁移

## 目录

```text
src/                          服务端源码
test/api.test.js              自动化测试
Dockerfile
docker-compose.yml
Caddyfile
.env.example
data/                         运行时生成，不提交
```

运行时目录结构：

```text
data/
  workshop-ledger.sqlite
  snapshots/
    tenants/
      <accountId>/
        2026-10/
          workshop-ledger-2026-10-31_020000-123-a1b2c3.json.gz
```

## 服务器准备

1. 一台可运行 Docker 的 Linux 云服务器。
2. 安全组开放 `22`、`80`、`443`；`8080` 只供容器内网使用。
3. 为服务准备独立域名或子域名，并添加 A 记录指向服务器公网 IP。
4. 中国大陆地域通常要求域名备案；未备案时可使用香港或其他合规地域。

## 部署

```bash
ssh <部署账号>@<服务器地址>
# 上传本项目目录后进入目录
cp .env.example .env
chmod 600 .env
# 编辑 .env：
#   PLATFORM_ADMIN_USERNAME / PLATFORM_ADMIN_PASSWORD
#   DOMAIN
#   BOOTSTRAP_ACCOUNT_* 可选
docker compose up -d --build
docker compose ps
```

验证：

```bash
curl https://<你的域名>/health
```

平台管理后台：

```text
https://<你的域名>/platform
```

旧地址 `/admin` 会永久重定向到 `/platform`。

## 修改平台管理员或初始账号密码

直接修改 `.env` 不会自动覆盖数据库密码。修改后执行：

```bash
docker compose run --rm app node src/sync-passwords.js
```

该命令会：

- 创建或更新平台管理员密码，并使平台后台旧会话失效；
- 若配置了 `BOOTSTRAP_ACCOUNT_*`，创建该客户账号或重置其密码；
- 重置客户密码后，该账号首次登录必须再次修改密码。

日常新增客户账号请直接在 `/platform` 创建，不需要修改 `.env`。

## 快照

- 服务每 30 秒检查一次北京时间。
- 当天 02:00 后，如果对应账号还没有 scheduled 快照，会补生成一次。
- 服务在 02:00 后启动也会补生成当天快照。
- 手动为所有有数据账号生成快照：

```bash
docker compose exec app node src/create-snapshot.js
```

- 为指定账号生成快照：

```bash
docker compose exec app node src/create-snapshot.js --account=<accountId>
```

- 每个快照都包含生成时点的全部历史正式账单、客户和员工档案，采用全量快照，不是增量，且不包含草稿。
- 每次生成新快照后，按账号自动删除超过最近 20 个的最旧快照及其文件。平台管理页也可以主动永久删除任意单份快照，删除操作会写入审计日志；当天已删除的自动快照不会在当天被定时任务重新生成，次日仍按正常计划生成。
- 客户端只查询最近 10 个成功快照，Windows 管理端可任选下载。

## 从快照恢复账号数据

快照恢复会覆盖目标账号当前的正式工作区，操作前先确认目标账号、快照日期，并额外保留整盘备份。

先把 `.json.gz` 快照放进服务器的 `data/import/`，再执行预览：

```bash
docker compose exec app node src/import-snapshot.js \
  --file=/data/import/<快照文件名>.json.gz \
  --login=<客户登录账号> \
  --dry-run
```

确认输出中的账单、客户、员工数量无误后，执行真实导入：

```bash
docker compose exec app node src/import-snapshot.js \
  --file=/data/import/<快照文件名>.json.gz \
  --login=<客户登录账号> \
  --confirm
```

灾备时如果数据库已丢失，先由平台管理员重建客户账号，再导入旧快照。由于新账号 ID 与原快照不同，必须显式增加：

```bash
--allow-account-id-mismatch
```

该参数只用于可信的灾备恢复，不要用于日常操作。

## 数据备份

服务器只有一块数据盘时，至少把整个 `data/` 目录备份到另一台电脑、NAS 或对象存储：

```bash
tar -czf workshop-cloud-data-$(date +%F).tar.gz data/
```

不要只备份 SQLite 文件而遗漏 `snapshots/`。数据库使用 WAL 模式，在线复制时应同时包含 `-wal`、`-shm`，或先停止容器再复制整个目录。

## 客户端 API

### 登录

```http
POST /api/v1/auth/login
Content-Type: application/json

{
  "username": "workshop-a",
  "password": "temporary-password",
  "clientType": "ios",
  "deviceId": "ios-设备稳定标识",
  "deviceName": "车间 iPad"
}
```

`clientType` 只接受：

- `ios`：占用共享 `writer` 名额
- `android`：占用共享 `writer` 名额
- `windows`：占用独立 `windows` 名额，固定只读

返回 Bearer token、账号、设备、访问状态和 `mustChangePassword`。

### 修改密码

```http
POST /api/v1/auth/change-password
Authorization: Bearer TOKEN
Content-Type: application/json

{
  "currentPassword": "temporary-password",
  "newPassword": "new-password-at-least-10"
}
```

临时密码未修改前，服务端只允许账号资料与修改密码接口。

### 账号与设备

```http
GET /api/v1/account
GET /api/v1/devices
POST /api/v1/devices/unbind
```

主动解绑请求：

```json
{ "deviceId": "当前设备稳定标识" }
```

### 读取工作区

```http
GET /api/v1/workshop
Authorization: Bearer TOKEN
```

返回当前账号全量数据、`revision`、`updatedAt`、`latestSnapshot`、账号、设备和访问状态。

### 上传工作区

```http
PUT /api/v1/workshop
Authorization: Bearer TOKEN
Content-Type: application/json

{
  "data": {
    "schemaVersion": 2,
    "customers": [],
    "employees": [],
    "bills": [],
    "settlementBatches": []
  }
}
```

只有 `writer` 会话且账号可写时才能上传；Windows 会话固定返回 `403`。

### 快照

```http
GET /api/v1/snapshots?limit=10
GET /api/v1/snapshots/{id}/json
GET /api/v1/snapshots/{id}/download
```

下载响应头 `X-Snapshot-SHA256` 可用于完整性校验。

## 本地开发与测试

要求 Node.js 24 或更高版本。

```bash
npm test
```

测试会使用临时数据目录，不会修改部署数据。

不配置 `.env` 直接启动会被生产配置校验拒绝，避免空密码或占位密码进入公网。本地调试可复制 `.env.example` 为 `.env` 并填写测试值。

## 上线检查

- `/platform` 使用独立强密码，且不与任何客户账号相同。
- `.env` 文件权限为 `600`，不提交到 Git。
- 只开放 22、80、443；不对公网暴露 8080。
- 定期把整个 `data/` 备份到另一块磁盘或异地存储。
- 在平台后台检查账号状态、设备绑定、存储占用和审计日志。