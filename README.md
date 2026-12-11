# 段誉的段 / Workshop Ledger

本仓库是“段誉的段”车间计件记账软件的完整源码基线。建立日期：2026-11-02。

该仓库用于长期维护、故障接管和重新构建。正式数据不存放在本仓库；生产数据位于云服务器 `/opt/workshop-cloud/data`，本机草稿只存在于 iPad 应用沙盒。

## 当前版本

| 组件 | 目录 | 版本 | 职责 |
|---|---|---:|---|
| iPad 原生客户端 | `apps/ipad` | 1.5.4 | 唯一写入端，管理账单、档案、清账、回款、工资 |
| Windows 只读客户端 | `apps/windows-client` | 1.5.0 | 查看、统计、CSV 导出、快照下载；禁止写数据 |
| Windows 服务器控制台 | `apps/server-admin` | 1.1.0 | 管理账号、设备、快照、CSV 和存储状态 |
| 云端服务端 | `apps/cloud-server` | 0.5.0 | 多账号隔离、同步、快照、恢复、只读权限 |

固定服务地址：`https://47-101-39-110.sslip.io`

当前 iPad 发布版为 `1.5.4`（Build 17）：增加行后自动聚焦新型号框，选择型号后自动进入数量框，录入过程中不再因滚动或选择型号主动收起键盘。

> 当前地址把服务器 IP 编进域名。以后更换服务器 IP 时，iPad、Windows 客户端和控制台都要修改地址并重新构建。真实域名迁移属于后续工程，不在本基线内。

## 目录结构

```text
apps/ipad/            SwiftUI、SQLite、钥匙串、云端客户端、485 条型号词库
apps/windows-client/  Electron Windows 只读客户端
apps/server-admin/    Electron 服务器管理控制台
apps/cloud-server/    Node.js + SQLite + Docker Compose 云端服务
branding/             头像原图和图标预览
.github/workflows/    Windows、控制台、云端 CI 与手动 IPA 构建
docs/                 接管、恢复和发布说明
```

四个应用是彼此独立的项目，不共享 Node 工作区。各目录内的 `README.md` 是该组件的详细说明。

## 环境要求

- Node.js 24 或更高版本
- npm 11 或更高版本
- Windows 打包：Windows 10/11 x64
- iPad 构建：macOS + Xcode 15.4 或更高版本 + XcodeGen
- 云端部署：支持 Docker Compose 的 Linux 服务器

## 构建与测试

### Windows 只读客户端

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

### 云端服务端

```powershell
cd apps/cloud-server
npm test
docker compose up -d --build
```

云端服务必须保留真实 `.env` 和 `data/`。源码仓库只包含 `.env.example`，不得提交真实凭据或数据库。

### iPad

在 macOS 上执行：

```bash
cd apps/ipad
brew install xcodegen
xcodegen generate
xcodebuild \
  -project WorkshopLedger.xcodeproj \
  -scheme WorkshopLedger \
  -configuration Release \
  -sdk iphoneos \
  -destination 'generic/platform=iOS' \
  -derivedDataPath build \
  CODE_SIGNING_ALLOWED=NO \
  CODE_SIGNING_REQUIRED=NO \
  CODE_SIGN_IDENTITY="" \
  CODE_SIGN_ENTITLEMENTS="" \
  DEVELOPMENT_TEAM="" \
  build
```

也可在 GitHub Actions 手动运行 `Build unsigned arm64 IPA`。源码已包含 485 条型号词库；`MODEL_CATALOG_B64` Secret 仍可选用于覆盖。

## 关键业务约束

- 计酬工作量 = 加工单价 × 数量 × 色数。
- 员工应发 = 员工工资单价 × 数量 × 色数。
- 单价第一次设置时覆盖历史未定价流水；以后修改只影响新流水。
- 同一客户共用加工单价，同一员工共用工资单价，金额保留三位小数。
- 草稿不上云；正式账单、客户、员工、回款、工资和清账状态进入云端快照。
- Windows 只读，服务端必须拒绝 windows 角色的写入请求。
- 一个写入账号同一时间只允许一个 iPad 设备；Windows 可同时只读登录。
- 客户“按批清账”和“按年回款”互斥，产生首笔付款后结算方式锁定。
- 清账批次、客户回款和工资发放只能整笔撤销，原记录保留。
- 每账号保留最近 20 个成功全量快照；客户端可下载最近 10 个中的任意一个。
- 草稿、本机 SQLite 和本机缓存不是服务器灾备；卸载 iPad App 会删除本机草稿。

## 安全边界

- 本仓库不得包含 `.env`、私钥、账号密码、数据库、快照、运行日志或 `node_modules`。
- 真实运营凭据保存在交付目录之外，见 `docs/AI-HANDOFF.md` 的说明。任何接手者都不得把凭据提交到 Git。
- 当前部署 SSH 用户是 `deploy`，不是 `root`。私钥轮换后，旧私钥应视为已撤销。
- 服务器控制台和客户端账号是不同凭据体系。
- 本仓库为私有、专有软件源码，未经授权不得公开。

## Git 恢复

仓库基线标签为 `baseline-2026-11-02`。同批发布物还提供一个离线 Git bundle。发布说明见 `docs/RELEASE-ipad-v1.5.4.md`。只要 bundle 完整，即使 GitHub 仓库和原工作区都不存在，也能恢复全部源码和提交历史：

```powershell
git clone .\07-Git基线恢复包-2026-11-24.bundle workshop-ledger-native
cd workshop-ledger-native
git tag --list
git log --oneline --decorate -1
```

## 已知限制

- 本轮不包含异地备份；服务器磁盘整体损坏仍可能同时损失数据库和本机快照。
- 本轮不新增外部监控、磁盘告警、Docker 日志轮转和 Swift 单元测试。
- Windows 和服务器控制台安装包没有商业代码签名，SmartScreen 可能显示“未知发布者”。
- iPad IPA 为无签名 arm64 包，按现有流程使用 TrollStore 覆盖安装。
- GitHub Actions 的 macOS 队列速度取决于 GitHub 托管资源，代码本身不能保证排队时长。

详细接管步骤、恢复顺序和禁止操作见 `docs/AI-HANDOFF.md`。