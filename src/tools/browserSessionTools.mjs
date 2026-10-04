import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

import { appendLog } from "../core/logger.mjs";
import { requireResolvedOwner } from "../core/ownerResolver.mjs";
import { getRequestContext } from "../core/requestContext.mjs";
import {
  ensureCursor,
  moveCursorToLocator,
  setCursorEnabled,
  withCursorVisibility
} from "../core/browserCursor.mjs";
import { imageResult, jsonResult, textResult } from "../core/result.mjs";
import { SCREENSHOT_DIR } from "../core/paths.mjs";
import {
  closeAllBrowserSessions,
  closeBrowserSession,
  createBrowserSession,
  getBrowserRef,
  getBrowserSession,
  killOwnedBrowserSessions,
  listBrowserSessions,
  setBrowserRefs
} from "../core/browserStore.mjs";

function currentOwner() {
  const context = getRequestContext();
  const owner = context && {
    id: context.ownerId,
    hash: context.ownerHash,
    source: context.ownerSource
  };

  return requireResolvedOwner(owner);
}

function timestamp() {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

function compactEvents(events, maxEvents) {
  return events.slice(-maxEvents);
}
function formatBounds(bounds) {
  if (!bounds) {
    return "x=? y=? w=? h=?";
  }

  return `x=${Math.round(bounds.x)} y=${Math.round(bounds.y)} w=${Math.round(bounds.width)} h=${Math.round(bounds.height)}`;
}

function formatSnapshot(snapshot, session, maxTextLines) {
  const lines = [];
  const consoleErrors = [
    ...session.consoleMessages.filter(item => ["error", "warning"].includes(item.type)),
    ...session.pageErrors
  ].slice(-10);

  lines.push(`Session: ${session.sessionId}`);
  lines.push(`URL: ${snapshot.url}`);
  lines.push(`Title: ${snapshot.title || ""}`);
  lines.push(`Viewport: ${snapshot.viewport.width}x${snapshot.viewport.height}`);
  lines.push(`Scroll: ${snapshot.scroll.y} / ${snapshot.scroll.maxY}`);
  lines.push(`Frames: ${snapshot.frames.length}`);
  if (consoleErrors.length > 0) {
    lines.push("");
    lines.push("Recent console/page errors:");

    for (const item of consoleErrors) {
      lines.push(`- ${item.type || "pageerror"}: ${item.text || item.message}`);
    }
  }

  lines.push("");
  lines.push("Clickable elements:");

  for (const item of snapshot.clickableElements) {
    lines.push(`[${item.ref}] ${item.role || item.tag} "${item.name}" ${formatBounds(item.bounds)} visible=${item.visible} disabled=${item.disabled}`);
  }

  lines.push("");
  lines.push("Editable fields:");

  for (const item of snapshot.editableFields) {
    const value = item.value ? ` value="${item.value}"` : "";
    lines.push(`[${item.ref}] ${item.role || item.tag} "${item.name}"${value} ${formatBounds(item.bounds)} visible=${item.visible} disabled=${item.disabled}`);
  }

  lines.push("");
  lines.push("Main visible text:");

  for (const text of snapshot.mainVisibleText.slice(0, maxTextLines)) {
    lines.push(`- ${text}`);
  }

  return lines.join("\n");
}

function refSelector(ref) {
  return `[data-mcp-ref="${String(ref).replaceAll('"', '\\"')}"]`;
}

function sanitizeUrlForLog(input) {
  try {
    const url = new URL(input);
    const sensitive = /pass|token|secret|key|authorization|auth|code|session/i;

    for (const key of [...url.searchParams.keys()]) {
      if (sensitive.test(key)) {
        url.searchParams.set(key, "[redacted]");
      }
    }

    return url.toString();
  } catch {
    return String(input || "");
  }
}

function domainMatches(hostname, allowed) {
  const host = hostname.toLowerCase();
  const rule = String(allowed || "").trim().toLowerCase();

  if (!rule || rule === "*") {
    return true;
  }

  if (rule.startsWith("*.")) {
    const suffix = rule.slice(1);
    return host.endsWith(suffix) || host === suffix.slice(1);
  }

  if (rule.startsWith(".")) {
    return host.endsWith(rule) || host === rule.slice(1);
  }

  return host === rule;
}

function assertUrlAllowed(session, inputUrl) {
  let parsed;

  try {
    parsed = new URL(inputUrl);
  } catch {
    throw new Error(`URL invalida: ${inputUrl}`);
  }

  const safeProtocols = ["about:", "data:"];

  if (safeProtocols.includes(parsed.protocol)) {
    return;
  }

  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw new Error(`Protocolo bloqueado pela politica do browser: ${parsed.protocol}`);
  }

  const allowedDomains = session.allowedDomains || [];

  if (allowedDomains.length === 0 || allowedDomains.some(rule => domainMatches(parsed.hostname, rule))) {
    return;
  }

  throw new Error(`Dominio bloqueado pela allowlist da sessao: ${parsed.hostname}`);
}

