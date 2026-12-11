(() => {
  "use strict";

  const data = window.WorkshopReadonlyData;
  if (!data) return;

  const elements = {
    backButton: document.querySelector("#reportBackButton"),
    tabs: document.querySelector("#reportTabs"),
    ledgerFilters: document.querySelector("#ledgerFilters"),
    employeeFilters: document.querySelector("#employeeFilters"),
    customerFilters: document.querySelector("#customerFilters"),
    ledgerStartDate: document.querySelector("#ledgerStartDate"),
    ledgerEndDate: document.querySelector("#ledgerEndDate"),
    clearLedgerDates: document.querySelector("#clearLedgerDates"),
    employeePeriod: document.querySelector("#employeePeriod"),
    employeeSelect: document.querySelector("#employeeSelect"),
    employeeDate: document.querySelector("#employeeDate"),
    employeeDateLabel: document.querySelector("#employeeDateLabel"),
    customerPeriod: document.querySelector("#customerPeriod"),
    customerSelect: document.querySelector("#customerSelect"),
    customerColorCount: document.querySelector("#customerColorCount"),
    customerDate: document.querySelector("#customerDate"),
    customerDateLabel: document.querySelector("#customerDateLabel"),
    exportCsvButton: document.querySelector("#exportCsvButton"),
    reportScopeName: document.querySelector("#reportScopeName"),
    reportResultTitle: document.querySelector("#reportResultTitle"),
    reportResultDescription: document.querySelector("#reportResultDescription"),
    reportResultCaption: document.querySelector("#reportResultCaption"),
    metricOneLabel: document.querySelector("#metricOneLabel"),
    metricOneValue: document.querySelector("#metricOneValue"),
    metricOneUnit: document.querySelector("#metricOneUnit"),
    metricTwoLabel: document.querySelector("#metricTwoLabel"),
    metricTwoValue: document.querySelector("#metricTwoValue"),
    metricTwoUnit: document.querySelector("#metricTwoUnit"),
    metricThreeLabel: document.querySelector("#metricThreeLabel"),
    metricThreeValue: document.querySelector("#metricThreeValue"),
    metricThreeUnit: document.querySelector("#metricThreeUnit"),
    annualSettlement: document.querySelector("#annualSettlement"),
    annualSettlementTitle: document.querySelector("#annualSettlementTitle"),
    annualSettlementNote: document.querySelector("#annualSettlementNote"),
    annualSettlementGrid: document.querySelector("#annualSettlementGrid"),
    colorBreakdown: document.querySelector("#colorBreakdown"),
    colorBreakdownGrid: document.querySelector("#colorBreakdownGrid"),
    reportTableWrap: document.querySelector("#reportTableWrap"),
    reportTable: document.querySelector("#reportTable"),
    reportTableHead: document.querySelector("#reportTableHead"),
    reportTableBody: document.querySelector("#reportTableBody"),
    reportEmpty: document.querySelector("#reportEmpty"),
    reportEmptyTitle: document.querySelector("#reportEmptyTitle"),
    reportEmptyDescription: document.querySelector("#reportEmptyDescription"),
    reportFooter: document.querySelector("#reportFooter"),
    toast: document.querySelector("#reportToast")
  };

  const state = {
    activeReport: "ledger",
    selectedYear: data.currentYear(),
    allRecords: [],
    exportPayload: null,
    toastTimer: null
  };

  init();

  function init() {
    state.allRecords = data.flattenRecords();
    const today = localDateKey(new Date());
    if (elements.ledgerStartDate) elements.ledgerStartDate.value = `${state.selectedYear}-01-01`;
    if (elements.ledgerEndDate) elements.ledgerEndDate.value = `${state.selectedYear}-12-31`;
    if (elements.employeeDate) elements.employeeDate.value = today;
    if (elements.customerDate) elements.customerDate.value = today;
    if (elements.employeePeriod) elements.employeePeriod.value = "year";
    if (elements.customerPeriod) elements.customerPeriod.value = "year";
    bindEvents();
    populateYearSelects();
    updatePeriodControl("employee");
    updatePeriodControl("customer");
    refreshDirectorySelects();
    setActiveReport("ledger");
    document.title = "报表与导出 · 段誉的段";
  }

  function bindEvents() {
    elements.backButton?.addEventListener("click", () => {
      window.location.href = "index.html";
    });

    elements.tabs?.addEventListener("click", (event) => {
      const button = event.target.closest("[data-report]");
      if (button) setActiveReport(button.dataset.report);
    });

    document.querySelectorAll("[data-report-year]").forEach((select) => {
      select.addEventListener("change", () => changeYear(Number.parseInt(select.value, 10)));
    });

    elements.ledgerStartDate?.addEventListener("change", renderCurrentReport);
    elements.ledgerEndDate?.addEventListener("change", renderCurrentReport);
    elements.clearLedgerDates?.addEventListener("click", () => {
      elements.ledgerStartDate.value = "";
      elements.ledgerEndDate.value = "";
      renderCurrentReport();
    });

    elements.employeePeriod?.addEventListener("change", () => {
      updatePeriodControl("employee");
      renderCurrentReport();
    });
    elements.employeeSelect?.addEventListener("change", renderCurrentReport);
    elements.employeeDate?.addEventListener("change", renderCurrentReport);
    elements.employeeDate?.addEventListener("input", () => {
      if (elements.employeePeriod.value === "year") renderCurrentReport();
    });

    elements.customerPeriod?.addEventListener("change", () => {
      updatePeriodControl("customer");
      renderCurrentReport();
    });
    elements.customerSelect?.addEventListener("change", renderCurrentReport);
    elements.customerColorCount?.addEventListener("change", renderCurrentReport);
    elements.customerDate?.addEventListener("change", renderCurrentReport);
    elements.customerDate?.addEventListener("input", () => {
      if (elements.customerPeriod.value === "year") renderCurrentReport();
    });

    elements.exportCsvButton?.addEventListener("click", exportCurrentReport);
    window.addEventListener("storage", () => {
      state.allRecords = data.flattenRecords();
      populateYearSelects();
      refreshDirectorySelects();
      renderCurrentReport();
    });
  }

  function populateYearSelects() {
    const years = data.availableYears();
    if (!years.includes(state.selectedYear)) years.unshift(state.selectedYear);
    document.querySelectorAll("[data-report-year]").forEach((select) => {
      const current = Number.parseInt(select.value, 10) || state.selectedYear;
      fillSelect(select, years.map((year) => ({ value: String(year), label: `${year} 年` })), false, "");
      select.value = String(years.includes(current) ? current : state.selectedYear);
    });
  }

  function changeYear(year) {
    if (!Number.isInteger(year) || year < 1900) return;
    state.selectedYear = year;
    document.querySelectorAll("[data-report-year]").forEach((select) => { select.value = String(year); });
    if (state.activeReport === "ledger") {
      elements.ledgerStartDate.value = `${year}-01-01`;
      elements.ledgerEndDate.value = `${year}-12-31`;
    } else {
      const reference = `${year}-01-01`;
      if (state.activeReport === "employee") elements.employeeDate.value = reference;
      if (state.activeReport === "customer") elements.customerDate.value = reference;
    }
    renderCurrentReport();
  }

  function setActiveReport(report) {
    if (!["ledger", "employee", "customer"].includes(report)) report = "ledger";
    state.activeReport = report;
    elements.tabs?.querySelectorAll("[data-report]").forEach((button) => {
      const active = button.dataset.report === report;
      button.classList.toggle("active", active);
      button.setAttribute("aria-selected", active ? "true" : "false");
    });
    if (elements.ledgerFilters) elements.ledgerFilters.hidden = report !== "ledger";
    if (elements.employeeFilters) elements.employeeFilters.hidden = report !== "employee";
    if (elements.customerFilters) elements.customerFilters.hidden = report !== "customer";
    if (report === "employee" && elements.employeePeriod?.value === "year" && elements.employeeDate) {
      elements.employeeDate.value = `${state.selectedYear}-01-01`;
    }
    if (report === "customer" && elements.customerPeriod?.value === "year" && elements.customerDate) {
      elements.customerDate.value = `${state.selectedYear}-01-01`;
    }
    if (elements.reportScopeName) {
      elements.reportScopeName.textContent = report === "ledger"
        ? "全厂年度结算"
        : report === "employee" ? "员工年度结算" : "客户年度结算";
    }
    renderCurrentReport();
  }

  function renderCurrentReport() {
    if (state.activeReport === "ledger") renderLedgerReport();
    else if (state.activeReport === "employee") renderEmployeeReport();
    else renderCustomerReport();
  }

  function renderLedgerReport() {
    const start = elements.ledgerStartDate.value;
    const end = elements.ledgerEndDate.value;
    const records = state.allRecords.filter((record) => {
      if (start && record.date < start) return false;
      if (end && record.date > end) return false;
      return true;
    });
    const settlement = data.factoryAnnualSettlement(state.selectedYear, state.allRecords);
    setAnnualSettlement("全厂年度结算", [
      amountCard("年度应收加工费", settlement.receivableMilliYuan, "全部客户"),
      amountCard("年度客户实际收款", settlement.receivableCollectedMilliYuan, "按批 + 按年"),
      amountCard("年度应付工资", settlement.payableMilliYuan, "全部员工"),
      amountCard("年度工资实际支出", settlement.wagesPaidMilliYuan, "有效工资单"),
      amountCard("年度账面差额", settlement.bookDifferenceMilliYuan, "应收 − 应付", settlement.bookDifferenceMilliYuan >= 0 ? "positive" : "danger")
    ], "本年发生额 + 截至年末累计信息");
    setResultHeading(
      "原始流水台账",
      "按日期倒序展示本机正式账单，并显示客户应收、员工工资和结清信息。",
      getDateRangeCaption(start, end)
    );
    setMetrics(
      { label: "计酬工作量", value: String(sum(records, "workload")), unit: "件", primary: true },
      { label: "明细记录", value: String(records.length), unit: "条" },
      { label: "客户数", value: String(uniqueCount(records, "customer")), unit: "位" }
    );
    setColorBreakdown(null);

    const headers = ["日期", "客户", "员工", "型号", "数量", "色数", "计酬工作量", "客户单价", "客户应收", "员工工资", "结清状态", "结款日期", "实际结款", "结款差额", "结清批次"];
    const rows = records.map((record) => [
      cell(record.date, "date-cell-text"),
      record.customer,
      record.employee,
      record.model,
      cell(record.quantity, "quantity-cell"),
      `${record.colorCount} 色`,
      cell(record.workload, "quantity-cell"),
      data.formatMoney(record.unitPriceMilliYuan),
      data.formatMoney(record.receivableMilliYuan),
      data.formatMoney(record.wageMilliYuan),
      statusCell(record.settlementBatchNo),
      record.settlementDate || "—",
      data.formatMoney(record.actualAmountMilliYuan),
      data.formatMoney(record.differenceMilliYuan),
      record.settlementBatchNo || "—"
    ]);
    renderTable(headers, rows, "暂无流水明细", "当前日期范围内没有正式账单，请调整筛选条件。");
    updateFooter(records.length, "明细金额按录入时保存的单价计算，金额固定三位小数。");
    state.exportPayload = { filename: `段誉的段-原始流水台账-${state.selectedYear}`, headers, rows };
  }

  function renderEmployeeReport() {
    const employee = elements.employeeSelect.value;
    if (!employee) {
      setAnnualSettlement("员工年度结算", [], "请先选择员工。");
      setResultHeading("员工统计", "选择员工后查看明细和年度应发、实发与年末余额。", `${state.selectedYear} 年`);
      setMetrics(
        { label: "计酬工作量", value: "0", unit: "件", primary: true },
        { label: "明细记录", value: "0", unit: "条" },
        { label: "客户数", value: "0", unit: "位" }
      );
      setColorBreakdown(null);
      renderTable(employeeHeaders(), [], "请选择员工", "员工下拉框暂时没有可选项。");
      updateFooter(0, "");
      state.exportPayload = null;
      return;
    }

    const period = elements.employeePeriod.value;
    const date = elements.employeeDate.value;
    const records = data.filterRecordsByPeriod(state.allRecords, period, date, "employee", employee);
    const settlement = data.employeeAnnualSettlement(employee, state.selectedYear, state.allRecords);
    setAnnualSettlement("员工年度结算", [
      amountCard("年度应发工资", settlement.annualPayableMilliYuan, employee),
      amountCard("年度实发工资", settlement.annualPaidMilliYuan, "有效工资单", "positive"),
      amountCard("年末余额", settlement.balanceAtYearEndMilliYuan, employeeBalanceCaption(settlement.balanceAtYearEndMilliYuan), settlement.balanceAtYearEndMilliYuan < 0 ? "positive" : "danger")
    ], `${state.selectedYear} 年 · 本年发生额 + 截至年末累计余额`);
    setResultHeading(
      "员工统计",
      "明细按计件流水统计，工资按录入时保存的员工工资单价计算。",
      periodCaption(period, date)
    );
    setMetrics(
      { label: "计酬工作量", value: String(sum(records, "workload")), unit: "件", primary: true },
      { label: "明细记录", value: String(records.length), unit: "条" },
      { label: "客户数", value: String(uniqueCount(records, "customer")), unit: "位" }
    );
    setColorBreakdown(null);

    const headers = ["日期", "客户", "型号", "数量", "色数", "计酬工作量", "员工单价", "员工工资", "所属结清批次"];
    const rows = records.map((record) => [
      cell(record.date, "date-cell-text"),
      record.customer,
      record.model,
      cell(record.quantity, "quantity-cell"),
      `${record.colorCount} 色`,
      cell(record.workload, "quantity-cell"),
      data.formatMoney(record.employeeWageMilliYuan),
      data.formatMoney(record.wageMilliYuan),
      record.settlementBatchNo || "—"
    ]);
    renderTable(headers, rows, "暂无员工明细", "当前统计周期内没有该员工的正式流水。");
    updateFooter(records.length, employee);
    state.exportPayload = { filename: `段誉的段-员工统计-${employee}-${state.selectedYear}`, headers, rows };
  }

  function renderCustomerReport() {
    const customer = elements.customerSelect.value;
    if (!customer) {
      setAnnualSettlement("客户年度结算", [], "请先选择客户。");
      setResultHeading("客户统计", "选择客户后查看明细、色数分类和年度应收、付款与未收。", `${state.selectedYear} 年`);
      setMetrics(
        { label: "计酬工作量", value: "0", unit: "件", primary: true },
        { label: "明细记录", value: "0", unit: "条" },
        { label: "员工数", value: "0", unit: "位" }
      );
      setColorBreakdown(null);
      renderTable(customerHeaders(), [], "请选择客户", "客户下拉框暂时没有可选项。");
      updateFooter(0, "");
      state.exportPayload = null;
      return;
    }

    const period = elements.customerPeriod.value;
    const date = elements.customerDate.value;
    const periodRecords = data.filterRecordsByPeriod(state.allRecords, period, date, "customer", customer);
    const colorFilter = Number.parseInt(elements.customerColorCount.value, 10);
    const records = Number.isInteger(colorFilter)
      ? periodRecords.filter((record) => record.colorCount === colorFilter)
      : periodRecords;
    const settlement = data.customerAnnualSettlement(customer, state.selectedYear, state.allRecords);
    setAnnualSettlement("客户年度结算", [
      amountCard("年度加工费应收", settlement.annualReceivableMilliYuan, customer),
      amountCard("年度客户付款", settlement.annualPaymentMilliYuan, settlement.mode === "batch" ? "按批结清实收" : "按年回款到账", "positive"),
      amountCard("截至年末累计未收", settlement.outstandingAtYearEndMilliYuan, data.settlementModeLabel(settlement.mode), settlement.outstandingAtYearEndMilliYuan > 0 ? "danger" : "positive")
    ], `${state.selectedYear} 年 · ${data.settlementModeLabel(settlement.mode)}`);
    setResultHeading(
      "客户统计",
      "明细按客户加工单价计算，可按 1–5 色分别统计计酬工作量。",
      periodCaption(period, date)
    );
    setMetrics(
      { label: "计酬工作量", value: String(sum(records, "workload")), unit: "件", primary: true },
      { label: "明细记录", value: String(records.length), unit: "条" },
      { label: "员工数", value: String(uniqueCount(records, "employee")), unit: "位" }
    );
    setColorBreakdown(periodRecords);

    const headers = ["日期", "员工", "型号", "数量", "色数", "计酬工作量", "客户单价", "客户应收", "结清状态", "结款日期", "实际结款", "结款差额", "结清批次"];
    const rows = records.map((record) => [
      cell(record.date, "date-cell-text"),
      record.employee,
      record.model,
      cell(record.quantity, "quantity-cell"),
      `${record.colorCount} 色`,
      cell(record.workload, "quantity-cell"),
      data.formatMoney(record.unitPriceMilliYuan),
      data.formatMoney(record.receivableMilliYuan),
      statusCell(record.settlementBatchNo),
      record.settlementDate || "—",
      data.formatMoney(record.actualAmountMilliYuan),
      data.formatMoney(record.differenceMilliYuan),
      record.settlementBatchNo || "—"
    ]);
    renderTable(headers, rows, "暂无客户明细", "当前统计周期内没有该客户的正式流水。");
    updateFooter(records.length, customer);
    state.exportPayload = { filename: `段誉的段-客户统计-${customer}-${state.selectedYear}`, headers, rows };
  }

  function employeeHeaders() {
    return ["日期", "客户", "型号", "数量", "色数", "计酬工作量", "员工单价", "员工工资", "所属结清批次"];
  }

  function customerHeaders() {
    return ["日期", "员工", "型号", "数量", "色数", "计酬工作量", "客户单价", "客户应收", "结清状态", "结款日期", "实际结款", "结款差额", "结清批次"];
  }

  function refreshDirectorySelects() {
    const employees = data.allEmployeeNames(state.allRecords);
    const customers = data.allCustomerNames(state.allRecords);
    fillSelect(elements.employeeSelect, employees.map((value) => ({ value, label: value })), true, employees.length ? "全部员工" : "暂无员工");
    fillSelect(elements.customerSelect, customers.map((value) => ({ value, label: value })), true, customers.length ? "全部客户" : "暂无客户");
  }

  function fillSelect(select, values, includeEmpty, emptyLabel) {
    if (!select) return;
    const previous = select.value;
    const fragment = document.createDocumentFragment();
    if (includeEmpty) {
      const option = document.createElement("option");
      option.value = "";
      option.textContent = emptyLabel;
      fragment.append(option);
    }
    values.forEach((item) => {
      const option = document.createElement("option");
      option.value = typeof item === "string" ? item : item.value;
      option.textContent = typeof item === "string" ? item : item.label;
      fragment.append(option);
    });
    select.replaceChildren(fragment);
    if (Array.from(select.options).some((option) => option.value === previous)) select.value = previous;
  }

  function updatePeriodControl(type) {
    const isEmployee = type === "employee";
    const period = isEmployee ? elements.employeePeriod.value : elements.customerPeriod.value;
    const input = isEmployee ? elements.employeeDate : elements.customerDate;
    const label = isEmployee ? elements.employeeDateLabel : elements.customerDateLabel;
    input.type = "date";
    input.min = "";
    input.max = "";
    if (period === "year") {
      input.value = `${state.selectedYear}-01-01`;
      if (label) label.textContent = "所属年度";
    } else {
      input.value = localDateKey(new Date());
      if (label) label.textContent = period === "month" ? "所属月份" : "日期";
    }
  }

  function setResultHeading(title, description, caption) {
    if (elements.reportResultTitle) elements.reportResultTitle.textContent = title;
    if (elements.reportResultDescription) elements.reportResultDescription.textContent = description;
    if (elements.reportResultCaption) elements.reportResultCaption.textContent = caption;
  }

  function setMetrics(first, second, third) {
    setMetric(1, first);
    setMetric(2, second);
    setMetric(3, third);
  }

  function setMetric(index, metric) {
    const suffix = index === 1 ? "One" : index === 2 ? "Two" : "Three";
    const label = elements[`metric${suffix}Label`];
    const value = elements[`metric${suffix}Value`];
    const unit = elements[`metric${suffix}Unit`];
    if (label) label.textContent = metric.label;
    if (value) value.textContent = metric.value;
    if (unit) unit.textContent = metric.unit;
  }

  function setAnnualSettlement(title, cards, note) {
    if (!elements.annualSettlement) return;
    elements.annualSettlement.hidden = false;
    if (elements.annualSettlementTitle) elements.annualSettlementTitle.textContent = `${state.selectedYear} 年 · ${title}`;
    if (elements.annualSettlementNote) elements.annualSettlementNote.textContent = note || "";
    if (elements.annualSettlementGrid) {
      elements.annualSettlementGrid.replaceChildren();
      if (cards.length === 0) {
        const empty = document.createElement("div");
        empty.className = "annual-settlement-empty";
        empty.textContent = note || "暂无可展示的年度结算信息。";
        elements.annualSettlementGrid.append(empty);
      } else {
        cards.forEach((card) => elements.annualSettlementGrid.append(createAmountCard(card)));
      }
    }
  }

  function amountCard(label, value, caption, tone = "") {
    return { label, value, caption, tone };
  }

  function createAmountCard(card) {
    const article = document.createElement("article");
    article.className = `annual-amount-card${card.tone ? ` ${card.tone}` : ""}`;
    const label = document.createElement("span");
    const value = document.createElement("strong");
    const caption = document.createElement("small");
    label.textContent = card.label;
    value.textContent = data.formatMoney(card.value);
    caption.textContent = card.caption || "";
    article.append(label, value, caption);
    return article;
  }

  function setColorBreakdown(records) {
    if (!elements.colorBreakdown || !elements.colorBreakdownGrid) return;
    const visible = Array.isArray(records);
    elements.colorBreakdown.hidden = !visible;
    elements.colorBreakdownGrid.replaceChildren();
    if (!visible) return;
    for (let color = 1; color <= 5; color += 1) {
      const colorRecords = records.filter((record) => record.colorCount === color);
      const card = document.createElement("article");
      card.className = "color-stat-card";
      const title = document.createElement("div");
      const titleText = document.createElement("strong");
      const count = document.createElement("span");
      const metrics = document.createElement("div");
      const workload = document.createElement("span");
      const receivable = document.createElement("span");
      title.className = "color-stat-title";
      titleText.textContent = `${color} 色`;
      count.textContent = `${colorRecords.length} 条`;
      title.append(titleText, count);
      metrics.className = "color-stat-metrics";
      workload.textContent = `工作量 ${sum(colorRecords, "workload")}`;
      receivable.textContent = `应收 ${data.formatMoney(sum(colorRecords, "receivableMilliYuan"))}`;
      metrics.append(workload, receivable);
      card.append(title, metrics);
      elements.colorBreakdownGrid.append(card);
    }
  }

  function renderTable(headers, rows, emptyTitle, emptyDescription) {
    elements.reportTable?.classList.toggle("settlement-columns", headers.length > 10);
    const headerRow = document.createElement("tr");
    headers.forEach((header) => {
      const th = document.createElement("th");
      th.scope = "col";
      th.textContent = header;
      headerRow.append(th);
    });
    if (elements.reportTableHead) elements.reportTableHead.replaceChildren(headerRow);

    const bodyFragment = document.createDocumentFragment();
    rows.forEach((row) => {
      const tableRow = document.createElement("tr");
      row.forEach((cellValue) => {
        const td = document.createElement("td");
        const cellData = typeof cellValue === "object" && cellValue !== null ? cellValue : { text: String(cellValue ?? "") };
        td.textContent = String(cellData.text ?? "");
        if (cellData.className) td.className = cellData.className;
        tableRow.append(td);
      });
      bodyFragment.append(tableRow);
    });
    if (elements.reportTableBody) elements.reportTableBody.replaceChildren(bodyFragment);

    const isEmpty = rows.length === 0;
    if (elements.reportTableWrap) elements.reportTableWrap.hidden = isEmpty;
    if (elements.reportEmpty) elements.reportEmpty.hidden = !isEmpty;
    if (elements.reportEmptyTitle) elements.reportEmptyTitle.textContent = emptyTitle;
    if (elements.reportEmptyDescription) elements.reportEmptyDescription.textContent = emptyDescription;
    if (elements.exportCsvButton) elements.exportCsvButton.disabled = isEmpty;
  }

  function updateFooter(count, note) {
    if (elements.reportFooter) {
      elements.reportFooter.textContent = `共 ${count} 条明细${note ? ` · ${note}` : ""}`;
    }
  }

  function exportCurrentReport() {
    const payload = state.exportPayload;
    if (!payload || payload.rows.length === 0) {
      showToast("当前没有可导出的数据。", "warning");
      return;
    }
    const csvLines = [payload.headers, ...payload.rows.map((row) => row.map(cellText))];
    const csv = `\ufeff${csvLines.map((row) => row.map(csvCell).join(",")).join("\r\n")}`;
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${safeFilename(payload.filename)}-${localDateKey(new Date())}.csv`;
    document.body.append(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    showToast("CSV 文件已导出到本机下载目录。");
  }

  function cellText(value) {
    return typeof value === "object" && value !== null ? String(value.text ?? "") : String(value ?? "");
  }

  function csvCell(value) {
    let text = String(value ?? "");
    if (/^[=+\-@]/.test(text)) text = `'${text}`;
    return `"${text.replace(/"/g, '""')}"`;
  }

  function safeFilename(value) {
    return String(value || "报表").replace(/[\\/:*?"<>|]/g, "-");
  }

  function sum(records, field) {
    return records.reduce((total, record) => total + (Number.isSafeInteger(record[field]) ? record[field] : 0), 0);
  }

  function uniqueCount(records, field) {
    return new Set(records.map((record) => record[field]).filter(Boolean)).size;
  }

  function getDateRangeCaption(startDate, endDate) {
    if (!startDate && !endDate) return "全部日期";
    if (startDate && endDate) return `${startDate} 至 ${endDate}`;
    return startDate ? `${startDate} 起` : `截至 ${endDate}`;
  }

  function periodCaption(period, date) {
    if (period === "year") return `${state.selectedYear} 年`;
    if (period === "month") return `${date} 所属月份`;
    return date || "—";
  }

  function employeeBalanceCaption(balance) {
    if (balance > 0) return "年末未发";
    if (balance < 0) return "年末预支 / 多发";
    return "年末已发清";
  }

  function statusCell(batchNo) {
    return { text: batchNo ? "已结清" : "未结清", className: batchNo ? "status-cell settled" : "status-cell" };
  }

  function cell(text, className) {
    return { text: String(text ?? ""), className };
  }

  function localDateKey(date) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }

  function showToast(message, tone = "") {
    if (!elements.toast) return;
    window.clearTimeout(state.toastTimer);
    elements.toast.textContent = message;
    elements.toast.classList.toggle("warning", tone === "warning");
    elements.toast.classList.add("show");
    state.toastTimer = window.setTimeout(() => elements.toast.classList.remove("show"), 3000);
  }
})();
