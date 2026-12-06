// Cursor visual compartilhado entre automacoes Playwright diretas e PC Controller.
// Usa o MESMO id do cursor nativo (__mcp_visual_cursor) para nao sobrepor formas.
function installCursorInPage() {
  if (window.__mcpBluePointerInstalled) return;
  window.__mcpBluePointerInstalled = true;

  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="28" height="34" viewBox="0 0 28 34" aria-hidden="true"><path d="M2.4 2.3V26.1L8.6 20.2L13.5 30.1L18.4 27.9L13.2 18L23.8 17Z" fill="#1687FF" stroke="#113A61" stroke-width="1.8" stroke-linejoin="round"/><path d="M5 7V19.9L8.9 16.5" fill="none" stroke="#DDF2FF" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  function ensure() {
    let pointer = document.getElementById("__mcp_visual_cursor");
    if (!pointer) {
      pointer = document.createElement("div");
      pointer.id = "__mcp_visual_cursor";
      pointer.setAttribute("aria-hidden", "true");
      document.documentElement.appendChild(pointer);
    }
    if (pointer.getAttribute("data-blue-arrow") !== "1") {
      pointer.innerHTML = svg;
      Object.assign(pointer.style, {
        position: "fixed",
        left: "0px",
        top: "0px",
        width: "28px",
        height: "34px",
        border: "none",
        background: "transparent",
        clipPath: "none",
        borderRadius: "0",
        boxShadow: "none",
        filter: "drop-shadow(0 2px 2px rgba(10,25,45,.50))",
        pointerEvents: "none",
        zIndex: "2147483647",
        transformOrigin: "2px 2px",
        transition: "left 90ms ease, top 90ms ease",
        opacity: "1"
      });
      pointer.setAttribute("data-blue-arrow", "1");
    }
    return pointer;
  }

  function init() {
    ensure();
    // O Playwright .mouse.move() tambem movimenta a mesma seta azul.
    document.addEventListener("mousemove", (event) => {
      const pointer = ensure();
      pointer.style.display = "block";
      pointer.style.left = event.clientX + "px";
      pointer.style.top = event.clientY + "px";
      pointer.style.transform = "none";
    }, { passive: true });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init, { once: true });
  } else {
    init();
  }
}

export async function installBluePointer(page) {
  await page.addInitScript(installCursorInPage);
  await page.evaluate(installCursorInPage);
}

export async function installBluePointerOnContext(context) {
  await context.addInitScript(installCursorInPage);
}