function resolveLocator(session, target) {
  if (target.selector) {
    return session.page.locator(target.selector).first();
  }

  if (target.ref) {
    const savedRef = getBrowserRef(session, target.ref);
    return session.page.locator(savedRef.selector || refSelector(savedRef.ref)).first();
  }

  throw new Error("Informe ref ou selector para localizar o elemento.");
}

function requireLocator(session, action) {
  return resolveLocator(session, { ref: action.ref, selector: action.selector });
}

function requireValue(action, fieldName) {
  if (typeof action[fieldName] !== "string") {
    throw new Error(`A acao ${action.action} exige ${fieldName}.`);
  }

  return action[fieldName];
}

async function runBrowserAction(session, action, paceOverride) {
  const timeoutMs = action.timeoutMs || 10000;

  if (action.action === "fill") {
    const locator = requireLocator(session, action);
    await moveCursorToLocator(session, locator, paceOverride);
    await locator.fill(requireValue(action, "value"), { timeout: timeoutMs });
    return { ok: true, action: action.action, ref: action.ref || null, selector: action.selector || null };
  }

  if (action.action === "select") {
    const locator = requireLocator(session, action);
    await moveCursorToLocator(session, locator, paceOverride);
    await locator.selectOption(requireValue(action, "value"), { timeout: timeoutMs });
    return { ok: true, action: action.action, ref: action.ref || null, selector: action.selector || null };
  }

  if (action.action === "click" || action.action === "hover" || action.action === "check" || action.action === "uncheck") {
    const locator = requireLocator(session, action);
    await moveCursorToLocator(session, locator, paceOverride);
    await locator[action.action]({ timeout: timeoutMs });
    return { ok: true, action: action.action, ref: action.ref || null, selector: action.selector || null };
  }

  if (action.action === "key") {
    const key = requireValue(action, "key");
    await session.page.keyboard.press(key);
    return { ok: true, action: action.action, key };
  }

  if (action.action === "scroll") {
    const direction = action.direction || "down";
    const amount = action.amount || 700;
    const deltaX = direction === "left" ? -amount : direction === "right" ? amount : 0;
    const deltaY = direction === "up" ? -amount : direction === "down" ? amount : 0;
    await session.page.mouse.wheel(deltaX, deltaY);
    return { ok: true, action: action.action, direction, amount, deltaX, deltaY };
  }

  if (action.action === "wait") {
    if (action.selector) {
      await session.page.locator(action.selector).first().waitFor({ timeout: timeoutMs });
    } else if (action.text) {
      await session.page.getByText(action.text).first().waitFor({ timeout: timeoutMs });
    } else if ((action.waitMs || 0) > 0) {
      await session.page.waitForTimeout(action.waitMs);
    }

    return { ok: true, action: action.action, selector: action.selector || null, text: action.text || null, waitMs: action.waitMs || 0 };
  }

  throw new Error(`Acao de browser desconhecida: ${action.action}`);
}

