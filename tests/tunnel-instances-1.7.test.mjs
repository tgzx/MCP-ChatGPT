import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const exec = promisify(execFile);
const repo = fileURLToPath(new URL("../", import.meta.url));
const app = path.join(repo, "src", "app.mjs");
const responseBody = result => JSON.parse(result.content[0].text);

test("named stdio instances overlap, isolate state, and reconnect independently", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mcp17-stdio-"));
  const clients = [];
  t.after(async () => {
    await Promise.allSettled(clients.map(client => client.close()));
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 4 });
  });
  const settings = path.join(dir, "settings.json");
  const profiles = path.join(dir, "profiles");
  const logs = path.join(dir, "logs");
  await fs.writeFile(settings, JSON.stringify({
    profileName: "principal-fixture",
    shell: { command: process.execPath, args: ["-e"] },
    browserSecurity: { profileRoot: profiles },
    logs: { root: logs }
  }));
  const env = {
    ...process.env,
    MCP_SETTINGS_PATH: settings,
    LOCALAPPDATA: dir,
    CONTROL_PLANE_API_KEY: "fixture-tunnel-key"
  };
  async function connect(alias) {
    const client = new Client({ name: "mcp17-fixture", version: "1" });
    clients.push(client);
    await client.connect(new StdioClientTransport({
      command: process.execPath, args: [app, "--instance=" + alias], cwd: repo, env, stderr: "pipe"
    }));
    return client;
  }
  async function doctor(alias) {
    const output = await exec(process.execPath, [app, "--doctor", "--instance=" + alias], { env });
    return JSON.parse(output.stdout);
  }
  const [mainInfo, eduardInfo, mariaInfo] = await Promise.all(["", "eduard", "maria"].map(doctor));
  assert.equal(mainInfo.profileName, "principal-fixture");
  assert.equal(mainInfo.config.browserSecurity.profileRoot, profiles);
  assert.equal(mainInfo.config.logs.root, logs);
  assert.equal(mainInfo.screenshotDir, path.join(repo, "screenshots"));
  for (const info of [eduardInfo, mariaInfo]) {
    assert.equal(info.toolCount, 71);
    assert.equal(info.version, "1.7.0");
    assert.equal(info.config.browserSecurity.profileRoot, path.join(profiles, "mcp-instances", info.instanceName));
    assert.equal(info.config.logs.root, path.join(logs, "mcp-instances", info.instanceName));
  }
  assert.notEqual(eduardInfo.screenshotDir, mariaInfo.screenshotDir);

  const [eduard, maria] = await Promise.all(["eduard", "maria"].map(connect));
  assert.equal(eduard.getServerVersion().name, "eduard");
  assert.equal(maria.getServerVersion().name, "maria");

  function overlap(client, own, other) {
    const command = [
      "const fs = require('node:fs');",
      "const path = require('node:path');",
      "const file = name => path.join(" + JSON.stringify(dir) + ", name);",
      "fs.writeFileSync(file(" + JSON.stringify(own) + "), 'started');",
      "const deadline = Date.now() + 8000;",
      "const timer = setInterval(() => {",
      "  if (fs.existsSync(file(" + JSON.stringify(other) + "))) {",
      "    if (process.env.CONTROL_PLANE_API_KEY) process.exit(3);",
      "    console.log(" + JSON.stringify(own) + "); clearInterval(timer);",
      "  } else if (Date.now() > deadline) process.exit(2);",
      "}, 40);"
    ].join("\n");
    return client.callTool({ name: "ps", arguments: { command } }).then(responseBody);
  }
  const parallel = await Promise.all([overlap(eduard, "eduard-result", "maria-result"), overlap(maria, "maria-result", "eduard-result")]);
  assert.deepEqual(parallel.map(result => result.exitCode), [0, 0]);
  assert.deepEqual(parallel.map(result => result.stdout.trim()), ["eduard-result", "maria-result"]);

  const session = responseBody(await eduard.callTool({ name: "start_ps", arguments: { command: "console.log('eduard session')" } }));
  const foreignRead = await maria.callTool({ name: "read_process", arguments: { sessionId: session.sessionId } });
  assert.equal(foreignRead.isError, true);
  const listed = responseBody(await eduard.callTool({ name: "list_processes", arguments: {} }));
  assert.ok(listed.some(entry => entry.sessionId === session.sessionId));
  assert.deepEqual(responseBody(await maria.callTool({ name: "list_processes", arguments: {} })), []);

  const batchId = randomUUID();
  const batch = (client, args) => client.callTool({ name: "execute_batch", arguments: { batchId, ...args } }).then(responseBody);
  const queue = (client, name) => batch(client, { operations: [{
    id: "same-item", tool: "read_file", arguments: { targetPath: path.join(dir, name) }
  }] });
  assert.equal((await queue(eduard, "eduard-result")).ok, true);
  assert.equal((await batch(maria, { mode: "status" })).ok, false);
  await fs.writeFile(path.join(dir, "maria-result"), "maria-owned");
  assert.equal((await queue(maria, "maria-result")).ok, true);
  await maria.close();
  const reconnectMaria = await connect("maria");
  const read = client => batch(client, { mode: "read_result", itemId: "same-item", contentIndex: 0 });
  assert.equal((await read(reconnectMaria)).text, "maria-owned");
  assert.equal((await read(eduard)).text, "started");
  const third = await connect("terceiro");
  assert.equal(third.getServerVersion().name, "terceiro");
  assert.equal((await batch(third, { mode: "status" })).ok, false);
});

test("Windows launcher creates independent profiles without overwriting an existing tunnel", {
  skip: process.platform !== "win32" || !existsSync(path.join(repo, "tunnel-client.exe"))
}, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mcp17-profiles-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 4 }));
  const env = { ...process.env, APPDATA: path.join(dir, "roaming"), LOCALAPPDATA: path.join(dir, "local") };
  const generated = name => path.join(env.APPDATA, "tunnel-client", name + ".yaml");
  const run = (action, args) => exec("cmd.exe", ["/d", "/c", "tunnel-" + action + ".cmd", ...args], { cwd: repo, env });
  const idA = "tunnel_" + "g".repeat(32);
  const idB = "tunnel_" + "2".repeat(32);
  const idC = "tunnel_" + "3".repeat(32);

  await run("init", ["eduard", "-TunnelId", idA]);
  const first = await fs.readFile(generated("eduard"), "utf8");
  await assert.rejects(run("init", ["eduard", "-TunnelId", idB]), { code: 1 });
  await assert.rejects(run("init", ["duplicado", "-TunnelId", idA]), { code: 1 });
  await assert.rejects(run("init", ["CON", "-TunnelId", idB]), { code: 1 });
  await assert.rejects(run("status", ["eduard"]), { code: 1 });
  await run("init", ["maria", "-TunnelId", idB]);
  await run("init", ["-TunnelId", idC]);
  for (const [alias, id] of [["eduard", idA], ["maria", idB], ["mcp-chatgpt-full-pc-dev", idC]]) {
    const config = await fs.readFile(generated(alias), "utf8");
    assert.ok(config.includes(id));
    assert.match(config, /listen_addr: "127\.0\.0\.1:0"/);
    assert.match(config, /api_key: "env:CONTROL_PLANE_API_KEY"/);
    const instance = alias === "mcp-chatgpt-full-pc-dev" ? "" : alias;
    assert.ok(config.includes("--instance=" + instance + '"'));
  }
  assert.equal(await fs.readFile(generated("eduard"), "utf8"), first);
});
