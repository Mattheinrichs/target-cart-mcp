import { chromium } from "patchright";
import { loadCookies, saveCookies } from "./session.js";
// Stealth script to patch common bot-detection vectors
const STEALTH_INIT_SCRIPT = `
  // Remove webdriver flag
  Object.defineProperty(navigator, 'webdriver', {
    get: () => undefined,
    configurable: true,
  });

  // Spoof plugins
  Object.defineProperty(navigator, 'plugins', {
    get: () => {
      const arr = [
        { name: 'Chrome PDF Plugin', filename: 'internal-pdf-viewer' },
        { name: 'Chrome PDF Viewer', filename: 'mhjfbmdgcfjbbpaeojofohoefgiehjai' },
        { name: 'Native Client', filename: 'internal-nacl-plugin' },
      ];
      arr.__proto__ = PluginArray.prototype;
      return arr;
    },
  });

  // Spoof languages
  Object.defineProperty(navigator, 'languages', {
    get: () => ['en-US', 'en'],
  });

  // Patch permissions query
  const origQuery = window.navigator.permissions.query;
  window.navigator.permissions.query = (parameters) =>
    parameters.name === 'notifications'
      ? Promise.resolve({ state: Notification.permission, onchange: null } as PermissionStatus)
      : origQuery(parameters);

  // Remove automation-related chrome properties
  delete (window as any).cdc_adoQpoasnfa76pfcZLmcfl_Array;
  delete (window as any).cdc_adoQpoasnfa76pfcZLmcfl_Promise;
  delete (window as any).cdc_adoQpoasnfa76pfcZLmcfl_Symbol;
`;
let browserInstance = null;
let idleCloseTimer = null;
let contextInstance = null;
export async function getBrowserContext(headless = true) {
    if (contextInstance)
        return contextInstance;
    browserInstance = await chromium.launch({
        headless,
        args: [
            "--no-sandbox",
            "--disable-blink-features=AutomationControlled",
            "--disable-dev-shm-usage",
            "--disable-infobars",
            "--window-size=1280,800",
            "--disable-gpu",
            "--disable-software-rasterizer",
            "--disable-extensions",
            "--disable-background-networking",
            "--js-flags=--max-old-space-size=384",
        ],
    });
    contextInstance = await browserInstance.newContext({
        userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        viewport: { width: 1280, height: 800 },
        locale: "en-US",
        timezoneId: "America/Chicago",
        geolocation: { latitude: 41.8781, longitude: -87.6298 }, // Chicago
        permissions: ["geolocation"],
    });
    // Restore saved cookies
    const cookies = loadCookies();
    if (cookies && cookies.length > 0) {
        await contextInstance.addCookies(cookies);
    }
    return contextInstance;
}
export async function getPage() {
    const ctx = await getBrowserContext();
    const page = await ctx.newPage();
    await page.addInitScript(STEALTH_INIT_SCRIPT);
    return page;
}
export async function saveSessionCookies() {
    if (!contextInstance)
        return;
    const cookies = await contextInstance.cookies();
    saveCookies(cookies);
}
export async function closeBrowser() {
    if (contextInstance) {
        await saveSessionCookies();
        await contextInstance.close();
        contextInstance = null;
    }
    if (browserInstance) {
        await browserInstance.close();
        browserInstance = null;
    }
}
export async function withPage(fn, headless = true) {
    // Cancel any pending idle-close — keep the browser alive for this call
    if (idleCloseTimer) { clearTimeout(idleCloseTimer); idleCloseTimer = null; }
    // If the browser/context singleton died (e.g. OOM, crash), reset it before use
    if (browserInstance && !browserInstance.isConnected()) {
        contextInstance = null;
        browserInstance = null;
    }
    let page;
    try {
        // getBrowserContext and newPage are inside try so "has been closed" errors
        // here also reset the singletons (previously these lines were before try/catch)
        const ctx = await getBrowserContext(headless);
        page = await ctx.newPage();
        await page.addInitScript(STEALTH_INIT_SCRIPT);
        const result = await fn(page);
        await saveSessionCookies();
        return result;
    }
    catch (err) {
        // Reset dead singletons so next call gets a fresh browser
        const msg = (err && err.message) ? err.message : '';
        if (msg.includes('has been closed') || msg.includes('Target closed') || msg.includes('Session closed') || msg.includes('Page crashed') || msg.includes('crashed')) {
            contextInstance = null;
            browserInstance = null;
        }
        throw err;
    }
    finally {
        if (page) { try { await page.close(); } catch (_) {} }
        // Schedule browser close after 45s of inactivity.
        // Keeps the browser warm for batch searches; frees memory when idle.
        if (idleCloseTimer) clearTimeout(idleCloseTimer);
        idleCloseTimer = setTimeout(async () => { idleCloseTimer = null; await closeBrowser(); }, 45000);
    }
}
export async function navigateToTarget(page, path = "/") {
    const url = `https://www.target.com${path}`;
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
    // Brief pause to allow JS to settle
    await page.waitForTimeout(1500);
}
//# sourceMappingURL=browser.js.map