async function collectSnapshot(page, options) {
  return page.evaluate(({ maxElements, includeHidden, maxTextLines }) => {
    const oldRefs = document.querySelectorAll("[data-mcp-ref]");
    oldRefs.forEach(element => element.removeAttribute("data-mcp-ref"));

    const candidateSelector = [
      "a", "button", "input", "textarea", "select", "summary",
      "[role]", "[onclick]", "[tabindex]", "[contenteditable='true']"
    ].join(",");

    function clean(value) {
      return String(value || "").replace(/\s+/g, " ").trim();
    }

    function isElementVisible(element, rect) {
      const style = window.getComputedStyle(element);
      const hasBox = rect.width > 0 && rect.height > 0;
      const visibleStyle = style.visibility !== "hidden" && style.display !== "none" && Number(style.opacity || 1) > 0;
      return hasBox && visibleStyle;
    }

    function getName(element) {
      return clean(
        element.getAttribute("aria-label") ||
        element.getAttribute("title") ||
        element.getAttribute("placeholder") ||
        element.innerText ||
        element.value ||
        element.name ||
        element.id ||
        element.tagName.toLowerCase()
      ).slice(0, 120);
    }
    function getRole(element) {
      const tag = element.tagName.toLowerCase();
      return element.getAttribute("role") ||
        (tag === "a" ? "link" : null) ||
        (tag === "button" ? "button" : null) ||
        (["input", "textarea", "select"].includes(tag) ? "field" : null) ||
        tag;
    }

    function isEditable(element) {
      const tag = element.tagName.toLowerCase();
      const type = String(element.getAttribute("type") || "").toLowerCase();
      return tag === "textarea" || tag === "select" ||
        (tag === "input" && !["button", "submit", "reset", "checkbox", "radio", "hidden", "image", "file"].includes(type)) ||
        element.getAttribute("contenteditable") === "true";
    }
    function isClickable(element) {
      const tag = element.tagName.toLowerCase();
      const role = String(element.getAttribute("role") || "").toLowerCase();
      const tabIndex = element.getAttribute("tabindex");
      return ["a", "button", "summary", "select"].includes(tag) ||
        (tag === "input" && ["checkbox", "radio", "button", "submit", "reset"].includes(String(element.getAttribute("type") || "").toLowerCase())) ||
        ["button", "link", "menuitem", "tab", "option", "checkbox", "radio"].includes(role) ||
        element.hasAttribute("onclick") ||
        (tabIndex !== null && tabIndex !== "-1");
    }

    const refs = [];
    const clickableElements = [];
    const editableFields = [];
    let refCounter = 1;

    const candidates = [...document.querySelectorAll(candidateSelector)];

    for (const element of candidates) {
      if (refs.length >= maxElements) {
        break;
      }

      const rect = element.getBoundingClientRect();
      const visible = isElementVisible(element, rect);
      const editable = isEditable(element);
      const clickable = isClickable(element);

      if (!includeHidden && !visible) {
        continue;
      }

      if (!editable && !clickable) {
        continue;
      }

      const ref = String(refCounter++);
      element.setAttribute("data-mcp-ref", ref);

      const bounds = {
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        width: Math.round(rect.width),
        height: Math.round(rect.height)
      };

      const item = {
        ref,
        selector: `[data-mcp-ref="${ref}"]`,
        tag: element.tagName.toLowerCase(),
        type: element.getAttribute("type") || null,
        role: getRole(element),
        name: getName(element),
        value: editable ? clean(element.value || element.textContent || "") : "",
        visible,
        disabled: Boolean(element.disabled),
        bounds
      };

      refs.push(item);

      if (clickable) {
        clickableElements.push(item);
      }

      if (editable) {
        editableFields.push(item);
      }
    }

    const textLines = clean(document.body?.innerText || "")
      .split(/(?<=[.!?])\s+|\n+/)
      .map(line => clean(line))
      .filter(line => line.length > 0)
      .slice(0, maxTextLines);

    const viewport = {
      width: window.innerWidth,
      height: window.innerHeight
    };

    const scroll = {
      x: Math.round(window.scrollX),
      y: Math.round(window.scrollY),
      maxX: Math.max(0, Math.round(document.documentElement.scrollWidth - window.innerWidth)),
      maxY: Math.max(0, Math.round(document.documentElement.scrollHeight - window.innerHeight))
    };

    return {
      url: window.location.href,
      title: document.title,
      viewport,
      scroll,
      frames: [...document.querySelectorAll("iframe")].map((frame, index) => ({
        index,
        title: frame.getAttribute("title") || "",
        src: frame.getAttribute("src") || ""
      })),
      clickableElements,
      editableFields,
      mainVisibleText: textLines,
      refs
    };
  }, options);
}

