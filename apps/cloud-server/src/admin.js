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
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function layout({ title, body, username = "" }) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)} · 车间计件云端</title>
  <style>
    :root { color-scheme:light; --nav:#17212b; --accent:#e87524; --bg:#eef2f5; --line:#dce1e6; --text:#17212b; --muted:#66717e; }
    * { box-sizing:border-box; }
    body { margin:0; font:14px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",sans-serif; color:var(--text); background:var(--bg); }
    header { height:68px; display:flex; align-items:center; gap:22px; padding:0 28px; color:white; background:var(--nav); }
    header strong { font-size:17px; } header nav { display:flex; gap:18px; align-items:center; }
    header a { color:#d9e0e7; text-decoration:none; } header .right { margin-left:auto; display:flex; gap:16px; align-items:center; }
    main { max-width:1280px; margin:0 auto; padding:28px; }
    h1 { margin:0 0 6px; font-size:28px; } h2 { font-size:18px; margin:0 0 14px; } p { color:var(--muted); }
    .cards { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:14px; margin:20px 0 26px; }
    .card,.panel { background:white; border:1px solid var(--line); border-radius:14px; }
    .card { padding:18px; } .card span { display:block; color:var(--muted); font-size:12px; } .card strong { display:block; margin-top:7px; font-size:24px; }
    .panel { padding:20px; margin-bottom:20px; overflow:auto; }
    table { width:100%; border-collapse:collapse; min-width:760px; }
    th,td { padding:10px 11px; border-bottom:1px solid var(--line); text-align:left; white-space:nowrap; }
    th { color:var(--muted); font-size:12px; background:#fafbfc; }
    button,.button { display:inline-flex; align-items:center; justify-content:center; min-height:38px; padding:0 14px; border:1px solid var(--line); border-radius:9px; color:var(--text); background:white; text-decoration:none; cursor:pointer; }
    .primary { border-color:var(--accent); color:white; background:var(--accent); }
    .filters { display:grid; grid-template-columns:repeat(6,minmax(0,1fr)); gap:10px; align-items:end; }
    label { color:var(--muted); font-size:12px; } input,select { width:100%; height:38px; margin-top:5px; padding:0 10px; border:1px solid #cbd2d9; border-radius:8px; background:white; }
    .actions { display:flex; gap:8px; flex-wrap:wrap; } .login { max-width:420px; margin:9vh auto; }
    .error { padding:10px 12px; color:#9b2929; background:#fff0f0; border:1px solid #f0bcbc; border-radius:8px; }
    @media (max-width:900px){ .cards{grid-template-columns:repeat(2,1fr)} .filters{grid-template-columns:repeat(2,1fr)} main{padding:18px} header{padding:0 16px} }
  </style>
</head>
<body>
  ${username ? `<header><strong>车间计件云端</strong><nav><a href="/admin">概览</a><a href="/admin/records">流水查询</a></nav><div class="right"><span>${escapeHtml(username)}</span><a href="/admin/logout">退出</a></div></header>` : ""}
  <main>${body}</main>
</body>
</html>`;
}

export function loginPage(error = "") {
  return layout({
    title: "管理员登录",
    body: `<section class="panel login">
      <h1>管理员登录</h1>
      <p>云端管理后台与客户端账号相互独立。</p>
      ${error ? `<div class="error">${escapeHtml(error)}</div>` : ""}
      <form method="post" action="/admin/login" style="margin-top:18px">
        <label>管理员账号<input name="username" autocomplete="username" required></label>
        <label style="display:block;margin-top:12px">管理员密码<input name="password" type="password" autocomplete="current-password" required></label>
        <button class="primary" type="submit" style="width:100%;margin-top:18px">登录</button>
      </form>
    </section>`
  });
}

export function dashboardPage({ username, workshop, snapshots }) {
  const billCount = workshop.data.bills?.length ?? 0;
  const itemCount = (workshop.data.bills ?? []).reduce((sum, bill) => sum + (bill.items?.length ?? 0), 0);
  const rows = snapshots.map((snapshot) => `<tr>
    <td>${escapeHtml(snapshot.localDate)}</td>
    <td>${escapeHtml(snapshot.fileName)}</td>
    <td>${formatBytes(snapshot.sizeBytes)}</td>
    <td>${escapeHtml(snapshot.triggerType === "scheduled" ? "每日自动" : "手动")}</td>
    <td>${escapeHtml(snapshot.createdAt)}</td>
    <td><a class="button" href="/admin/snapshots/${snapshot.id}/download">下载</a></td>
  </tr>`).join("");
  return layout({
    title: "管理概览",
    username,
    body: `<h1>管理概览</h1><p>服务器当前数据版本：${workshop.revision}</p>
      <div class="cards">
        <div class="card"><span>客户</span><strong>${workshop.data.customers?.length ?? 0}</strong></div>
        <div class="card"><span>员工</span><strong>${workshop.data.employees?.length ?? 0}</strong></div>
        <div class="card"><span>正式账单</span><strong>${billCount}</strong></div>
        <div class="card"><span>计件明细</span><strong>${itemCount}</strong></div>
      </div>
      <section class="panel">
        <div style="display:flex;align-items:center;gap:14px"><h2 style="margin-right:auto">最近快照</h2>
          <form method="post" action="/admin/snapshots/create"><button class="primary" type="submit">立即生成快照</button></form>
          <a class="button" href="/admin/records">查询流水</a>
        </div>
        <table><thead><tr><th>快照日期</th><th>文件名</th><th>大小</th><th>类型</th><th>生成时间</th><th>操作</th></tr></thead><tbody>${rows || '<tr><td colspan="6">暂无快照</td></tr>'}</tbody></table>
      </section>`
  });
}
export function recordsPage({ username, records, filters, customers, employees, totalWorkload }) {
  const rows = records.map((record) => `<tr>
    <td>${escapeHtml(record.date)}</td><td>${escapeHtml(record.employee)}</td>
    <td>${escapeHtml(record.customer)}</td><td>${escapeHtml(record.model)}</td>
    <td>${record.quantity}</td><td>${record.colorCount}</td><td>${record.workload}</td>
  </tr>`).join("");
  const employeeOptions = employees.map((name) => `<option value="${escapeHtml(name)}" ${filters.employee === name ? "selected" : ""}>${escapeHtml(name)}</option>`).join("");
  const customerOptions = customers.map((name) => `<option value="${escapeHtml(name)}" ${filters.customer === name ? "selected" : ""}>${escapeHtml(name)}</option>`).join("");
  const colorOptions = [1,2,3,4,5].map((n) => `<option value="${n}" ${String(filters.color) === String(n) ? "selected" : ""}>${n} 色</option>`).join("");
  const query = new URLSearchParams({
    startDate: filters.startDate ?? "",
    endDate: filters.endDate ?? "",
    employee: filters.employee ?? "",
    customer: filters.customer ?? "",
    color: filters.color ?? "",
    model: filters.model ?? ""
  }).toString();
  return layout({
    title: "流水查询",
    username,
    body: `<h1>原始流水查询</h1><p>数据来自服务器当前版本，可按条件导出 CSV。</p>
      <section class="panel"><form class="filters" method="get" action="/admin/records">
        <label>开始日期<input type="date" name="startDate" value="${escapeHtml(filters.startDate)}"></label>
        <label>结束日期<input type="date" name="endDate" value="${escapeHtml(filters.endDate)}"></label>
        <label>员工<select name="employee"><option value="">全部员工</option>${employeeOptions}</select></label>
        <label>客户<select name="customer"><option value="">全部客户</option>${customerOptions}</select></label>
        <label>色数<select name="color"><option value="">全部色数</option>${colorOptions}</select></label>
        <label>型号<input name="model" value="${escapeHtml(filters.model)}" placeholder="模糊搜索"></label>
        <div class="actions" style="grid-column:1/-1"><button class="primary" type="submit">查询</button><a class="button" href="/admin/export.csv?${query}">导出 CSV</a></div>
      </form></section>
      <section class="panel"><h2>查询结果 · ${records.length} 条 · 计酬工作量 ${totalWorkload}</h2>
        <table><thead><tr><th>日期</th><th>员工</th><th>客户</th><th>型号</th><th>数量</th><th>色数</th><th>计酬工作量</th></tr></thead>
        <tbody>${rows || '<tr><td colspan="7">没有符合条件的记录</td></tr>'}</tbody></table>
      </section>`
  });
}
