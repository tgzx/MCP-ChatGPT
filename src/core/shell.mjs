import { runManagedShell } from "./processStore.mjs";

export async function runShellCommand(command, options = {}) {
  return runManagedShell(command, options);
}
