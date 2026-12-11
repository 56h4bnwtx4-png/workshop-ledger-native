(() => {
  "use strict";

  const KEYS = {
    bills: "workshopLedger:bills:v1",
    customers: "workshopLedger:customers:v1",
    employees: "workshopLedger:employees:v1",
    settlementBatches: "workshopLedger:settlementBatches:v1",
    customerReceipts: "workshopLedger:customerReceipts:v1",
    employeePayments: "workshopLedger:employeePayments:v1",
    cacheMeta: "workshopLedger:cacheMeta:v1"
  };

  const moneyFormatter = new Intl.NumberFormat("zh-CN", {
    minimumFractionDigits: 3,
    maximumFractionDigits: 3
  });

  window.WorkshopReadonlyData = {
    KEYS,
    readBills,
    readCustomers,
    readEmployees,
    readSettlementBatches,
    readCustomerReceipts,
    readEmployeePayments,
    readCacheMeta,
    flattenRecords,
    allCustomerNames,
    allEmployeeNames,
    availableYears,
    factoryAnnualSettlement,
    customerAnnualSettlement,
    employeeAnnualSettlement,
    filterRecordsByPeriod,
    formatMoney,
    formatMoneyValue,
    formatDateTime,
    settlementModeLabel,
    currentYear
  };

  function readBills() {
    return readArray(KEYS.bills).filter((bill) =>
      bill && /^\d{4}-\d{2}-\d{2}$/.test(String(bill.date || "")) && Array.isArray(bill.rows)
    );
  }

  function readCustomers() {
    return readArray(KEYS.customers).filter((item) => item && String(item.name || "").trim());
  }

  function readEmployees() {
    return readArray(KEYS.employees).filter((item) => item && String(item.name || "").trim());
  }

  function readSettlementBatches() {
    return readArray(KEYS.settlementBatches).filter((item) => item && item.batchNo);
  }

  function readCustomerReceipts() {
    return readArray(KEYS.customerReceipts).filter((item) => item && item.receiptNo);
  }

  function readEmployeePayments() {
    return readArray(KEYS.employeePayments).filter((item) => item && item.paymentNo);
  }

  function readCacheMeta() {
    try {
      const parsed = JSON.parse(window.localStorage.getItem(KEYS.cacheMeta) || "null");
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }

  function flattenRecords(bills = readBills()) {
    return bills.flatMap((bill) => bill.rows.map((row, index) => {
      const quantity = Number.parseInt(row.quantity, 10) || 0;
      const colorCount = normalizeColorCount(row.colorCount);
      return {
        id: `${bill.id || bill.date}-${row.id || index + 1}`,
        billId: bill.id || bill.date,
        date: bill.date,
        submittedAt: bill.submittedAt || bill.createdAt || "",
        customer: String(row.customer || ""),
        employee: String(row.employee || ""),
        model: String(row.model || ""),
        quantity,
        colorCount,
        workload: Number.isSafeInteger(Number(row.workload))
          ? Number(row.workload)
          : quantity * colorCount,
        unitPriceMilliYuan: safeIntegerOrNull(row.unitPriceMilliYuan),
        employeeWageMilliYuan: safeIntegerOrNull(row.employeeWageMilliYuan),
        receivableMilliYuan: safeIntegerOrNull(row.receivableMilliYuan),
        wageMilliYuan: safeIntegerOrNull(row.wageMilliYuan),
        settlementBatchNo: String(row.settlementBatchNo || ""),
        settlementDate: String(row.settlementDate || ""),
        settlementBatchReceivableMilliYuan: safeIntegerOrNull(row.settlementBatchReceivableMilliYuan),
        actualAmountMilliYuan: safeIntegerOrNull(row.actualAmountMilliYuan),
        differenceMilliYuan: safeIntegerOrNull(row.differenceMilliYuan)
      };
    })).sort((left, right) => {
      if (left.date === right.date) return right.id.localeCompare(left.id);
      return right.date.localeCompare(left.date);
    });
  }

  function allCustomerNames(records = flattenRecords()) {
    return uniqueSorted([
      ...readCustomers().map((item) => item.name),
      ...records.map((item) => item.customer)
    ]);
  }

  function allEmployeeNames(records = flattenRecords()) {
    return uniqueSorted([
      ...readEmployees().map((item) => item.name),
      ...records.map((item) => item.employee)
    ]);
  }

  function availableYears() {
    const years = new Set([currentYear()]);
    const dates = [
      ...readBills().map((bill) => bill.date),
      ...readSettlementBatches().map((batch) => batch.settlementDate),
      ...readCustomerReceipts().map((receipt) => receipt.receiptDate),
      ...readEmployeePayments().map((payment) => payment.paymentDate)
    ];
    dates.forEach((value) => {
      const year = Number.parseInt(String(value || "").slice(0, 4), 10);
      if (Number.isInteger(year) && year > 1900) years.add(year);
    });
    return Array.from(years).sort((left, right) => right - left);
  }

  function factoryAnnualSettlement(year, records = flattenRecords()) {
    const prefix = `${year}-`;
    const yearRecords = records.filter((record) => record.date.startsWith(prefix));
    const receivableMilliYuan = sum(yearRecords, "receivableMilliYuan");
    const payableMilliYuan = sum(yearRecords, "wageMilliYuan");
    const batchCollected = sum(
      readSettlementBatches().filter((batch) => !batch.revokedAt && String(batch.settlementDate || "").startsWith(prefix)),
      "actualAmountMilliYuan"
    );
    const receiptCollected = sum(
      readCustomerReceipts().filter((receipt) => !receipt.revokedAt && String(receipt.receiptDate || "").startsWith(prefix)),
      "amountMilliYuan"
    );
    const wagesPaid = sum(
      readEmployeePayments().filter((payment) => !payment.revokedAt && String(payment.paymentDate || "").startsWith(prefix)),
      "amountMilliYuan"
    );
    return {
      year,
      receivableMilliYuan,
      receivableCollectedMilliYuan: batchCollected + receiptCollected,
      payableMilliYuan,
      wagesPaidMilliYuan: wagesPaid,
      bookDifferenceMilliYuan: receivableMilliYuan - payableMilliYuan,
      cashDifferenceMilliYuan: batchCollected + receiptCollected - wagesPaid
    };
  }

  function customerAnnualSettlement(customer, year, records = flattenRecords()) {
    const prefix = `${year}-`;
    const end = `${year}-12-31`;
    const customerInfo = readCustomers().find((item) => sameText(item.name, customer));
    const mode = customerInfo?.settlementMode === "annual" ? "annual" : "batch";
    const customerRecords = records.filter((record) => sameText(record.customer, customer));
    const annualReceivableMilliYuan = sum(
      customerRecords.filter((record) => record.date.startsWith(prefix)),
      "receivableMilliYuan"
    );
    const annualBatchPaymentMilliYuan = sum(
      readSettlementBatches().filter((batch) => !batch.revokedAt
        && sameText(batch.customer, customer)
        && String(batch.settlementDate || "").startsWith(prefix)),
      "actualAmountMilliYuan"
    );
    const annualReceiptPaymentMilliYuan = sum(
      readCustomerReceipts().filter((receipt) => !receipt.revokedAt
        && sameText(receipt.customer, customer)
        && String(receipt.receiptDate || "").startsWith(prefix)),
      "amountMilliYuan"
    );
    const cumulativeReceivableMilliYuan = sum(
      customerRecords.filter((record) => record.date <= end),
      "receivableMilliYuan"
    );
    const cumulativeBatchPaidMilliYuan = sum(
      readSettlementBatches().filter((batch) => !batch.revokedAt
        && sameText(batch.customer, customer)
        && String(batch.settlementDate || "") <= end),
      "actualAmountMilliYuan"
    );
    const cumulativeReceiptPaidMilliYuan = sum(
      readCustomerReceipts().filter((receipt) => !receipt.revokedAt
        && sameText(receipt.customer, customer)
        && String(receipt.receiptDate || "") <= end),
      "amountMilliYuan"
    );
    const annualPaymentMilliYuan = mode === "batch"
      ? annualBatchPaymentMilliYuan
      : annualReceiptPaymentMilliYuan;
    const cumulativePaymentMilliYuan = mode === "batch"
      ? cumulativeBatchPaidMilliYuan
      : cumulativeReceiptPaidMilliYuan;
    return {
      year,
      customer,
      mode,
      annualReceivableMilliYuan,
      annualPaymentMilliYuan,
      annualBatchPaymentMilliYuan,
      annualReceiptPaymentMilliYuan,
      outstandingAtYearEndMilliYuan: Math.max(0, cumulativeReceivableMilliYuan - cumulativePaymentMilliYuan)
    };
  }

  function employeeAnnualSettlement(employee, year, records = flattenRecords()) {
    const prefix = `${year}-`;
    const end = `${year}-12-31`;
    const employeeRecords = records.filter((record) => sameText(record.employee, employee));
    const annualPayableMilliYuan = sum(
      employeeRecords.filter((record) => record.date.startsWith(prefix)),
      "wageMilliYuan"
    );
    const annualPaidMilliYuan = sum(
      readEmployeePayments().filter((payment) => !payment.revokedAt
        && sameText(payment.employee, employee)
        && String(payment.paymentDate || "").startsWith(prefix)),
      "amountMilliYuan"
    );
    const cumulativePayableMilliYuan = sum(
      employeeRecords.filter((record) => record.date <= end),
      "wageMilliYuan"
    );
    const cumulativePaidMilliYuan = sum(
      readEmployeePayments().filter((payment) => !payment.revokedAt
        && sameText(payment.employee, employee)
        && String(payment.paymentDate || "") <= end),
      "amountMilliYuan"
    );
    return {
      year,
      employee,
      annualPayableMilliYuan,
      annualPaidMilliYuan,
      balanceAtYearEndMilliYuan: cumulativePayableMilliYuan - cumulativePaidMilliYuan
    };
  }

  function filterRecordsByPeriod(records, period, referenceDate, field, value) {
    const bounds = periodBounds(period, referenceDate);
    return records.filter((record) => {
      if (value && !sameText(record[field], value)) return false;
      if (bounds.start && record.date < bounds.start) return false;
      if (bounds.end && record.date > bounds.end) return false;
      return true;
    });
  }

  function periodBounds(period, referenceDate) {
    const value = /^\d{4}-\d{2}-\d{2}$/.test(String(referenceDate || ""))
      ? String(referenceDate)
      : localDateString(new Date());
    if (period === "year") {
      const year = value.slice(0, 4);
      return { start: `${year}-01-01`, end: `${year}-12-31` };
    }
    if (period === "month") {
      const month = value.slice(0, 7);
      return { start: `${month}-01`, end: `${month}-${daysInMonth(Number(month.slice(0, 4)), Number(month.slice(5, 7)))}` };
    }
    return { start: value, end: value };
  }

  function formatMoney(value, empty = "—") {
    const parsed = safeIntegerOrNull(value);
    if (parsed === null) return empty;
    return formatMoneyValue(parsed);
  }

  function formatMoneyValue(value) {
    const number = Number(value) || 0;
    const sign = number < 0 ? "-" : "";
    return `${sign}¥${moneyFormatter.format(Math.abs(number) / 1000)}`;
  }

  function formatDateTime(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "—";
    return new Intl.DateTimeFormat("zh-CN", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false
    }).format(date);
  }

  function settlementModeLabel(mode) {
    return mode === "annual" ? "按年回款" : "按批结清";
  }

  function readArray(key) {
    try {
      const raw = window.localStorage.getItem(key);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function sum(items, field) {
    return items.reduce((total, item) => total + (safeIntegerOrNull(item?.[field]) ?? 0), 0);
  }

  function safeIntegerOrNull(value) {
    if (value === null || value === undefined || value === "") return null;
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) ? parsed : null;
  }

  function uniqueSorted(values) {
    const seen = new Set();
    const result = [];
    values.forEach((value) => {
      const text = String(value || "").trim();
      const key = text.toLocaleLowerCase("zh-CN");
      if (!text || seen.has(key)) return;
      seen.add(key);
      result.push(text);
    });
    return result.sort((left, right) => left.localeCompare(right, "zh-CN", { numeric: true }));
  }

  function sameText(left, right) {
    return String(left || "").trim().toLocaleLowerCase("zh-CN")
      === String(right || "").trim().toLocaleLowerCase("zh-CN");
  }

  function normalizeColorCount(value) {
    const parsed = Number.parseInt(value, 10);
    return Number.isInteger(parsed) ? Math.min(5, Math.max(1, parsed)) : 1;
  }

  function daysInMonth(year, month) {
    return new Date(year, month, 0).getDate();
  }

  function currentYear() {
    return new Date().getFullYear();
  }

  function localDateString(date) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }
})();
