import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

export const ROOT_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  ".."
);

export const CONFIG_DIR = path.join(ROOT_DIR, "config");
export const SETTINGS_PATH = path.join(CONFIG_DIR, "settings.json");
export const LOG_DIR = path.join(ROOT_DIR, "logs");

const instanceArgument = process.argv.find(argument => argument.startsWith("--instance="));
export const INSTANCE_NAME = (instanceArgument?.slice("--instance=".length) ?? process.env.MCP_INSTANCE ?? "").trim().toLowerCase();
if (INSTANCE_NAME && (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(INSTANCE_NAME) || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/.test(INSTANCE_NAME))) {
  throw new Error("Nome de instância MCP inválido.");
}

const instanceIdentity = [os.hostname(), ROOT_DIR];
if (INSTANCE_NAME) instanceIdentity.push(INSTANCE_NAME);
export const INSTANCE_ID = createHash("sha256").update(instanceIdentity.join("|")).digest("hex").slice(0, 24);
export const LOCAL_DATA_DIR = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), ".local", "share"), "MCP-ChatGPT", INSTANCE_ID);
const browserDataDir = INSTANCE_NAME ? LOCAL_DATA_DIR : ROOT_DIR;
export const SCREENSHOT_DIR = path.join(browserDataDir, "screenshots");
export const BROWSER_PROFILE_DIR = path.join(browserDataDir, "browser-profiles");

export function normalizePath(inputPath) {
  if (!inputPath || String(inputPath).trim() === "") {
    return process.cwd();
  }

  return path.resolve(String(inputPath));
}

export function isInside(childPath, parentPath) {
  const child = path.resolve(childPath);
  const parent = path.resolve(parentPath);
  const relative = path.relative(parent, child);

  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}
