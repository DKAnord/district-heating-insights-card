// Zero-dependency headless Chromium CDP QA + light/dark screenshot generator
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

const CHROME_BIN = process.env.CHROMIUM_BIN || "/usr/bin/chromium";
const ROOT_DIR = path.resolve(import.meta.dirname, "..");
const CARD_PATH = path.join(ROOT_DIR, "district-heating-insights-card.js");
const DOCS_DIR = path.join(ROOT_DIR, "docs");
fs.mkdirSync(DOCS_DIR, { recursive: true });

const cardCode = fs.readFileSync(CARD_PATH, "utf8");

function startServer() {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    res.setHeader("Connection", "close");
    if (url.pathname === "/card.js") {
      res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
      res.end(cardCode);
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
      <style id="theme"></style>
      <style>html,body{margin:0;padding:16px;font-family:system-ui,-apple-system,sans-serif;box-sizing:border-box;}*,*::before,*::after{box-sizing:inherit;}</style>
    </head><body><div id="mount" style="max-width:1080px;margin:0 auto;"></div><script src="/card.js"></script></body></html>`);
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

async function waitForPort(proc) {
  return new Promise((resolve, reject) => {
    let buf = "";
    const timer = setTimeout(() => reject(new Error("Chromium startup timeout")), 15000);
    proc.stderr.on("data", (chunk) => {
      buf += chunk.toString();
      const m = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(buf);
      if (m) {
        clearTimeout(timer);
        resolve(Number(m[1]));
      }
    });
    proc.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Chromium exited early with code ${code}: ${buf}`));
    });
  });
}

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.consoleErrors = [];
    this.pageExceptions = [];
    this.ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
      } else if (msg.method === "Runtime.consoleAPICalled" && msg.params?.type === "error") {
        this.consoleErrors.push(msg.params.args.map((a) => a.value ?? a.description ?? "").join(" "));
      } else if (msg.method === "Runtime.exceptionThrown") {
        this.pageExceptions.push(msg.params?.exceptionDetails?.text || "exception");
      }
    });
  }
  async open() {
    if (this.ws.readyState === WebSocket.OPEN) return;
    await new Promise((resolve, reject) => {
      this.ws.addEventListener("open", resolve, { once: true });
      this.ws.addEventListener("error", reject, { once: true });
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const res = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
    }
    return res.result?.value;
  }
  close() {
    try { this.ws.close(); } catch {}
  }
}

const server = await startServer();
const port = server.address().port;
const userDataDir = `/tmp/dhi-qa-${Date.now()}`;
const chrome = spawn(CHROME_BIN, [
  "--headless=new",
  "--no-sandbox",
  "--disable-gpu",
  "--disable-dev-shm-usage",
  "--remote-debugging-port=0",
  `--user-data-dir=${userDataDir}`,
  "about:blank",
], { stdio: ["ignore", "ignore", "pipe"] });

