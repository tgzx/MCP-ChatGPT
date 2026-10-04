import fs from "node:fs/promises";
import { SETTINGS_PATH } from "./paths.mjs";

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
  observability: {
    requestContextProbe: process.env.MCP_REQUEST_CONTEXT_PROBE === "1"
  },
  search: {
    skipDirs: ["node_modules", ".git", ".sfdx", ".sf", "dist", "build", ".next", ".angular"]
  }
};

export async function loadConfig() {
  try {
    const raw = await fs.readFile(process.env.MCP_SETTINGS_PATH || SETTINGS_PATH, "utf8");
    const userConfig = JSON.parse(raw);
    if (!userConfig || typeof userConfig !== 'object' || Array.isArray(userConfig)) throw new Error('settings.json deve conter um objeto.');

    return {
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
      observability: {
        ...DEFAULT_CONFIG.observability,
        ...(userConfig.observability || {})
      },
      search: {
        ...DEFAULT_CONFIG.search,
        ...(userConfig.search || {})
      }
    };
  } catch (error) {
    if (error.code === 'ENOENT' && !process.env.MCP_SETTINGS_PATH) return DEFAULT_CONFIG;
    throw new Error(`Configuração MCP inválida ou indisponível: ${error.message}`);
  }
}
