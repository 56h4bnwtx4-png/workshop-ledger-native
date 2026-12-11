(() => {
  "use strict";

  const api = window.workshopDesktop;
  if (!api) return;

  const state = { status: null, reloading: false };

  document.body.classList.add("desktop-readonly");
  installReadOnlyGuards();
  installStatusBar();
  installSettingsPanel();
  customizePage();

  api.getStatus().then(handleInitialStatus).catch((error) => {
    renderStatus({ phase: "error", lastError: error.message, authenticated: true });
  });
  api.onStatus(handleStatusEvent);

  function handleInitialStatus(status) {
    if (!status?.authenticated || status.mustChangePassword) {
      window.location.replace("login.html");
      return;
    }
    renderStatus(status);
  }

  function installReadOnlyGuards() {
    document.addEventListener("click", (event) => {
      const blocked = event.target.closest(
        ".icon-button.create, #addRowButton, .action-bar, #submitButton, #discardDraftButton, #confirmDiscardButton, #addDirectoryButton, [data-action='edit'], [data-action='delete']"
      );
      if (!blocked) return;
      event.preventDefault();
      event.stopPropagation();
    }, true);

    document.querySelectorAll("#view-entry .entry-table input, #view-entry .entry-table textarea").forEach((field) => {
      field.readOnly = true;
      field.setAttribute("aria-readonly", "true");
    });
    document.querySelectorAll("#view-entry .entry-table select").forEach((field) => { field.disabled = true; });
    document.querySelectorAll("#view-entry #submitButton, #view-entry #discardDraftButton, #view-entry #addRowButton").forEach((button) => {
      button.disabled = true;
      button.setAttribute("aria-disabled", "true");
    });
  }

  function customizePage() {
    ["home", "entry", "settings", "reports"].forEach(customizeView);
  }

  function customizeView(viewName) {
    const badge = document.querySelector(`#view-${viewName} .local-mode-badge`);
    if (badge) {
      if (viewName === "reports") badge.innerHTML = "<i></i>只读 CSV 导出";
      else if (viewName === "entry") badge.innerHTML = "<i></i>云端只读账单";
      else badge.innerHTML = "<i></i>云端只读";
    }

    if (viewName === "home") {
      const note = document.querySelector("#view-home .heading-note");
      if (note) note.textContent = "Windows 版只读取云端同步数据，可查看账单并导出 CSV，不能新增或修改。";
      addReadOnlyNote(document.querySelector("#view-home .heading-copy"));
    }

    if (viewName === "entry") {
      const title = document.querySelector("#view-entry #pageTitle");
      if (title && !title.textContent.trim()) title.textContent = "账单详情";
      const subtitle = document.querySelector("#view-entry #pageSubtitle");
      if (subtitle) subtitle.textContent = "Windows 只读模式：该账单不可修改";
      const formText = document.querySelector("#view-entry .form-card-header p");
      if (formText) formText.textContent = "账单明细来自云端只读缓存，电脑端不能新增、修改或提交数据。";
      const dateNote = document.querySelector("#view-entry .date-chip-note");
      if (dateNote) dateNote.textContent = "云端账单日期";
      addReadOnlyNote(document.querySelector("#view-entry .heading-copy"));
    }

    if (viewName === "settings") {
      const heading = document.querySelector("#view-settings .heading-copy p");
      if (heading) heading.textContent = "客户、员工、结清批次、客户回款与工资发放均从当前账号只读同步；Windows 版不能新增、编辑、删除或提交。";
      const scope = document.querySelector("#view-settings .settings-scope");
      if (scope) scope.innerHTML = "<span>只读同步</span><strong>账号 · 快照</strong>";
      addReadOnlyNote(document.querySelector("#view-settings .heading-copy"));
    }

    if (viewName === "reports") {
      const description = document.querySelector("#view-reports .heading-copy p");
      if (description) description.textContent = "统计只读取最近一次云端同步的正式账单，可按当前筛选导出 CSV。";
      addReadOnlyNote(document.querySelector("#view-reports .heading-copy"));
    }
  }

  function addReadOnlyNote(container) {
    if (!container || container.querySelector(".desktop-readonly-note")) return;
    const note = document.createElement("div");
    note.className = "desktop-readonly-note";
    note.textContent = "Windows 只读模式";
    container.append(note);
  }

  function installStatusBar() {
    document.querySelectorAll(".view main.app-shell").forEach((shell) => {
      const header = shell.querySelector(":scope > .topbar");
      if (!header || shell.querySelector(":scope > .desktop-sync-bar")) return;
      const bar = document.createElement("div");
      bar.className = "desktop-sync-bar";
      bar.dataset.desktopSyncBar = "";
      bar.innerHTML = `
        <span class="desktop-sync-dot" aria-hidden="true"></span>
        <strong data-desktop-sync-headline>正在读取同步状态…</strong>
        <span data-desktop-sync-account></span>
        <span data-desktop-sync-time></span>
        <span data-desktop-sync-counts></span>
        <span data-desktop-sync-snapshot class="desktop-sync-snapshot"></span>
      `;
      header.insertAdjacentElement("afterend", bar);
    });
  }

  function installSettingsPanel() {
    if (document.querySelector("#desktopCloudPanel")) return;
    const settingsCard = document.querySelector("#view-settings .settings-card");
    if (!settingsCard) return;

    const panel = document.createElement("section");
    panel.id = "desktopCloudPanel";
    panel.className = "desktop-cloud-card";
    panel.innerHTML = `
      <header class="desktop-cloud-head">
        <h2>账号、设备与只读缓存</h2>
        <p>Windows 与 iPad 可以同时登录同一账号，但 Windows 永远只读。每天首次成功联网时更新一次缓存，当天后续打开不会重复刷新。</p>
      </header>
      <div class="desktop-cloud-body">
        <div class="desktop-account-grid">
          <div><span>车间名称</span><strong id="desktopAccountName">—</strong></div>
          <div><span>登录账号</span><strong id="desktopAccountLogin">—</strong></div>
          <div><span>账号状态</span><strong id="desktopAccountStatus">—</strong></div>
          <div><span>绑定设备</span><strong id="desktopDeviceName">—</strong></div>
          <div><span>设备代次</span><strong id="desktopDeviceGeneration">—</strong></div>
          <div><span>服务器</span><strong id="desktopAccountServer">—</strong></div>
        </div>

        <div class="desktop-action-row">
          <button class="desktop-secondary-button" id="desktopTogglePassword" type="button">修改登录密码</button>
          <button class="desktop-secondary-button danger" id="desktopUnbindDevice" type="button">解除本机绑定</button>
          <button class="desktop-secondary-button" id="desktopLogoutAccount" type="button">退出账号</button>
        </div>

        <form class="desktop-password-form" id="desktopPasswordForm" hidden>
          <div class="desktop-cloud-field">
            <label for="desktopCurrentPassword">当前密码</label>
            <input id="desktopCurrentPassword" type="password" autocomplete="current-password" required>
          </div>
          <div class="desktop-cloud-field">
            <label for="desktopNewPassword">新密码（至少 10 位）</label>
            <input id="desktopNewPassword" type="password" autocomplete="new-password" minlength="10" required>
          </div>
          <div class="desktop-cloud-field">
            <label for="desktopConfirmPassword">再次输入新密码</label>
            <input id="desktopConfirmPassword" type="password" autocomplete="new-password" minlength="10" required>
          </div>
          <button class="desktop-cloud-save" id="desktopSavePassword" type="submit">保存新密码</button>
        </form>

        <div class="desktop-cloud-meta">
          <span>同步状态：<strong id="desktopCloudPhase">未同步</strong></span>
          <span>最后同步：<strong id="desktopCloudLastSync">—</strong></span>
          <span>当前快照：<strong id="desktopCloudSnapshot">—</strong></span>
          <span>数据版本：<strong id="desktopCloudRevision">—</strong></span>
          <span>缓存：<strong id="desktopCloudCounts">—</strong></span>
        </div>
        <div class="desktop-cloud-message" id="desktopCloudMessage" role="status" aria-live="polite"></div>

        <section class="desktop-snapshot-section">
          <div class="desktop-snapshot-toolbar">
            <div>
              <h3>下载历史快照</h3>
              <p>可选择服务器最近 10 个成功快照保存到本机。下载快照不会修改当前只读缓存。</p>
            </div>
            <button class="desktop-snapshot-load" id="desktopLoadSnapshots" type="button">加载最近 10 个</button>
          </div>
          <div class="desktop-snapshot-list" id="desktopSnapshotList">
            <div class="desktop-snapshot-empty">点击“加载最近 10 个”查看可下载快照。</div>
          </div>
        </section>
      </div>
    `;
    settingsCard.insertAdjacentElement("beforebegin", panel);

    panel.querySelector("#desktopTogglePassword").addEventListener("click", togglePasswordForm);
    panel.querySelector("#desktopPasswordForm").addEventListener("submit", savePassword);
    panel.querySelector("#desktopUnbindDevice").addEventListener("click", unbindDevice);
    panel.querySelector("#desktopLogoutAccount").addEventListener("click", logoutAccount);
    panel.querySelector("#desktopLoadSnapshots").addEventListener("click", loadSnapshots);
    panel.querySelector("#desktopSnapshotList").addEventListener("click", downloadSnapshot);
  }

  function togglePasswordForm() {
    const form = document.querySelector("#desktopPasswordForm");
    const button = document.querySelector("#desktopTogglePassword");
    if (!form || !button) return;
    form.hidden = !form.hidden;
    button.textContent = form.hidden ? "修改登录密码" : "收起修改密码";
    if (form.hidden) form.reset();
  }

  async function savePassword(event) {
    event.preventDefault();
    const button = document.querySelector("#desktopSavePassword");
    const currentPassword = document.querySelector("#desktopCurrentPassword").value;
    const newPassword = document.querySelector("#desktopNewPassword").value;
    const confirmPassword = document.querySelector("#desktopConfirmPassword").value;
    if (newPassword.length < 10) {
      setMessage("新密码至少需要 10 位。", "error");
      return;
    }
    if (newPassword !== confirmPassword) {
      setMessage("两次输入的新密码不一致。", "error");
      return;
    }

    button.disabled = true;
    button.textContent = "正在保存…";
    try {
      const status = await api.changePassword({ currentPassword, newPassword });
      if (!status?.authenticated) {
        window.location.replace("login.html");
        return;
      }
      document.querySelector("#desktopPasswordForm").reset();
      document.querySelector("#desktopPasswordForm").hidden = true;
      document.querySelector("#desktopTogglePassword").textContent = "修改登录密码";
      renderStatus(status);
      setMessage("登录密码已修改，其他设备上的旧会话已撤销。", "success");
    } catch (error) {
      setMessage(cleanError(error), "error");
    } finally {
      button.disabled = false;
      button.textContent = "保存新密码";
    }
  }

  async function unbindDevice() {
    if (!window.confirm("解除这台 Windows 与当前账号的绑定？解除后会返回登录页，本机只读缓存将删除。")) return;
    try {
      const status = await api.unbindCurrentDevice();
      if (!status?.authenticated) window.location.replace("login.html");
    } catch (error) {
      setMessage(cleanError(error), "error");
    }
  }

  async function logoutAccount() {
    if (!window.confirm("退出当前账号？本机只读缓存将被删除，重新登录后会再次从云端同步。")) return;
    try {
      await api.logout();
    } finally {
      window.location.replace("login.html");
    }
  }

  async function loadSnapshots() {
    const button = document.querySelector("#desktopLoadSnapshots");
    const list = document.querySelector("#desktopSnapshotList");
    button.disabled = true;
    button.textContent = "正在加载…";
    list.innerHTML = '<div class="desktop-snapshot-empty">正在读取服务器快照列表…</div>';
    clearMessage();

    try {
      const snapshots = await api.listSnapshots();
      renderSnapshots(snapshots);
      setMessage(snapshots.length ? `已加载最近 ${snapshots.length} 个成功快照。` : "服务器暂无可用快照。");
    } catch (error) {
      list.innerHTML = '<div class="desktop-snapshot-empty">快照列表读取失败。</div>';
      setMessage(cleanError(error), "error");
    } finally {
      button.disabled = false;
      button.textContent = "加载最近 10 个";
    }
  }

  function renderSnapshots(snapshots) {
    const list = document.querySelector("#desktopSnapshotList");
    if (!list) return;
    if (!Array.isArray(snapshots) || snapshots.length === 0) {
      list.innerHTML = '<div class="desktop-snapshot-empty">服务器暂无可用快照。</div>';
      return;
    }

    list.replaceChildren();
    snapshots.forEach((snapshot) => {
      const item = document.createElement("div");
      item.className = "desktop-snapshot-item";

      const date = document.createElement("span");
      date.className = "desktop-snapshot-date";
      date.textContent = `${snapshot.localDate || "—"} · R${snapshot.revision ?? "?"}`;

      const file = document.createElement("span");
      file.className = "desktop-snapshot-file";
      file.textContent = `${snapshot.fileName || "快照"} · ${formatFileSize(snapshot.sizeBytes)}`;
      file.title = snapshot.fileName || "";

      const button = document.createElement("button");
      button.className = "desktop-snapshot-download";
      button.type = "button";
      button.textContent = "下载";
      button.dataset.snapshot = JSON.stringify(snapshot);

      item.append(date, file, button);
      list.append(item);
    });
  }

  async function downloadSnapshot(event) {
    const button = event.target.closest("[data-snapshot]");
    if (!button) return;
    let snapshot;
    try {
      snapshot = JSON.parse(button.dataset.snapshot);
    } catch {
      return;
    }

    button.disabled = true;
    button.textContent = "下载中…";
    setMessage(`正在下载 ${snapshot.fileName || "快照"}…`);
    try {
      const result = await api.downloadSnapshot(snapshot);
      if (result?.canceled) {
        setMessage("已取消保存。");
      } else {
        setMessage(`快照已保存：${result.filePath}`, "success");
      }
    } catch (error) {
      setMessage(cleanError(error), "error");
    } finally {
      button.disabled = false;
      button.textContent = "下载";
    }
  }

  function renderStatus(status) {
    if (!status) return;
    state.status = status;
    const phase = status.phase || "idle";
    const cache = status.cache;
    const headlineText = phase === "syncing" ? "正在从云端更新只读缓存…"
      : phase === "synced" ? "云端只读数据已同步"
      : phase === "offline" ? (cache ? "当前离线，正在使用上次缓存" : "无法连接云端服务器")
      : phase === "error" ? "云端连接异常"
      : "只读数据已就绪";

    document.querySelectorAll("[data-desktop-sync-bar]").forEach((bar) => {
      bar.className = `desktop-sync-bar ${phase}`;
      const headline = bar.querySelector("[data-desktop-sync-headline]");
      const account = bar.querySelector("[data-desktop-sync-account]");
      const time = bar.querySelector("[data-desktop-sync-time]");
      const counts = bar.querySelector("[data-desktop-sync-counts]");
      const snapshot = bar.querySelector("[data-desktop-sync-snapshot]");

      if (headline) {
        headline.textContent = headlineText;
        if (status.lastError) {
          const error = document.createElement("span");
          error.className = "desktop-sync-error";
          error.textContent = ` · ${status.lastError}`;
          headline.append(error);
        }
      }
      if (account) {
        account.textContent = status.account
          ? `${status.account.displayName || status.account.username} · ${status.device?.displayName || "Windows"}`
          : "";
      }
      if (time) time.textContent = cache?.syncedAt ? `最后同步：${formatDateTime(cache.syncedAt)}` : "最后同步：—";
      if (counts && cache) {
        counts.textContent = `R${cache.revision ?? "?"} · 账单 ${cache.billCount} · 客户 ${cache.customerCount} · 员工 ${cache.employeeCount} · 回款 ${cache.customerReceiptCount ?? 0} · 工资单 ${cache.employeePaymentCount ?? 0}`;
      } else if (counts) {
        counts.textContent = "本机暂无同步缓存";
      }
      if (snapshot) {
        const text = cache?.snapshot ? `快照：${cache.snapshot}` : "快照：—";
        snapshot.textContent = text;
        snapshot.title = text;
      }
    });

    setText("#desktopAccountName", status.account?.displayName || "—");
    setText("#desktopAccountLogin", status.account?.username || "—");
    setText("#desktopAccountStatus", accountStatusLabel(status.account?.status));
    setText("#desktopDeviceName", status.device?.displayName || "—");
    setText("#desktopDeviceGeneration", status.device ? `G${status.device.leaseGeneration ?? 0}` : "—");
    setText("#desktopAccountServer", status.savedLogin?.baseURL || "—");
    setText("#desktopCloudPhase", phaseLabel(phase));
    setText("#desktopCloudLastSync", cache?.syncedAt ? formatDateTime(cache.syncedAt) : "—");
    setText("#desktopCloudSnapshot", cache?.snapshot || "—");
    setText("#desktopCloudRevision", cache ? `R${cache.revision ?? "?"}` : "—");
    setText("#desktopCloudCounts", cache
      ? `账单 ${cache.billCount} · 客户 ${cache.customerCount} · 员工 ${cache.employeeCount} · 客户回款 ${cache.customerReceiptCount ?? 0} · 工资发放 ${cache.employeePaymentCount ?? 0}`
      : "暂无缓存");
  }

  function handleStatusEvent(status) {
    if (!status?.authenticated || status.mustChangePassword) {
      window.location.replace("login.html");
      return;
    }
    renderStatus(status);
    if (!status.cacheUpdated || state.reloading) return;
    if (activeViewName() === "settings") return;
    const reloadKey = `workshopLedger:desktopReloaded:${status.cache?.revision ?? "none"}:${status.cache?.syncedAt ?? ""}`;
    if (sessionStorage.getItem(reloadKey)) return;
    sessionStorage.setItem(reloadKey, "1");
    state.reloading = true;
    window.setTimeout(() => window.location.reload(), 450);
  }

  function setMessage(message, type = "") {
    const element = document.querySelector("#desktopCloudMessage");
    if (!element) return;
    element.className = `desktop-cloud-message ${type}`.trim();
    element.textContent = message || "";
  }

  function clearMessage() {
    setMessage("");
  }

  function setText(selector, value) {
    const element = document.querySelector(selector);
    if (element) element.textContent = value;
  }

  function activeViewName() {
    const view = Array.from(document.querySelectorAll(".view")).find((element) => !element.hidden);
    return view?.id?.replace(/^view-/, "") || "home";
  }

  function phaseLabel(phase) {
    return {
      idle: "等待同步",
      syncing: "正在同步",
      synced: "已同步",
      offline: "离线缓存",
      error: "连接异常"
    }[phase] || "未知";
  }

  function accountStatusLabel(status) {
    return {
      active: "正常 · 只读",
      disabled: "已停用 · 只读宽限期",
      expired: "已到期 · 只读宽限期",
      deleted: "已删除"
    }[status] || status || "—";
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
      second: "2-digit",
      hour12: false
    }).format(date);
  }

  function formatFileSize(value) {
    const bytes = Number(value);
    if (!Number.isFinite(bytes) || bytes < 0) return "—";
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  function cleanError(error) {
    return String(error?.message || "未知错误")
      .replace(/^Error invoking remote method '[^']+': Error: /, "")
      .trim();
  }
})();