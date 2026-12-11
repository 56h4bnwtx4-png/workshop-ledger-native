const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_AMOUNT = 900000000000;

function cleanString(value, field, maxLength, { required = false } = {}) {
  const text = String(value ?? "").trim();
  if (required && !text) throw new Error(`${field}不能为空`);
  if (text.length > maxLength) throw new Error(`${field}最多 ${maxLength} 个字符`);
  return text;
}

function cleanDate(value, field) {
  const text = String(value ?? "").trim();
  if (!DATE_RE.test(text) || Number.isNaN(Date.parse(`${text}T00:00:00Z`))) {
    throw new Error(`${field}必须是 YYYY-MM-DD`);
  }
  return text;
}

function cleanTimestamp(value) {
  const text = String(value ?? "").trim();
  if (!text) return new Date().toISOString();
  const parsed = new Date(text);
  if (Number.isNaN(parsed.getTime())) throw new Error("提交时间格式不正确");
  return parsed.toISOString();
}

function cleanOptionalMilliYuan(value, field, { positive = false } = {}) {
  if (value === null || value === undefined || value === "") return null;
  const amount = Number(value);
  if (!Number.isSafeInteger(amount) || amount < 0 || amount > MAX_AMOUNT) {
    throw new Error(`${field}必须是非负整数金额（千分之一元）`);
  }
  if (positive && amount <= 0) throw new Error(`${field}必须大于 0`);
  return amount;
}

function cleanRequiredMilliYuan(value, field, options = {}) {
  const amount = cleanOptionalMilliYuan(value, field, options);
  if (amount === null) throw new Error(`${field}不能为空`);
  return amount;
}

function legacyCentsToMilliYuan(value, field, options = {}) {
  const cents = cleanOptionalMilliYuan(value, field, options);
  if (cents === null) return null;
  const amount = cents * 10;
  if (!Number.isSafeInteger(amount) || amount > MAX_AMOUNT) {
    throw new Error(`${field}金额超出允许范围`);
  }
  return amount;
}

function cleanSettlementMode(value, field) {
  const text = String(value ?? "batch").trim().toLowerCase();
  if (text === "batch" || text === "annual") return text;
  throw new Error(`${field}结算方式必须是 batch 或 annual`);
}

function cleanDirectoryList(value, label, schemaVersion) {
  const source = Array.isArray(value) ? value : [];
  const seen = new Set();
  const result = [];
  for (const entry of source) {
    const nameValue = typeof entry === "string" ? entry : entry?.name;
    const name = cleanString(nameValue, `${label}名称`, 40, { required: true });
    const key = name.toLocaleLowerCase("zh-CN");
    if (seen.has(key)) continue;
    seen.add(key);
    const isSchema3 = schemaVersion >= 3;
    result.push({
      name,
      unitPriceMilliYuan: isSchema3
        ? cleanOptionalMilliYuan(entry?.unitPriceMilliYuan, `${label}加工单价`, { positive: true })
        : null,
      wageMilliYuan: isSchema3 && label === "员工"
        ? cleanOptionalMilliYuan(entry?.wageMilliYuan, `${label}工资单价`, { positive: true })
        : null,
      settlementMode: label === "客户"
        ? (isSchema3 ? cleanSettlementMode(entry?.settlementMode, `${label}结算方式`) : "batch")
        : null,
      createdAt: cleanTimestamp(entry?.createdAt),
      updatedAt: cleanTimestamp(entry?.updatedAt)
    });
  }
  return result;
}

function amountAtOrBefore(data, customer, date, { includeReceipts = true } = {}) {
  const receivable = data.bills.reduce((total, bill) => {
    if (bill.date > date) return total;
    return total + bill.items.reduce((sum, item) => {
      if (item.customer.toLocaleLowerCase("zh-CN") !== customer.toLocaleLowerCase("zh-CN")) return sum;
      return sum + (item.unitPriceMilliYuan === null || item.unitPriceMilliYuan === undefined ? 0 : item.unitPriceMilliYuan * item.quantity * item.colorCount);
    }, 0);
  }, 0);
  if (!includeReceipts) return receivable;
  const paid = data.customerReceipts.reduce((total, receipt) => {
    if (receipt.revokedAt || receipt.receiptDate > date) return total;
    if (receipt.customer.toLocaleLowerCase("zh-CN") !== customer.toLocaleLowerCase("zh-CN")) return total;
    return total + receipt.amountMilliYuan;
  }, 0);
  return receivable - paid;
}

