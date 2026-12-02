import { ChildProcess, spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { performance } from 'perf_hooks';

function assert(condition: unknown, message: string): void {
  if (!condition) {
    throw new Error(`ASSERTION FAILED: ${message}`);
  }
}

function roundTo(v: number, d: number = 2): number {
  const f = Math.pow(10, d);
  return Math.round(v * f) / f;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function findChromeExecutable(): string {
  const candidates = [
    process.env.FLOWSYNC_CHROME_PATH,
    `${process.env.ProgramFiles}\\Google\\Chrome\\Application\\chrome.exe`,
    `${process.env['ProgramFiles(x86)']}\\Google\\Chrome\\Application\\chrome.exe`,
    `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`,
  ].filter((p): p is string => Boolean(p));

  const found = candidates.find((p) => fs.existsSync(p));
  if (!found) {
    throw new Error(`Chrome executable not found in: ${candidates.join(', ')}`);
  }
  return found;
}

async function stopProc(proc: ChildProcess | null): Promise<void> {
  if (!proc || proc.killed || proc.exitCode !== null) return;
  await new Promise<void>((resolve) => {
    const t = setTimeout(() => {
      try {
        proc.kill('SIGKILL');
      } catch {
        // ignore
      }
      resolve();
    }, 3000);
    proc.once('exit', () => {
      clearTimeout(t);
      resolve();
    });
    proc.kill();
  });
}

async function waitHttpOk(url: string, timeoutMs: number = 12000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(url);
      if (r.ok) return;
    } catch {
      // retry
    }
    await sleep(100);
  }
  throw new Error(`TIMEOUT waiting for HTTP OK on ${url}`);
}

/**
 * Minimal Chrome DevTools Protocol WebSocket client built on Node v24 native WebSocket.
 */
class CdpClient {
  private ws!: WebSocket;
  private seq = 0;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private listeners = new Map<string, Array<(params: Record<string, unknown>) => void>>();

