function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function formatBytes(value) {
  const bytes = Number(value) || 0;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function layout({ title, body, username = "", active = "" }) {
  const nav = username ? `<header><strong>车间计件 · 平台管理</strong><nav>
    <a href="/platform" class="${active === "accounts" ? "active" : ""}">客户账号</a>
  </nav><div class="right"><span>${escapeHtml(username)}</span><a href="/platform/logout">退出</a></div></header>` : "";
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)} · 车间计件云端</title>
  <style>
    :root { color-scheme:light; --nav:#17212b; --accent:#e87524; --bg:#eef2f5; --line:#dce1e6; --text:#17212b; --muted:#66717e; --danger:#b53636; }
    * { box-sizing:border-box; }
    body { margin:0; font:14px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",sans-serif; color:var(--text); background:var(--bg); }
    header { min-height:68px; display:flex; align-items:center; gap:22px; padding:0 28px; color:white; background:var(--nav); }
    header strong { font-size:17px; } header nav { display:flex; gap:18px; align-items:center; }
    header a { color:#d9e0e7; text-decoration:none; } header a.active { color:white; font-weight:700; }
    header .right { margin-left:auto; display:flex; gap:16px; align-items:center; }
    main { max-width:1380px; margin:0 auto; padding:28px; }
    h1 { margin:0 0 6px; font-size:28px; } h2 { font-size:18px; margin:0 0 14px; } h3 { font-size:15px; margin:0 0 12px; }
    p { color:var(--muted); } a { color:#b95816; }
    .cards { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:14px; margin:20px 0 26px; }
    .card,.panel { background:white; border:1px solid var(--line); border-radius:14px; }
    .card { padding:18px; } .card span { display:block; color:var(--muted); font-size:12px; } .card strong { display:block; margin-top:7px; font-size:24px; }
    .panel { padding:20px; margin-bottom:20px; overflow:auto; }
    table { width:100%; border-collapse:collapse; min-width:740px; }
    th,td { padding:10px 11px; border-bottom:1px solid var(--line); text-align:left; vertical-align:top; white-space:nowrap; }
    th { color:var(--muted); font-size:12px; background:#fafbfc; }
    button,.button { display:inline-flex; align-items:center; justify-content:center; min-height:38px; padding:0 14px; border:1px solid var(--line); border-radius:9px; color:var(--text); background:white; text-decoration:none; cursor:pointer; font:inherit; }
    .primary { border-color:var(--accent); color:white; background:var(--accent); }
    .danger { border-color:#e6bcbc; color:var(--danger); }
    .actions { display:flex; gap:8px; flex-wrap:wrap; align-items:center; }
    .login { max-width:430px; margin:9vh auto; }
    .error,.notice { padding:10px 12px; border-radius:8px; margin:12px 0; }
    .error { color:#9b2929; background:#fff0f0; border:1px solid #f0bcbc; }
    .notice { color:#1f6738; background:#eef9f1; border:1px solid #b8dfc3; }
    .muted { color:var(--muted); font-size:12px; }
    .badge { display:inline-block; padding:2px 8px; border-radius:999px; background:#eef1f4; }
    .badge.active,.badge.bind { background:#e7f6eb; color:#23743b; } .badge.disabled,.badge.expired { background:#fff3e6; color:#a2570c; } .badge.deleted { background:#fdecec; color:#a82d2d; }
    .grid2 { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:18px; }
    .form-row { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:10px; align-items:end; }
    label { color:var(--muted); font-size:12px; } input,select { width:100%; height:38px; margin-top:5px; padding:0 10px; border:1px solid #cbd2d9; border-radius:8px; background:white; font:inherit; }
    @media (max-width:980px){ .cards,.form-row,.grid2{grid-template-columns:repeat(2,minmax(0,1fr))} main{padding:18px} header{padding:0 16px} }
  </style>
</head>
<body>${nav}<main>${body}</main></body>
</html>`;
}

function statusLabel(status) {
  return { active: "正常", disabled: "已停用", expired: "已到期", deleted: "已删除", missing: "不存在" }[status] ?? status;
}

export function loginPage(error = "") {
  return layout({
    title: "平台管理员登录",
    body: `<section class="panel login">
      <h1>平台管理员登录</h1>
      <p>平台管理员负责邀请客户、管理到期状态和紧急解绑设备。</p>
      ${error ? `<div class="error">${escapeHtml(error)}</div>` : ""}
      <form method="post" action="/platform/login" style="margin-top:18px">
        <label>管理员账号<input name="username" autocomplete="username" required></label>
        <label style="display:block;margin-top:12px">管理员密码<input name="password" type="password" autocomplete="current-password" required></label>
        <button class="primary" type="submit" style="width:100%;margin-top:18px">登录</button>
      </form>
    </section>`
  });
}

export function accountsPage({ username, accounts, notice = "", error = "" }) {
  const rows = accounts.map((account) => {
    const effective = account.effectiveStatus;
    return `<tr>
      <td><a href="/platform/accounts/${encodeURIComponent(account.id)}">${escapeHtml(account.displayName)}</a><div class="muted">${escapeHtml(account.loginName)}</div></td>
      <td><span class="badge ${escapeHtml(effective)}">${escapeHtml(statusLabel(effective))}</span></td>
      <td>${account.expiresAt ? escapeHtml(account.expiresAt.slice(0, 10)) : "长期"}</td>
      <td>${account.activeDeviceCount}</td>
      <td>${account.snapshotCount}</td>
      <td>${formatBytes(account.storageBytes)}</td>
      <td>${account.revision}</td>
      <td><a class="button" href="/platform/accounts/${encodeURIComponent(account.id)}">管理</a></td>
    </tr>`;
  }).join("");
  return layout({
    title: "客户账号",
    username,
    active: "accounts",
    body: `<h1>客户账号</h1><p>每个客户账号拥有完全独立的账单、客户、员工、型号、设备名额和快照。</p>
      ${notice ? `<div class="notice">${escapeHtml(notice)}</div>` : ""}
      ${error ? `<div class="error">${escapeHtml(error)}</div>` : ""}
      <section class="panel"><h2>邀请新客户</h2>
        <form class="form-row" method="post" action="/platform/accounts/create">
          <label>登录账号<input name="loginName" minlength="3" maxlength="64" autocomplete="off" required></label>
          <label>车间名称<input name="displayName" maxlength="80" required></label>
          <label>临时密码<input name="password" type="password" minlength="10" maxlength="200" autocomplete="new-password" required></label>
          <label>到期日期<input name="expiresAt" type="date"></label>
          <div class="actions" style="grid-column:1/-1"><button class="primary" type="submit">创建客户账号</button><span class="muted">首次登录会强制修改临时密码；到期日期留空表示长期。</span></div>
        </form>
      </section>
      <section class="panel"><h2>全部客户账号</h2>
        <table><thead><tr><th>客户</th><th>状态</th><th>到期</th><th>活动设备</th><th>快照数</th><th>快照占用</th><th>数据版本</th><th>操作</th></tr></thead>
        <tbody>${rows || '<tr><td colspan="8">还没有客户账号</td></tr>'}</tbody></table>
      </section>`
  });
}
export function accountPage({ username, account, access, devices, snapshots, audits, workshop, notice = "", error = "" }) {
  const billCount = workshop.data.bills?.length ?? 0;
  const itemCount = (workshop.data.bills ?? []).reduce((sum, bill) => sum + (bill.items?.length ?? 0), 0);
  const accountId = encodeURIComponent(account.id);
  const deviceRows = devices.map((device) => `<tr>
    <td>${escapeHtml(device.displayName)}</td><td>${escapeHtml(device.platform)}</td>
    <td>${device.slot === "writer" ? "写入终端" : "Windows 只读"}</td>
    <td><span class="badge ${device.active ? "bind" : "disabled"}">${device.active ? "已绑定" : "已解绑"}</span></td>
    <td>${escapeHtml(device.boundAt)}</td><td>${escapeHtml(device.lastSeenAt)}</td>
    <td>${device.active ? `<form method="post" action="/platform/accounts/${accountId}/devices/${encodeURIComponent(device.id)}/unbind"><button class="danger" type="submit">紧急解绑</button></form>` : "-"}</td>
  </tr>`).join("");
  const snapshotRows = snapshots.map((snapshot) => `<tr>
    <td>${escapeHtml(snapshot.localDate)}</td><td>${escapeHtml(snapshot.fileName)}</td>
    <td>${formatBytes(snapshot.sizeBytes)}</td><td>${snapshot.triggerType === "scheduled" ? "每日自动" : "手动"}</td>
    <td>${escapeHtml(snapshot.createdAt)}</td><td><div class="actions"><a class="button" href="/platform/accounts/${accountId}/snapshots/${snapshot.id}/download">下载</a><form method="post" action="/platform/accounts/${accountId}/snapshots/${snapshot.id}/delete" onsubmit="return confirm('确认永久删除这份快照？删除后无法恢复。')"><button class="danger" type="submit">删除快照</button></form></div></td>
  </tr>`).join("");
  const auditRows = audits.map((audit) => `<tr>
    <td>${escapeHtml(audit.createdAt)}</td><td>${escapeHtml(audit.actorType)}</td>
    <td>${escapeHtml(audit.action)}</td><td>${escapeHtml(audit.ipAddress ?? "")}</td>
    <td>${escapeHtml(JSON.stringify(audit.detail ?? {}))}</td>
  </tr>`).join("");
  const statusActions = account.deletedAt
    ? `<form method="post" action="/platform/accounts/${accountId}/restore"><button class="primary" type="submit">恢复账号</button></form>`
    : `<form method="post" action="/platform/accounts/${accountId}/status"><input type="hidden" name="status" value="${account.status === "disabled" ? "active" : "disabled"}"><button type="submit">${account.status === "disabled" ? "启用账号" : "停用账号"}</button></form>
       <form method="post" action="/platform/accounts/${accountId}/delete" onsubmit="return confirm('确认软删除该账号？30 天内仍可由平台恢复。')"><button class="danger" type="submit">软删除</button></form>`;
  return layout({
    title: account.displayName,
    username,
    active: "accounts",
    body: `<p><a href="/platform">← 返回客户账号</a></p>
      <h1>${escapeHtml(account.displayName)}</h1>
      <p>${escapeHtml(account.loginName)} · <span class="badge ${escapeHtml(access.effectiveStatus)}">${escapeHtml(statusLabel(access.effectiveStatus))}</span> · 账号 ID：${escapeHtml(account.id)}</p>
      ${notice ? `<div class="notice">${escapeHtml(notice)}</div>` : ""}
      ${error ? `<div class="error">${escapeHtml(error)}</div>` : ""}
      <div class="cards">
        <div class="card"><span>正式账单</span><strong>${billCount}</strong></div>
        <div class="card"><span>计件明细</span><strong>${itemCount}</strong></div>
        <div class="card"><span>客户 / 员工</span><strong>${workshop.data.customers?.length ?? 0} / ${workshop.data.employees?.length ?? 0}</strong></div>
        <div class="card"><span>数据版本</span><strong>${workshop.revision}</strong></div>
      </div>
      <div class="grid2">
        <section class="panel"><h2>账号设置</h2>
          <form method="post" action="/platform/accounts/${accountId}/profile">
            <label>车间名称<input name="displayName" value="${escapeHtml(account.displayName)}" maxlength="80" required></label>
            <label style="display:block;margin-top:10px">到期日期<input name="expiresAt" type="date" value="${account.expiresAt ? escapeHtml(account.expiresAt.slice(0, 10)) : ""}"></label>
            <button class="primary" type="submit" style="margin-top:12px">保存资料</button>
          </form>
          <div class="actions" style="margin-top:16px">${statusActions}</div>
          <h3 style="margin-top:22px">重置临时密码</h3>
          <form method="post" action="/platform/accounts/${accountId}/reset-password">
            <label>新临时密码<input name="password" type="password" minlength="10" maxlength="200" autocomplete="new-password" required></label>
            <button class="primary" type="submit" style="margin-top:12px">重置并强制修改</button>
          </form>
        </section>
        <section class="panel"><h2>数据导出</h2>
          <p>导出当前服务器账目的 UTF-8 CSV，包含日期、员工、客户、型号、数量、色数和计酬工作量，不包含提交时间。</p>
          <div class="actions"><a class="button primary" href="/platform/accounts/${accountId}/export.csv">导出全部 CSV</a></div>
          <h3 style="margin-top:22px">只读宽限期</h3>
          <p>${access.canRead ? (access.canWrite ? "账号可正常读写。" : `账号当前只读，宽限期至 ${escapeHtml(access.graceUntil ?? "无")}。`) : "账号当前不可访问。"}</p>
        </section>
      </div>
      <section class="panel"><h2>设备名额</h2>
        <p>写入名额同一时间只能绑定一台 iPad/安卓设备；Windows 名额同一时间只能绑定一台电脑。解绑后旧设备令牌立即失效。</p>
        <table><thead><tr><th>设备</th><th>平台</th><th>名额</th><th>状态</th><th>首次绑定</th><th>最后在线</th><th>操作</th></tr></thead><tbody>${deviceRows || '<tr><td colspan="7">暂无设备记录</td></tr>'}</tbody></table>
      </section>
      <section class="panel"><div class="actions"><h2 style="margin-right:auto">快照</h2>
        <form method="post" action="/platform/accounts/${accountId}/snapshots/create"><button class="primary" type="submit">立即生成快照</button></form>
      </div><p>可下载任意快照，或主动永久删除单份快照。删除不会影响当前正式账目，但删除后无法从服务器恢复该快照。</p>
      <table><thead><tr><th>日期</th><th>文件</th><th>大小</th><th>类型</th><th>生成时间</th><th>操作</th></tr></thead><tbody>${snapshotRows || '<tr><td colspan="6">暂无快照</td></tr>'}</tbody></table></section>
      <section class="panel"><h2>最近审计日志</h2><table><thead><tr><th>时间</th><th>主体</th><th>动作</th><th>IP</th><th>详情</th></tr></thead><tbody>${auditRows || '<tr><td colspan="5">暂无日志</td></tr>'}</tbody></table></section>`
  });
}