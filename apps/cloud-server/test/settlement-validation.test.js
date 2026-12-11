import test from "node:test";
import assert from "node:assert/strict";
import { validateWorkshopData } from "../src/validate.js";

const base = {
  schemaVersion: 3,
  customers: [{
    name: "客户甲",
    unitPriceMilliYuan: 350,
    wageMilliYuan: null,
    settlementMode: "batch",
    createdAt: "2026-11-01T00:00:00Z",
    updatedAt: "2026-11-01T00:00:00Z"
  }],
  employees: [{
    name: "员工甲",
    unitPriceMilliYuan: null,
    wageMilliYuan: 200,
    settlementMode: null,
    createdAt: "2026-11-01T00:00:00Z",
    updatedAt: "2026-11-01T00:00:00Z"
  }],
  bills: [{
    date: "2026-11-01",
    submittedAt: "2026-11-01T08:00:00Z",
    items: [{
      customer: "客户甲",
      employee: "员工甲",
      model: "AD-630-3",
      quantity: 10,
      colorCount: 2,
      unitPriceMilliYuan: 350,
      employeeWageMilliYuan: 200,
      settlementBatchNo: "QZ-20261101-001"
    }]
  }],
  settlementBatches: [{
    batchNo: "QZ-20261101-001",
    customer: "客户甲",
    settlementDate: "2026-11-01",
    receivableMilliYuan: 7000,
    actualAmountMilliYuan: 6800,
    note: "抹零",
    createdAt: "2026-11-01T09:00:00Z",
    revokedAt: null
  }],
  customerReceipts: [],
  employeePayments: []
};

test("云端校验保留三位小数金额、客户/员工单价和结清批次", () => {
  const result = validateWorkshopData(base);
  assert.equal(result.schemaVersion, 3);
  assert.equal(result.customers[0].unitPriceMilliYuan, 350);
  assert.equal(result.employees[0].wageMilliYuan, 200);
  assert.equal(result.bills[0].items[0].unitPriceMilliYuan, 350);
  assert.equal(result.bills[0].items[0].employeeWageMilliYuan, 200);
  assert.equal(result.bills[0].items[0].settlementBatchNo, "QZ-20261101-001");
  assert.equal(result.settlementBatches[0].actualAmountMilliYuan, 6800);
  assert.deepEqual(result.customerReceipts, []);
  assert.deepEqual(result.employeePayments, []);
});

test("已撤销批次不能被流水引用", () => {
  assert.throws(() => validateWorkshopData({
    ...base,
    settlementBatches: [{ ...base.settlementBatches[0], revokedAt: "2026-11-01T10:00:00Z" }]
  }), /已撤销/);
});

test("旧 schema 2 快照转换金额并清除旧加工单价", () => {
  const legacy = structuredClone(base);
  legacy.schemaVersion = 2;
  legacy.customers[0].unitPriceCents = 35;
  delete legacy.customers[0].unitPriceMilliYuan;
  delete legacy.customers[0].settlementMode;
  legacy.employees[0].unitPriceCents = null;
  delete legacy.employees[0].unitPriceMilliYuan;
  legacy.bills[0].items[0].unitPriceCents = 35;
  delete legacy.bills[0].items[0].unitPriceMilliYuan;
  delete legacy.bills[0].items[0].employeeWageMilliYuan;
  legacy.settlementBatches[0].receivableCents = 700;
  legacy.settlementBatches[0].actualAmountCents = 680;
  delete legacy.settlementBatches[0].receivableMilliYuan;
  delete legacy.settlementBatches[0].actualAmountMilliYuan;
  delete legacy.customerReceipts;
  delete legacy.employeePayments;
  const result = validateWorkshopData(legacy);
  assert.equal(result.schemaVersion, 3);
  assert.equal(result.customers[0].unitPriceMilliYuan, null);
  assert.equal(result.customers[0].settlementMode, "batch");
  assert.equal(result.employees[0].wageMilliYuan, null);
  assert.equal(result.bills[0].items[0].unitPriceMilliYuan, null);
  assert.equal(result.bills[0].items[0].employeeWageMilliYuan, null);
  assert.equal(result.settlementBatches[0].receivableMilliYuan, 7000);
  assert.equal(result.settlementBatches[0].actualAmountMilliYuan, 6800);
});

