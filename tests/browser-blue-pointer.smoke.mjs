import fs from "node:fs/promises";
import { chromium } from "../node_modules/playwright/index.mjs";
import { installBluePointer } from "../src/core/browserBluePointer.mjs";

const source = await fs.readFile(new URL("../src/core/browserCursor.mjs", import.meta.url), "utf8");
const nativeCode = source.match(/const CURSOR_SCRIPT = `([\s\S]*?)`;/)?.[1];
if (!nativeCode) throw new Error("Script do cursor nativo nao encontrado");

const browser = await chromium.launch({headless:true, channel:"msedge"});
try {
 const page=await browser.newPage({viewport:{width:640,height:360}});
 await page.setContent('<!doctype html><html><body style="font-family:system-ui;background:#fafafa"><button style="margin:100px 140px;padding:20px">Botao de teste</button></body></html>');
 await page.evaluate(nativeCode);
 await page.evaluate(() => window.__mcpCursorApi.ensure());
 await installBluePointer(page);
 await page.mouse.move(225,144);
 await page.waitForTimeout(130);
 const state=await page.evaluate(()=>{
  const cursor=document.getElementById("__mcp_visual_cursor");
  return {
   cursors:document.querySelectorAll("#__mcp_visual_cursor").length,
   separateRedOverlays:document.querySelectorAll("#__cursor_fake,#__inventory_fake_cursor").length,
   svg:cursor?.querySelectorAll("svg").length||0,
   paths:cursor?.querySelectorAll("path").length||0,
   blue:cursor?.querySelector("svg path")?.getAttribute("fill"),
   left:cursor?.style.left,top:cursor?.style.top,
   shape:cursor?.style.clipPath,
   background:cursor?.style.background
  };
 });
 const check=state.cursors===1&&state.separateRedOverlays===0&&state.svg===1&&state.paths===2&&state.blue==="#1687FF"&&state.left==="225px"&&state.top==="144px"&&state.shape==="none";
 if(!check)throw new Error("Falha: "+JSON.stringify(state));
 const save=new URL("../work/qa-cursor-seta-azul.png", import.meta.url);
 await page.screenshot({path:decodeURIComponent(save.pathname).slice(1),fullPage:false});
 console.log("CURSOR_TEST_PASS "+JSON.stringify(state));
 console.log("SCREENSHOT "+save.pathname);
}finally{await browser.close()}