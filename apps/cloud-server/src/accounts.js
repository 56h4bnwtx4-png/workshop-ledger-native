const DAY_MS = 24 * 60 * 60 * 1000;

export const ACCOUNT_SLOTS = Object.freeze({
  ios: "writer",
  android: "writer",
  windows: "windows"
});

export function slotForPlatform(platform) {
  return ACCOUNT_SLOTS[String(platform ?? "").toLowerCase()] ?? null;
}

export function normalizeLoginName(value) {
  const loginName = String(value ?? "").trim();
  if (!/^[A-Za-z0-9._@+-]{3,64}$/.test(loginName)) {
    const error = new Error("登录账号需为 3-64 位字母、数字或 . _ @ + - 字符");
    error.statusCode = 400;
    throw error;
  }
  return loginName;
}

export function validateNewPassword(value) {
  const password = String(value ?? "");
  if (password.length < 10) {
    const error = new Error("密码至少需要 10 位");
    error.statusCode = 400;
    throw error;
  }
  if (password.length > 200) {
    const error = new Error("密码长度不能超过 200 位");
    error.statusCode = 400;
    throw error;
  }
  return password;
}

export function normalizeDeviceId(value) {
  const deviceId = String(value ?? "").trim();
  if (!/^[A-Za-z0-9._:-]{12,128}$/.test(deviceId)) {
    const error = new Error("设备标识格式不正确");
    error.statusCode = 400;
    throw error;
  }
  return deviceId;
}

export function normalizeDeviceName(value, platform) {
  const text = String(value ?? "").trim().replace(/\s+/g, " ");
  if (text) return text.slice(0, 80);
  if (platform === "ios") return "iPad";
  if (platform === "android") return "Android 平板";
  return "Windows 电脑";
}

export function accountAccess(account, now = new Date(), graceDays = 30) {
  if (!account) {
    return { effectiveStatus: "missing", canRead: false, canWrite: false, graceUntil: null };
  }
  if (account.deletedAt) {
    return { effectiveStatus: "deleted", canRead: false, canWrite: false, graceUntil: null };
  }
  if (account.status === "disabled") {
    const since = Date.parse(account.disabledAt || account.updatedAt || "") || now.getTime();
    const graceUntil = new Date(since + graceDays * DAY_MS);
    return {
      effectiveStatus: "disabled",
      canRead: now < graceUntil,
      canWrite: false,
      graceUntil
    };
  }
  if (account.expiresAt) {
    const expiresAt = Date.parse(account.expiresAt);
    if (Number.isFinite(expiresAt) && expiresAt <= now.getTime()) {
      const graceUntil = new Date(expiresAt + graceDays * DAY_MS);
      return {
        effectiveStatus: "expired",
        canRead: now < graceUntil,
        canWrite: false,
        graceUntil
      };
    }
  }
  return { effectiveStatus: "active", canRead: true, canWrite: true, graceUntil: null };
}

export function publicAccountStatus(account, now = new Date(), graceDays = 30) {
  const access = accountAccess(account, now, graceDays);
  return {
    ...access,
    graceUntil: access.graceUntil?.toISOString() ?? null
  };
}