function annualBase() {
  return {
    schemaVersion: 3,
    customers: [{
      name: "年结客户",
      unitPriceMilliYuan: 1000,
      wageMilliYuan: null,
      settlementMode: "annual",
      createdAt: "2026-11-01T00:00:00Z",
      updatedAt: "2026-11-01T00:00:00Z"
    }],
    employees: [{
      name: "员工甲",
      unitPriceMilliYuan: null,
      wageMilliYuan: 300,
      settlementMode: null,
      createdAt: "2026-11-01T00:00:00Z",
      updatedAt: "2026-11-01T00:00:00Z"
    }],
    bills: [{
      date: "2026-11-01",
      submittedAt: "2026-11-01T08:00:00Z",
      items: [{
        customer: "年结客户",
        employee: "员工甲",
        model: "ANNUAL-1",
        quantity: 10,
        colorCount: 2,
        unitPriceMilliYuan: 1000,
        employeeWageMilliYuan: 300,
        settlementBatchNo: null
      }]
    }],
    settlementBatches: [],
    customerReceipts: [],
    employeePayments: []
  };
}

test("按年客户回款不能超过截至回款日的未收加工费", () => {
  const data = annualBase();
  data.customerReceipts.push({
    receiptNo: "HK-001",
    customer: "年结客户",
    amountMilliYuan: 5000,
    receiptDate: "2026-11-01",
    note: "首笔",
    createdAt: "2026-11-01T09:00:00Z",
    revokedAt: null
  });
  assert.equal(validateWorkshopData(data).customerReceipts.length, 1);

  data.customerReceipts.push({
    receiptNo: "HK-002",
    customer: "年结客户",
    amountMilliYuan: 15001,
    receiptDate: "2026-11-01",
    note: "超额",
    createdAt: "2026-11-01T10:00:00Z",
    revokedAt: null
  });
  assert.throws(() => validateWorkshopData(data), /不能超过/);
});

test("按批结清客户不能登记按年回款", () => {
  const data = structuredClone(base);
  data.customerReceipts.push({
    receiptNo: "HK-BATCH",
    customer: "客户甲",
    amountMilliYuan: 100,
    receiptDate: "2026-11-01",
    note: "",
    createdAt: "2026-11-01T10:00:00Z",
    revokedAt: null
  });
  assert.throws(() => validateWorkshopData(data), /只能登记给按年回款客户/);
});

test("按年回款客户不能创建结清批次", () => {
  const data = annualBase();
  data.settlementBatches.push({
    batchNo: "QZ-ANNUAL",
    customer: "年结客户",
    settlementDate: "2026-11-01",
    receivableMilliYuan: 20000,
    actualAmountMilliYuan: 20000,
    note: "",
    createdAt: "2026-11-01T10:00:00Z",
    revokedAt: null
  });
  assert.throws(() => validateWorkshopData(data), /按年回款客户不能创建结清批次/);
});

test("工资发放允许预支和多发", () => {
  const data = annualBase();
  data.employeePayments.push({
    paymentNo: "GZ-001",
    employee: "员工甲",
    amountMilliYuan: 50000,
    paymentDate: "2026-11-01",
    note: "预支",
    createdAt: "2026-11-01T10:00:00Z",
    revokedAt: null
  });
  assert.equal(validateWorkshopData(data).employeePayments[0].amountMilliYuan, 50000);
});

test("结清实际金额不能超过系统应收金额", () => {
  const data = structuredClone(base);
  data.settlementBatches[0].actualAmountMilliYuan = 7001;
  assert.throws(() => validateWorkshopData(data), /不能超过系统应收金额/);
});