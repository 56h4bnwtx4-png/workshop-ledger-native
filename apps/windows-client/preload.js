"use strict";

const { contextBridge, ipcRenderer } = require("electron");

const STORAGE_KEYS = {
  bills: "workshopLedger:bills:v1",
  customers: "workshopLedger:customers:v1",
  employees: "workshopLedger:employees:v1",
  settlementBatches: "workshopLedger:settlementBatches:v1",
  customerReceipts: "workshopLedger:customerReceipts:v1",
  employeePayments: "workshopLedger:employeePayments:v1",
  cacheMeta: "workshopLedger:cacheMeta:v1"
};
const DRAFT_PREFIX = "workshopLedger:draft:";

seedReadOnlyStorage(ipcRenderer.sendSync("cache:get-sync"));

contextBridge.exposeInMainWorld("workshopDesktop", {
  isDesktop: true,
  getStatus: () => ipcRenderer.invoke("status:get"),
  initializeAuth: () => ipcRenderer.invoke("auth:initialize"),
  login: (payload) => ipcRenderer.invoke("auth:login", payload),
  changePassword: (payload) => ipcRenderer.invoke("auth:change-password", payload),
  logout: () => ipcRenderer.invoke("auth:logout"),
  unbindCurrentDevice: () => ipcRenderer.invoke("auth:unbind"),
  listSnapshots: () => ipcRenderer.invoke("snapshots:list"),
  downloadSnapshot: (snapshot) => ipcRenderer.invoke("snapshot:download", snapshot),
  getAppVersion: () => ipcRenderer.invoke("app:version"),
  onStatus: (callback) => {
    if (typeof callback !== "function") return () => {};
    const listener = (_event, status) => callback(status);
    ipcRenderer.on("cloud:status", listener);
    return () => ipcRenderer.removeListener("cloud:status", listener);
  }
});

function seedReadOnlyStorage(cache) {
  try {
    for (let index = localStorage.length - 1; index >= 0; index -= 1) {
      const key = localStorage.key(index);
      if (key && key.startsWith(DRAFT_PREFIX)) localStorage.removeItem(key);
    }

    if (!cache || !Array.isArray(cache.bills)) {
      Object.values(STORAGE_KEYS).forEach((key) => localStorage.removeItem(key));
      return;
    }

    const settlementBatches = (cache.settlementBatches || [])
      .filter((batch) => batch && typeof batch.batchNo === "string")
      .map((batch) => ({
        id: String(batch.id ?? ""),
        batchNo: String(batch.batchNo || ""),
        customer: String(batch.customer || ""),
        settlementDate: String(batch.settlementDate || ""),
        receivableMilliYuan: pickMilliYuan(batch.receivableMilliYuan, batch.receivableCents),
        actualAmountMilliYuan: pickMilliYuan(batch.actualAmountMilliYuan, batch.actualAmountCents),
        note: String(batch.note || ""),
        createdAt: String(batch.createdAt || ""),
        revokedAt: batch.revokedAt || null
      }))
      .map((batch) => ({
        ...batch,
        differenceMilliYuan: batch.actualAmountMilliYuan === null || batch.receivableMilliYuan === null
          ? null
          : batch.actualAmountMilliYuan - batch.receivableMilliYuan
      }));

    const activeBatchByKey = new Map();
    settlementBatches.filter((batch) => !batch.revokedAt).forEach((batch) => {
      activeBatchByKey.set(batch.batchNo, batch);
      if (batch.id) activeBatchByKey.set(String(batch.id), batch);
    });

    const customers = (cache.customers || [])
      .filter((item) => item && String(item.name || "").trim())
      .map((item, index) => ({
        id: String(item.id ?? `cloud-customer-${index + 1}`),
        name: String(item.name || "").trim(),
        unitPriceMilliYuan: pickMilliYuan(item.unitPriceMilliYuan, item.unitPriceCents),
        settlementMode: normalizeSettlementMode(item.settlementMode),
        createdAt: String(item.createdAt || cache.syncedAt || new Date().toISOString()),
        updatedAt: String(item.updatedAt || item.createdAt || cache.syncedAt || new Date().toISOString())
      }));

    const employees = (cache.employees || [])
      .filter((item) => item && String(item.name || "").trim())
      .map((item, index) => ({
        id: String(item.id ?? `cloud-employee-${index + 1}`),
        name: String(item.name || "").trim(),
        wageMilliYuan: pickMilliYuan(
          item.wageMilliYuan ?? item.employeeWageMilliYuan,
          item.wageCents ?? item.unitPriceCents
        ),
        createdAt: String(item.createdAt || cache.syncedAt || new Date().toISOString()),
        updatedAt: String(item.updatedAt || item.createdAt || cache.syncedAt || new Date().toISOString())
      }));

    const bills = cache.bills
      .filter((bill) => bill && /^\d{4}-\d{2}-\d{2}$/.test(String(bill.date || "")))
      .map((bill) => ({
        id: String(bill.id ?? `cloud-bill-${bill.date}`),
        date: String(bill.date),
        submittedAt: String(bill.submittedAt || cache.syncedAt || new Date().toISOString()),
        createdAt: String(bill.createdAt || bill.submittedAt || cache.syncedAt || new Date().toISOString()),
        updatedAt: String(bill.updatedAt || bill.submittedAt || cache.syncedAt || new Date().toISOString()),
        backupStatus: "success",
        backupUpdatedAt: String(cache.syncedAt || ""),
        backupError: "",
        rows: (Array.isArray(bill.items) ? bill.items : (Array.isArray(bill.rows) ? bill.rows : []))
          .map((item, index) => normalizeBillRow(item, bill, index, activeBatchByKey))
      }));

    const customerReceipts = (cache.customerReceipts || [])
      .filter((receipt) => receipt && String(receipt.receiptNo || "").trim())
      .map((receipt) => ({
        receiptNo: String(receipt.receiptNo || ""),
        customer: String(receipt.customer || ""),
        amountMilliYuan: pickMilliYuan(receipt.amountMilliYuan, receipt.amountCents) ?? 0,
        receiptDate: String(receipt.receiptDate || ""),
        note: String(receipt.note || ""),
        createdAt: String(receipt.createdAt || ""),
        revokedAt: receipt.revokedAt || null
      }));

    const employeePayments = (cache.employeePayments || [])
      .filter((payment) => payment && String(payment.paymentNo || "").trim())
      .map((payment) => ({
        paymentNo: String(payment.paymentNo || ""),
        employee: String(payment.employee || ""),
        amountMilliYuan: pickMilliYuan(payment.amountMilliYuan, payment.amountCents) ?? 0,
        paymentDate: String(payment.paymentDate || ""),
        note: String(payment.note || ""),
        createdAt: String(payment.createdAt || ""),
        revokedAt: payment.revokedAt || null
      }));

    const cacheMeta = {
      schemaVersion: 3,
      accountId: String(cache.accountId || ""),
      accountName: String(cache.accountName || ""),
      syncedAt: String(cache.syncedAt || ""),
      syncedOn: String(cache.syncedOn || ""),
      revision: Number.isSafeInteger(Number(cache.revision)) ? Number(cache.revision) : 0,
      snapshot: String(cache.snapshot || ""),
      serverUpdatedAt: String(cache.serverUpdatedAt || "")
    };

    localStorage.setItem(STORAGE_KEYS.customers, JSON.stringify(customers));
    localStorage.setItem(STORAGE_KEYS.employees, JSON.stringify(employees));
    localStorage.setItem(STORAGE_KEYS.bills, JSON.stringify(bills));
    localStorage.setItem(STORAGE_KEYS.settlementBatches, JSON.stringify(settlementBatches));
    localStorage.setItem(STORAGE_KEYS.customerReceipts, JSON.stringify(customerReceipts));
    localStorage.setItem(STORAGE_KEYS.employeePayments, JSON.stringify(employeePayments));
    localStorage.setItem(STORAGE_KEYS.cacheMeta, JSON.stringify(cacheMeta));
  } catch (error) {
    console.error("只读缓存写入渲染层失败：", error);
  }
}

