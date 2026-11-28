import { launchHeadlessBrowser } from "./browser.mjs";
const pools = new Map();
export async function acquireScreenshotBrowser(config) {
  let pool = pools.get(config);
  if (!pool) {
    pool = { active: 0, timer: null, launch: null, closing: null };
    pools.set(config, pool);
  }
  clearTimeout(pool.timer);
  pool.active++;
  try {
    if (pool.closing) await pool.closing;
    if (!pool.launch) pool.launch = launchHeadlessBrowser(config);
    const current = pool.launch;
    const launched = await current;
    if (!launched.browser.isConnected()) {
      if (pool.launch === current) pool.launch = launchHeadlessBrowser(config);
    }
    const result = await pool.launch;
    let released = false;
    return { ...result, release: () => {
      if (released) return;
      released = true;
      pool.active--;
      if (pool.active === 0) {
        pool.timer = setTimeout(() => closeIdle(pool), config.browser?.screenshotIdleMs ?? 30000);
        pool.timer.unref();
      }
    } };
  } catch (error) {
    pool.active--;
    pool.launch = null;
    throw error;
  }
}
function closeIdle(pool, force = false) {
  if ((!force && pool.active) || !pool.launch) return;
  const launch = pool.launch;
  pool.launch = null;
  pool.closing = launch.then(({browser}) => browser.close()).catch(() => {}).finally(() => { pool.closing = null; });
  return pool.closing;
}
export async function closeScreenshotPools(force = false) {
  await Promise.all([...pools.values()].map(pool => {
    clearTimeout(pool.timer);
    return closeIdle(pool, force);
  }));
}