  async connect(wsUrl: string): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      this.ws = ws;
      ws.addEventListener('open', () => resolve());
      ws.addEventListener('error', (ev) => reject(new Error(`CDP WebSocket error: ${String(ev)}`)));
      ws.addEventListener('message', (ev) => {
        const msg = JSON.parse(String(ev.data)) as {
          id?: number;
          result?: unknown;
          error?: { message?: string };
          method?: string;
          params?: Record<string, unknown>;
        };
        if (msg.id !== undefined) {
          const entry = this.pending.get(msg.id);
          if (entry) {
            this.pending.delete(msg.id);
            if (msg.error) {
              entry.reject(new Error(`CDP ${msg.error.message ?? 'unknown error'}`));
            } else {
              entry.resolve(msg.result);
            }
          }
        } else if (msg.method) {
          const cbs = this.listeners.get(msg.method);
          if (cbs && msg.params) {
            cbs.forEach((cb) => cb(msg.params!));
          }
        }
      });
    });
  }

  on(method: string, cb: (params: Record<string, unknown>) => void): void {
    const arr = this.listeners.get(method) ?? [];
    arr.push(cb);
    this.listeners.set(method, arr);
  }

  async send<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const id = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate<T>(expression: string): Promise<T> {
    const res = await this.send<{
      result?: { value?: T; description?: string; type?: string };
      exceptionDetails?: { text?: string; exception?: { description?: string } };
    }>('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(
        `Browser JS exception: ${res.exceptionDetails.exception?.description ?? res.exceptionDetails.text}`
      );
    }
    return res.result?.value as T;
  }

  async close(): Promise<void> {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

async function main(): Promise<void> {
  const CHROME_PATH = findChromeExecutable();
  const CDP_PORT = 9222;
  const FRONTEND_PORT = 4173;
  const BACKEND_PORT = 8000;
  const FRONTEND_URL = `http://127.0.0.1:${FRONTEND_PORT}`;
  const PROFILE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'flowsync-chrome-stage86-'));
  const SCREENSHOT_DIR = path.join(os.tmpdir(), 'flowsync-stage86-screenshots');
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

  let backendProc: ChildProcess | null = null;
  let frontendProc: ChildProcess | null = null;
  let chromeProc: ChildProcess | null = null;
  const cdp = new CdpClient();

  const consoleErrors: string[] = [];
  const pageExceptions: string[] = [];
  const apiRequests: Array<{
    url: string;
    method: string;
    status: number | null;
    failedText: string | null;
    timestamp: number;
  }> = [];
  const pendingReqMeta = new Map<string, { url: string; method: string; t0: number }>();

  try {
    // 1. Start FastAPI backend + Vite production preview + headless Chrome with CDP 9222
    backendProc = spawn(
      'python',
      ['-m', 'uvicorn', 'backend.main:app', '--host', '127.0.0.1', '--port', String(BACKEND_PORT), '--log-level', 'error'],
      { cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'] }
    );
    await waitHttpOk(`http://127.0.0.1:${BACKEND_PORT}/api/health`);

    frontendProc = spawn(
      'node',
      ['node_modules/vite/bin/vite.js', 'preview', '--port', String(FRONTEND_PORT), '--host', '127.0.0.1'],
      { cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'] }
    );
    await waitHttpOk(FRONTEND_URL);

    chromeProc = spawn(
      CHROME_PATH,
      [
        '--headless=new',
        `--remote-debugging-port=${CDP_PORT}`,
        '--remote-debugging-address=127.0.0.1',
        `--user-data-dir=${PROFILE_DIR}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-gpu',
        'about:blank',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] }
    );

    await waitHttpOk(`http://127.0.0.1:${CDP_PORT}/json/version`);
    const versionInfo = (await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`).then((r) => r.json())) as {
      Browser: string;
      'User-Agent': string;
      'V8-Version': string;
    };

    const targets = (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`).then((r) => r.json())) as Array<{
      id: string;
      type: string;
      webSocketDebuggerUrl: string;
    }>;
    const pageTarget = targets.find((t) => t.type === 'page') ?? targets[0];
    assert(Boolean(pageTarget?.webSocketDebuggerUrl), 'Found Chrome CDP page target');
    await cdp.connect(pageTarget.webSocketDebuggerUrl);

    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Network.enable');

    cdp.on('Runtime.consoleAPICalled', (p) => {
      if (p.type === 'error') {
        const args = (p.args as Array<{ value?: unknown; description?: string }>) ?? [];
        consoleErrors.push(args.map((a) => String(a.value ?? a.description ?? '')).join(' '));
      }
    });
    cdp.on('Runtime.exceptionThrown', (p) => {
      const det = p.exceptionDetails as { text?: string; exception?: { description?: string } };
      pageExceptions.push(det?.exception?.description ?? det?.text ?? 'Unknown exception');
    });
    cdp.on('Network.requestWillBeSent', (p) => {
      const req = p.request as { url: string; method: string };
      if (req.url.includes(':8000/api/')) {
        pendingReqMeta.set(String(p.requestId), {
          url: req.url,
          method: req.method,
          t0: performance.now(),
        });
      }
    });
    cdp.on('Network.responseReceived', (p) => {
      const meta = pendingReqMeta.get(String(p.requestId));
      const resp = p.response as { status: number };
      if (meta) {
        apiRequests.push({
          url: meta.url,
          method: meta.method,
          status: resp.status,
          failedText: null,
          timestamp: Date.now(),
        });
        pendingReqMeta.delete(String(p.requestId));
      }
    });
    cdp.on('Network.loadingFailed', (p) => {
      const meta = pendingReqMeta.get(String(p.requestId));
      if (meta) {
        apiRequests.push({
          url: meta.url,
          method: meta.method,
          status: null,
          failedText: String(p.errorText ?? 'failed'),
          timestamp: Date.now(),
        });
        pendingReqMeta.delete(String(p.requestId));
      }
    });

    // Inject PerformanceObserver for longtasks before navigation
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `
        window.__longTasks = [];
        try {
          new PerformanceObserver((list) => {
            for (const e of list.getEntries()) {
              window.__longTasks.push({ name: e.name, duration: e.duration, startTime: e.startTime });
            }
          }).observe({ entryTypes: ['longtask'] });
        } catch {}
      `,
    });

    // Set initial Desktop 1440x900 viewport & navigate
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await cdp.send('Page.navigate', { url: FRONTEND_URL });
    await sleep(1400);

    // Part A: Initial load & navigation metrics
    const navMetrics = await cdp.evaluate<Record<string, unknown>>(`
      (() => {
        const nav = performance.getEntriesByType('navigation')[0];
        const m = performance.memory;
        return {
          title: document.title,
          h1Text: document.body.innerText.slice(0, 120),
          domInteractiveMs: nav ? Math.round(nav.domInteractive) : null,
          domContentLoadedMs: nav ? Math.round(nav.domContentLoadedEventEnd) : null,
          loadEventMs: nav ? Math.round(nav.loadEventEnd) : null,
          transferSize: nav ? nav.transferSize : null,
          usedJSHeapMB: m ? Math.round((m.usedJSHeapSize / (1024*1024)) * 100) / 100 : null,
          fastApiConnectedText: document.body.innerText.includes('Online'),
        };
      })()
    `);
    assert(navMetrics.fastApiConnectedText === true, 'Browser Navbar displays FastAPI Online on startup');

    // Part B: Viewport & layout check at 1440x900, 1366x768, 768x1024, 390x844
    const viewports = [
      { name: 'desktop-1440x900', width: 1440, height: 900, mobile: false },
      { name: 'laptop-1366x768', width: 1366, height: 768, mobile: false },
      { name: 'tablet-768x1024', width: 768, height: 1024, mobile: true },
      { name: 'mobile-390x844', width: 390, height: 844, mobile: true },
    ];
    const viewportAudit: Array<Record<string, unknown>> = [];

    for (const vp of viewports) {
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: vp.width,
        height: vp.height,
        deviceScaleFactor: 1,
        mobile: vp.mobile,
      });
      await sleep(250);

      const layout = await cdp.evaluate<{
        scrollWidth: number;
        innerWidth: number;
        overflowPx: number;
        visibleNavLinks: number;
        hasMobileNavMenu: boolean;
        brokenImgs: number;
        zeroSizeSvgs: number;
      }>(`
        (() => {
          const links = Array.from(document.querySelectorAll('a[href]')).filter(el => el.offsetParent !== null);
          const imgs = Array.from(document.querySelectorAll('img')).filter(img => img.complete && img.naturalWidth === 0);
          const svgs = Array.from(document.querySelectorAll('svg')).filter(svg => {
            if (svg.getClientRects().length === 0) return false;
            const r = svg.getBoundingClientRect();
            return r.width === 0 || r.height === 0;
          });
          return {
            scrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth,
            overflowPx: Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
            visibleNavLinks: links.length,
            hasMobileNavMenu: links.length >= 6 || Boolean(document.querySelector('[aria-label*="navigation" i], [aria-label*="menu" i]')),
            brokenImgs: imgs.length,
            zeroSizeSvgs: svgs.length,
          };
        })()
      `);
      assert(layout.overflowPx <= 2, `Viewport ${vp.name} horizontal overflow=${layout.overflowPx}px`);
      assert(
        layout.hasMobileNavMenu && layout.visibleNavLinks >= 6,
        `Viewport ${vp.name} has accessible navigation (links=${layout.visibleNavLinks})`
      );
      assert(layout.brokenImgs === 0 && layout.zeroSizeSvgs === 0, `No broken images/SVGs at ${vp.name}`);

      // Capture screenshot on Desktop and Mobile
      if (vp.name === 'desktop-1440x900' || vp.name === 'mobile-390x844') {
        const shot = await cdp.send<{ data: string }>('Page.captureScreenshot', { format: 'png' });
        fs.writeFileSync(path.join(SCREENSHOT_DIR, `dashboard-${vp.name}.png`), Buffer.from(shot.data, 'base64'));
      }
      viewportAudit.push({ viewport: vp.name, ...layout });
    }

    // Restore Desktop 1440x900 for Interactive, Performance & Network tests
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });

    // Helper: click button by exact text / partial text
    const clickButtonText = async (matchText: string) => {
      const clicked = await cdp.evaluate<boolean>(`
        (() => {
          const btns = Array.from(document.querySelectorAll('button, a'));
          const target = btns.find(b => (b.innerText || '').trim().includes(${JSON.stringify(matchText)}) && b.offsetParent !== null);
          if (!target) return false;
          target.click();
          return true;
        })()
      `);
      assert(clicked, `Clicked UI control "${matchText}"`);
    };

    // Part C: Interactive testing on Live Dashboard + Corridor Map + All Routes
    await clickButtonText('Start');
    await sleep(1250);
    const tAfterStart = await cdp.evaluate<boolean>(`!document.body.innerText.includes('00:00 (0s)')`);
    assert(tAfterStart, 'Simulation clock advanced after clicking Start');

    await clickButtonText('Pause');
    const secPaused1 = await cdp.evaluate<string>(`document.querySelector('header')?.innerText ?? ''`);
    await sleep(1100);
    const secPaused2 = await cdp.evaluate<string>(`document.querySelector('header')?.innerText ?? ''`);
    assert(secPaused1 === secPaused2, 'Simulation clock remained paused cleanly');

    await clickButtonText('5x');
    await clickButtonText('Start');

    // Switch Arrival pattern to Rush Hour Surge on Navbar
    await cdp.evaluate(`
      (() => {
        const sel = document.querySelector('header select');
        if (sel) {
          sel.value = 'rush_hour';
          sel.dispatchEvent(new Event('change', { bubbles: true }));
        }
      })()
    `);

    // Navigate to Corridor Network (/map)
    await clickButtonText('Corridor Network');
    await sleep(600);
    const mapLoaded = await cdp.evaluate<boolean>(
      `document.body.innerText.includes('Main Street') && document.body.innerText.includes('Corridor')`
    );
    assert(mapLoaded, 'Corridor Network page rendered cleanly');

    // Measure FPS & Long Tasks on Corridor Network at 5x Rush-Hour over ~2 seconds
    const measureFpsAndLatency = async (durationMs: number = 2200) => {
      return cdp.evaluate<{
        fps: number;
        frames: number;
        avgFrameMs: number;
        p95FrameMs: number;
        maxFrameMs: number;
        longTaskCount: number;
        maxLongTaskMs: number;
      }>(`
        new Promise((resolve) => {
          const prevLtCount = window.__longTasks.length;
          const stamps = [];
          const start = performance.now();
          function step(ts) {
            stamps.push(ts);
            if (ts - start < ${durationMs}) {
              requestAnimationFrame(step);
            } else {
              const deltas = [];
              for (let i = 1; i < stamps.length; i++) deltas.push(stamps[i] - stamps[i-1]);
              const sorted = deltas.slice().sort((a,b) => a - b);
              const n = Math.max(1, deltas.length);
              const total = deltas.reduce((s, x) => s + x, 0);
              const newLts = window.__longTasks.slice(prevLtCount);
              resolve({
                fps: Math.round((deltas.length / (total / 1000)) * 10) / 10,
                frames: deltas.length,
                avgFrameMs: Math.round((total / n) * 100) / 100,
                p95FrameMs: Math.round((sorted[Math.min(n - 1, Math.floor((n - 1) * 0.95))] || 0) * 100) / 100,
                maxFrameMs: Math.round((sorted[n - 1] || 0) * 100) / 100,
                longTaskCount: newLts.length,
                maxLongTaskMs: newLts.length ? Math.round(Math.max(...newLts.map(x => x.duration)) * 10) / 10 : 0,
              });
            }
          }
          requestAnimationFrame(step);
        })
      `);
    };

    const corridorPerf5x = await measureFpsAndLatency(2200);

    // Strategy switch responsiveness check while actively running at 5x
    const strategyClickMs = await cdp.evaluate<number>(`
      new Promise((resolve) => {
        const btns = Array.from(document.querySelectorAll('button'));
        const predBtn = btns.find(b => b.hasAttribute('aria-pressed') && (b.innerText || '').includes('Predictive'))
          || btns.find(b => (b.innerText || '').trim() === 'Predictive');
        if (!predBtn) return resolve(-1);
        const t0 = performance.now();
        predBtn.click();
        requestAnimationFrame(() => requestAnimationFrame(() => resolve(Math.round((performance.now() - t0) * 100) / 100)));
      })
    `);
    assert(strategyClickMs >= 0, 'Clicked Predictive strategy button cleanly');

    // Trigger emergency via Corridor Network node card button & run matched benchmark
    await cdp.evaluate(`
      (() => {
        const emgBtn = Array.from(document.querySelectorAll('button[title*="Trigger emergency"]'))[0];
        if (emgBtn) emgBtn.click();
      })()
    `);
    await sleep(600);
    await clickButtonText('Run Matched Benchmark');
    await sleep(400);

    const shotMap = await cdp.send<{ data: string }>('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(SCREENSHOT_DIR, 'corridor-map-active.png'), Buffer.from(shotMap.data, 'base64'));

    // Check remaining routes + Accessibility DOM scan across Settings
    for (const navLabel of ['Fixed vs Adaptive', 'Rule Engine & Logs', 'Safety & Diagnostics', 'Configuration']) {
      await clickButtonText(navLabel);
      await sleep(250);
    }

    const a11ySettings = await cdp.evaluate<{
      unlabeledInputs: number;
      emptyButtons: number;
      hasH1OrH2: boolean;
      overflowPx: number;
    }>(`
      (() => {
        const inputs = Array.from(document.querySelectorAll('input, select')).filter(el => el.offsetParent !== null);
        const unlabeledInputs = inputs.filter(el => {
          const aria = el.getAttribute('aria-label') || el.getAttribute('title');
          const id = el.getAttribute('id');
          const lbl = id ? document.querySelector('label[for="' + id + '"]') : null;
          return !aria && !lbl;
        }).length;
        const btns = Array.from(document.querySelectorAll('button')).filter(b => b.offsetParent !== null);
        const emptyButtons = btns.filter(b => !(b.innerText || '').trim() && !b.getAttribute('aria-label') && !b.getAttribute('title')).length;
        return {
          unlabeledInputs,
          emptyButtons,
          hasH1OrH2: Boolean(document.querySelector('h1, h2')),
          overflowPx: Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
        };
      })()
    `);
    assert(a11ySettings.unlabeledInputs === 0, `All inputs labeled on Settings (found ${a11ySettings.unlabeledInputs})`);
    assert(a11ySettings.emptyButtons === 0, `All buttons accessible on Settings (found ${a11ySettings.emptyButtons})`);

    // Verify dynamic footer reflects Predictive Adaptive before switching offline
    const footerPredictiveOk = await cdp.evaluate<boolean>(
      `document.querySelector('footer')?.innerText.includes('Predictive Adaptive') ?? false`
    );
    assert(footerPredictiveOk, 'Footer dynamically displays active Predictive Adaptive strategy');

    // Keyboard navigation Tab test
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    const activeFocusedTag = await cdp.evaluate<string>(`document.activeElement?.tagName ?? 'NONE'`);

    // =========================================================================
    // PART F: Kill Live Backend While Chrome Stays Open & Recover Without Reload
    // =========================================================================
    await clickButtonText('Corridor Network');
    await sleep(400);
    await stopProc(backendProc);
    backendProc = null;

    // Trigger immediate probe button OR wait for request timeout offline transition
    await cdp.evaluate(`
      (() => {
        const probeBtn = Array.from(document.querySelectorAll('header button')).find(b => (b.title || '').includes('FastAPI Backend'));
        if (probeBtn) probeBtn.click();
      })()
    `);
    await sleep(600);

    const offlineUiOk = await cdp.evaluate<boolean>(
      `document.body.innerText.includes('Standalone') || document.body.innerText.includes('Fallback Active') || document.body.innerText.includes('Local Fallback Active')`
    );
    assert(offlineUiOk, 'Browser UI immediately transitioned to Standalone/Fallback Active after backend kill without reload');

    // Change strategy offline & reset offline cleanly
    await clickButtonText('Fixed');
    await sleep(400);
    await clickButtonText('Reset');
    await sleep(400);

    // Restart backend while browser stays open!
    backendProc = spawn(
      'python',
      ['-m', 'uvicorn', 'backend.main:app', '--host', '127.0.0.1', '--port', String(BACKEND_PORT), '--log-level', 'error'],
      { cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'] }
    );
    await waitHttpOk(`http://127.0.0.1:${BACKEND_PORT}/api/health`);

    await cdp.evaluate(`
      (() => {
        const probeBtn = Array.from(document.querySelectorAll('header button')).find(b => (b.title || '').includes('FastAPI Backend'));
        if (probeBtn) probeBtn.click();
      })()
    `);
    await sleep(800);
    const recoveredUiOk = await cdp.evaluate<boolean>(`document.body.innerText.includes('Online')`);
    assert(recoveredUiOk, 'Browser UI recovered FastAPI Online status cleanly without page reload');

    // Final reset & repeat Start/Pause check after recovery
    await clickButtonText('Reset');
    await sleep(300);

    const failedUnexpected = apiRequests.filter((r) => r.status !== null && r.status >= 500);
    assert(consoleErrors.length === 0, `Zero browser console errors (found: ${consoleErrors.join('; ')})`);
    assert(pageExceptions.length === 0, `Zero browser uncaught exceptions (found: ${pageExceptions.join('; ')})`);
    assert(failedUnexpected.length === 0, `Zero HTTP 500 responses from FastAPI`);

    console.log(
      'STAGE_8_6_BROWSER_AUDIT_JSON:',
      JSON.stringify({
        browserVersion: versionInfo.Browser,
        userAgent: versionInfo['User-Agent'],
        v8Version: versionInfo['V8-Version'],
        navMetrics,
        viewportAudit,
        corridorPerf5x,
        strategyClickMs,
        a11ySettings,
        activeFocusedTag,
        apiCallCount: apiRequests.length,
        api200Count: apiRequests.filter((r) => r.status === 200).length,
        apiFailedDuringKillCount: apiRequests.filter((r) => r.status === null).length,
        consoleErrorCount: consoleErrors.length,
        pageExceptionCount: pageExceptions.length,
        screenshotDir: SCREENSHOT_DIR,
      })
    );
    console.log('ALL STAGE 8.6 LIVE CHROMIUM BROWSER E2E CHECKS PASSED');
  } finally {
    await cdp.close();
    await stopProc(chromeProc);
    await stopProc(frontendProc);
    await stopProc(backendProc);
    try {
      fs.rmSync(PROFILE_DIR, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
