import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  resolvePlatformTarget,
  supportedTargets,
} from "../../ling-vscode/scripts/platform-target.mjs";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const packageRoot = path.resolve(scriptDir, "..");
const repoRoot = path.resolve(packageRoot, "..");

let platform;
try {
  platform = resolvePlatformTarget(process.env.LING_SIDECAR_TARGET);
} catch (error) {
  console.error(
    `${error instanceof Error ? error.message : String(error)}\n` +
      `Supported targets: ${supportedTargets().join(", ")}`,
  );
  process.exit(1);
}

const source = path.join(
  repoRoot,
  "ling-vscode",
  "resources",
  "sidecar",
  platform.sidecarName,
);
const targetDir = path.join(packageRoot, "vendor", platform.target);
const target = path.join(targetDir, platform.sidecarName);

if (!fs.existsSync(source)) {
  console.error(
    `Missing sidecar executable: ${source}\n` +
      "Build it first:\n" +
      `  cd ling-vscode\n` +
      `  LING_SIDECAR_TARGET=${platform.target} npm run build:sidecar\n` +
      "The sidecar cannot be cross-compiled: run it on the target OS.",
  );
  process.exit(1);
}

fs.mkdirSync(targetDir, { recursive: true });
if (process.platform === "darwin") {
  // Replace the inode so macOS does not reuse the previous code signature.
  const temp = `${target}.${process.pid}.tmp`;
  try {
    fs.copyFileSync(source, temp);
    fs.chmodSync(temp, 0o755);
    fs.renameSync(temp, target);
  } finally {
    fs.rmSync(temp, { force: true });
  }
} else {
  fs.copyFileSync(source, target);
  if (process.platform !== "win32") {
    fs.chmodSync(target, 0o755);
  }
}
const size = fs.statSync(target).size;
console.log(
  `Copied ${platform.target} sidecar (${(size / 1024 / 1024).toFixed(1)} MB) -> ${target}`,
);
