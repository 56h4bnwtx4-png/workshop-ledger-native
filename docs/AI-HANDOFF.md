# AI / 新维护者接管说明

本文假设你拿到的是一个源码目录或 Git bundle，但没有任何聊天记录。按顺序阅读即可恢复上下文。

## 1. 这是什么

“段誉的段”是一个单车间、单老板使用的计件加工记账系统。iPad 是唯一业务写入端；Windows 只读；服务器控制台用于云端管理；云端保存正式账目和全量快照。

固定服务地址：`https://47-101-39-110.sslip.io`

服务器业务目录：`/opt/workshop-cloud`

部署 SSH 用户名：`deploy`

真实账号、密码和 SSH 私钥不在 Git 仓库中，必须由软件所有者单独提供。没有这些凭据时，不要尝试重置生产密码或重建数据库。

## 2. 先确认代码完整

在仓库根目录执行：

```powershell
git status --short
git log --oneline --decorate -1
git tag --list
```

当前基线应包含：

- `baseline-2026-11-02`
- `windows-v1.5.0`
- `server-admin-v1.1.0`
- `ipad-v1.5.0`
- `ipad-v1.5.1`
- `ipad-v1.5.2`
- `ipad-v1.5.3`
- `ipad-v1.5.4`
- `cloud-v0.5.0`

如果仓库丢失但留存了 `07-Git基线恢复包-2026-11-24.bundle`：

```powershell
git clone .\07-Git基线恢复包-2026-11-24.bundle workshop-ledger-native
git -C .\workshop-ledger-native bundle verify .\07-Git基线恢复包-2026-11-24.bundle
```

## 3. 各组件入口

| 组件 | 入口 | 说明 |
|---|---|---|
| iPad | `apps/ipad/WorkshopLedger/WorkshopLedgerApp.swift` | SwiftUI + SQLite + Keychain |
| iPad 数据模型 | `apps/ipad/WorkshopLedger/Models/Models.swift` | 账目、客户、员工、回款、工资、清账 |
| iPad 数据库 | `apps/ipad/WorkshopLedger/Database/Database.swift` | schema 迁移和本地持久化 |
| 云端通信 | `apps/ipad/WorkshopLedger/Services/RemoteLedgerService.swift` | HTTPS API、同步、恢复 |
| Windows | `apps/windows-client/main.js` | Electron 主进程、只读缓存 |
| Windows 渲染 | `apps/windows-client/renderer/` | 查看、统计、CSV、快照下载 |
| 控制台 | `apps/server-admin/main.js` | 管理员登录、账号/设备/快照管理 |
| 服务端 | `apps/cloud-server/src/server.js` | 多账号 API、认证、只读权限 |
| 服务端数据库 | `apps/cloud-server/src/` | SQLite、快照、恢复、审计 |

## 4. 数据流

1. iPad 在本机 SQLite 写草稿和正式记录。
2. 提交正式账单后，iPad 调 `PUT /api/v1/workshop` 上传完整工作区。
3. 服务端按账号隔离保存 SQLite，并写入审计日志。
4. 每天北京时间 02:00 生成全量快照，每账号保留最近 20 个成功快照。
5. Windows 每天第一次成功联网时拉取最新数据到只读缓存；失败不算当天成功。
6. Windows 可下载最近 10 个成功快照中的任意一个，但不能上传或修改。
7. 控制台使用独立的平台管理员账号管理账号、设备、快照和存储。

草稿不上云。卸载 iPad App 会删除本机草稿和 Keychain，升级时必须覆盖安装。

## 5. 关键业务不变量

- 一条流水的加工费 = 当时客户加工单价 × 数量 × 色数。
- 一条流水的员工工资 = 当时员工工资单价 × 数量 × 色数。
- 金额保留三位小数。
- 客户所有型号共用一个加工单价；员工共用一个工资单价。
- 第一次设置单价时覆盖该客户/员工以前尚未定价的流水；以后修改只影响新流水。
- 客户结算方式二选一：按批清账或按年回款，产生首笔付款后锁定。
- 按批清账可只结清部分流水，结清后流水锁定；只能整批撤销。
- 客户回款不绑定具体流水，不能超过截至回款日的未收加工费。
- 工资允许预支、多发；工资发放和客户回款只能整笔撤销。
- Windows 请求写入必须被服务端拒绝，不能只靠 UI 隐藏按钮。
- 台账与快照必须是全量历史，不是增量。
- 已有正式账单日期锁定；删除必须二次确认；含已结清流水的账单禁止删除。