let exitCode = 0;
let cdp;
try {
  const debugPort = await waitForPort(chrome);
  const targets = await fetch(`http://127.0.0.1:${debugPort}/json/list`).then((r) => r.json());
  const page = targets.find((t) => t.type === "page");
  cdp = new CdpClient(page.webSocketDebuggerUrl);
  await cdp.open();
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");

  const renderScenario = async (dark, width, height, screenshotFile) => {
    await cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: width <= 480 });
    await cdp.send("Page.navigate", { url: `http://127.0.0.1:${port}/` });
    await cdp.eval(`Promise.race([customElements.whenDefined("district-heating-insights-card").then(() => true), new Promise((_, rej) => setTimeout(() => rej(new Error("card define timeout")), 5000))])`);
    await new Promise((r) => setTimeout(r, 100));

    const result = await cdp.eval(`(async () => {
      const dark = ${JSON.stringify(dark)};
      const themeCss = dark
        ? "body{background:#111318;color:#f1f5f9;} :root{--ha-card-background:#1c1e22;--secondary-background-color:#262b35;--primary-text-color:#f1f5f9;--secondary-text-color:#cbd5e1;--divider-color:#3a4252;--ha-card-border-color:#3a4252;}"
        : "body{background:#f4f6f9;color:#0f172a;} :root{--ha-card-background:#ffffff;--secondary-background-color:#f1f5f9;--primary-text-color:#0f172a;--secondary-text-color:#475569;--divider-color:#cbd5e1;--ha-card-border-color:#cbd5e1;}";
      document.getElementById("theme").textContent = themeCss;

      // Synthetic Open-Meteo response (never hits internet during CI/QA)
      const now = Date.now();
      const dayKey = (ago) => new Date(now - ago * 86400000).toISOString().slice(0, 10);
      const dailyTimes = [];
      const dailyTemps = [];
      for (let ago = 460; ago >= 1; ago--) {
        const dk = dayKey(ago);
        const dObj = new Date(Date.parse(dk + "T00:00:00Z"));
        const doy = Math.floor((dObj - Date.UTC(dObj.getUTCFullYear(), 0, 0)) / 86400000);
        // Realistic seasonal temperature swing (-1°C winter .. +21°C summer)
        const seasonal = 10 - 9.5 * Math.cos(((doy - 20) / 365) * 2 * Math.PI);
        const jitter = Math.sin(ago * 0.37) * 2.2;
        dailyTimes.push(dk);
        dailyTemps.push(Number((seasonal + jitter).toFixed(1)));
      }
      window.fetch = async () => ({
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({ daily: { time: dailyTimes, temperature_2m_mean: dailyTemps } }),
      });

      const monthlyEnergy = [];
      const monthlyCost = [];
      const monthlySupply = [];
      const monthlyReturn = [];
      const baseSeasonal = [1420, 1280, 1050, 620, 290, 140, 110, 120, 240, 580, 960, 1310];
      for (let m = 24; m >= 1; m--) {
        const d = new Date(now);
        d.setUTCDate(1);
        d.setUTCMonth(d.getUTCMonth() - m);
        const monthIdx = d.getUTCMonth();
        const factor = m > 12 ? 1.07 : 1.0;
        const kwh = Math.round(baseSeasonal[monthIdx] * factor);
        monthlyEnergy.push({ start: d.getTime(), change: kwh });
        monthlyCost.push({ start: d.getTime(), change: Number((kwh * 0.11).toFixed(2)) });
        monthlySupply.push({ start: d.getTime(), mean: 56.4 + (m % 3) * 0.4 });
        monthlyReturn.push({ start: d.getTime(), mean: 30.8 + (m % 2) * 0.5 });
      }
      const dailyEnergy = dailyTimes.map((dk, i) => {
        const t = dailyTemps[i];
        const yearStr = dk.slice(0, 4);
        const effFactor = yearStr < String(new Date(now).getUTCFullYear()) ? 0.99 : 1.0;
        const kwh = t >= 17
          ? Math.max(3.5, Number((4.8 + ((i % 3) - 1) * 0.35).toFixed(1)))
          : Math.max(5.0, Number(((4.8 + 2.65 * (17 - t)) * effFactor + ((i % 5) - 2) * 1.1).toFixed(1)));
        return { start: Date.parse(dk + "T00:00:00Z"), change: kwh };
      });
      const dailyCost = dailyEnergy.map((pt) => ({ start: pt.start, change: Number((pt.change * 0.11).toFixed(2)) }));
      const dailyVol = dailyEnergy.map((pt) => ({ start: pt.start, change: Number((pt.change / 33).toFixed(2)) }));

      const hourlyEnergy = [];
      const hourlyReturn = [];
      const shape = [1.4, 1.3, 1.3, 1.4, 1.6, 2.3, 3.6, 3.2, 2.5, 2.1, 1.9, 1.8, 1.9, 1.8, 1.9, 2.2, 2.7, 3.1, 3.0, 2.6, 2.2, 1.9, 1.6, 1.5];
      for (let d = 32; d >= 1; d--) {
        const baseMs = Date.parse(dayKey(d) + "T00:00:00Z");
        for (let h = 0; h < 24; h++) {
          hourlyEnergy.push({ start: baseMs + h * 3600000, change: Number((shape[h] + ((d % 3) - 1) * 0.15).toFixed(2)) });
          hourlyReturn.push({ start: baseMs + h * 3600000, mean: Number((30.2 + (shape[h] - 1.5) * 0.8).toFixed(1)) });
        }
      }

      const el = document.createElement("district-heating-insights-card");
      document.getElementById("mount").appendChild(el);
      el.setConfig({
        language: "en",
        outdoor_temp_mode: "auto",
        return_temp_target: 30,
        return_temp_limit: 40,
        hdd_base_temp: 17,
        heated_area: 145,
      });
      el.hass = {
        language: "en",
        locale: { language: "en-GB" },
        themes: { darkMode: dark },
        config: { currency: "EUR", time_zone: "UTC", latitude: 55.68, longitude: 12.57, location_name: "Home", unit_system: { temperature: "°C" } },
        states: {
          "zone.home": { attributes: { latitude: 55.68, longitude: 12.57, friendly_name: "Home" } },
          "weather.home": { state: "cloudy", attributes: { temperature: 3.4, temperature_unit: "°C", friendly_name: "Home" } },
          "sensor.district_heat_energy": { state: "8120", attributes: { unit_of_measurement: "kWh", device_class: "energy" } },
          "sensor.district_heat_supply_temp": { state: "56.4", attributes: { unit_of_measurement: "°C", device_class: "temperature" } },
          "sensor.district_heat_return_temp": { state: "29.1", attributes: { unit_of_measurement: "°C", device_class: "temperature" } },
          "sensor.district_heat_cooling_dt": { state: "27.3", attributes: { unit_of_measurement: "°C", device_class: "temperature_delta" } },
          "sensor.district_heat_volume_total": { state: "240.5", attributes: { unit_of_measurement: "m³", state_class: "total_increasing" } },
          "sensor.district_heat_power": { state: "2.8", attributes: { unit_of_measurement: "kW", device_class: "power" } },
          "sensor.district_heat_fixed_monthly": { state: "18.50", attributes: { unit_of_measurement: "EUR/month" } },
        },
        callWS: async (msg) => {
          if (msg.type === "energy/get_prefs") {
            return {
              sources: [{ resource: "heat", type: "meter", stat_energy_from: "sensor.district_heat_energy", stat_cost: "sensor.district_heat_cost", name: "District Heat" }],
              fixed_costs: [{ resource: "heat", period: "month", entity_amount: "sensor.district_heat_fixed_monthly", name: "Standing charge" }],
            };
          }
          if (msg.type === "energy/info") return { cost_sensors: {} };
          if (msg.type === "recorder/list_statistic_ids") {
            return msg.statistic_type === "sum"
              ? [
                { statistic_id: "sensor.district_heat_energy", unit_of_measurement: "kWh" },
                { statistic_id: "sensor.district_heat_volume_total", unit_of_measurement: "m³" },
              ]
              : [];
          }
          if (msg.type === "recorder/statistics_during_period") {
            if (msg.period === "month") {
              return {
                "sensor.district_heat_energy": monthlyEnergy,
                "sensor.district_heat_cost": monthlyCost,
                "sensor.district_heat_supply_temp": monthlySupply,
                "sensor.district_heat_return_temp": monthlyReturn,
              };
            }
            if (msg.period === "hour") {
              return {
                "sensor.district_heat_energy": hourlyEnergy,
                "sensor.district_heat_return_temp": hourlyReturn,
              };
            }
            return {
              "sensor.district_heat_energy": dailyEnergy,
              "sensor.district_heat_cost": dailyCost,
              "sensor.district_heat_volume_total": dailyVol,
            };
          }
          return {};
        },
      };
      await new Promise((r) => setTimeout(r, 300));
      const sr = el.shadowRoot;
      const haCard = sr.querySelector("ha-card");
      const scrollOverflow = document.documentElement.scrollWidth > window.innerWidth + 1;
      const text = haCard ? haCard.textContent : "";
      const hasAttr = Boolean(sr.querySelector('a[href="https://open-meteo.com/"]') && sr.querySelector('a[href="https://creativecommons.org/licenses/by/4.0/"]'));
      const tablistOk = Boolean(sr.querySelector('[role="tablist"][aria-label]') && sr.querySelector('[role="tabpanel"][aria-labelledby]'));
      const hasInsights = Boolean(sr.querySelector('[data-section="insights"]'));
      const hasHourlyTab = Boolean(sr.getElementById("tab-hourly"));
      const hasYearPills = sr.querySelectorAll(".yr-pill").length >= 2;

      // Test switching to 24h Rhythm tab and floating popover tooltip
      let floatTipOpened = false;
      const hrTab = sr.getElementById("tab-hourly");
      if (hrTab) {
        hrTab.click();
        await new Promise((r) => setTimeout(r, 80));
        const firstHit = sr.querySelector('#panel-right .hit[data-tip]');
        if (firstHit) {
          firstHit.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
          const ft = sr.getElementById("dhiFloatTip");
          floatTipOpened = Boolean(ft && !ft.hidden && ft.textContent);
        }
        // Switch back to Heat Signature for clean default screenshot
        const sigTab = sr.getElementById("tab-signature");
        if (sigTab) sigTab.click();
        await new Promise((r) => setTimeout(r, 80));
        const ft = sr.getElementById("dhiFloatTip");
        if (ft) ft.hidden = true;
      }

      const rect = haCard ? haCard.getBoundingClientRect() : { height: 600 };
      return {
        hasHaCard: Boolean(haCard),
        scrollOverflow,
        hasAttr,
        tablistOk,
        hasWk: text.includes("W/K"),
        hasOptimal: text.includes("Optimal"),
        hasInsights,
        hasHourlyTab,
        hasYearPills,
        floatTipOpened,
        cardHeight: Math.ceil(rect.height + 32),
      };
    })()`);

    assert.equal(result.hasHaCard, true, "must render native <ha-card>");
    assert.equal(result.scrollOverflow, false, `horizontal overflow at ${width}px (dark=${dark})`);
    assert.equal(result.hasAttr, true, "Open-Meteo CC BY 4.0 links required");
    assert.equal(result.tablistOk, true, "tablist/tabpanel ARIA required");
    assert.equal(result.hasWk, true, "expected W/K KPI in populated render");
    assert.equal(result.hasOptimal, true, "expected Optimal badge in populated render");
    assert.equal(result.hasInsights, true, "expected Insights & Trends section");
    assert.equal(result.hasHourlyTab, true, "expected adaptive 24h Rhythm tab");
    assert.equal(result.hasYearPills, true, "expected multi-year kWh/HDD pills");
    assert.equal(result.floatTipOpened, true, "expected floating tooltip popover to open on hover");

    if (screenshotFile) {
      await cdp.send("Emulation.setDeviceMetricsOverride", { width, height: Math.max(520, result.cardHeight), deviceScaleFactor: 2, mobile: false });
      await new Promise((r) => setTimeout(r, 120));
      const shot = await cdp.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
      fs.writeFileSync(path.join(DOCS_DIR, screenshotFile), Buffer.from(shot.data, "base64"));
    }
    return result;
  };

  const lightDesk = await renderScenario(false, 1120, 720, "screenshot-light.png");
  const darkDesk = await renderScenario(true, 1120, 720, "screenshot-dark.png");
  const lightMob = await renderScenario(false, 360, 800, null);
  const darkMob = await renderScenario(true, 360, 800, null);

  assert.equal(cdp.consoleErrors.length, 0, `console errors: ${cdp.consoleErrors.join("; ")}`);
  assert.equal(cdp.pageExceptions.length, 0, `page exceptions: ${cdp.pageExceptions.join("; ")}`);
  console.log("browser_qa OK:", JSON.stringify({ lightDesk, darkDesk, lightMob, darkMob }));
} catch (err) {
  exitCode = 1;
  console.error("browser_qa FAILED:", err, { consoleErrors: cdp?.consoleErrors, pageExceptions: cdp?.pageExceptions });
} finally {
  if (cdp) cdp.close();
  chrome.kill("SIGKILL");
  server.close();
  await new Promise((r) => setTimeout(r, 200));
  try {
    fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 });
  } catch (_) {}
  process.exit(exitCode);
}
