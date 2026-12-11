"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { app, BrowserWindow } = require("electron");

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "workshop-ledger-electron-test-"));
app.commandLine.appendSwitch("no-sandbox");
app.commandLine.appendSwitch("disable-gpu");
app.commandLine.appendSwitch("disable-gpu-compositing");
app.commandLine.appendSwitch("disable-software-rasterizer");
app.commandLine.appendSwitch("disable-gpu-sandbox");
app.setPath("userData", tempRoot);
app.disableHardwareAcceleration();

let server = null;
let mainWindow = null;
let passwordChanged = false;
let workspaceRequests = 0;
const rendererErrors = [];

(async () => {
  try {
    server = await startMockServer();
    const staleConfigPath = path.join(tempRoot, "config.json");
    const staleCachePath = path.join(tempRoot, "readonly-cache.json");
    fs.writeFileSync(staleConfigPath, JSON.stringify({
      schemaVersion: 2,
      baseURL: "https://ledger.example.invalid",
      username: "workshop-a",
      displayName: "旧服务器账号",
      accountId: "stale-account",
      deviceId: "windows-12345678-1234-1234-1234-123456789012",
      deviceName: "集成测试 Windows",
      tokenEncrypted: "stale-token",
      tokenExpiresAt: new Date(Date.now() + 3600000).toISOString(),
      mustChangePassword: false
    }, null, 2));
    fs.writeFileSync(staleCachePath, JSON.stringify({
      accountId: "stale-account",
      syncedAt: "2026-10-30T00:00:00.000Z",
      syncedOn: "2026-10-30",
      bills: [{ date: "2026-10-30", items: [] }],
      customers: [],
      employees: []
    }, null, 2));

    process.env.NODE_ENV = "test";
    process.env.WORKSHOP_LEDGER_TEST_BASE_URL = server.baseURL;
    require("../main.js");
    mainWindow = await waitFor(() => BrowserWindow.getAllWindows()[0], 15000);
    mainWindow.webContents.on("did-fail-load", (_event, code, description, url) => {
      console.error(`页面加载失败：${code} ${description} ${url}`);
    });
    mainWindow.webContents.on("render-process-gone", (_event, details) => {
      console.error(`渲染进程退出：${JSON.stringify(details)}`);
    });
    mainWindow.webContents.on("console-message", (_event, level, message) => {
      if (level >= 2) rendererErrors.push(message);
    });

    await waitForLoad(mainWindow, "login.html");
    await waitFor(() => execute(mainWindow, "!document.querySelector('#loginPanel').hidden"), 10000);
    assert.equal(await execute(mainWindow, "document.querySelector('#serverURL') === null"), true);
    assert.equal(fs.existsSync(staleCachePath), false);
    const migratedConfig = JSON.parse(fs.readFileSync(staleConfigPath, "utf8"));
    assert.equal(migratedConfig.baseURL, server.baseURL);
    assert.equal(migratedConfig.username, "workshop-a");
    assert.equal(migratedConfig.displayName, "");
    assert.equal(migratedConfig.tokenEncrypted, "");
    assert.equal(await execute(mainWindow, "document.querySelector('#username').value"), "workshop-a");

    await execute(mainWindow, `(() => {
      document.querySelector('#username').value = 'workshop-a';
      document.querySelector('#password').value = 'temporary-password';
      document.querySelector('#loginForm').requestSubmit();
      return true;
    })()`);

    await waitFor(() => execute(mainWindow, "!document.querySelector('#passwordPanel').hidden"), 10000);
    await execute(mainWindow, `(() => {
      document.querySelector('#newPassword').value = 'new-password-123';
      document.querySelector('#confirmPassword').value = 'new-password-123';
      document.querySelector('#passwordForm').requestSubmit();
      return true;
    })()`);

    await waitForLoad(mainWindow, "index.html");
    await waitFor(() => execute(mainWindow, "document.querySelectorAll('[data-desktop-sync-bar]').length === 4"), 10000);
    await waitFor(() => execute(mainWindow, "document.querySelector('[data-desktop-sync-headline]')?.textContent.includes('已同步')"), 10000);

    const homeSummary = await execute(mainWindow, `(() => {
      const bills = JSON.parse(localStorage.getItem('workshopLedger:bills:v1') || '[]');
      const customers = JSON.parse(localStorage.getItem('workshopLedger:customers:v1') || '[]');
      const employees = JSON.parse(localStorage.getItem('workshopLedger:employees:v1') || '[]');
      const batches = JSON.parse(localStorage.getItem('workshopLedger:settlementBatches:v1') || '[]');
      const receipts = JSON.parse(localStorage.getItem('workshopLedger:customerReceipts:v1') || '[]');
      const payments = JSON.parse(localStorage.getItem('workshopLedger:employeePayments:v1') || '[]');
      const meta = JSON.parse(localStorage.getItem('workshopLedger:cacheMeta:v1') || '{}');
      const createButton = document.querySelector('.icon-button.create');
      return {
        syncBars: document.querySelectorAll('[data-desktop-sync-bar]').length,
        settingsPanel: Boolean(document.querySelector('#desktopCloudPanel')),
        accountName: document.querySelector('#desktopAccountName')?.textContent || '',
        accountLogin: document.querySelector('#desktopAccountLogin')?.textContent || '',
        cacheSnapshot: document.querySelector('#desktopCloudSnapshot')?.textContent || '',
        billCount: bills.length,
        billRowCount: bills.flatMap((bill) => bill.rows || []).length,
        customerCount: customers.length,
        employeeCount: employees.length,
        batchCount: batches.length,
        receiptCount: receipts.length,
        paymentCount: payments.length,
        schemaVersion: meta.schemaVersion,
        createButtonDisplay: createButton ? getComputedStyle(createButton).display : null,
        homeCustomized: document.querySelector('#view-home .heading-note')?.textContent.includes('Windows 版只读取')
      };
    })()`);

    assert.equal(homeSummary.syncBars, 4);
    assert.equal(homeSummary.settingsPanel, true);
    assert.equal(homeSummary.accountName, "一号车间");
    assert.equal(homeSummary.accountLogin, "workshop-a");
    assert.match(homeSummary.cacheSnapshot, /ledger-2026-10-31\.json\.gz/);
    assert.equal(homeSummary.billCount, 1);
    assert.equal(homeSummary.billRowCount, 3);
    assert.equal(homeSummary.customerCount, 2);
    assert.equal(homeSummary.employeeCount, 2);
    assert.equal(homeSummary.batchCount, 1);
    assert.equal(homeSummary.receiptCount, 2);
    assert.equal(homeSummary.paymentCount, 2);
    assert.equal(homeSummary.schemaVersion, 3);
    assert.equal(homeSummary.createButtonDisplay, null);
    assert.equal(homeSummary.homeCustomized, true);
    assert.equal(passwordChanged, true);
    assert.ok(workspaceRequests >= 1);

    await openView("reports");
    await waitFor(() => execute(mainWindow, "document.querySelectorAll('#reportTabs [data-report]').length === 3"), 10000);
    await waitFor(() => execute(mainWindow, "document.querySelectorAll('#annualSettlementGrid .annual-amount-card').length === 5"), 10000);

    const reportInitial = await execute(mainWindow, `(() => ({
      tabs: Array.from(document.querySelectorAll('#reportTabs [data-report]')).map((item) => item.dataset.report),
      colorOptions: Array.from(document.querySelectorAll('#customerColorCount option')).map((item) => item.value),
      annualCards: Array.from(document.querySelectorAll('#annualSettlementGrid .annual-amount-card')).map((card) => ({
        label: card.querySelector('span')?.textContent || '',
        value: card.querySelector('strong')?.textContent || ''
      })),
      title: document.querySelector('#reportResultTitle')?.textContent || ''
    }))()`);

    assert.deepEqual(reportInitial.tabs, ["ledger", "employee", "customer"]);
    assert.deepEqual(reportInitial.colorOptions, ["", "1", "2", "3", "4", "5"]);
    assert.equal(reportInitial.title, "原始流水台账");
    assert.deepEqual(reportInitial.annualCards, [
      { label: "年度应收加工费", value: "¥46,676.500" },
      { label: "年度客户实际收款", value: "¥44,500.000" },
      { label: "年度应付工资", value: "¥18,800.000" },
      { label: "年度工资实际支出", value: "¥200.000" },
      { label: "年度账面差额", value: "¥27,876.500" }
    ]);

    await execute(mainWindow, `(() => {
      document.querySelector('#reportTabs [data-report="customer"]').click();
      const select = document.querySelector('#customerSelect');
      select.value = '甲客户';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    await waitFor(() => execute(mainWindow, "document.querySelector('#reportResultTitle')?.textContent === '客户统计'"), 10000);
    await waitFor(() => execute(mainWindow, "document.querySelectorAll('#annualSettlementGrid .annual-amount-card').length === 3"), 10000);

    const customerStats = await execute(mainWindow, `(() => ({
      annualCards: Array.from(document.querySelectorAll('#annualSettlementGrid .annual-amount-card')).map((card) => ({
        label: card.querySelector('span')?.textContent || '',
        value: card.querySelector('strong')?.textContent || ''
      })),
      colorCards: Array.from(document.querySelectorAll('#colorBreakdownGrid .color-stat-card')).map((card) => card.textContent.replace(/\\s+/g, ' ').trim()),
      detailRows: document.querySelectorAll('#reportTableBody tr').length,
      workload: document.querySelector('#metricOneValue')?.textContent || '',
      footer: document.querySelector('#reportFooter')?.textContent || ''
    }))()`);

    assert.deepEqual(customerStats.annualCards, [
      { label: "年度加工费应收", value: "¥45,676.500" },
      { label: "年度客户付款", value: "¥44,000.000" },
      { label: "截至年末累计未收", value: "¥1,676.500" }
    ]);
    assert.equal(customerStats.colorCards.length, 5);
    assert.match(customerStats.colorCards[0], /1 色1 条工作量 100应收 ¥1,234\.500/);
    assert.match(customerStats.colorCards[2], /3 色1 条工作量 3600应收 ¥44,442\.000/);
    assert.equal(customerStats.detailRows, 2);
    assert.equal(customerStats.workload, "3700");
    assert.match(customerStats.footer, /共 2 条明细/);

    await execute(mainWindow, `(() => {
      const select = document.querySelector('#customerColorCount');
      select.value = '3';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    await waitFor(() => execute(mainWindow, "document.querySelectorAll('#reportTableBody tr').length === 1"), 10000);
    assert.equal(await execute(mainWindow, "document.querySelector('#metricOneValue')?.textContent"), "3600");

    const exportCapture = await execute(mainWindow, `(async () => {
      let capturedBlob = null;
      URL.createObjectURL = (blob) => { capturedBlob = blob; return 'blob:captured'; };
      URL.revokeObjectURL = () => {};
      HTMLAnchorElement.prototype.click = function () { window.__capturedFilename = this.download; };
      document.querySelector('#exportCsvButton').click();
      await new Promise((resolve) => setTimeout(resolve, 60));
      const buffer = capturedBlob ? await capturedBlob.arrayBuffer() : new ArrayBuffer(0);
      return {
        filename: window.__capturedFilename || '',
        csv: new TextDecoder().decode(buffer),
        bom: Array.from(new Uint8Array(buffer).slice(0, 3))
      };
    })()`);

    assert.match(exportCapture.filename, /^段誉的段-客户统计-甲客户-2026-2026-\d{2}-\d{2}\.csv$/);
    assert.deepEqual(exportCapture.bom, [239, 187, 191]);
    assert.match(exportCapture.csv, /"客户应收"/);
    assert.match(exportCapture.csv, /"¥44,442\.000"/);
    assert.match(exportCapture.csv, /"BATCH-001"/);
    assert.equal(exportCapture.csv.includes("提交时间"), false);
    assert.equal(exportCapture.csv.includes("submittedAt"), false);

    await openView("settings");
    await waitFor(() => execute(mainWindow, "document.querySelectorAll('[data-directory]').length === 4"), 10000);
    await waitFor(() => execute(mainWindow, "document.querySelectorAll('#directoryRows tr').length === 2"), 10000);

    const settingsSummary = await execute(mainWindow, `(() => ({
      counts: {
        customers: document.querySelector('#customersCount')?.textContent,
        employees: document.querySelector('#employeesCount')?.textContent,
        customerReceipts: document.querySelector('#customerReceiptsCount')?.textContent,
        employeePayments: document.querySelector('#employeePaymentsCount')?.textContent
      },
      customerTableText: document.querySelector('#directoryRows')?.textContent || '',
      editCount: document.querySelectorAll('[data-action="edit"], [data-action="delete"], #addDirectoryButton').length
    }))()`);
    assert.deepEqual(settingsSummary.counts, {
      customers: "2",
      employees: "2",
      customerReceipts: "2",
      employeePayments: "2"
    });
    assert.match(settingsSummary.customerTableText, /甲客户/);
    assert.match(settingsSummary.customerTableText, /¥12\.345/);
    assert.match(settingsSummary.customerTableText, /按批结清/);
    assert.equal(settingsSummary.editCount, 0);

    await execute(mainWindow, `(() => {
      document.querySelector('[data-directory="customerReceipts"]').click();
      return true;
    })()`);
    await waitFor(() => execute(mainWindow, "document.querySelector('#activeDirectoryTitle')?.textContent === '客户回款'"), 10000);
    const receiptText = await execute(mainWindow, "document.querySelector('#directoryRows')?.textContent || ''");
    assert.match(receiptText, /R-001/);
    assert.match(receiptText, /¥500\.000/);
    assert.match(receiptText, /已撤销/);

    await execute(mainWindow, `(() => {
      document.querySelector('[data-directory="employeePayments"]').click();
      return true;
    })()`);
    await waitFor(() => execute(mainWindow, "document.querySelector('#activeDirectoryTitle')?.textContent === '工资发放'"), 10000);
    const paymentText = await execute(mainWindow, "document.querySelector('#directoryRows')?.textContent || ''");
    assert.match(paymentText, /P-001/);
    assert.match(paymentText, /¥200\.000/);
    assert.match(paymentText, /已撤销/);

    await execute(mainWindow, "document.querySelector('#desktopLoadSnapshots').click()");
    await waitFor(() => execute(mainWindow, "document.querySelectorAll('.desktop-snapshot-item').length === 1"), 10000);
    assert.match(await execute(mainWindow, "document.querySelector('.desktop-snapshot-item')?.textContent || ''"), /ledger-2026-10-31\.json\.gz/);

    await openView("entry&date=2026-10-30");
    await waitFor(() => execute(mainWindow, "document.querySelectorAll('#entryRows tr').length === 3"), 10000);
    const entrySummary = await execute(mainWindow, `(() => {
      const fields = Array.from(document.querySelectorAll('#view-entry .entry-table input, #view-entry .entry-table textarea'));
      const selects = Array.from(document.querySelectorAll('#view-entry .entry-table select'));
      return {
        fieldsReadOnly: fields.length > 0 && fields.every((field) => field.readOnly && field.getAttribute('aria-readonly') === 'true'),
        selectsDisabled: selects.length > 0 && selects.every((field) => field.disabled),
        addRowDisplay: getComputedStyle(document.querySelector('#addRowButton')).display,
        actionBarDisplay: getComputedStyle(document.querySelector('.action-bar')).display,
        submitVisible: Boolean(document.querySelector('#submitButton')?.offsetParent),
        draftVisible: Boolean(document.querySelector("#discardDraftButton")?.offsetParent),
        editCount: document.querySelectorAll('[data-action="edit"], [data-action="delete"]').length
      };
    })()`);
    assert.equal(entrySummary.fieldsReadOnly, true);
    assert.equal(entrySummary.selectsDisabled, true);
    assert.equal(entrySummary.addRowDisplay, "none");
    assert.equal(entrySummary.actionBarDisplay, "none");
    assert.equal(entrySummary.submitVisible, false);
    assert.equal(entrySummary.draftVisible, false);
    assert.equal(entrySummary.editCount, 0);

    await execute(mainWindow, "window.workshopDesktop.logout()");
    await waitForLoad(mainWindow, "login.html");
    await waitFor(() => execute(mainWindow, "!document.querySelector('#loginPanel').hidden"), 10000);
    const storageAfterLogout = await execute(mainWindow, `(() => ({
      bills: localStorage.getItem('workshopLedger:bills:v1'),
      customers: localStorage.getItem('workshopLedger:customers:v1'),
      employees: localStorage.getItem('workshopLedger:employees:v1'),
      receipts: localStorage.getItem('workshopLedger:customerReceipts:v1'),
      payments: localStorage.getItem('workshopLedger:employeePayments:v1'),
      drafts: Object.keys(localStorage).filter((key) => key.startsWith('workshopLedger:draft:'))
    }))()`);
    assert.equal(storageAfterLogout.bills, null);
    assert.equal(storageAfterLogout.customers, null);
    assert.equal(storageAfterLogout.employees, null);
    assert.equal(storageAfterLogout.receipts, null);
    assert.equal(storageAfterLogout.payments, null);
    assert.deepEqual(storageAfterLogout.drafts, []);

    assert.deepEqual(rendererErrors, []);
    console.log("Electron integration passed: v1.5 login, sync, 3-decimal reports, color 1-5 stats, annual settlements, read-only archives, CSV without submitted time, snapshot list, logout isolation.");
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.destroy();
    if (server) await server.close();
    await new Promise((resolve) => setTimeout(resolve, 500));
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch (error) {
      console.warn(`临时测试目录稍后清理：${error.message}`);
    }
    app.exit(process.exitCode || 0);
  }
})();

async function openView(viewAndQuery) {
  await execute(mainWindow, `window.location.href = 'index.html?view=${viewAndQuery}'; true`);
  await waitFor(() => String(mainWindow.webContents.getURL()).includes(`index.html?view=${viewAndQuery}`), 15000);
}

function execute(window, source) {
  return window.webContents.executeJavaScript(source, true);
}

async function waitFor(predicate, timeoutMs = 10000, intervalMs = 100) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const result = await predicate();
      if (result) return result;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`等待条件超时${lastError ? `：${lastError.message}` : ""}`);
}

function waitForLoad(window, suffix) {
  return waitFor(() => {
    const currentURL = String(window.webContents.getURL());
    if (!currentURL.endsWith(suffix)) throw new Error(`当前 URL：${currentURL || "about:blank"}`);
    return true;
  }, 15000);
}

function accountRecord() {
  return {
    id: "account-integration",
    loginName: "workshop-a",
    displayName: "一号车间",
    status: "active",
    expiresAt: null,
    mustChangePassword: !passwordChanged,
    createdAt: "2026-10-30T00:00:00.000Z",
    updatedAt: "2026-10-30T00:00:00.000Z"
  };
}

function deviceRecord() {
  return {
    id: "windows-12345678-1234-1234-1234-123456789012",
    slot: "windows",
    platform: "windows",
    displayName: "集成测试 Windows",
    active: true,
    leaseGeneration: 2,
    boundAt: "2026-10-30T00:00:00.000Z",
    lastSeenAt: "2026-10-31T00:00:00.000Z",
    unboundAt: null
  };
}

function accessRecord() {
  return {
    effectiveStatus: "active",
    canRead: true,
    canWrite: false,
    graceUntil: null
  };
}

function snapshotRecord() {
  return {
    id: 9,
    localDate: "2026-10-31",
    fileName: "ledger-2026-10-31.json.gz",
    sizeBytes: 128,
    sha256: "1".repeat(64),
    revision: 9,
    triggerType: "scheduled",
    createdAt: "2026-10-31T02:00:00.000Z"
  };
}

function workspaceRecord() {
  return {
    revision: 9,
    updatedAt: "2026-10-31T02:00:00.000Z",
    serverTime: "2026-10-31T02:00:01.000Z",
    latestSnapshot: snapshotRecord(),
    account: accountRecord(),
    device: deviceRecord(),
    access: accessRecord(),
    data: {
      schemaVersion: 3,
      customers: [
        {
          name: "甲客户",
          unitPriceMilliYuan: 12345,
          settlementMode: "batch",
          createdAt: "2026-10-20T00:00:00.000Z",
          updatedAt: "2026-10-20T00:00:00.000Z"
        },
        {
          name: "乙客户",
          unitPriceMilliYuan: 20000,
          settlementMode: "annual",
          createdAt: "2026-10-20T00:00:00.000Z",
          updatedAt: "2026-10-20T00:00:00.000Z"
        }
      ],
      employees: [
        {
          name: "张三",
          wageMilliYuan: 5000,
          createdAt: "2026-10-20T00:00:00.000Z",
          updatedAt: "2026-10-20T00:00:00.000Z"
        },
        {
          name: "李四",
          wageMilliYuan: 6000,
          createdAt: "2026-10-20T00:00:00.000Z",
          updatedAt: "2026-10-20T00:00:00.000Z"
        }
      ],
      bills: [{
        date: "2026-10-30",
        submittedAt: "2026-10-30T08:00:00.000Z",
        items: [
          {
            customer: "甲客户",
            employee: "张三",
            model: "AD-630-3",
            quantity: 1200,
            colorCount: 3,
            unitPriceMilliYuan: 12345,
            employeeWageMilliYuan: 5000,
            settlementBatchNo: "BATCH-001"
          },
          {
            customer: "甲客户",
            employee: "张三",
            model: "AD-100-1",
            quantity: 100,
            colorCount: 1,
            unitPriceMilliYuan: 12345,
            employeeWageMilliYuan: 5000,
            settlementBatchNo: ""
          },
          {
            customer: "乙客户",
            employee: "李四",
            model: "BY-5C",
            quantity: 10,
            colorCount: 5,
            unitPriceMilliYuan: 20000,
            employeeWageMilliYuan: 6000,
            settlementBatchNo: ""
          }
        ]
      }],
      settlementBatches: [{
        batchNo: "BATCH-001",
        customer: "甲客户",
        settlementDate: "2026-10-31",
        receivableMilliYuan: 44442000,
        actualAmountMilliYuan: 44000000,
        note: "部分结款",
        createdAt: "2026-10-31T03:00:00.000Z",
        revokedAt: null
      }],
      customerReceipts: [
        {
          receiptNo: "R-001",
          customer: "乙客户",
          amountMilliYuan: 500000,
          receiptDate: "2026-10-31",
          note: "年度回款",
          createdAt: "2026-10-31T04:00:00.000Z",
          revokedAt: null
        },
        {
          receiptNo: "R-VOID",
          customer: "乙客户",
          amountMilliYuan: 100000,
          receiptDate: "2026-10-31",
          note: "已撤销测试",
          createdAt: "2026-10-31T04:10:00.000Z",
          revokedAt: "2026-10-31T04:20:00.000Z"
        }
      ],
      employeePayments: [
        {
          paymentNo: "P-001",
          employee: "李四",
          amountMilliYuan: 200000,
          paymentDate: "2026-10-31",
          note: "工资发放",
          createdAt: "2026-10-31T05:00:00.000Z",
          revokedAt: null
        },
        {
          paymentNo: "P-VOID",
          employee: "李四",
          amountMilliYuan: 50000,
          paymentDate: "2026-10-31",
          note: "已撤销测试",
          createdAt: "2026-10-31T05:10:00.000Z",
          revokedAt: "2026-10-31T05:20:00.000Z"
        }
      ]
    }
  };
}

function startMockServer() {
  return new Promise((resolve, reject) => {
    const mock = http.createServer(async (request, response) => {
      try {
        const body = await readBody(request);
        if (request.method === "POST" && request.url === "/api/v1/auth/login") {
          sendJSON(response, 200, {
            token: "integration-token",
            expiresAt: new Date(Date.now() + 3600000).toISOString(),
            mustChangePassword: !passwordChanged,
            account: accountRecord(),
            device: deviceRecord(),
            access: accessRecord()
          });
          return;
        }
        if (request.method === "POST" && request.url === "/api/v1/auth/change-password") {
          assert.equal(body.currentPassword, "temporary-password");
          assert.equal(body.newPassword, "new-password-123");
          passwordChanged = true;
          sendJSON(response, 200, {
            ok: true,
            mustChangePassword: false,
            account: accountRecord(),
            device: deviceRecord(),
            access: accessRecord()
          });
          return;
        }
        if (request.method === "GET" && request.url === "/api/v1/account") {
          sendJSON(response, 200, {
            account: accountRecord(),
            device: deviceRecord(),
            access: accessRecord(),
            scope: "read",
            mustChangePassword: !passwordChanged
          });
          return;
        }
        if (request.method === "GET" && request.url === "/api/v1/workshop") {
          workspaceRequests += 1;
          sendJSON(response, 200, workspaceRecord());
          return;
        }
        if (request.method === "GET" && request.url === "/api/v1/snapshots?limit=10") {
          sendJSON(response, 200, { snapshots: [snapshotRecord()] });
          return;
        }
        if (request.method === "POST" && request.url === "/api/v1/auth/logout") {
          sendJSON(response, 200, { ok: true });
          return;
        }
        sendJSON(response, 404, { error: "not found", code: "not_found" });
      } catch (error) {
        sendJSON(response, 500, { error: error.message, code: "mock_error" });
      }
    });
    mock.once("error", reject);
    mock.listen(0, "127.0.0.1", () => {
      const address = mock.address();
      resolve({
        baseURL: `http://127.0.0.1:${address.port}`,
        close: () => new Promise((done) => mock.close(done))
      });
    });
  });
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      if (!text) return resolve(null);
      try {
        resolve(JSON.parse(text));
      } catch (error) {
        reject(error);
      }
    });
    request.on("error", reject);
  });
}

function sendJSON(response, status, payload) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(payload));
}

