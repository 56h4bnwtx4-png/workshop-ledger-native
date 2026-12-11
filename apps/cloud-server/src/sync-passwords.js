import fs from "node:fs";
import { loadConfig, validateProductionConfig } from "./config.js";
import { LedgerDatabase } from "./db.js";

if (fs.existsSync(".env")) {
  process.loadEnvFile(".env");
}

const config = validateProductionConfig(loadConfig());
const db = new LedgerDatabase(config.dbPath);
try {
  const adminResult = db.upsertPlatformAdminPassword({
    username: config.platformAdminUsername,
    password: config.platformAdminPassword
  });

  let accountMessage = "未配置初始客户账号，跳过。";
  if (config.bootstrapAccountUsername && config.bootstrapAccountPassword) {
    const existing = db.findAccountByLogin(config.bootstrapAccountUsername);
    if (existing) {
      db.resetAccountPassword({
        accountId: existing.id,
        password: config.bootstrapAccountPassword
      });
      accountMessage = "初始客户账号密码已重置，首次登录需再次修改，旧会话已失效。";
    } else {
      db.bootstrapAccount({
        loginName: config.bootstrapAccountUsername,
        password: config.bootstrapAccountPassword,
        displayName: config.bootstrapAccountDisplayName
      });
      accountMessage = "初始客户账号已创建。";
    }
  }

  console.log(`平台管理员账号已${adminResult === "created" ? "创建" : "更新"}，旧会话已失效。`);
  console.log(accountMessage);
} finally {
  db.close();
}