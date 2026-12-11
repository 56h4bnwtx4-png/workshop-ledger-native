(() => {
  "use strict";

  const data = window.WorkshopReadonlyData;
  if (!data) return;

  const META = {
    customers: {
      title: "客户档案",
      description: "显示当前加工单价和结款方式；历史流水保留录入时单价，电脑端不能修改。",
      emptyTitle: "暂无客户档案",
      emptyDescription: "当前账号的只读缓存中没有客户档案。",
      headers: ["客户名称", "当前加工单价", "结款方式", "最近修改"],
      countId: "customersCount",
      read: () => data.readCustomers(),
      sort: (items) => items.slice().sort((left, right) => left.name.localeCompare(right.name, "zh-CN", { numeric: true })),
      rows: (items) => items.map((item) => [strongCell(item.name), moneyCell(item.unitPriceMilliYuan, "未设置"), data.settlementModeLabel(item.settlementMode), textCell(data.formatDateTime(item.updatedAt || item.createdAt))])
    },
    employees: {
      title: "员工档案",
      description: "显示员工当前计件工资单价；历史流水保留录入时工资单价，电脑端不能修改。",
      emptyTitle: "暂无员工档案",
      emptyDescription: "当前账号的只读缓存中没有员工档案。",
      headers: ["员工名称", "工资单价", "最近修改"],
      countId: "employeesCount",
      read: () => data.readEmployees(),
      sort: (items) => items.slice().sort((left, right) => left.name.localeCompare(right.name, "zh-CN", { numeric: true })),
      rows: (items) => items.map((item) => [strongCell(item.name), moneyCell(item.wageMilliYuan, "未设置"), textCell(data.formatDateTime(item.updatedAt || item.createdAt))])
    },
    customerReceipts: {
      title: "客户回款",
      description: "按年回款客户的到账记录；已撤销记录仍显示，但不会计入年度统计。",
      emptyTitle: "暂无客户回款",
      emptyDescription: "当前账号的只读缓存中没有客户回款记录。",
      headers: ["回款单号", "客户", "回款金额", "回款日期", "状态", "备注"],
      countId: "customerReceiptsCount",
      read: () => data.readCustomerReceipts(),
      sort: (items) => items.slice().sort((left, right) => String(right.receiptDate).localeCompare(String(left.receiptDate)) || String(right.createdAt).localeCompare(String(left.createdAt))),
      rows: (items) => items.map((item) => [monoCell(item.receiptNo), strongCell(item.customer), moneyCell(item.amountMilliYuan), item.receiptDate || "—", statusCell(item.revokedAt ? "已撤销" : "有效", Boolean(item.revokedAt)), textCell(item.note || "—")])
    },
    employeePayments: {
      title: "工资发放",
      description: "员工工资发放记录；已撤销记录仍显示，但不会计入年度统计。",
      emptyTitle: "暂无工资发放",
      emptyDescription: "当前账号的只读缓存中没有工资发放记录。",
      headers: ["工资单号", "员工", "发放金额", "发放日期", "状态", "备注"],
      countId: "employeePaymentsCount",
      read: () => data.readEmployeePayments(),
      sort: (items) => items.slice().sort((left, right) => String(right.paymentDate).localeCompare(String(left.paymentDate)) || String(right.createdAt).localeCompare(String(left.createdAt))),
      rows: (items) => items.map((item) => [monoCell(item.paymentNo), strongCell(item.employee), moneyCell(item.amountMilliYuan), item.paymentDate || "—", statusCell(item.revokedAt ? "已撤销" : "有效", Boolean(item.revokedAt)), textCell(item.note || "—")])
    }
  };

  const elements = {
    backButton: document.querySelector("#settingsBackButton"),
    tabs: Array.from(document.querySelectorAll("[data-directory]")),
    activeDirectoryTitle: document.querySelector("#activeDirectoryTitle"),
    activeDirectoryDescription: document.querySelector("#activeDirectoryDescription"),
    directoryTableHead: document.querySelector("#directoryTableHead"),
    directoryRows: document.querySelector("#directoryRows"),
    directoryTableWrap: document.querySelector("#directoryTableWrap"),
    directoryEmpty: document.querySelector("#directoryEmpty"),
    emptyTitle: document.querySelector("#emptyTitle"),
    emptyDescription: document.querySelector("#emptyDescription"),
    directorySummary: document.querySelector("#directorySummary"),
    counts: {
      customers: document.querySelector("#customersCount"),
      employees: document.querySelector("#employeesCount"),
      customerReceipts: document.querySelector("#customerReceiptsCount"),
      employeePayments: document.querySelector("#employeePaymentsCount")
    }
  };

  const state = { activeDirectory: getInitialDirectory() };

  init();
  function init() {
    if (!elements.directoryRows || !elements.directoryTableHead) return;
    bindEvents();
    renderAll();
    document.title = "设置与只读档案 · 段誉的段";
  }

  function bindEvents() {
    elements.backButton?.addEventListener("click", () => { window.location.href = "index.html"; });
    elements.tabs.forEach((tab) => tab.addEventListener("click", () => setDirectory(tab.dataset.directory)));
    window.addEventListener("storage", renderAll);
  }

  function getInitialDirectory() {
    const requested = new URLSearchParams(window.location.search).get("type");
    return Object.prototype.hasOwnProperty.call(META, requested) ? requested : "customers";
  }

  function setDirectory(directory) {
    if (!META[directory] || state.activeDirectory === directory) return;
    state.activeDirectory = directory;
    renderAll();
  }

  function renderAll() {
    renderCounts();
    renderActiveDirectory();
  }

  function renderCounts() {
    Object.entries(META).forEach(([key, meta]) => {
      if (elements.counts[key]) elements.counts[key].textContent = String(meta.read().length);
    });
    elements.tabs.forEach((tab) => {
      const active = tab.dataset.directory === state.activeDirectory;
      tab.classList.toggle("active", active);
      tab.setAttribute("aria-selected", active ? "true" : "false");
    });
  }

  function renderActiveDirectory() {
    const meta = META[state.activeDirectory];
    const items = meta.sort(meta.read());
    const rows = meta.rows(items);
    if (elements.activeDirectoryTitle) elements.activeDirectoryTitle.textContent = meta.title;
    if (elements.activeDirectoryDescription) elements.activeDirectoryDescription.textContent = meta.description;

    const headerRow = document.createElement("tr");
    meta.headers.forEach((header) => {
      const th = document.createElement("th");
      th.scope = "col";
      th.textContent = header;
      headerRow.append(th);
    });
    elements.directoryTableHead.replaceChildren(headerRow);

    const fragment = document.createDocumentFragment();
    rows.forEach((row) => {
      const tr = document.createElement("tr");
      row.forEach((cellValue) => {
        const td = document.createElement("td");
        const value = typeof cellValue === "object" && cellValue !== null ? cellValue : { text: String(cellValue ?? "") };
        td.textContent = String(value.text ?? "");
        if (value.className) td.className = value.className;
        tr.append(td);
      });
      fragment.append(tr);
    });
    elements.directoryRows.replaceChildren(fragment);

    const isEmpty = rows.length === 0;
    if (elements.directoryTableWrap) elements.directoryTableWrap.hidden = isEmpty;
    if (elements.directoryEmpty) elements.directoryEmpty.hidden = !isEmpty;
    if (elements.emptyTitle) elements.emptyTitle.textContent = meta.emptyTitle;
    if (elements.emptyDescription) elements.emptyDescription.textContent = meta.emptyDescription;
    if (elements.directorySummary) elements.directorySummary.textContent = `${meta.title}共 ${rows.length} 条`;
  }

  function textCell(text) { return { text: String(text || "—"), className: "readonly-text-cell" }; }
  function strongCell(text) { return { text: String(text || "—"), className: "readonly-strong-cell" }; }
  function monoCell(text) { return { text: String(text || "—"), className: "readonly-mono-cell" }; }
  function moneyCell(value, empty = "—") {
    return {
      text: data.formatMoney(value, empty),
      className: value === null || value === undefined ? "readonly-money-cell empty" : "readonly-money-cell"
    };
  }
  function statusCell(text, revoked) {
    return { text, className: revoked ? "readonly-status-cell revoked" : "readonly-status-cell valid" };
  }
})();