export function validateWorkshopData(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("同步数据格式不正确");
  }

  const sourceSchema = Number(input.schemaVersion ?? 1);
  if (![1, 2, 3].includes(sourceSchema)) {
    throw new Error(`不支持的数据版本：${input.schemaVersion}`);
  }

  const customers = cleanDirectoryList(input.customers, "客户", sourceSchema);
  const employees = cleanDirectoryList(input.employees, "员工", sourceSchema);
  const customerModes = new Map(customers.map((entry) => [entry.name.toLocaleLowerCase("zh-CN"), entry.settlementMode]));

  const sourceBatches = Array.isArray(input.settlementBatches) ? input.settlementBatches : [];
  const seenBatchNumbers = new Set();
  const settlementBatches = sourceBatches.map((rawBatch, index) => {
    const batchNo = cleanString(rawBatch?.batchNo, `第 ${index + 1} 个结清批次号`, 64, { required: true });
    if (seenBatchNumbers.has(batchNo)) throw new Error(`结清批次号重复：${batchNo}`);
    seenBatchNumbers.add(batchNo);
    const customer = cleanString(rawBatch?.customer, `第 ${index + 1} 个结清批次客户`, 40, { required: true });
    const customerMode = customerModes.get(customer.toLocaleLowerCase("zh-CN"));
    if (customerMode === "annual") throw new Error(`按年回款客户不能创建结清批次：${customer}`);
    const settlementDate = cleanDate(rawBatch?.settlementDate, "结款日期");
    const receivableMilliYuan = sourceSchema >= 3
      ? cleanRequiredMilliYuan(rawBatch?.receivableMilliYuan, "系统应收金额")
      : legacyCentsToMilliYuan(rawBatch?.receivableCents, "系统应收金额");
    const actualAmountMilliYuan = sourceSchema >= 3
      ? cleanRequiredMilliYuan(rawBatch?.actualAmountMilliYuan, "实际结款金额")
      : legacyCentsToMilliYuan(rawBatch?.actualAmountCents, "实际结款金额");
    if (receivableMilliYuan === null || actualAmountMilliYuan === null) {
      throw new Error("结清批次的应收和实收金额不能为空");
    }
    if (actualAmountMilliYuan > receivableMilliYuan) {
      throw new Error(`结清批次实际结款金额不能超过系统应收金额：${batchNo}`);
    }
    return {
      batchNo,
      customer,
      settlementDate,
      receivableMilliYuan,
      actualAmountMilliYuan,
      note: cleanString(rawBatch?.note, "结款备注", 200),
      createdAt: cleanTimestamp(rawBatch?.createdAt),
      revokedAt: rawBatch?.revokedAt ? cleanTimestamp(rawBatch.revokedAt) : null
    };
  });
  const batchesByNumber = new Map(settlementBatches.map((batch) => [batch.batchNo, batch]));

  const seenDates = new Set();
  const bills = [];
  const sourceBills = Array.isArray(input.bills) ? input.bills : [];
  for (const rawBill of sourceBills) {
    const date = cleanDate(rawBill?.date, "账单日期");
    if (seenDates.has(date)) throw new Error(`账单日期重复：${date}`);
    seenDates.add(date);
    const rawItems = Array.isArray(rawBill?.items) ? rawBill.items : [];
    if (rawItems.length === 0) throw new Error(`${date} 没有计件明细`);
    const items = rawItems.map((rawItem, index) => {
      const customer = cleanString(rawItem?.customer, `第 ${index + 1} 条客户`, 40, { required: true });
      const employee = cleanString(rawItem?.employee, `第 ${index + 1} 条员工`, 40, { required: true });
      const model = cleanString(rawItem?.model, `第 ${index + 1} 条型号`, 100, { required: true });
      const quantity = Number(rawItem?.quantity);
      const colorCount = Number(rawItem?.colorCount);
      if (!Number.isInteger(quantity) || quantity <= 0 || quantity > 999999999) {
        throw new Error(`第 ${index + 1} 条数量必须是正整数`);
      }
      if (!Number.isInteger(colorCount) || colorCount < 1 || colorCount > 5) {
        throw new Error(`第 ${index + 1} 条色数必须是 1-5`);
      }
      const unitPriceMilliYuan = sourceSchema >= 3
        ? cleanOptionalMilliYuan(rawItem?.unitPriceMilliYuan, `第 ${index + 1} 条加工单价`, { positive: true })
        : null;
      const employeeWageMilliYuan = sourceSchema >= 3
        ? cleanOptionalMilliYuan(rawItem?.employeeWageMilliYuan, `第 ${index + 1} 条员工工资单价`, { positive: true })
        : null;
      const settlementBatchNo = cleanString(
        rawItem?.settlementBatchNo,
        `第 ${index + 1} 条结清批次号`,
        64
      ) || null;
      if (settlementBatchNo) {
        const batch = batchesByNumber.get(settlementBatchNo);
        if (!batch) throw new Error(`第 ${index + 1} 条引用了不存在的结清批次`);
        if (batch.revokedAt) throw new Error(`第 ${index + 1} 条不能引用已撤销的结清批次`);
        if (batch.customer.toLocaleLowerCase("zh-CN") !== customer.toLocaleLowerCase("zh-CN")) {
          throw new Error(`第 ${index + 1} 条客户与结清批次不一致`);
        }
        if (customerModes.get(customer.toLocaleLowerCase("zh-CN")) === "annual") {
          throw new Error(`按年回款客户不能引用结清批次：${customer}`);
        }
      }
      return { customer, employee, model, quantity, colorCount, unitPriceMilliYuan, employeeWageMilliYuan, settlementBatchNo };
    });
    bills.push({ date, submittedAt: cleanTimestamp(rawBill?.submittedAt), items });
  }
  bills.sort((a, b) => b.date.localeCompare(a.date));

  const sourceReceipts = sourceSchema >= 3 && Array.isArray(input.customerReceipts) ? input.customerReceipts : [];
  const seenReceiptNumbers = new Set();
  const customerReceipts = sourceReceipts.map((rawReceipt, index) => {
    const receiptNo = cleanString(rawReceipt?.receiptNo, `第 ${index + 1} 个回款单号`, 64, { required: true });
    if (seenReceiptNumbers.has(receiptNo)) throw new Error(`客户回款单号重复：${receiptNo}`);
    seenReceiptNumbers.add(receiptNo);
    const customer = cleanString(rawReceipt?.customer, `第 ${index + 1} 个回款客户`, 40, { required: true });
    if (customerModes.get(customer.toLocaleLowerCase("zh-CN")) !== "annual") {
      throw new Error(`客户回款只能登记给按年回款客户：${customer}`);
    }
    return {
      receiptNo,
      customer,
      amountMilliYuan: cleanRequiredMilliYuan(rawReceipt?.amountMilliYuan, "客户回款金额", { positive: true }),
      receiptDate: cleanDate(rawReceipt?.receiptDate, "回款日期"),
      note: cleanString(rawReceipt?.note, "回款备注", 200),
      createdAt: cleanTimestamp(rawReceipt?.createdAt),
      revokedAt: rawReceipt?.revokedAt ? cleanTimestamp(rawReceipt.revokedAt) : null
    };
  });

  const sourcePayments = sourceSchema >= 3 && Array.isArray(input.employeePayments) ? input.employeePayments : [];
  const seenPaymentNumbers = new Set();
  const employeePayments = sourcePayments.map((rawPayment, index) => {
    const paymentNo = cleanString(rawPayment?.paymentNo, `第 ${index + 1} 个工资发放单号`, 64, { required: true });
    if (seenPaymentNumbers.has(paymentNo)) throw new Error(`工资发放单号重复：${paymentNo}`);
    seenPaymentNumbers.add(paymentNo);
    const employee = cleanString(rawPayment?.employee, `第 ${index + 1} 个工资发放员工`, 40, { required: true });
    return {
      paymentNo,
      employee,
      amountMilliYuan: cleanRequiredMilliYuan(rawPayment?.amountMilliYuan, "工资发放金额", { positive: true }),
      paymentDate: cleanDate(rawPayment?.paymentDate, "工资发放日期"),
      note: cleanString(rawPayment?.note, "工资发放备注", 200),
      createdAt: cleanTimestamp(rawPayment?.createdAt),
      revokedAt: rawPayment?.revokedAt ? cleanTimestamp(rawPayment.revokedAt) : null
    };
  });

  const normalized = { schemaVersion: 3, customers, employees, bills, settlementBatches, customerReceipts, employeePayments };
  const activeReceipts = customerReceipts
    .filter((receipt) => !receipt.revokedAt)
    .sort((a, b) => a.receiptDate.localeCompare(b.receiptDate) || a.createdAt.localeCompare(b.createdAt));
  const receiptsWithoutCurrent = { ...normalized, customerReceipts: [] };
  for (const receipt of activeReceipts) {
    const outstandingBefore = amountAtOrBefore(receiptsWithoutCurrent, receipt.customer, receipt.receiptDate);
    if (receipt.amountMilliYuan > outstandingBefore) {
      throw new Error(`客户回款不能超过截至回款日的未收加工费：${receipt.receiptNo}`);
    }
    receiptsWithoutCurrent.customerReceipts.push(receipt);
  }

  return normalized;
}

