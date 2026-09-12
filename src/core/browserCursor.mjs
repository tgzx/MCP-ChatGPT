const CURSOR_SCRIPT = `
(() => {
  if (window.__mcpCursorApi) return;

  function ensureCursor() {
    let cursor = document.getElementById("__mcp_visual_cursor");

    if (!cursor) {
      cursor = document.createElement("div");
      cursor.id = "__mcp_visual_cursor";
      cursor.setAttribute("aria-hidden", "true");
      Object.assign(cursor.style, {
        position: "fixed",
        left: "0px",
        top: "0px",
        width: "22px",
        height: "22px",
        border: "1px solid #111827",
        background: "#38bdf8",
        clipPath: "polygon(0 0, 20px 8px, 8px 20px)",
        boxShadow: "0 0 0 2px rgba(56, 189, 248, 0.18), 0 8px 22px rgba(15, 23, 42, 0.35)",
        transform: "scale(1)",
        transformOrigin: "0 0",
        transition: "left 140ms ease, top 140ms ease, opacity 100ms ease, transform 100ms ease",
        zIndex: "2147483647",
        pointerEvents: "none",
        opacity: "0.92"
      });
      document.documentElement.appendChild(cursor);
    }

    return cursor;
  }

  window.__mcpCursorApi = {
    ensure() {
      ensureCursor();
    },
    move(x, y, durationMs = 90) {
      const cursor = ensureCursor();
      cursor.style.display = "block";
      cursor.style.transition = "left " + durationMs + "ms ease, top " + durationMs + "ms ease, opacity 100ms ease, transform 100ms ease";
      cursor.style.left = Math.round(x) + "px";
      cursor.style.top = Math.round(y) + "px";
      cursor.style.transform = "scale(1.12)";
      window.setTimeout(() => {
        cursor.style.transform = "scale(1)";
      }, 160);
    },
    hide() {
      const cursor = ensureCursor();
      cursor.style.display = "none";
    },
    show() {
      const cursor = ensureCursor();
      cursor.style.display = "block";
    },
    status() {
      const cursor = document.getElementById("__mcp_visual_cursor");
      return {
        exists: Boolean(cursor),
        visible: Boolean(cursor && cursor.style.display !== "none")
      };
    }
  };
})();
`;

const PACE_DELAYS = {
  normal: 60,
  slow: 260
};

function cursorDelayMs(session, paceOverride) {
  return PACE_DELAYS[paceOverride || session.actionPace] ?? PACE_DELAYS.normal;
}

async function installCursor(page) {
  await page.addInitScript(CURSOR_SCRIPT);
  await page.evaluate(CURSOR_SCRIPT);
}

export async function ensureCursor(session) {
  if (!session.cursorEnabled || session.visualMode === "ux") {
    return;
  }

  await installCursor(session.page);
  await session.page.evaluate(() => window.__mcpCursorApi?.show());
}

export async function moveCursorToLocator(session, locator, paceOverride) {
  if (!session.cursorEnabled || session.visualMode === "ux") {
    return;
  }

  await locator.scrollIntoViewIfNeeded().catch(() => {});
  const box = await locator.boundingBox().catch(() => null);

  if (!box) {
    await ensureCursor(session);
    return;
  }

  await ensureCursor(session);
  await session.page.evaluate(
    ({ x, y, durationMs }) => window.__mcpCursorApi?.move(x, y, durationMs),
    {
      x: box.x + box.width / 2,
      y: box.y + box.height / 2,
      durationMs: cursorDelayMs(session, paceOverride)
    }
  );
  await session.page.waitForTimeout(cursorDelayMs(session, paceOverride));
}

export async function setCursorEnabled(session, enabled) {
  session.cursorEnabled = Boolean(enabled);
  await installCursor(session.page);

  if (session.cursorEnabled && session.visualMode !== "ux") {
    await session.page.evaluate(() => window.__mcpCursorApi?.show());
  } else {
    await session.page.evaluate(() => window.__mcpCursorApi?.hide());
  }

  return {
    sessionId: session.sessionId,
    cursorEnabled: session.cursorEnabled,
    visualMode: session.visualMode,
    actionPace: session.actionPace
  };
}

export async function withCursorVisibility(session, includeCursor, callback) {
  const shouldHide = includeCursor === false || session.visualMode === "ux";

  if (!session.cursorEnabled || !shouldHide) {
    await ensureCursor(session);
    return callback();
  }

  await installCursor(session.page);
  const previous = await session.page.evaluate(() => window.__mcpCursorApi?.status?.() || { visible: false });
  await session.page.evaluate(() => window.__mcpCursorApi?.hide());

  try {
    return await callback();
  } finally {
    if (previous.visible && session.visualMode !== "ux") {
      await session.page.evaluate(() => window.__mcpCursorApi?.show());
    }
  }
}
