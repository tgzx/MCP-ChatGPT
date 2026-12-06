const CURSOR_SCRIPT = `
(() => {
  if (window.__mcpCursorApi) return;

  function ensureCursor() {
    let cursor = document.getElementById("__mcp_visual_cursor");

    if (!cursor) {
      cursor = document.createElement("div");
      cursor.id = "__mcp_visual_cursor";
      cursor.setAttribute("aria-hidden", "true");
      // Um unico ponteiro: seta azul classica com borda escura e reflexo claro.
      // Nao combinar com overlays circulares/vermelhos injetados por scripts.
      cursor.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="28" height="34" viewBox="0 0 28 34" aria-hidden="true"><path d="M2.4 2.3V26.1L8.6 20.2L13.5 30.1L18.4 27.9L13.2 18L23.8 17Z" fill="#1687FF" stroke="#113A61" stroke-width="1.8" stroke-linejoin="round"/><path d="M5 7V19.9L8.9 16.5" fill="none" stroke="#DDF2FF" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
      Object.assign(cursor.style, {
        position: "fixed",
        left: "0px",
        top: "0px",
        width: "28px",
        height: "34px",
        border: "none",
        background: "transparent",
        clipPath: "none",
        boxShadow: "none",
        filter: "drop-shadow(0px 2px 2px rgba(10, 25, 45, 0.5))",
        transform: "translate(-100px, -100px)",
        transformOrigin: "2px 2px",
        transition: "left 95ms ease, top 95ms ease, opacity 100ms ease",
        zIndex: "2147483647",
        pointerEvents: "none",
        opacity: "1"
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