修改任何金额、同步、结清或迁移逻辑前，先阅读 iPad `README.md` 和云端 `README.remote.md`。

## 6. 干净构建

### Windows 客户端

```powershell
cd apps/windows-client
npm ci
npm test
npm run test:integration
npm run dist
```

### 服务器控制台

```powershell
cd apps/server-admin
npm ci
npm test
npm run dist
```

锁文件已从真实 npm 仓库重新生成。如果 `npm ci` 报告锁文件不同步，不要直接手改 `resolved` 或 `integrity`，应在干净临时目录中按 `package.json` 重新生成并提交。

### 云端服务

```powershell
cd apps/cloud-server
npm test
docker compose up -d --build
docker compose ps
```

### iPad

在 macOS 上使用 XcodeGen 和无签名 arm64 流程，或运行 GitHub Actions `Build unsigned arm64 IPA`。Xcode 工程格式已固定为 `xcode15_3`，避免生成 Xcode 16 的未来格式导致 Xcode 15.4 无法打开。

## 7. 首次接管只读检查

拿到真实 SSH 私钥后，在密钥所在目录执行：

```bash
ssh -i .\workshop_ledger_deploy_20261102 \
  -o IdentitiesOnly=yes \
  -o UserKnownHostsFile=.\known_hosts \
  deploy@47.101.39.110
```

登录后先执行只读检查：

```bash
whoami
cd /opt/workshop-cloud
docker compose ps
curl -fsS https://47-101-39-110.sslip.io/health
sudo -n docker ps --format 'table {{.Names}}\t{{.Status}}'
df -h /opt/workshop-cloud
```

不要一开始就执行 `docker compose down -v`、删除 `/opt/workshop-cloud/data`、覆盖 `.env`、撤销 Caddy 证书卷或重置数据库。生产故障先复制现场，再变更。

## 8. 必须保留的生产数据

- `/opt/workshop-cloud/.env`
- `/opt/workshop-cloud/data/workshop-ledger.sqlite` 及 WAL/SHM
- `/opt/workshop-cloud/data/snapshots/`
- Caddy 证书 Docker volume
- 平台管理员、客户端账号和部署凭据

只替换源码后执行：

```bash
cd /opt/workshop-cloud
docker compose up -d --build
docker compose ps
curl -fsS https://47-101-39-110.sslip.io/health
```

## 9. 云端恢复顺序

1. 先确认要恢复的快照 ID、日期、账号和文件完整性。
2. 先备份当前数据库和 `.env`。
3. 优先使用服务端自带的快照预览/导入工具，不要手工拼接 SQLite。
4. 恢复后核对账单数量、客户数量、员工数量、金额和最近日期。
5. 用 iPad 从云端恢复指定快照，再核对本地数据。
6. 确认无误后才清理旧现场，且保留审计记录。

具体命令以 `apps/cloud-server/README.remote.md` 为准。

## 10. 换服务器或换地址

当前客户端把服务器地址写死在代码中。更换 IP 需要同时修改：

- `apps/ipad/WorkshopLedger/Services/RemoteLedgerService.swift`
- `apps/windows-client/cloud-client.js`
- `apps/server-admin/admin-client.js`
- 云服务器 Caddy/域名配置

然后重新构建并安装三端。不能只改服务器而不更新客户端。更合理的长期方案是真实域名 + 可远程配置的服务器地址，但这不属于本轮范围。

## 11. 已知限制

- 没有异地备份。服务器磁盘整体损坏时，数据库和同盘快照可能一起丢失。
- 没有外部存活监控、磁盘告警和日志轮转。
- 没有 Swift 单元测试。
- Windows 安装包和控制台没有商业代码签名。
- iPad IPA 无签名，只能按现有 TrollStore 流程安装。
- 服务器旧目录存在 3 个未登记的迁移副本；它们与已登记快照哈希相同，不是缺失数据。未经所有者确认不要删除。

## 12. 任何维护者的红线

- 不把密码、私钥、`.env`、SQLite、快照、日志提交到 Git。
- 不删除生产数据来“修复构建”。
- 不把 Windows 改成可写。
- 不让草稿进入云端快照。
- 不在未备份时修改数据库 schema。
- 不为了让测试通过而伪造锁文件依赖、校验值或版本号。
- 不在聊天、文档或工单中粘贴真实密码和私钥。