function normalizeBillRow(item, bill, index, activeBatchByKey) {
  const quantity = Number.parseInt(item.quantity, 10) || 0;
  const colorCount = normalizeColorCount(item.colorCount);
  const unitPriceMilliYuan = pickMilliYuan(item.unitPriceMilliYuan, item.unitPriceCents);
  const employeeWageMilliYuan = pickMilliYuan(
    item.employeeWageMilliYuan ?? item.wageMilliYuan,
    item.employeeWageCents ?? item.wageCents
  );
  const settlementKey = String(item.settlementBatchNo ?? item.settlementBatchID ?? "");
  const batch = activeBatchByKey.get(settlementKey) || null;
  const computedReceivable = unitPriceMilliYuan === null ? null : unitPriceMilliYuan * quantity * colorCount;
  const computedWage = employeeWageMilliYuan === null ? null : employeeWageMilliYuan * quantity * colorCount;

  return {
    id: String(item.id ?? `cloud-row-${bill.date}-${index + 1}`),
    customer: String(item.customer || ""),
    employee: String(item.employee || ""),
    model: String(item.model || ""),
    quantity: String(item.quantity ?? ""),
    colorCount,
    workload: quantity * colorCount,
    unitPriceMilliYuan,
    employeeWageMilliYuan,
    receivableMilliYuan: pickMilliYuan(item.receivableMilliYuan, item.receivableCents) ?? computedReceivable,
    wageMilliYuan: pickMilliYuan(item.wageMilliYuan, item.wageCents) ?? computedWage,
    settlementBatchNo: batch ? batch.batchNo : "",
    settlementDate: batch?.settlementDate || "",
    settlementBatchReceivableMilliYuan: batch?.receivableMilliYuan ?? null,
    actualAmountMilliYuan: batch?.actualAmountMilliYuan ?? null,
    differenceMilliYuan: batch?.differenceMilliYuan ?? null
  };
}

function pickMilliYuan(milliYuanValue, centsValue) {
  const milliYuan = toSafeInteger(milliYuanValue);
  if (milliYuan !== null) return milliYuan;
  const cents = toSafeInteger(centsValue);
  return cents === null ? null : cents * 10;
}

function toSafeInteger(value) {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function normalizeSettlementMode(value) {
  return String(value || "batch").trim().toLowerCase() === "annual" ? "annual" : "batch";
}

function normalizeColorCount(value) {
  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) ? Math.min(5, Math.max(1, parsed)) : 1;
}
