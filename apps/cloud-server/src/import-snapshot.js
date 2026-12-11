import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { loadConfig } from "./config.js";
import { LedgerDatabase } from "./db.js";
import { validateWorkshopData } from "./validate.js";

function argument(name) {
  const prefix = `--${name}=`;
  return process.argv.find((value) => value.startsWith(prefix))?.slice(prefix.length) ?? "";
}

function hasFlag(name) {
  return process.argv.includes(`--${name}`);
}

if (fs.existsSync(".env")) {
  process.loadEnvFile(".env");
}

const fileArgument = argument("file");
const accountIdArgument = argument("account");
const loginArgument = argument("login");
const dryRun = hasFlag("dry-run");
const confirmed = hasFlag("confirm");
const allowAccountIdMismatch = hasFlag("allow-account-id-mismatch");

if (!fileArgument || (!accountIdArgument && !loginArgument)) {
  console.error("用法：node src/import-snapshot.js --file=<快照.json.gz> (--login=<登录账号>|--account=<账号ID>) [--dry-run|--confirm] [--allow-account-id-mismatch]");
  process.exit(1);
}
if (accountIdArgument && loginArgument) {
  console.error("--account 和 --login 只能填写一个");
  process.exit(1);
}
if (!dryRun && !confirmed) {
  console.error("为防止误覆盖，真实导入必须加 --confirm；建议先加 --dry-run 预览");
  process.exit(1);
}

const config = loadConfig();
const db = new LedgerDatabase(config.dbPath);
try {
  const account = accountIdArgument
    ? db.getAccount(accountIdArgument)
    : db.findAccountByLogin(loginArgument);
  if (!account) throw new Error("目标账号不存在；请先由平台管理员创建账号");
  if (account.deletedAt) throw new Error("目标账号已软删除，请先恢复账号");

  const snapshotFile = path.resolve(fileArgument);
  if (!fs.existsSync(snapshotFile)) throw new Error(`快照文件不存在：${snapshotFile}`);
  if (path.extname(snapshotFile).toLowerCase() !== ".gz") throw new Error("快照必须是 .json.gz 文件");

  let payload;
  try {
    payload = JSON.parse(zlib.gunzipSync(fs.readFileSync(snapshotFile)).toString("utf8"));
  } catch {
    throw new Error("快照不是有效的 gzip JSON 文件");
  }
  if (Number(payload?.schemaVersion) !== 1 || !payload?.data) {
    throw new Error("快照结构不受支持，schemaVersion 必须为 1");
  }
  if (payload.accountId && payload.accountId !== account.id && !allowAccountIdMismatch) {
    throw new Error("快照账号 ID 与目标账号不一致；灾备恢复到新账号时必须显式加 --allow-account-id-mismatch");
  }

  const data = validateWorkshopData(payload.data);
  const current = db.getWorkshop(account.id);
  let saved = null;
  if (!dryRun) {
    saved = db.replaceWorkshop(account.id, data);
  }
  const result = {
    ok: true,
    dryRun,
    snapshotFile,
    sourceAccountId: payload.accountId ?? null,
    targetAccountId: account.id,
    targetLogin: account.loginName,
    snapshotGeneratedAt: payload.generatedAt ?? null,
    sourceRevision: Number(payload.revision ?? 0),
    targetRevisionBefore: current.revision,
    targetRevisionAfter: saved?.revision ?? current.revision,
    bills: data.bills.length,
    customers: data.customers.length,
    employees: data.employees.length,
    accountIdMismatchAccepted: Boolean(payload.accountId && payload.accountId !== account.id)
  };
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error(`快照导入失败：${String(error?.message ?? error)}`);
  process.exitCode = 1;
} finally {
  db.close();
}
