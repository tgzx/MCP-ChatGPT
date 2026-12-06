import fs from "node:fs/promises";
import path from "node:path";
import { BROWSER_PROFILE_DIR, INSTANCE_NAME, ROOT_DIR, SETTINGS_PATH } from "./paths.mjs";

const DEFAULT_CONFIG = {
  profileName: "mcp-chatgpt-full-pc-dev",
  maxCommandTimeoutMs: 300000,
  defaultCommandTimeoutMs: 60000,
  maxOutputChars: 120000,
  shell: {
    command: "powershell.exe",
    args: ["-NoLogo", "-NoProfile", "-Command"],
    windowsHide: true
  },
  browser: {
    preferredChannel: "msedge",
    fallbackToChromium: true,
    width: 1440,
    height: 1000,
    waitMs: 1500,
    fullPage: true,
    waitUntil: "domcontentloaded"
  },
  browserSecurity: {
    profileRoot: "browser-profiles",
    allowedDomains: [],
    idleTimeoutMs: 30 * 60 * 1000,
    cdpHost: "127.0.0.1"
  },
  search: {
    skipDirs: ["node_modules", ".git", ".sfdx", ".sf", "dist", "build", ".next", ".angular"]
  }
};

function mergeConfig(userConfig) {
  const config = {
    ...DEFAULT_CONFIG,
    ...userConfig,
    shell: {
      ...DEFAULT_CONFIG.shell,
      ...(userConfig.shell || {})
    },
    browser: {
      ...DEFAULT_CONFIG.browser,
      ...(userConfig.browser || {})
    },
    browserSecurity: {
      ...DEFAULT_CONFIG.browserSecurity,
      ...(userConfig.browserSecurity || {})
    },
    search: {
      ...DEFAULT_CONFIG.search,
      ...(userConfig.search || {})
    }
  };

  if (INSTANCE_NAME) {
    config.profileName = INSTANCE_NAME;
    const browserRoot = config.browserSecurity.profileRoot;
    config.browserSecurity.profileRoot = browserRoot && browserRoot !== DEFAULT_CONFIG.browserSecurity.profileRoot
      ? path.resolve(ROOT_DIR, browserRoot, "mcp-instances", INSTANCE_NAME)
      : BROWSER_PROFILE_DIR;
    if (config.logs?.root) {
      config.logs = { ...config.logs, root: path.join(config.logs.root, "mcp-instances", INSTANCE_NAME) };
    }
  }
  return config;
}

export async function loadConfig() {
  try {
    const raw = await fs.readFile(process.env.MCP_SETTINGS_PATH || SETTINGS_PATH, "utf8");
    const userConfig = JSON.parse(raw);
    if (!userConfig || typeof userConfig !== "object" || Array.isArray(userConfig)) throw new Error("settings.json deve conter um objeto.");
    return mergeConfig(userConfig);
  } catch (error) {
    if (error.code === "ENOENT" && !process.env.MCP_SETTINGS_PATH) return mergeConfig({});
    throw new Error(`Configuração MCP inválida ou indisponível: ${error.message}`);
  }
}
