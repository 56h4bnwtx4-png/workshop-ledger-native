import path from "node:path";

function integer(value, fallback) {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function loadConfig(overrides = {}) {
  const dataDir = path.resolve(overrides.dataDir ?? process.env.DATA_DIR ?? "./data");
  return {
    port: integer(overrides.port ?? process.env.PORT, 8080),
    dataDir,
    dbPath: path.join(dataDir, "workshop-ledger.sqlite"),
    snapshotDir: path.join(dataDir, "snapshots"),
    platformAdminUsername: String(
      overrides.platformAdminUsername
        ?? overrides.adminUsername
        ?? process.env.PLATFORM_ADMIN_USERNAME
        ?? process.env.ADMIN_USERNAME
        ?? ""
    ).trim(),
    platformAdminPassword: String(
      overrides.platformAdminPassword
        ?? overrides.adminPassword
        ?? process.env.PLATFORM_ADMIN_PASSWORD
        ?? process.env.ADMIN_PASSWORD
        ?? ""
    ),
    bootstrapAccountUsername: String(
      overrides.bootstrapAccountUsername
        ?? overrides.clientUsername
        ?? process.env.BOOTSTRAP_ACCOUNT_USERNAME
        ?? process.env.CLIENT_USERNAME
        ?? ""
    ).trim(),
    bootstrapAccountPassword: String(
      overrides.bootstrapAccountPassword
        ?? overrides.clientPassword
        ?? process.env.BOOTSTRAP_ACCOUNT_PASSWORD
        ?? process.env.CLIENT_PASSWORD
        ?? ""
    ),
    bootstrapAccountDisplayName: String(
      overrides.bootstrapAccountDisplayName
        ?? process.env.BOOTSTRAP_ACCOUNT_DISPLAY_NAME
        ?? "默认车间"
    ).trim(),
    sessionDays: integer(overrides.sessionDays ?? process.env.SESSION_DAYS, 30),
    accountReadGraceDays: integer(
      overrides.accountReadGraceDays ?? process.env.ACCOUNT_READ_GRACE_DAYS,
      30
    ),
    timezone: "Asia/Shanghai",
    maxBodyBytes: integer(overrides.maxBodyBytes, 25 * 1024 * 1024)
  };
}

export function validateProductionConfig(config) {
  const errors = [];
  if (!config.platformAdminUsername) errors.push("PLATFORM_ADMIN_USERNAME 未配置");
  if (config.platformAdminPassword.length < 12) {
    errors.push("PLATFORM_ADMIN_PASSWORD 必须至少 12 位");
  }
  if (config.bootstrapAccountUsername && config.bootstrapAccountPassword.length < 12) {
    errors.push("BOOTSTRAP_ACCOUNT_PASSWORD 必须至少 12 位");
  }
  if (config.bootstrapAccountPassword && !config.bootstrapAccountUsername) {
    errors.push("配置 BOOTSTRAP_ACCOUNT_PASSWORD 时必须同时配置 BOOTSTRAP_ACCOUNT_USERNAME");
  }
  if (config.platformAdminUsername && config.bootstrapAccountUsername &&
      config.platformAdminUsername.toLowerCase() === config.bootstrapAccountUsername.toLowerCase()) {
    errors.push("平台管理员账号不能与客户登录账号相同");
  }
  if ([
    config.platformAdminUsername,
    config.platformAdminPassword,
    config.bootstrapAccountUsername,
    config.bootstrapAccountPassword
  ].some((value) => String(value).includes("CHANGE_ME"))) {
    errors.push("请先将 .env 中的 CHANGE_ME 占位内容替换为真实账号密码");
  }
  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) {
    errors.push("PORT 必须是 1-65535 的整数");
  }
  if (!Number.isInteger(config.sessionDays) || config.sessionDays < 1) {
    errors.push("SESSION_DAYS 必须是正整数");
  }
  if (!Number.isInteger(config.accountReadGraceDays) || config.accountReadGraceDays < 1) {
    errors.push("ACCOUNT_READ_GRACE_DAYS 必须是正整数");
  }
  if (errors.length > 0) throw new Error(errors.join("；"));
  return config;
}