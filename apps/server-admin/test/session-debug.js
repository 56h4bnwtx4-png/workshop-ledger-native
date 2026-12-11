"use strict";
const { app, session } = require("electron");
const adminClient = require("../admin-client");

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const ses = session.fromPartition(`persist:session-debug-${process.pid}`, { cache: false });
  const fetchImpl = ses.fetch.bind(ses);
  const serverURL = process.env.WORKSHOP_ADMIN_SMOKE_SERVER_URL;
  try {
    await ses.clearStorageData({ storages: ["cookies", "localstorage", "serviceworkers", "cachestorage"] });
    const raw = await fetchImpl(`${serverURL}/platform/login`, {
      method: "POST",
      headers: {
        Accept: "text/html",
        "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
        Origin: serverURL,
        Referer: `${serverURL}/platform/login`
      },
      body: new URLSearchParams({
        username: process.env.WORKSHOP_ADMIN_SMOKE_USERNAME,
        password: process.env.WORKSHOP_ADMIN_SMOKE_PASSWORD
      }).toString(),
      redirect: "follow",
      cache: "no-store",
      credentials: "include"
    });
    console.log("RAW", raw.status, raw.url, raw.redirected, [...raw.headers.keys()].join(","));
    console.log("COOKIES", (await ses.cookies.get({ url: serverURL })).map((c) => `${c.name}:${c.domain}:${c.secure}`).join(","));
    const sessionResult = await adminClient.checkPlatformSession({ serverURL, fetchImpl });
    console.log("SESSION", JSON.stringify(sessionResult));
    app.exit(0);
  } catch (error) {
    console.log("ERROR", error.name, error.status, error.code, error.message);
    app.exit(1);
  }
});