export function registerBrowserSessionTools(server, context) {
  server.tool(
    "browser_start",
    "Cria uma sessao de browser. mode=ephemeral preserva o comportamento antigo; persistent usa perfil dedicado; compatibility abre Edge/Chrome dedicado via CDP local.",
    {
      mode: z.enum(["ephemeral", "persistent", "compatibility"]).default("ephemeral"),
      headless: z.boolean().optional(),
      profileName: z.string().regex(/^[a-zA-Z0-9._-]+$/).optional(),
      cursor: z.boolean().optional(),
      visualMode: z.enum(["operation", "demo", "ux"]).default("operation"),
      actionPace: z.enum(["normal", "slow"]).default("normal"),
      allowedDomains: z.array(z.string()).optional(),
      browserName: z.enum(["msedge", "chrome"]).optional(),
      width: z.number().int().min(320).max(3840).default(context.config.browser?.width || 1440),
      height: z.number().int().min(240).max(2160).default(context.config.browser?.height || 1000)
    },
    async ({ mode, headless, profileName, cursor, visualMode, actionPace, allowedDomains, browserName, width, height }) => {
      const effectiveHeadless = headless ?? mode === "ephemeral";
      const session = await createBrowserSession(context.config, {
        mode,
        headless: effectiveHeadless,
        profileName,
        cursor,
        visualMode,
        actionPace,
        allowedDomains,
        browserName,
        width,
        height,
        owner: currentOwner()
      });
      await ensureCursor(session);
      await appendLog("browser_start", {
        sessionId: session.sessionId,
        mode: session.mode,
        headless: effectiveHeadless,
        profileName: session.profileName,
        profileDir: session.profileDir,
        cursorEnabled: session.cursorEnabled,
        visualMode: session.visualMode,
        actionPace: session.actionPace,
        cdpPort: session.cdpPort,
        ownedProcess: session.ownedProcess ? { pid: session.ownedProcess.pid } : null,
        width,
        height
      });

      return jsonResult({
        sessionId: session.sessionId,
        browserName: session.browserName,
        mode: session.mode,
        headless: session.headless,
        visualMode: session.visualMode,
        actionPace: session.actionPace,
        cursorEnabled: session.cursorEnabled,
        profileName: session.profileName,
        profileDir: session.profileDir,
        allowedDomains: session.allowedDomains,
        cdpPort: session.cdpPort,
        ownedProcess: session.ownedProcess
          ? {
              pid: session.ownedProcess.pid,
              executablePath: session.ownedProcess.executablePath
            }
          : null,
        viewport: session.viewport
      });
    }
  );

  server.tool(
    "browser_list_sessions",
    "Lista sessoes persistentes de browser abertas pelo MCP.",
    {},
    async () => jsonResult(listBrowserSessions(currentOwner()))
  );

  server.tool(
    "browser_open_url",
    "Abre uma URL em uma sessao persistente de browser.",
    {
      sessionId: z.string(),
      url: z.string(),
      waitUntil: z.enum(["load", "domcontentloaded", "networkidle", "commit"]).default(context.config.browser?.waitUntil || "domcontentloaded"),
      timeoutMs: z.number().int().min(1000).max(120000).default(60000),
      waitMs: z.number().int().min(0).max(30000).default(context.config.browser?.waitMs || 1500)
    },
    async ({ sessionId, url, waitUntil, timeoutMs, waitMs }) => {
      const session = getBrowserSession(sessionId, currentOwner());
      assertUrlAllowed(session, url);
      const response = await session.page.goto(url, { waitUntil, timeout: timeoutMs });

      if (waitMs > 0) {
        await session.page.waitForTimeout(waitMs);
      }
      await ensureCursor(session);

      await appendLog("browser_open_url", {
        sessionId,
        url: sanitizeUrlForLog(url),
        finalUrl: sanitizeUrlForLog(session.page.url()),
        waitUntil
      });
      return jsonResult({
        sessionId,
        requestedUrl: url,
        finalUrl: session.page.url(),
        title: await session.page.title().catch(() => ""),
        httpStatus: response ? response.status() : null
      });
    }
  );

  server.tool(
    "browser_get_url",
    "Retorna URL e titulo atuais de uma sessao de browser.",
    { sessionId: z.string() },
    async ({ sessionId }) => {
      const session = getBrowserSession(sessionId, currentOwner());
      return jsonResult({ sessionId, url: session.page.url(), title: await session.page.title().catch(() => "") });
    }
  );

  server.tool(
    "browser_screenshot",
    "Evidencia visual de QA/debug da sessao de browser. Em visualMode=ux o cursor fica escondido por padrao; use em checkpoints visuais.",
    {
      sessionId: z.string(),
      fullPage: z.boolean().default(context.config.browser?.fullPage ?? true),
      includeCursor: z.boolean().optional()
    },
    async ({ sessionId, fullPage, includeCursor }) => {
      await fs.mkdir(SCREENSHOT_DIR, { recursive: true });
      const session = getBrowserSession(sessionId, currentOwner());
      const outputPath = path.join(SCREENSHOT_DIR, `session-${sessionId}-${timestamp()}.png`);

      const buffer = await withCursorVisibility(session, includeCursor, () => session.page.screenshot({ path: outputPath, fullPage }));

      await appendLog("browser_screenshot", {
        sessionId,
        outputPath,
        fullPage,
        includeCursor: includeCursor ?? session.visualMode !== "ux",
        url: sanitizeUrlForLog(session.page.url())
      });

      return imageResult(JSON.stringify({ sessionId, savedAt: outputPath, url: session.page.url(), fullPage }, null, 2), buffer.toString("base64"));
    }
  );

  server.tool(
    "browser_console",
    "Evidencia de QA/debug: retorna console, page errors e responses com erro. Consulte apos interacoes/checkpoints para validar comportamento.",
    {
      sessionId: z.string(),
      maxEvents: z.number().int().min(1).max(200).default(50),
      includeInfo: z.boolean().default(false)
    },
    async ({ sessionId, maxEvents, includeInfo }) => {
      const session = getBrowserSession(sessionId, currentOwner());
      const consoleMessages = includeInfo
        ? session.consoleMessages
        : session.consoleMessages.filter(item => ["error", "warning"].includes(item.type));

      return jsonResult({
        sessionId,
        consoleMessages: compactEvents(consoleMessages, maxEvents),
        pageErrors: compactEvents(session.pageErrors, maxEvents),
        networkErrors: compactEvents(session.networkErrors, maxEvents),
        badResponses: compactEvents(session.badResponses, maxEvents)
      });
    }
  );

  server.tool(
    "browser_resize",
    "Redimensiona viewport de uma sessao de browser.",
    {
      sessionId: z.string(),
      width: z.number().int().min(320).max(3840),
      height: z.number().int().min(240).max(2160)
    },
    async ({ sessionId, width, height }) => {
      const session = getBrowserSession(sessionId, currentOwner());
      await session.page.setViewportSize({ width, height });
      session.viewport = { width, height };
      return jsonResult({ sessionId, viewport: session.viewport });
    }
  );

  server.tool(
    "browser_close",
    "Fecha uma sessao persistente de browser.",
    { sessionId: z.string() },
    async ({ sessionId }) => jsonResult(await closeBrowserSession(sessionId, currentOwner()))
  );

  server.tool(
    "browser_kill_owned",
    "Fecha todas as sessoes de browser cujo processo foi criado e rastreado pelo MCP.",
    {},
    async () => jsonResult(await killOwnedBrowserSessions(currentOwner()))
  );

  server.tool(
    "browser_cursor",
    "Controla o cursor visual overlay da sessao de browser.",
    {
      sessionId: z.string(),
      action: z.enum(["enable", "disable", "move", "status"]).default("status"),
      x: z.number().optional(),
      y: z.number().optional()
    },
    async ({ sessionId, action, x, y }) => {
      const session = getBrowserSession(sessionId, currentOwner());

      if (action === "enable") {
        return jsonResult(await setCursorEnabled(session, true));
      }

      if (action === "disable") {
        return jsonResult(await setCursorEnabled(session, false));
      }

      if (action === "move") {
        if (typeof x !== "number" || typeof y !== "number") {
          throw new Error("browser_cursor action=move exige x e y numericos.");
        }
        await setCursorEnabled(session, true);
        await session.page.evaluate(
          ({ x: targetX, y: targetY }) => window.__mcpCursorApi?.move(targetX, targetY),
          { x, y }
        );
      }

      const status = await session.page.evaluate(() => window.__mcpCursorApi?.status?.() || { exists: false, visible: false });
      return jsonResult({
        sessionId,
        cursorEnabled: session.cursorEnabled,
        visualMode: session.visualMode,
        actionPace: session.actionPace,
        status
      });
    }
  );

  server.tool(
    "browser_run_actions",
    "Padrao operacional para formularios e fluxos multi-acao: apos browser_snapshot/analise, executa em lote a sequencia planejada. Use pace=normal para operacao rapida e pace=slow para apresentacao acompanhavel. Em QA funcional/UX, use para preparo/caminhos repetitivos, mas nao como unica evidencia; intercale checkpoints com browser_snapshot, browser_screenshot e browser_console.",
    {
      sessionId: z.string(),
      pace: z.enum(["normal", "slow"]).optional(),
      stopOnError: z.boolean().default(true),
      actions: z.array(z.object({
        action: z.enum(["fill", "select", "click", "hover", "check", "uncheck", "key", "scroll", "wait"]),
        ref: z.string().optional(),
        selector: z.string().optional(),
        value: z.string().optional(),
        key: z.string().optional(),
        text: z.string().optional(),
        direction: z.enum(["up", "down", "left", "right"]).optional(),
        amount: z.number().int().min(1).max(5000).optional(),
        waitMs: z.number().int().min(0).max(120000).optional(),
        timeoutMs: z.number().int().min(500).max(60000).optional()
      })).min(1).max(200)
    },
    async ({ sessionId, pace, stopOnError, actions }) => {
      const session = getBrowserSession(sessionId, currentOwner());
      const results = [];

      for (let index = 0; index < actions.length; index++) {
        const action = actions[index];

        try {
          const result = await runBrowserAction(session, action, pace);
          results.push({ index, ...result });
        } catch (error) {
          const failed = {
            index,
            ok: false,
            action: action.action,
            ref: action.ref || null,
            selector: action.selector || null,
            error: error.message
          };
          results.push(failed);

          if (stopOnError) {
            await appendLog("browser_run_actions", {
              sessionId,
              pace: pace || session.actionPace,
              requested: actions.length,
              completed: results.filter(item => item.ok).length,
              failed
            });
            throw new Error(`browser_run_actions falhou na acao ${index} (${action.action}): ${error.message}`);
          }
        }
      }

      await appendLog("browser_run_actions", {
        sessionId,
        pace: pace || session.actionPace,
        requested: actions.length,
        completed: results.filter(item => item.ok).length,
        failed: results.filter(item => !item.ok).length,
        url: sanitizeUrlForLog(session.page.url())
      });

      return jsonResult({
        sessionId,
        ok: results.every(item => item.ok),
        pace: pace || session.actionPace,
        requested: actions.length,
        completed: results.filter(item => item.ok).length,
        failed: results.filter(item => !item.ok).length,
        results
      });
    }
  );

  // browser session extra tools

  server.tool(
    "browser_snapshot",
    "Mapeia a pagina atual com refs numeradas. Use antes de browser_run_actions para entender formularios/fluxos; em QA, use antes/depois de checkpoints para comparar estado.",
    {
      sessionId: z.string(),
      maxElements: z.number().int().min(1).max(300).default(120),
      includeHidden: z.boolean().default(false),
      maxTextLines: z.number().int().min(0).max(100).default(30)
    },
    async ({ sessionId, maxElements, includeHidden, maxTextLines }) => {
      const session = getBrowserSession(sessionId, currentOwner());
      await ensureCursor(session);
      const snapshot = await collectSnapshot(session.page, { maxElements, includeHidden, maxTextLines });
      setBrowserRefs(session, snapshot.refs);
      return textResult(formatSnapshot(snapshot, session, maxTextLines));
    }
  );

  server.tool(
    "browser_click",
    "Acao avulsa/fallback: clica um elemento por ref ou seletor. Para fluxos com varias acoes em operacao, prefira browser_snapshot seguido de browser_run_actions. Para QA passo a passo, use quando precisar observar o estado apos o clique.",
    {
      sessionId: z.string(),
      ref: z.string().optional(),
      selector: z.string().optional(),
      timeoutMs: z.number().int().min(500).max(60000).default(10000)
    },
    async ({ sessionId, ref, selector, timeoutMs }) => {
      const session = getBrowserSession(sessionId, currentOwner());
      const locator = resolveLocator(session, { ref, selector });
      await moveCursorToLocator(session, locator);
      await locator.click({ timeout: timeoutMs });
      return jsonResult({ sessionId, ok: true, action: "browser_click", ref: ref || null, selector: selector || null });
    }
  );

  server.tool(
    "browser_fill",
    "Acao avulsa/fallback: preenche um campo por ref ou seletor. Para formularios com multiplos campos em operacao, prefira browser_snapshot seguido de browser_run_actions. Para QA passo a passo, use quando precisar observar foco, validacao ou blur.",
    {
      sessionId: z.string(),
      ref: z.string().optional(),
      selector: z.string().optional(),
      value: z.string(),
      timeoutMs: z.number().int().min(500).max(60000).default(10000)
    },
    async ({ sessionId, ref, selector, value, timeoutMs }) => {
      const session = getBrowserSession(sessionId, currentOwner());
      const locator = resolveLocator(session, { ref, selector });
      await moveCursorToLocator(session, locator);
      await locator.fill(value, { timeout: timeoutMs });
      return jsonResult({ sessionId, ok: true, action: "browser_fill", ref: ref || null, selector: selector || null });
    }
  );

  server.tool(
    "browser_scroll",
    "Move a pagina atual usando wheel do Playwright.",
    {
      sessionId: z.string(),
      direction: z.enum(["up", "down", "left", "right"]).default("down"),
      amount: z.number().int().min(1).max(5000).default(700)
    },
    async ({ sessionId, direction, amount }) => {
      const session = getBrowserSession(sessionId, currentOwner());
      const deltaX = direction === "left" ? -amount : direction === "right" ? amount : 0;
      const deltaY = direction === "up" ? -amount : direction === "down" ? amount : 0;
      await session.page.mouse.wheel(deltaX, deltaY);
      return jsonResult({ sessionId, ok: true, direction, amount, deltaX, deltaY });
    }
  );

  server.tool(
    "browser_key",
    "Acao avulsa/QA de teclado: envia uma tecla para a pagina atual, util para validar foco, atalhos, tab order e submissao por Enter.",
    {
      sessionId: z.string(),
      key: z.string()
    },
    async ({ sessionId, key }) => {
      const session = getBrowserSession(sessionId, currentOwner());
      await session.page.keyboard.press(key);
      return jsonResult({ sessionId, ok: true, key });
    }
  );

  server.tool(
    "browser_hover",
    "Acao avulsa/fallback: move hover por ref ou seletor. Para fluxos com varias acoes em operacao, prefira browser_snapshot seguido de browser_run_actions. Para QA passo a passo, use quando precisar observar estado de hover.",
    {
      sessionId: z.string(),
      ref: z.string().optional(),
      selector: z.string().optional(),
      timeoutMs: z.number().int().min(500).max(60000).default(10000)
    },
    async ({ sessionId, ref, selector, timeoutMs }) => {
      const session = getBrowserSession(sessionId, currentOwner());
      const locator = resolveLocator(session, { ref, selector });
      await moveCursorToLocator(session, locator);
      await locator.hover({ timeout: timeoutMs });
      return jsonResult({ sessionId, ok: true, action: "browser_hover", ref: ref || null, selector: selector || null });
    }
  );

  server.tool(
    "browser_wait",
    "Checkpoint de QA/espera: aguarda tempo, seletor ou texto na pagina atual antes de nova observacao, screenshot ou leitura de console.",
    {
      sessionId: z.string(),
      waitMs: z.number().int().min(0).max(120000).default(1000),
      selector: z.string().optional(),
      text: z.string().optional(),
      timeoutMs: z.number().int().min(500).max(120000).default(30000)
    },
    async ({ sessionId, waitMs, selector, text, timeoutMs }) => {
      const session = getBrowserSession(sessionId, currentOwner());

      if (selector) {
        await session.page.locator(selector).first().waitFor({ timeout: timeoutMs });
      }
      if (!selector && text) {
        await session.page.getByText(text).first().waitFor({ timeout: timeoutMs });
      }

      if (!selector && !text && waitMs > 0) {
        await session.page.waitForTimeout(waitMs);
      }
      await ensureCursor(session);

      return jsonResult({ sessionId, ok: true, selector: selector || null, text: text || null, waitMs });
    }
  );
}
