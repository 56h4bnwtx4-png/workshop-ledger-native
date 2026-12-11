(() => {
  "use strict";

  const DRAFT_KEY_PREFIX = "workshopLedger:draft:";
  const DRAFT_VERSION = 2;
  const BILLS_STORAGE_KEY = "workshopLedger:bills:v1";
  const BILL_VERSION = 2;
  const DIRECTORY_STORAGE_KEYS = {
    customer: "workshopLedger:customers:v1",
    employee: "workshopLedger:employees:v1"
  };
  const SAVE_DELAY_MS = 280;
  const INITIAL_ROW_COUNT = 3;

  const elements = {
    pageTitle: document.querySelector("#pageTitle"),
    pageSubtitle: document.querySelector("#pageSubtitle"),
    dateDisplay: document.querySelector("#dateDisplay"),
    dateChip: document.querySelector(".date-chip"),
    dateChipNote: document.querySelector(".date-chip-note"),
    billDateInput: null,
    draftAlert: document.querySelector("#draftAlert"),
    entryRows: document.querySelector("#entryRows"),
    addRowButton: document.querySelector("#addRowButton"),
    rowSummary: document.querySelector("#rowSummary"),
    saveState: document.querySelector("#saveState"),
    discardDraftButton: document.querySelector("#discardDraftButton"),
    discardDialog: document.querySelector("#discardDialog"),
    confirmDiscardButton: document.querySelector("#confirmDiscardButton"),
    submitButton: document.querySelector("#submitButton"),
    backButton: document.querySelector("#backButton"),
    toast: document.querySelector("#toast")
  };

  const state = {
    billDate: getBillDateFromUrl(),
    hasDraft: false,
    submissionInProgress: false,
    initialSnapshot: "",
    initialSourceType: "blank",
    modelSuggestionMenu: null,
    modelSuggestionInput: null,
    suppressModelSuggestions: false,
    saveTimer: null,
    toastTimer: null
  };

  init();

  function init() {
    setupDatePicker();
    renderBillDate();

    let initialSourceType = "blank";
    const existingDraft = readDraft(state.billDate);

    if (existingDraft) {
      initialSourceType = "draft";
      state.hasDraft = true;
      renderRows(existingDraft.rows.length > 0 ? existingDraft.rows : [createEmptyRow()]);
      setDraftAlert(true);
      setSaveState(`已载入本机草稿 · ${formatTimestamp(existingDraft.updatedAt)}`, "saved");
    } else {
      state.hasDraft = false;
      setDraftAlert(false);

      const existingBill = readBill(state.billDate);
      if (existingBill) {
        initialSourceType = "bill";
        renderRows(existingBill.rows.length > 0 ? existingBill.rows : [createEmptyRow()]);
        setSaveState(`已载入本机正式账单 · ${formatTimestamp(existingBill.submittedAt)}`, "saved");
      } else {
        renderRows(Array.from({ length: INITIAL_ROW_COUNT }, () => createEmptyRow()));
      }
    }

    bindEvents();
    updateRowSummary();
    state.initialSourceType = initialSourceType;
    state.initialSnapshot = createSnapshot(collectRows());
  }

  function bindEvents() {
    elements.addRowButton.addEventListener("click", () => {
      appendRow(createEmptyRow());
      focusLastRow();
      scheduleSave();
    });

    elements.entryRows.addEventListener("input", handleRowInput);
    elements.entryRows.addEventListener("change", handleRowChange);
    elements.entryRows.addEventListener("click", handleRowClick);

    elements.discardDraftButton.addEventListener("click", requestDiscardDraft);
    elements.confirmDiscardButton.addEventListener("click", discardDraft);
    elements.submitButton.addEventListener("click", handleSubmit);
    elements.backButton.addEventListener("click", leavePage);
    document.addEventListener("click", handleDocumentClick);
    window.addEventListener("resize", closeModelSuggestions);
    document.addEventListener("scroll", closeModelSuggestions, true);

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") flushDraft();
    });

    window.addEventListener("pagehide", flushDraft);
    window.addEventListener("beforeunload", flushDraft);
  }

  function getBillDateFromUrl() {
    const requestedDate = new URLSearchParams(window.location.search).get("date");
    if (isValidDateString(requestedDate)) return requestedDate;

    const now = new Date();
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, "0");
    const day = String(now.getDate()).padStart(2, "0");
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

  function renderBillDate() {
    const [year, month, day] = state.billDate.split("-").map(Number);
    const date = new Date(year, month - 1, day);
    const weekdays = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"];
    const display = `${year}年${month}月${day}日`;
    const fullDisplay = `${display} · ${weekdays[date.getDay()]}`;

    const entryView = document.querySelector("#view-entry");
    if (!entryView || !entryView.hidden) {
      document.title = `${display} 计件录入 · 段誉的段流水账`;
    }

    elements.pageTitle.textContent = display;
    elements.pageSubtitle.textContent = `${weekdays[date.getDay()]} · 默认今天，点击账单日期可手动更改用于补记`;
    if (elements.dateChip) elements.dateChip.title = "正常情况为系统当天日期，点击账单日期可手动更改用于补记账目";
    if (elements.dateChipNote) elements.dateChipNote.textContent = "点击可更改";
    if (elements.billDateInput) elements.billDateInput.value = state.billDate;
    elements.dateDisplay.textContent = fullDisplay;
  }

  function setupDatePicker() {
    if (!elements.dateChip) return;

    const input = document.createElement("input");
    input.type = "date";
    input.className = "bill-date-picker";
    input.value = state.billDate;
    input.max = getTodayDateString();
    input.setAttribute("aria-label", "选择账单日期");
    input.addEventListener("change", handleBillDateChange);
    elements.dateChip.append(input);
    elements.billDateInput = input;

    elements.dateChip.addEventListener("click", (event) => {
      event.preventDefault();
      if (typeof input.showPicker === "function") {
        try {
          input.showPicker();
          return;
        } catch (error) {
          // Fall through to focus for browsers that block showPicker().
        }
      }
      input.focus();
    });
  }

  function handleBillDateChange(event) {
    const nextDate = event.target.value;
    if (!isValidDateString(nextDate)) {
      event.target.value = state.billDate;
      return;
    }

    const today = getTodayDateString();
    if (nextDate > today) {
      event.target.value = state.billDate;
      showToast("只能选择今天或过去的日期。", "warning");
      return;
    }

    if (nextDate === state.billDate) return;

    const previousDate = state.billDate;
    const rows = collectRows();
    const hasContent = rows.some(rowHasContent);

    try {
      window.localStorage.removeItem(`${DRAFT_KEY_PREFIX}${previousDate}`);
      state.billDate = nextDate;
      state.hasDraft = false;
      state.initialSourceType = hasContent ? "draft" : "blank";
      state.initialSnapshot = createSnapshot([]);

      if (hasContent) {
        saveDraft();
        state.initialSnapshot = createSnapshot(collectRows());
        state.initialSourceType = "draft";
        setDraftAlert(true);
      } else {
        setDraftAlert(false);
        setSaveState("账单日期已修改，编辑后将自动保存到本机");
      }

      renderBillDate();
      window.history.replaceState(null, "", `index.html?view=entry&date=${encodeURIComponent(nextDate)}`);
      showToast(`账单日期已改为 ${formatDateLabel(nextDate)}，已用于补记账目。`);
    } catch (error) {
      console.error("账单日期修改失败：", error);
      state.billDate = previousDate;
      event.target.value = previousDate;
      setSaveState("账单日期修改失败，请检查浏览器本地存储权限", "error");
    }
  }

  function getTodayDateString() {
    const now = new Date();
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, "0");
    const day = String(now.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }

  function formatDateLabel(value) {
    const [year, month, day] = value.split("-").map(Number);
    return `${year}年${month}月${day}日`;
  }
  function createEmptyRow(source = {}) {
    return {
      id: source.id || createRowId(),
      customer: source.customer || "",
      employee: source.employee || "",
      model: source.model || "",
      quantity: normalizeQuantity(source.quantity || ""),
      colorCount: normalizeColorCount(source.colorCount ?? "")
    };
  }

  function createRowId() {
    if (window.crypto && typeof window.crypto.randomUUID === "function") {
      return window.crypto.randomUUID();
    }
    return `row-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }

  function renderRows(rows) {
    elements.entryRows.replaceChildren();
    rows.forEach((row) => appendRow(createEmptyRow(row)));
    updateRowSummary();
  }

  function appendRow(row) {
    const tableRow = document.createElement("tr");
    tableRow.dataset.rowId = row.id;

    tableRow.append(
      createSelectCell("customer", "请选择客户", row.customer),
      createSelectCell("employee", "请选择员工", row.employee),
      createTextCell("model", "请输入产品型号", row.model),
      createQuantityCell(row.quantity),
      createColorCountCell(row.colorCount)
    );

    elements.entryRows.append(tableRow);
    updateRowSummary();
  }

  function createSelectCell(field, placeholder, value) {
    const cell = document.createElement("td");
    const select = document.createElement("select");
    const placeholderOption = document.createElement("option");
    const isCustomer = field === "customer";
    const directoryItems = readDirectoryOptions(DIRECTORY_STORAGE_KEYS[field]);

    select.className = "field-control";
    select.dataset.field = field;
    select.setAttribute("aria-label", isCustomer ? "客户" : "员工");
    placeholderOption.value = "";
    placeholderOption.textContent = directoryItems.length
      ? placeholder
      : (isCustomer ? "暂无客户，请先到设置页添加" : "暂无员工，请先到设置页添加");
    select.append(placeholderOption);

    directoryItems.forEach((item) => {
      const option = document.createElement("option");
      option.value = item.name;
      option.textContent = item.name;
      select.append(option);
    });

    if (value) {
      const valueExists = directoryItems.some((item) => item.name === value);
      if (!valueExists) {
        const historicalOption = document.createElement("option");
        historicalOption.value = value;
        historicalOption.textContent = `${value}（档案已变更）`;
        select.append(historicalOption);
      }
      select.value = value;
      select.title = valueExists ? value : `${value}，该档案可能已在设置页修改或删除`;
    } else {
      select.disabled = directoryItems.length === 0;
      select.title = directoryItems.length === 0 ? "请先到设置页添加档案" : placeholder;
    }

    cell.append(select);
    return cell;
  }

  function readDirectoryOptions(storageKey) {
    if (!storageKey) return [];

    try {
      const raw = window.localStorage.getItem(storageKey);
      if (!raw) return [];

      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];

      const names = parsed
        .filter((item) => item && typeof item.name === "string")
        .map((item) => item.name.trim())
        .filter(Boolean);

      return Array.from(new Set(names)).map((name) => ({ name }));
    } catch (error) {
      console.error("本地档案读取失败：", error);
      return [];
    }
  }

  function createTextCell(field, placeholder, value) {
    const cell = document.createElement("td");
    const input = document.createElement("input");

    input.className = "field-control";
    input.dataset.field = field;
    input.type = "text";
    input.value = value;
    input.placeholder = placeholder;
    input.autocomplete = "off";
    input.setAttribute("aria-label", "产品型号");

    cell.append(input);
    return cell;
  }

  function createQuantityCell(value) {
    const cell = document.createElement("td");
    const group = document.createElement("div");
    const unit = document.createElement("div");
    const input = document.createElement("input");

    group.className = "quantity-group";
    unit.className = "quantity-unit";
    input.className = "field-control";
    input.dataset.field = "quantity";
    input.type = "text";
    input.inputMode = "numeric";
    input.pattern = "[1-9][0-9]*";
    input.maxLength = 9;
    input.value = normalizeQuantity(value);
    input.placeholder = "请输入数量";
    input.autocomplete = "off";
    input.setAttribute("aria-label", "数量，仅限正整数");

    unit.append(input);
    group.append(unit);
    cell.append(group);
    return cell;
  }

  function createColorCountCell(value) {
    const cell = document.createElement("td");
    const group = document.createElement("div");
    const unit = document.createElement("div");
    const select = document.createElement("select");
    const removeButton = createRemoveRowButton();

    group.className = "quantity-group";
    unit.className = "color-count-unit";
    select.className = "field-control";
    select.dataset.field = "colorCount";
    select.setAttribute("aria-label", "色数，可选 1 到 5");

    for (let colorCount = 1; colorCount <= 5; colorCount += 1) {
      const option = document.createElement("option");
      option.value = String(colorCount);
      option.textContent = String(colorCount);
      select.append(option);
    }

    select.value = normalizeColorCount(value);
    unit.append(select);
    group.append(unit, removeButton);
    cell.append(group);
    return cell;
  }

  function createRemoveRowButton() {
    const removeButton = document.createElement("button");
    removeButton.className = "remove-row-button";
    removeButton.type = "button";
    removeButton.dataset.action = "remove-row";
    removeButton.title = "删除本行";
    removeButton.setAttribute("aria-label", "删除本行");
    removeButton.innerHTML = `
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M4 7h16M9 7V4h6v3M7 7l1 13h8l1-13M10 11v5M14 11v5"/>
      </svg>`;
    return removeButton;
  }

  function handleRowInput(event) {
    const input = event.target.closest("[data-field]");
    if (!input) return;

    input.classList.remove("invalid");

    if (input.dataset.field === "quantity") {
      const normalized = normalizeQuantity(input.value);
      if (input.value !== normalized) input.value = normalized;
    }

    if (input.dataset.field === "colorCount") {
      input.value = normalizeColorCount(input.value);
    }

    if (input.dataset.field === "model") {
      if (state.suppressModelSuggestions) {
        state.suppressModelSuggestions = false;
      } else {
        updateModelSuggestions(input);
      }
    } else {
      closeModelSuggestions();
    }

    scheduleSave();
  }

  function handleRowChange(event) {
    const control = event.target.closest("[data-field]");
    if (!control) return;

    control.classList.remove("invalid");
    if (control.dataset.field === "colorCount") {
      control.value = normalizeColorCount(control.value);
    }
    if (control.dataset.field === "model" && !state.suppressModelSuggestions) {
      closeModelSuggestions();
    }
    scheduleSave();
  }
  function handleRowClick(event) {
    const removeButton = event.target.closest('[data-action="remove-row"]');
    if (!removeButton) return;

    const row = removeButton.closest("tr");
    if (!row) return;

    if (elements.entryRows.children.length === 1) {
      clearRow(row);
    } else {
      row.remove();
    }

    updateRowSummary();
    scheduleSave();
  }

  function clearRow(row) {
    row.querySelectorAll("[data-field]").forEach((field) => {
      field.value = "";
    });

    const colorCountInput = row.querySelector('[data-field="colorCount"]');
    if (colorCountInput) colorCountInput.value = "1";
  }

  function normalizePositiveInteger(value) {
    const digits = String(value ?? "").replace(/\D/g, "").replace(/^0+/, "");
    return digits === "" ? "" : String(Number.parseInt(digits, 10));
  }

  function normalizeQuantity(value) {
    return normalizePositiveInteger(value);
  }

  function normalizeColorCount(value) {
    const normalized = normalizePositiveInteger(value);
    const parsed = Number.parseInt(normalized, 10);
    if (!Number.isInteger(parsed)) return "1";
    return String(Math.min(5, Math.max(1, parsed)));
  }

  function collectRows() {
    return Array.from(elements.entryRows.querySelectorAll("tr")).map((row) => ({
      id: row.dataset.rowId || createRowId(),
      customer: getFieldValue(row, "customer"),
      employee: getFieldValue(row, "employee"),
      model: getFieldValue(row, "model").trim(),
      quantity: normalizeQuantity(getFieldValue(row, "quantity")),
      colorCount: normalizeColorCount(getFieldValue(row, "colorCount"))
    }));
  }

  function getFieldValue(row, field) {
    const control = row.querySelector(`[data-field="${field}"]`);
    return control ? control.value : "";
  }

  function rowHasContent(row) {
    return Boolean(row.customer || row.employee || row.model || row.quantity);
  }

  function createSnapshot(rows) {
    const comparableRows = rows
      .filter(rowHasContent)
      .map((row) => ({
        customer: row.customer,
        employee: row.employee,
        model: row.model,
        quantity: normalizeQuantity(row.quantity),
        colorCount: normalizeColorCount(row.colorCount)
      }));

    return JSON.stringify(comparableRows);
  }

  function hasPageChanged(rows = collectRows()) {
    return createSnapshot(rows) !== state.initialSnapshot;
  }

  function getHistoricalModels() {
    const modelMap = new Map();

    readBills().forEach((bill) => {
      if (!Array.isArray(bill.rows)) return;
      bill.rows.forEach((row) => {
        const model = String(row.model || "").trim();
        if (!model) return;
        const key = model.toLocaleLowerCase("zh-CN");
        const current = modelMap.get(key);
        if (current) {
          current.count += 1;
        } else {
          modelMap.set(key, { model, count: 1 });
        }
      });
    });

    return Array.from(modelMap.values())
      .sort((left, right) => right.count - left.count || left.model.localeCompare(right.model, "zh-CN"))
      .map((item) => item.model);
  }

  function updateModelSuggestions(input) {
    const query = String(input.value || "").trim().toLocaleLowerCase("zh-CN");
    if (query.length < 2) {
      closeModelSuggestions();
      return;
    }

    const matches = getHistoricalModels()
      .filter((model) => model.toLocaleLowerCase("zh-CN").includes(query))
      .slice(0, 10);

    if (matches.length === 0) {
      closeModelSuggestions();
      return;
    }

    const menu = ensureModelSuggestionMenu();
    menu.replaceChildren();
    state.modelSuggestionInput = input;

    matches.forEach((model) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "model-suggestion-item";
      button.dataset.model = model;
      button.textContent = model;
      button.setAttribute("role", "option");
      menu.append(button);
    });

    menu.hidden = false;
    positionModelSuggestionMenu(input, menu, matches.length);
  }

  function ensureModelSuggestionMenu() {
    if (state.modelSuggestionMenu) return state.modelSuggestionMenu;

    const menu = document.createElement("div");
    menu.className = "model-suggestions";
    menu.hidden = true;
    menu.setAttribute("role", "listbox");
    menu.setAttribute("aria-label", "历史型号建议");
    menu.addEventListener("mousedown", (event) => event.preventDefault());
    menu.addEventListener("click", (event) => {
      const item = event.target.closest(".model-suggestion-item");
      if (!item) return;
      const input = state.modelSuggestionInput;
      if (!input) return;

      state.suppressModelSuggestions = true;
      input.value = item.dataset.model || "";
      closeModelSuggestions();
      input.focus();
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });

    document.body.append(menu);
    state.modelSuggestionMenu = menu;
    return menu;
  }

  function positionModelSuggestionMenu(input, menu, itemCount) {
    const rect = input.getBoundingClientRect();
    const width = Math.min(Math.max(rect.width, 220), window.innerWidth - 16);
    const estimatedHeight = Math.min(itemCount * 42 + 12, 220);
    let left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
    let top = rect.bottom + 6;

    if (top + estimatedHeight > window.innerHeight - 8) {
      top = Math.max(8, rect.top - estimatedHeight - 6);
    }

    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
    menu.style.width = `${width}px`;
  }

  function handleDocumentClick(event) {
    if (state.modelSuggestionMenu && state.modelSuggestionMenu.contains(event.target)) return;
    if (event.target.closest && event.target.closest('[data-field="model"]')) return;
    closeModelSuggestions();
  }

  function closeModelSuggestions() {
    if (!state.modelSuggestionMenu) return;
    state.modelSuggestionMenu.hidden = true;
    state.modelSuggestionMenu.replaceChildren();
    state.modelSuggestionInput = null;
  }
  function scheduleSave() {
    if (state.submissionInProgress) return;
    window.clearTimeout(state.saveTimer);
    state.saveTimer = window.setTimeout(() => {
      state.saveTimer = null;
      saveDraft();
    }, SAVE_DELAY_MS);
  }

  function flushDraft() {
    window.clearTimeout(state.saveTimer);
    state.saveTimer = null;
    saveDraft();
  }

  function saveDraft() {
    if (state.submissionInProgress) return;

    const rows = collectRows();
    const changed = hasPageChanged(rows);

    try {
      if (!changed) {
        if (state.initialSourceType === "draft") {
          state.hasDraft = true;
          setDraftAlert(true);
          setSaveState("已载入本机草稿，尚未修改", "saved");
          return;
        }

        window.localStorage.removeItem(getDraftKey());
        state.hasDraft = false;
        setDraftAlert(false);
        setSaveState(state.initialSourceType === "bill"
          ? "未检测到修改，返回不会生成草稿"
          : "编辑后将自动保存到本机");
        return;
      }

      const draft = {
        version: DRAFT_VERSION,
        date: state.billDate,
        rows,
        updatedAt: new Date().toISOString()
      };

      window.localStorage.setItem(getDraftKey(), JSON.stringify(draft));
      state.hasDraft = true;
      setDraftAlert(true);
      setSaveState(`已自动保存 ${formatClock(draft.updatedAt)}`, "saved");
    } catch (error) {
      console.error("本地草稿保存失败：", error);
      setSaveState("自动保存失败，请检查浏览器本地存储权限", "error");
    }
  }

  function readDraft(date) {
    try {
      const rawDraft = window.localStorage.getItem(`${DRAFT_KEY_PREFIX}${date}`);
      if (!rawDraft) return null;

      const draft = JSON.parse(rawDraft);
      if (!draft || draft.date !== date || !Array.isArray(draft.rows)) return null;

      return {
        version: draft.version || DRAFT_VERSION,
        date: draft.date,
        rows: draft.rows.map((row) => createEmptyRow(row)),
        updatedAt: draft.updatedAt || new Date().toISOString()
      };
    } catch (error) {
      console.error("本地草稿读取失败：", error);
      setSaveState("本地草稿读取失败", "error");
      return null;
    }
  }

  function getDraftKey() {
    return `${DRAFT_KEY_PREFIX}${state.billDate}`;
  }

  function setDraftAlert(visible) {
    elements.draftAlert.hidden = !visible;
  }

  function setSaveState(message, tone = "") {
    elements.saveState.textContent = message;
    elements.saveState.classList.toggle("saved", tone === "saved");
    elements.saveState.classList.toggle("error", tone === "error");
  }

  function requestDiscardDraft() {
    if (state.saveTimer) flushDraft();

    if (!state.hasDraft) {
      showToast("当前没有需要放弃的草稿。");
      return;
    }

    if (typeof elements.discardDialog.showModal === "function") {
      elements.discardDialog.showModal();
      return;
    }

    if (window.confirm("确认放弃当前日期的本地草稿？此操作无法撤销。")) {
      discardDraft();
    }
  }

  function discardDraft() {
    window.clearTimeout(state.saveTimer);
    state.saveTimer = null;

    try {
      window.localStorage.removeItem(getDraftKey());
      state.hasDraft = false;
      clearValidationMarks();
      setDraftAlert(false);

      const existingBill = readBill(state.billDate);
      if (existingBill) {
        renderRows(existingBill.rows.length > 0 ? existingBill.rows : [createEmptyRow()]);
        state.initialSourceType = "bill";
        setSaveState(`草稿已放弃 · 已恢复正式账单 ${formatTimestamp(existingBill.submittedAt)}`, "saved");
      } else {
        renderRows(Array.from({ length: INITIAL_ROW_COUNT }, () => createEmptyRow()));
        state.initialSourceType = "blank";
        setSaveState("草稿已放弃，可重新填写", "saved");
      }

      state.initialSnapshot = createSnapshot(collectRows());
      showToast("该日期的本地草稿已清除。");
    } catch (error) {
      console.error("本地草稿清除失败：", error);
      setSaveState("草稿清除失败，请检查浏览器本地存储权限", "error");
    }
  }

  function handleSubmit() {
    if (state.submissionInProgress) return;

    const allRows = collectRows();
    const populatedRows = allRows.filter(rowHasContent);
    clearValidationMarks();

    if (populatedRows.length === 0) {
      showToast("请至少填写一条完整的计件记录。", "warning");
      return;
    }

    const requiredLabels = {
      customer: "客户",
      employee: "员工",
      model: "型号",
      quantity: "数量",
      colorCount: "色数"
    };

    for (let index = 0; index < allRows.length; index += 1) {
      const row = allRows[index];
      if (!rowHasContent(row)) continue;

      const missingFields = Object.keys(requiredLabels).filter((field) => {
        if (field === "quantity" || field === "colorCount") {
          const positiveInteger = Number.parseInt(row[field], 10);
          return !Number.isInteger(positiveInteger) || positiveInteger <= 0;
        }
        return !row[field];
      });

      if (missingFields.length > 0) {
        let focusTarget = null;
        missingFields.forEach((field) => {
          const control = markFieldInvalid(row.id, field);
          if (!focusTarget && control && !control.disabled) focusTarget = control;
        });

        const labels = missingFields.map((field) => requiredLabels[field]).join("、");
        showToast(`第 ${index + 1} 行请填写：${labels}。`, "warning");
        if (focusTarget) focusTarget.focus();
        return;
      }
    }

    const rowsToSave = populatedRows.map((row) => ({
      id: row.id,
      customer: row.customer.trim(),
      employee: row.employee.trim(),
      model: row.model.trim(),
      quantity: normalizeQuantity(row.quantity),
      colorCount: normalizeColorCount(row.colorCount)
    }));

    state.submissionInProgress = true;
    elements.submitButton.disabled = true;

    try {
      const bill = writeBill(rowsToSave);

      try {
        window.localStorage.removeItem(getDraftKey());
      } catch (draftError) {
        console.error("草稿清除失败：", draftError);
      }

      state.hasDraft = false;
      setDraftAlert(false);
      setSaveState(`已提交为正式账单 · ${formatClock(bill.submittedAt)}`, "saved");
      showToast("提交成功，正在返回全部账单…");

      window.setTimeout(() => {
        window.location.href = "index.html";
      }, 650);
    } catch (error) {
      console.error("正式账单提交失败：", error);
      state.submissionInProgress = false;
      elements.submitButton.disabled = false;
      setSaveState("提交失败，请检查浏览器本地存储权限", "error");
      showToast("正式账单保存失败，请检查浏览器本地存储权限。", "warning");
    }
  }

  function markFieldInvalid(rowId, field) {
    const row = Array.from(elements.entryRows.querySelectorAll("tr")).find((item) => item.dataset.rowId === rowId);
    if (!row) return null;

    const control = row.querySelector(`[data-field="${field}"]`);
    if (control) control.classList.add("invalid");
    return control;
  }

  function clearValidationMarks() {
    elements.entryRows.querySelectorAll(".invalid").forEach((control) => {
      control.classList.remove("invalid");
    });
  }

  function writeBill(rows) {
    const bills = readBills();
    const now = new Date().toISOString();
    const existingIndex = bills.findIndex((bill) => bill.date === state.billDate);
    const existingBill = existingIndex >= 0 ? bills[existingIndex] : null;

    const bill = {
      version: BILL_VERSION,
      id: existingBill ? existingBill.id : `bill-${state.billDate}`,
      date: state.billDate,
      rows,
      createdAt: existingBill ? existingBill.createdAt : now,
      updatedAt: now,
      submittedAt: now,
      backupStatus: "pending",
      backupUpdatedAt: now,
      backupError: "等待云端备份"
    };

    if (existingIndex >= 0) {
      bills[existingIndex] = bill;
    } else {
      bills.push(bill);
    }

    window.localStorage.setItem(BILLS_STORAGE_KEY, JSON.stringify(bills));
    return bill;
  }

  function readBills() {
    try {
      const raw = window.localStorage.getItem(BILLS_STORAGE_KEY);
      if (!raw) return [];

      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];

      return parsed.filter((bill) => bill && isValidDateString(bill.date) && Array.isArray(bill.rows));
    } catch (error) {
      console.error("正式账单读取失败：", error);
      return [];
    }
  }

  function readBill(date) {
    return readBills().find((bill) => bill.date === date) || null;
  }

  function leavePage() {
    flushDraft();
    window.location.href = "index.html";
  }

  function updateRowSummary() {
    const count = elements.entryRows.children.length;
    elements.rowSummary.textContent = `共 ${count} 行记录`;
  }

  function focusLastRow() {
    const lastRow = elements.entryRows.lastElementChild;
    const firstField = lastRow ? lastRow.querySelector("[data-field]") : null;
    if (firstField) firstField.focus();
  }

  function formatClock(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "刚刚";

    return new Intl.DateTimeFormat("zh-CN", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false
    }).format(date);
  }

  function formatTimestamp(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "刚刚";
    return `${date.toLocaleDateString("zh-CN")} ${formatClock(value)}`;
  }

  function showToast(message, tone = "") {
    window.clearTimeout(state.toastTimer);
    elements.toast.textContent = message;
    elements.toast.classList.toggle("warning", tone === "warning");
    elements.toast.classList.add("show");

    state.toastTimer = window.setTimeout(() => {
      elements.toast.classList.remove("show");
    }, 3200);
  }
})();












