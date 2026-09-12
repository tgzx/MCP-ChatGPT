import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { spawn } from "node:child_process";
import { chromium } from "playwright";

import { BROWSER_PROFILE_DIR, ROOT_DIR, isInside } from "./paths.mjs";

function resolveProfileRoot(config) {
  const configured = config.browserSecurity?.profileRoot || BROWSER_PROFILE_DIR;
  return path.isAbsolute(configured) ? configured : path.join(ROOT_DIR, configured);
}

function assertSafeProfileName(profileName) {
  const value = String(profileName || "default").trim();

  if (!/^[a-zA-Z0-9._-]+$/.test(value)) {
    throw new Error("profileName deve conter apenas letras, numeros, ponto, hifen ou underscore.");
  }

  return value;
}

async function resolveProfileDir(config, profileName) {
  const root = path.resolve(resolveProfileRoot(config));
  const safeName = assertSafeProfileName(profileName);
  const dir = path.resolve(root, safeName);

  if (!isInside(dir, root)) {
    throw new Error("Perfil de browser fora da pasta dedicada configurada.");
  }

  await fs.mkdir(dir, { recursive: true });
  return { profileName: safeName, profileDir: dir };
}

async function getFreeLocalPort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => resolve(address.port));
    });
  });
}

function findWindowsBrowserExecutable(channel) {
  if (process.platform !== "win32") {
    return null;
  }

  const localAppData = process.env.LOCALAPPDATA || "";
  const programFiles = process.env.PROGRAMFILES || "C:\\Program Files";
  const programFilesX86 = process.env["PROGRAMFILES(X86)"] || "C:\\Program Files (x86)";
  const candidates = channel === "chrome"
    ? [
        path.join(programFiles, "Google", "Chrome", "Application", "chrome.exe"),
        path.join(programFilesX86, "Google", "Chrome", "Application", "chrome.exe"),
        path.join(localAppData, "Google", "Chrome", "Application", "chrome.exe")
      ]
    : [
        path.join(programFiles, "Microsoft", "Edge", "Application", "msedge.exe"),
        path.join(programFilesX86, "Microsoft", "Edge", "Application", "msedge.exe"),
        path.join(localAppData, "Microsoft", "Edge", "Application", "msedge.exe")
      ];

  return candidates.find(candidate => {
    try {
      return existsSync(candidate);
    } catch {
      return false;
    }
  }) || null;
}

async function waitForCdp(port, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  const endpoint = `http://127.0.0.1:${port}/json/version`;
  let lastError = null;

  while (Date.now() < deadline) {
    try {
      const response = await fetch(endpoint);

      if (response.ok) {
        return;
      }
    } catch (error) {
      lastError = error;
    }

    await new Promise(resolve => setTimeout(resolve, 200));
  }

  throw new Error(`CDP nao respondeu em ${endpoint}: ${lastError?.message || "timeout"}`);
}

export async function launchHeadlessBrowser(config, options = {}) {
  const preferredChannel = config.browser?.preferredChannel || "msedge";
  const headless = options.headless ?? true;

  try {
    const browser = await chromium.launch({
      channel: preferredChannel,
      headless
    });

    return {
      browser,
      browserName: `${preferredChannel} ${headless ? "headless" : "headed"}`
    };
  } catch (edgeError) {
    if (config.browser?.fallbackToChromium === false) {
      throw edgeError;
    }

    const browser = await chromium.launch({
      headless
    });

    return {
      browser,
      browserName: `chromium ${headless ? "headless" : "headed"} fallback: ${edgeError.message}`
    };
  }
}

export async function launchBrowserSession(config, options = {}) {
  const mode = options.mode || "ephemeral";
  const preferredChannel = options.browserName || config.browser?.preferredChannel || "msedge";
  const headless = options.headless ?? true;
  const width = options.width || config.browser?.width || 1440;
  const height = options.height || config.browser?.height || 1000;

  if (mode === "persistent") {
    const { profileName, profileDir } = await resolveProfileDir(config, options.profileName || "default");

    try {
      const context = await chromium.launchPersistentContext(profileDir, {
        channel: preferredChannel,
        headless,
        viewport: { width, height }
      });

      const page = context.pages()[0] || await context.newPage();

      return {
        mode,
        browser: null,
        context,
        page,
        browserName: `${preferredChannel} persistent ${headless ? "headless" : "headed"}`,
        profileName,
        profileDir,
        ownedProcess: null,
        cdpPort: null
      };
    } catch (edgeError) {
      if (config.browser?.fallbackToChromium === false) {
        throw edgeError;
      }

      const context = await chromium.launchPersistentContext(profileDir, {
        headless,
        viewport: { width, height }
      });
      const page = context.pages()[0] || await context.newPage();

      return {
        mode,
        browser: null,
        context,
        page,
        browserName: `chromium persistent ${headless ? "headless" : "headed"} fallback: ${edgeError.message}`,
        profileName,
        profileDir,
        ownedProcess: null,
        cdpPort: null
      };
    }
  }

  if (mode === "compatibility") {
    const { profileName, profileDir } = await resolveProfileDir(config, options.profileName || "compatibility");
    const port = await getFreeLocalPort();
    const cdpHost = config.browserSecurity?.cdpHost || "127.0.0.1";

    if (cdpHost !== "127.0.0.1") {
      throw new Error("Modo compatibility exige CDP em 127.0.0.1.");
    }

    const executablePath = findWindowsBrowserExecutable(preferredChannel) || chromium.executablePath();
    const args = [
      `--remote-debugging-address=${cdpHost}`,
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profileDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      `--window-size=${width},${height}`,
      "about:blank"
    ];

    if (headless) {
      args.unshift("--headless=new");
    }

    const child = spawn(executablePath, args, {
      detached: false,
      stdio: "ignore",
      windowsHide: false
    });

    try {
      await waitForCdp(port);
      const browser = await chromium.connectOverCDP(`http://${cdpHost}:${port}`);
      const context = browser.contexts()[0] || await browser.newContext({ viewport: { width, height } });
      const page = context.pages()[0] || await context.newPage();

      return {
        mode,
        browser,
        context,
        page,
        browserName: `${path.basename(executablePath)} compatibility ${headless ? "headless" : "headed"}`,
        profileName,
        profileDir,
        ownedProcess: {
          pid: child.pid,
          executablePath,
          child
        },
        cdpPort: port
      };
    } catch (error) {
      child.kill();
      throw error;
    }
  }

  const { browser, browserName } = await launchHeadlessBrowser(config, { headless });
  const context = await browser.newContext({ viewport: { width, height } });
  const page = await context.newPage();

  return {
    mode: "ephemeral",
    browser,
    context,
    page,
    browserName,
    profileName: null,
    profileDir: null,
    ownedProcess: null,
    cdpPort: null
  };
}
