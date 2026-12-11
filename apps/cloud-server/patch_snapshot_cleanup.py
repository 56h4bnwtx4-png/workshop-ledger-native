from pathlib import Path
p = Path(r"C:\Users\Administrator\Documents\Codex\2026-10-02\windows-electron-1-2-3-4\outputs\workshop-cloud-server\src\snapshot.js")
text = p.read_text(encoding="utf-8")
old = '''    const temporaryPath = `${absolutePath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    fs.writeFileSync(temporaryPath, compressed, { mode: 0o600 });
    fs.renameSync(temporaryPath, absolutePath);
    const sha256 = crypto.createHash("sha256").update(compressed).digest("hex");
'''
new = '''    const temporaryPath = `${absolutePath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    try {
      fs.writeFileSync(temporaryPath, compressed, { mode: 0o600 });
      fs.renameSync(temporaryPath, absolutePath);
    } catch (error) {
      try {
        fs.unlinkSync(temporaryPath);
      } catch {
        // Preserve the original filesystem error.
      }
      throw error;
    }
    const sha256 = crypto.createHash("sha256").update(compressed).digest("hex");
'''
if old not in text:
    raise SystemExit("snapshot temporary cleanup target missing")
p.write_text(text.replace(old, new, 1), encoding="utf-8", newline="\n")
print("snapshot temporary cleanup added")
