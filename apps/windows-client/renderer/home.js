(() => {
  "use strict";

  const BILLS_STORAGE_KEY = "workshopLedger:bills:v1";
  const DRAFT_KEY_PREFIX = "workshopLedger:draft:";

  const elements = {
    settingsButton: document.querySelector('[aria-label="打开设置"]'),
    reportButton: document.querySelector("#reportButton"),
    createButton: document.querySelector(".icon-button.create"),
    billList: document.querySelector("#billList"),
    billEmpty: document.querySelector("#billEmpty"),
    recordCountNumber: document.querySelector("#recordCountNumber"),
  };

  init();

  function init() {
    if (!elements.billList || !elements.billEmpty || !elements.recordCountNumber) return;
    bindEvents();
    renderHome();


  }

  function bindEvents() {
    if (elements.settingsButton) {
      elements.settingsButton.addEventListener("click", () => {
        window.location.href = "index.html?view=settings";
      });
    }

    if (elements.reportButton) {
      elements.reportButton.addEventListener("click", () => {
        window.location.href = "index.html?view=reports";
      });
    }

    if (elements.createButton) {
      elements.createButton.addEventListener("click", () => {
        openEntry(getLocalDateString(new Date()));
      });
    }

    window.addEventListener("storage", renderHome);
  }

  function renderHome() {
    const bills = readBills();
    const drafts = readDrafts();
    const records = mergeRecords(bills, drafts);

    elements.recordCountNumber.textContent = String(records.length);
    elements.billList.replaceChildren();

    const isEmpty = records.length === 0;
    elements.billEmpty.hidden = !isEmpty;
    elements.billList.hidden = isEmpty;

    records.forEach((record) => {
      elements.billList.append(createBillRow(record));
    });
  }

  function mergeRecords(bills, drafts) {
    const recordsByDate = new Map();

    bills.forEach((bill) => {
      recordsByDate.set(bill.date, { date: bill.date, bill, draft: null });
    });

    drafts.forEach((draft) => {
      const existing = recordsByDate.get(draft.date) || { date: draft.date, bill: null, draft: null };
      existing.draft = draft;
      recordsByDate.set(draft.date, existing);
    });

    return Array.from(recordsByDate.values()).sort((left, right) => right.date.localeCompare(left.date));
  }

  function createBillRow(record) {
    const { date, bill, draft } = record;
    const summarySource = draft || bill;
    const summary = summarizeRows(summarySource ? summarySource.rows : []);
    const dateParts = getDateParts(date);
    const hasDraft = Boolean(draft);
    const statusText = hasDraft ? "，存在本机草稿" : "，云端正式账单只读";

    const row = document.createElement("li");
    row.className = "bill-row";
    row.tabIndex = 0;
    row.setAttribute("aria-label", `${formatAriaDate(dateParts)}账单，${summary.workload}计酬工作量，客户应收${formatMoney(summary.receivableMilliYuan)}，员工工资${formatMoney(summary.wageMilliYuan)}，${summary.employeeCount}位员工，${summary.customerCount}位客户${statusText}`);

    const openEntry = () => openEntryForDate(date);
    row.addEventListener("click", (event) => {
      openEntry();
    });
    row.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        openEntry();
      }
    });

    const dateCell = document.createElement("div");
    dateCell.className = "date-cell";

    const calendar = document.createElement("span");
    calendar.className = "date-calendar";
    calendar.setAttribute("aria-hidden", "true");

    const calendarMonth = document.createElement("span");
    calendarMonth.className = "calendar-month";
    calendarMonth.textContent = `${dateParts.month}月`;

    const calendarDay = document.createElement("span");
    calendarDay.className = "calendar-day";
    calendarDay.textContent = String(dateParts.day).padStart(2, "0");
    calendar.append(calendarMonth, calendarDay);

    const dateCopy = document.createElement("span");
    dateCopy.className = "date-copy";

    const dateValue = document.createElement("span");
    dateValue.className = "date-value";
    dateValue.textContent = `${dateParts.year}年${dateParts.month}月${dateParts.day}日`;

    const dateWeek = document.createElement("span");
    dateWeek.className = "date-week";
    dateWeek.textContent = dateParts.weekday;
    dateCopy.append(dateValue, dateWeek);
    dateCell.append(calendar, dateCopy);

    if (hasDraft) {
      const draftMark = document.createElement("span");
      draftMark.className = "draft-mark";
      draftMark.title = "有未提交草稿";
      dateCell.append(draftMark);
    }

    const summaryCell = document.createElement("div");
    summaryCell.className = "summary-cell";

    const summaryText = document.createElement("span");
    summaryText.className = "summary-text";

    const total = document.createElement("b");
    total.textContent = `计酬工作量 ${summary.workload}`;
    summaryText.append(
      total,
      createSeparator(),
      document.createTextNode(`${summary.employeeCount} 位员工`),
      createSeparator(),
      document.createTextNode(`${summary.customerCount} 位客户`),
      createSeparator(),
      document.createTextNode(`客户应收 ${formatMoney(summary.receivableMilliYuan)}`),
      createSeparator(),
      document.createTextNode(`员工工资 ${formatMoney(summary.wageMilliYuan)}`)
    );

    if (hasDraft) {
      const draftLabel = document.createElement("span");
      draftLabel.className = "draft-label";
      draftLabel.textContent = bill ? "草稿待提交" : "未提交草稿";
      summaryText.append(draftLabel);
    } else {
      const billLabel = document.createElement("span");
      billLabel.className = "bill-label";
      billLabel.textContent = "云端正式账单";
      summaryText.append(billLabel, createReadOnlyLabel());
    }

    const arrow = document.createElement("span");
    arrow.className = "row-arrow";
    arrow.setAttribute("aria-hidden", "true");
    arrow.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>';

    summaryCell.append(summaryText, arrow);
    row.append(dateCell, summaryCell);
    return row;
  }

  function createSeparator() {
    const separator = document.createElement("span");
    separator.className = "separator";
    return separator;
  }

  function createReadOnlyLabel() {
    const label = document.createElement("span");
    label.className = "backup-label backup-success";
    label.textContent = "只读";
    return label;
  }

  function summarizeRows(rows) {
    const populatedRows = (Array.isArray(rows) ? rows : []).filter(rowHasContent);
    const employees = new Set();
    const customers = new Set();
    let workload = 0;
    let receivableMilliYuan = 0;
    let wageMilliYuan = 0;

    populatedRows.forEach((row) => {
      const quantity = Number.parseInt(row.quantity, 10);
      const colorCount = normalizeColorCount(row.colorCount);
      if (Number.isInteger(quantity) && quantity > 0) {
        workload += quantity * colorCount;
      }
      if (Number.isSafeInteger(Number(row.receivableMilliYuan))) receivableMilliYuan += Number(row.receivableMilliYuan);
      if (Number.isSafeInteger(Number(row.wageMilliYuan))) wageMilliYuan += Number(row.wageMilliYuan);
      if (row.employee) employees.add(row.employee);
      if (row.customer) customers.add(row.customer);
    });

    return {
      workload,
      receivableMilliYuan,
      wageMilliYuan,
      employeeCount: employees.size,
      customerCount: customers.size
    };
  }

  function rowHasContent(row) {
    return Boolean(row && (row.customer || row.employee || row.model || row.quantity));
  }

  function formatMoney(value) {
    return window.WorkshopReadonlyData?.formatMoney(value) || "—";
  }

  function normalizeColorCount(value) {
    const parsed = Number.parseInt(value, 10);
    if (!Number.isInteger(parsed)) return 1;
    return Math.min(5, Math.max(1, parsed));
  }

  function readBills() {
    try {
      const raw = window.localStorage.getItem(BILLS_STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];

      return parsed
        .filter((bill) => bill && isValidDateString(bill.date) && Array.isArray(bill.rows))
        .map((bill) => ({
          id: bill.id || `bill-${bill.date}`,
          date: bill.date,
          rows: bill.rows,
          createdAt: bill.createdAt || bill.submittedAt || new Date().toISOString(),
          updatedAt: bill.updatedAt || bill.submittedAt || new Date().toISOString(),
          submittedAt: bill.submittedAt || bill.updatedAt || new Date().toISOString(),
          backupStatus: bill.backupStatus === "success" ? "success" : "pending",
          backupUpdatedAt: bill.backupUpdatedAt || "",
          backupError: bill.backupError || ""
        }));
    } catch (error) {
      console.error("正式账单读取失败：", error);
      return [];
    }
  }

  function readDrafts() {
    const drafts = [];

    try {
      for (let index = 0; index < window.localStorage.length; index += 1) {
        const key = window.localStorage.key(index);
        if (!key || !key.startsWith(DRAFT_KEY_PREFIX)) continue;

        const date = key.slice(DRAFT_KEY_PREFIX.length);
        if (!isValidDateString(date)) continue;

        const raw = window.localStorage.getItem(key);
        if (!raw) continue;

        const draft = JSON.parse(raw);
        if (!draft || draft.date !== date || !Array.isArray(draft.rows)) continue;

        drafts.push({
          date,
          rows: draft.rows,
          updatedAt: draft.updatedAt || new Date().toISOString()
        });
      }
    } catch (error) {
      console.error("本地草稿读取失败：", error);
    }

    return drafts;
  }

  function openEntryForDate(date) {
    window.location.href = `index.html?view=entry&date=${encodeURIComponent(date)}`;
  }

  function openEntry(date) {
    openEntryForDate(date);
  }

  function getDateParts(dateString) {
    const [year, month, day] = dateString.split("-").map(Number);
    const date = new Date(year, month - 1, day);
    const weekdays = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"];

    return {
      year,
      month,
      day,
      weekday: weekdays[date.getDay()]
    };
  }

  function formatAriaDate(parts) {
    return `${parts.year}年${parts.month}月${parts.day}日`;
  }

  function getLocalDateString(date) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }

  function isValidDateString(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value || "")) return false;
    const [year, month, day] = value.split("-").map(Number);
    const parsed = new Date(year, month - 1, day);
    return parsed.getFullYear() === year
      && parsed.getMonth() === month - 1
      && parsed.getDate() === day;
  }
})();








