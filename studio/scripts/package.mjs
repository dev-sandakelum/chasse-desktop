import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
const lock = createHash("sha256").update(readFileSync("package-lock.json")).update(readFileSync("package.json")).digest("hex");
const marker = "node_modules/.studio-lock";
if (!existsSync(marker) || readFileSync(marker, "utf8") !== lock) {
  execFileSync(process.platform === "win32" ? "cmd.exe" : "npm",
    [...(process.platform === "win32" ? ["/d","/c","npm.cmd"] : []), "ci","--prefer-offline","--no-audit","--no-fund"],
    { stdio: "inherit" });
  writeFileSync(marker, lock);
}
execFileSync(process.execPath, ["scripts/build-vendor.mjs", "--all"], {stdio: "inherit"});
execFileSync(process.execPath, ["node_modules/vite/bin/vite.js","build"], {stdio: "inherit"});