export function flattenRecords(data) {
  const rows = [];
  for (const bill of data.bills ?? []) {
    for (const item of bill.items ?? []) {
      rows.push({
        date: bill.date,
        employee: item.employee,
        customer: item.customer,
        model: item.model,
        quantity: item.quantity,
        colorCount: item.colorCount,
        workload: item.quantity * item.colorCount,
        receivableMilliYuan: item.unitPriceMilliYuan === null || item.unitPriceMilliYuan === undefined
          ? null
          : item.unitPriceMilliYuan * item.quantity * item.colorCount,
        wageMilliYuan: item.employeeWageMilliYuan === null || item.employeeWageMilliYuan === undefined
          ? null
          : item.employeeWageMilliYuan * item.quantity * item.colorCount,
        settlementBatchNo: item.settlementBatchNo ?? "",
        submittedAt: bill.submittedAt
      });
    }
  }
  return rows.sort((a, b) => b.date.localeCompare(a.date));
}

export function filterRecords(data, filters = {}) {
  const startDate = filters.startDate ? cleanDate(filters.startDate, "开始日期") : "";
  const endDate = filters.endDate ? cleanDate(filters.endDate, "结束日期") : "";
  const employee = String(filters.employee ?? "").trim();
  const customer = String(filters.customer ?? "").trim();
  const modelText = String(filters.model ?? "").trim().toLocaleLowerCase("zh-CN");
  const colorText = String(filters.color ?? "").trim();
  const color = colorText ? Number(colorText) : null;
  if (color !== null && (!Number.isInteger(color) || color < 1 || color > 5)) {
    throw new Error("色数筛选必须是 1-5");
  }
  return flattenRecords(data).filter((row) => {
    if (startDate && row.date < startDate) return false;
    if (endDate && row.date > endDate) return false;
    if (employee && row.employee !== employee) return false;
    if (customer && row.customer !== customer) return false;
    if (color !== null && row.colorCount !== color) return false;
    if (modelText && !row.model.toLocaleLowerCase("zh-CN").includes(modelText)) return false;
    return true;
  });
}

export function recordsToCsv(records) {
  const header = ["日期", "员工", "客户", "产品型号", "数量", "色数", "计酬工作量", "客户应收(元)", "员工应发(元)", "结清批次"];
  const lines = [header, ...records.map((row) => [
    row.date,
    row.employee,
    row.customer,
    row.model,
    String(row.quantity),
    String(row.colorCount),
    String(row.workload),
    row.receivableMilliYuan === null || row.receivableMilliYuan === undefined ? "" : milliYuanText(row.receivableMilliYuan),
    row.wageMilliYuan === null || row.wageMilliYuan === undefined ? "" : milliYuanText(row.wageMilliYuan),
    row.settlementBatchNo ?? ""
  ])].map((row) => row.map(csvEscape).join(","));
  return "\uFEFF" + lines.join("\r\n") + "\r\n";
}

function milliYuanText(amount) {
  const sign = amount < 0 ? "-" : "";
  const absolute = Math.abs(amount);
  return `${sign}${Math.floor(absolute / 1000)}.${String(absolute % 1000).padStart(3, "0")}`;
}

function csvEscape(value) {
  const text = String(value ?? "");
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}