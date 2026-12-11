(() => {
  "use strict";

  const api = window.workshopDesktop;
  const loadingPanel = document.querySelector("#loadingPanel");
  const loginPanel = document.querySelector("#loginPanel");
  const passwordPanel = document.querySelector("#passwordPanel");
  const loginForm = document.querySelector("#loginForm");
  const passwordForm = document.querySelector("#passwordForm");
  const loginButton = document.querySelector("#loginButton");
  const passwordButton = document.querySelector("#passwordButton");
  const loginMessage = document.querySelector("#loginMessage");
  const passwordMessage = document.querySelector("#passwordMessage");
  let lastLoginPassword = "";

  if (!api) {
    showError(loginMessage, "桌面桥接初始化失败，请重新启动软件。");
    showPanel("login");
    return;
  }

  api.getAppVersion().then((version) => {
    document.querySelector("#versionText").textContent = `Windows 只读版 v${version}`;
  }).catch(() => {});

  api.onStatus((status) => {
    if (status?.authenticated && !status.mustChangePassword) {
      window.location.replace("index.html");
      return;
    }
    if (status?.authenticated && status.mustChangePassword) showPasswordPanel(status);
  });

  loginForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    clearMessage(loginMessage);
    setBusy(loginButton, true, "正在登录…");
    try {
      const status = await api.login({
        username: document.querySelector("#username").value,
        password: document.querySelector("#password").value
      });
      if (status?.authenticated && status.mustChangePassword) {
        lastLoginPassword = document.querySelector("#password").value;
        document.querySelector("#password").value = "";
        showPasswordPanel(status);
        return;
      }
      if (status?.authenticated) {
        window.location.replace("index.html");
        return;
      }
      showError(loginMessage, status?.lastError || "登录失败，请检查账号密码。");
    } catch (error) {
      showError(loginMessage, cleanError(error));
    } finally {
      setBusy(loginButton, false, "登录只读账本");
    }
  });

  passwordForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    clearMessage(passwordMessage);
    const newPassword = document.querySelector("#newPassword").value;
    const confirmPassword = document.querySelector("#confirmPassword").value;
    if (newPassword.length < 10) {
      showError(passwordMessage, "新密码至少需要 10 位。");
      return;
    }
    if (newPassword !== confirmPassword) {
      showError(passwordMessage, "两次输入的新密码不一致。");
      return;
    }

    setBusy(passwordButton, true, "正在修改…");
    try {
      const status = await api.changePassword({
        currentPassword: document.querySelector("#currentPassword").value,
        newPassword
      });
      if (status?.authenticated && !status.mustChangePassword) {
        window.location.replace("index.html");
        return;
      }
      showError(passwordMessage, status?.lastError || "密码修改失败，请重试。");
    } catch (error) {
      showError(passwordMessage, cleanError(error));
    } finally {
      setBusy(passwordButton, false, "修改密码并进入");
    }
  });

  document.querySelector("#backToLoginButton").addEventListener("click", async () => {
    await api.logout().catch(() => {});
    lastLoginPassword = "";
    showPanel("login");
  });

  initialize();

  async function initialize() {
    try {
      const status = await api.initializeAuth();
      if (status?.authenticated && status.mustChangePassword) {
        showPasswordPanel(status);
        return;
      }
      if (status?.authenticated) {
        window.location.replace("index.html");
        return;
      }
      applyLoginDefaults(status);
      if (status?.lastError) showError(loginMessage, status.lastError);
      else showPanel("login");
    } catch (error) {
      showPanel("login");
      showError(loginMessage, cleanError(error));
    }
  }

  function applyLoginDefaults(status) {
    document.querySelector("#username").value = status?.savedLogin?.username || "";
    document.querySelector("#password").value = "";
    showPanel("login");
  }

  function showPasswordPanel(status) {
    const account = status?.account;
    const label = account?.displayName || account?.username || "当前账号";
    document.querySelector("#passwordAccount").textContent = `账号：${label}${account?.username ? ` · ${account.username}` : ""}`;
    if (lastLoginPassword && !document.querySelector("#currentPassword").value) {
      document.querySelector("#currentPassword").value = lastLoginPassword;
      lastLoginPassword = "";
    }
    document.querySelector("#newPassword").value = "";
    document.querySelector("#confirmPassword").value = "";
    clearMessage(passwordMessage);
    showPanel("password");
  }

  function showPanel(name) {
    loadingPanel.hidden = name !== "loading";
    loginPanel.hidden = name !== "login";
    passwordPanel.hidden = name !== "password";
    if (name === "login") {
      window.setTimeout(() => {
        const target = document.querySelector("#password").value
          ? document.querySelector("#loginButton")
          : document.querySelector("#username").value
            ? document.querySelector("#password")
            : document.querySelector("#username");
        target?.focus();
      }, 30);
    }
  }

  function setBusy(button, busy, label) {
    button.disabled = busy;
    button.textContent = label;
  }

  function showError(element, message) {
    element.className = "message error";
    element.textContent = String(message || "未知错误").replace(/^Error invoking remote method '[^']+': Error: /, "").trim();
  }

  function clearMessage(element) {
    element.className = "message";
    element.textContent = "";
  }

  function cleanError(error) {
    return String(error?.message || "未知错误")
      .replace(/^Error invoking remote method '[^']+': Error: /, "")
      .trim();
  }
})();