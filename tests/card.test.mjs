import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const cardPath = path.resolve(import.meta.dirname, "..", "district-heating-insights-card.js");
const src = fs.readFileSync(cardPath, "utf8");

function makeElement(tag = "div") {
  const attrs = new Map();
  const listeners = new Map();
  const children = [];
  const el = {
    tagName: tag.toUpperCase(),
    id: "",
    dataset: {},
    value: "",
    textContent: "",
    hidden: false,
    children,
    isConnected: true,
    classList: { add() {}, remove() {}, toggle() {} },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    removeAttribute(k) { attrs.delete(k); },
    hasAttribute(k) { return attrs.has(k); },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    toggleAttribute(k, force) {
      const next = force === undefined ? !attrs.has(k) : Boolean(force);
      if (next) attrs.set(k, ""); else attrs.delete(k);
      return next;
    },
    appendChild(child) { children.push(child); return child; },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatchEvent(ev) {
      for (const fn of listeners.get(ev.type) || []) fn(ev);
      return true;
    },
    focus() {},
    closest() { return null; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    attachShadow() {
      const byId = new Map();
      const getById = (id) => {
        if (!byId.has(id)) {
          const e = makeElement(id.startsWith("dhi") && id !== "dhiRoot" && id !== "dhiFormHost" && id !== "dhiWarn" && id !== "dhiPrivacy" ? "datalist" : "div");
          e.id = id;
          byId.set(id, e);
        }
        return byId.get(id);
      };
      const root = {
        _html: "",
        activeElement: null,
        get innerHTML() { return this._html; },
        set innerHTML(v) { this._html = String(v); },
        getElementById: getById,
        querySelector() { return null; },
        querySelectorAll(sel) {
          if (sel === "[data-key]") return [];
          return [];
        },
      };
      this.shadowRoot = root;
      return root;
    },
  };
  return el;
}

class FakeHTMLElement {
  constructor() {
    Object.assign(this, makeElement("custom"));
  }
}

let fetchCalls = [];
let fetchHandler = async () => ({ ok: false, status: 500, headers: { get: () => null }, json: async () => ({}) });
const sessionStore = new Map();
const fakeSessionStorage = {
  get length() { return sessionStore.size; },
  key: (i) => [...sessionStore.keys()][i] ?? null,
  getItem: (k) => (sessionStore.has(k) ? sessionStore.get(k) : null),
  setItem: (k, v) => sessionStore.set(String(k), String(v)),
  removeItem: (k) => sessionStore.delete(String(k)),
};
class FakeAbortController {
  constructor() {
    this.signal = { aborted: false };
    this.aborted = false;
  }
  abort() {
    this.aborted = true;
    this.signal.aborted = true;
  }
}

const registry = new Map();
const whenDefinedWaiters = new Map();
const win = { customCards: [], dispatchEvent() {} };
const ctx = {
  HTMLElement: FakeHTMLElement,
  CustomEvent: class { constructor(type, init = {}) { this.type = type; this.detail = init.detail; this.bubbles = Boolean(init.bubbles); this.composed = Boolean(init.composed); } },
  AbortController: FakeAbortController,
  fetch: (url, init) => {
    fetchCalls.push({
      url: String(url),
      hasSignal: Boolean(init && init.signal),
      referrerPolicy: init?.referrerPolicy,
      credentials: init?.credentials,
      mode: init?.mode,
    });
    return fetchHandler(String(url), init);
  },
  sessionStorage: fakeSessionStorage,
  setTimeout,
  clearTimeout,
  encodeURIComponent,
  customElements: {
    get: (name) => registry.get(name),
    define: (name, cls) => {
      registry.set(name, cls);
      for (const resolve of whenDefinedWaiters.get(name) || []) resolve(cls);
      whenDefinedWaiters.delete(name);
    },
    whenDefined: (name) => registry.has(name)
      ? Promise.resolve(registry.get(name))
      : new Promise((resolve) => {
          if (!whenDefinedWaiters.has(name)) whenDefinedWaiters.set(name, []);
          whenDefinedWaiters.get(name).push(resolve);
        }),
  },
  document: {
    createElement: (tag) => {
      const Cls = registry.get(tag);
      return Cls ? new Cls() : makeElement(tag);
    },
  },
  window: win,
  history: { pushState() {} },
  location: { pathname: "/" },
  Intl,
  Date,
  Math,
  Number,
  String,
  Array,
  Object,
  Map,
  Set,
  JSON,
  Promise,
  RegExp,
  console,
  parseFloat,
};
vm.runInNewContext(src, ctx, { filename: "district-heating-insights-card.js" });

const Card = registry.get("district-heating-insights-card");
const Editor = registry.get("district-heating-insights-card-editor");
assert.ok(Card && Editor, "both custom elements registered");
assert.equal(win.customCards.length, 1);
assert.equal(win.customCards[0].type, "district-heating-insights-card");
assert.equal(win.customCards[0].name, "District Heating Insights");
assert.ok(win.customCards[0].documentationURL.startsWith("https://github.com/"));

const H = Card.helpers;
assert.equal(H.VERSION, "0.4.0");
assert.equal(H.DEFAULT_CONFIG.outdoor_temp_mode, "local_only", "default must be local_only");

const getHtml = (el) => (el._rootEl?.innerHTML ?? el.shadowRoot?.innerHTML ?? "");

// 1) Unit conversions, escaping, path validation, prototype guards
assert.equal(H.convertEnergy(1000, "kWh"), 1000);
assert.equal(H.convertEnergy(1000, "MWh"), 1);
assert.equal(H.convertEnergy(1000, "GJ"), 3.6);
assert.equal(H.convertEnergy(1000, "MJ"), 3600);
assert.equal(Math.round(H.convertEnergy(1000, "therm") * 100) / 100, 34.12);
assert.equal(Math.round(H.fromCelsius(0, "°F", false)), 32);
assert.equal(Math.round(H.fromCelsius(10, "°F", true)), 18);
assert.equal(H.toCelsius(32, "f", false), 0);
assert.equal(Math.round(H.toCelsius(300, "k", false) * 100) / 100, 26.85);
assert.equal(H.esc('<img src=x onerror="alert(1)">'), "&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
assert.equal(H.isSafePath("/energy/heat"), true);
assert.equal(H.isSafePath("//evil.example"), false);
assert.equal(H.isSafePath("/\\evil.example"), false);
assert.equal(H.isSafePath("javascript:alert(1)"), false);
assert.equal(H.resolveLang("constructor", "en"), "en");
assert.equal(H.convertEnergy(100, "toString"), 100);
assert.equal(H.annualizeFixedCosts([{ resource: "heat", period: "constructor", number_amount: 100 }], {}).count, 0);

// 2) Timestamp normalization (epoch ms, epoch s, ISO string)
assert.equal(H.toMs(1797462000000), 1797462000000);
assert.equal(H.toMs(1797462000), 1797462000000);
assert.equal(H.toMs("2026-12-01T00:00:00Z"), Date.UTC(2026, 11, 1));
assert.equal(H.fmtDateKey(Date.UTC(2026, 11, 1, 12, 0), "Europe/Copenhagen", "day"), "2026-12-01");
assert.equal(H.fmtDateKey(Date.UTC(2026, 11, 1, 12, 0), "Europe/Copenhagen", "month"), "2026-12");

// 3) Fixed cost annualization (day / week / month / quarter / year + skippedCount)
const fcRes = H.annualizeFixedCosts(
  [
    { resource: "heat", period: "month", number_amount: null, entity_amount: "sensor.m_fee" },
    { resource: "heat", period: "day", number_amount: 1.5, entity_amount: null },
    { resource: "heat", period: "week", number_amount: 10, entity_amount: null },
    { resource: "heat", period: "quarter", number_amount: 100, entity_amount: null },
    { resource: "heat", period: "year", number_amount: 200, entity_amount: null },
    { resource: "heat", period: "month", number_amount: null, entity_amount: "sensor.missing_fee" },
    { resource: "electricity", period: "year", number_amount: 999, entity_amount: null },
  ],
  { "sensor.m_fee": { state: "100" }, "sensor.missing_fee": { state: "unavailable" } }
);
assert.equal(fcRes.count, 5);
assert.equal(fcRes.skippedCount, 1);
assert.equal(fcRes.annual, 1200 + 547.5 + 520 + 400 + 200);

// 4) Trailing zero + partial current day exclusion
const todayUtcKey = new Date().toISOString().slice(0, 10);
const yestUtcKey = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
const merged = H.mergeStatSeries(
  {
    "heat:a": [
      { start: Date.parse(`${yestUtcKey}T00:00:00Z`), change: 40 },
      { start: Date.parse(`${todayUtcKey}T00:00:00Z`), change: 2.5 },
    ],
    "heat:cost_a": [{ start: Date.parse(`${yestUtcKey}T00:00:00Z`), change: 28 }],
    "sensor.t_out": [{ start: Date.parse(`${yestUtcKey}T00:00:00Z`), mean: 4 }],
  },
  ["heat:a", "heat:a"], // duplicate IDs must not double-count
  ["heat:cost_a"],
  "sensor.t_out",
  "UTC",
  "day"
);
const trimmed = H.trimTrailingZeroDays(merged, "UTC");
assert.equal(trimmed.length, 1, "partial current day must be dropped");
assert.equal(trimmed[0].kwh, 40, "duplicate energyIds must not double-count");
assert.equal(trimmed[0].cost, 28);
assert.equal(trimmed[0].temp, 4);

// 5) OLS Energy Signature (W/K + narrow-temp guard + summer DHW visible when unreliable)
const synthetic = [];
for (let i = 0; i < 20; i++) {
  const temp = -2 + i * 0.8;
  synthetic.push({ key: `2026-11-${String(i + 1).padStart(2, "0")}`, kwh: 50 - 2.4 * temp, temp });
}
for (let i = 0; i < 4; i++) {
  synthetic.push({ key: `2026-07-0${i + 1}`, kwh: 6.5, temp: 20 + i });
}
const sig = H.computeEnergySignature(synthetic, 17);
assert.equal(sig.reliable, true);
assert.equal(Math.round(sig.heatLossWPerK), 100);
assert.equal(sig.dhwBaseloadKwhDay, 6.5);

const narrow = Array.from({ length: 15 }, (_, i) => ({ key: `2026-11-${i + 1}`, kwh: 40 - 0.5 * i, temp: 5 + i * 0.02 }));
assert.equal(H.computeEnergySignature(narrow, 17).reliable, false);
assert.equal(H.computeEnergySignature(narrow, 17).reason, "narrow_temp_range");

const summerOnly = [
  { key: "2026-07-01", kwh: 5, temp: 21 },
  { key: "2026-07-02", kwh: 6, temp: 22 },
  { key: "2026-07-03", kwh: 7, temp: 23 },
];
const sigSummer = H.computeEnergySignature(summerOnly, 17);
assert.equal(sigSummer.reliable, false);
assert.equal(sigSummer.dhwBaseloadKwhDay, 6, "DHW baseload shown in summer even when unreliable");

// 6) Calendar-based weather normalization
const normRows = [];
for (let i = 0; i < 30; i++) {
  const d = new Date(Date.UTC(2026, 9, 1 + i)).toISOString().slice(0, 10);
  normRows.push({ key: d, kwh: 20, temp: 7 });
}
for (let i = 0; i < 30; i++) {
  const d = new Date(Date.UTC(2026, 9, 31 + i)).toISOString().slice(0, 10);
  normRows.push({ key: d, kwh: 22, temp: 7 });
}
const norm = H.computeWeatherNorm(normRows, 17);
assert.equal(Math.round(norm.recent.kwhPerHdd * 100) / 100, 2.2);
assert.equal(Math.round(norm.deltaPct * 10) / 10, 10);

// Sparse weekly data must NOT compare 30 vs 10 arbitrary index items
const sparse = Array.from({ length: 10 }, (_, i) => ({
  key: new Date(Date.UTC(2026, 0, 1 + i * 7)).toISOString().slice(0, 10),
  kwh: 100,
  temp: 5,
}));
assert.equal(H.computeWeatherNorm(sparse, 17).deltaPct, null);

// 7) Forecast: zero summer months kept, no NaN on all-current, implied unit price for partial cost, fixedOnly
const zeroSummer = Array.from({ length: 12 }, (_, i) => ({
  key: `2025-${String(i + 1).padStart(2, "0")}`,
  kwh: i === 6 || i === 7 ? 0 : 1000,
  cost: i === 6 || i === 7 ? 0 : 100,
}));
assert.equal(H.computeForecast(zeroSummer, 0, "UTC").energyKwh, 10000);

const nowYm = H.fmtDateKey(Date.now(), "UTC", "month");
const nextYm = H.fmtDateKey(Date.now() + 40 * 86400000, "UTC", "month");
const futureOnly = [{ key: nowYm, kwh: 100 }, { key: nextYm, kwh: 200 }];
const fcNone = H.computeForecast(futureOnly, 500, "UTC");
assert.equal(fcNone.energyKwh, null);
assert.equal(fcNone.fixedOnly, true);
assert.ok(!Number.isNaN(fcNone.energyKwh));

// Implied unit price: 1000 kWh cost 100 (=0.10/kWh) while total 12 mo is 10000 kWh -> 1000 (not 1200!)
const partialCost = Array.from({ length: 12 }, (_, i) => ({
  key: `2025-${String(i + 1).padStart(2, "0")}`,
  kwh: i < 2 ? 2000 : 600, // total 10,000 kWh
  cost: i < 2 ? 200 : null, // 0.10/kWh during winter
}));
assert.equal(Math.round(H.computeForecast(partialCost, 0, "UTC").variableCost), 1000);

// 8) Cooling: worst-status wins + °F threshold conversion
const cool = H.evaluateCooling(
  { supply_temp_entity: "sensor.t1", return_temp_entity: "sensor.t2", return_temp_target: 86, return_temp_limit: 104, min_cooling_dt: 40 },
  {
    "sensor.t1": { state: "130", attributes: { unit_of_measurement: "°F" } },
    "sensor.t2": { state: "80", attributes: { unit_of_measurement: "°F" } }, // ΔT 50 °F >= 40 °F, return 80 °F <= 86 °F -> optimal
  },
  [],
  {},
  "°F"
);
assert.equal(cool.status, "optimal");
const coolBadDt = H.evaluateCooling(
  { supply_temp_entity: "sensor.t1", return_temp_entity: "sensor.t2", return_temp_target: 30, return_temp_limit: 40, min_cooling_dt: 35 },
  {
    "sensor.t1": { state: "50", attributes: { unit_of_measurement: "°C" } },
    "sensor.t2": { state: "29", attributes: { unit_of_measurement: "°C" } }, // ret optimal, ΔT 21 < 35 -> high_return wins
  },
  [],
  {},
  "°C"
);
assert.equal(coolBadDt.status, "high_return");

// 9) Outdoor classifier: synthetic real-world scenarios + Netatmo/Ecowitt/DE/NL/NO/SV/FI/PL
const sensorCases = [
  ["sensor.sunroom_temperature", "approximate"],
  ["sensor.living_room_temperature", "exclude"],
  ["sensor.bedroom_temperature", "exclude"],
  ["sensor.ev_car_exterior_temperature", "approximate"],
  ["sensor.ev_car_interior_temperature", "exclude"],
  ["sensor.wallbox_temperature_internal", "exclude"],
  ["sensor.generic_room_temp_sensor", "exclude"],
  ["sensor.system_monitor_processor_temperature", "exclude"],
  ["sensor.car_outside_temperature", "approximate"],
  ["sensor.car_inside_temperature", "exclude"],
  ["sensor.10_0_0_10_core_0_temperature", "exclude"],
  ["sensor.10_0_0_10_package_id_0_temperature", "exclude"],
  ["sensor.10_0_0_10_acpitz_0_temperature", "exclude"],
  ["sensor.mobile_phone_battery_temperature", "exclude"],
  ["sensor.heat_meter_return_temperature", "exclude"],
  ["sensor.heat_meter_forward_temperature", "exclude"],
  ["sensor.example_street_1_max_ambient_temperature", "exclude"],
  ["sensor.example_street_1_min_water_temperature", "exclude"],
  ["sensor.netatmo_basestation_temperature", "exclude"],
  ["sensor.netatmo_wohnzimmer_temperatur", "exclude"],
  ["sensor.ecowitt_woonkamer_temperatuur", "exclude"],
  ["sensor.garden_weather_station_dewpoint", "exclude"],
  ["sensor.netatmo_outdoor_temperature", "dedicated"],
  ["sensor.garden_temperature", "dedicated"],
  ["sensor.aussentemperatur", "dedicated"],
  ["sensor.balkontemperatur", "dedicated"],
  ["sensor.tuintemperatuur", "dedicated"],
  ["sensor.utendors_temperatur", "dedicated"],
  ["sensor.utegivare_temperatur", "dedicated"],
  ["sensor.ulkolampotila", "dedicated"],
  ["sensor.temperatura_zewnetrzna", "dedicated"],
  ["sensor.auto_buitentemperatuur", "approximate"],
  ["sensor.kfz_aussentemperatur", "approximate"],
  ["sensor.orangeri_temperatur", "approximate"],
  ["sensor.serre_temperatuur", "approximate"],
];
for (const [sid, expected] of sensorCases) {
  const res = H.classifyOutdoorCandidate(sid, {}, {}, { statistic_id: sid, unit_class: "temperature" });
  assert.equal(res.tier, expected, `expected ${sid} -> ${expected}, got ${res.tier} (score=${res.score})`);
}

// 10) Location resolver rejects moving person.* / device_tracker.*
const locNoTracker = H.resolveLocationAndWeather(
  { location_entity: "person.alex" },
  {
    config: { latitude: 51.5074, longitude: -0.1278, location_name: "London" },
    states: {
      "person.alex": { attributes: { latitude: 48.8566, longitude: 2.3522, friendly_name: "Alex" } },
      "device_tracker.phone": { attributes: { latitude: 40.7128, longitude: -74.006, friendly_name: "Phone" } },
    },
  }
);
assert.equal(locNoTracker.location.sourceEid, "hass.config");
assert.equal(locNoTracker.location.lat, 51.51);
assert.equal(locNoTracker.location.lon, -0.13);

// 11) Hydronic auto-discovery: DE/NL + delta exclusion + per-source isolation + max/peak exclusion
const deStates = {
  "sensor.fernwaerme_energie": { state: "4500", attributes: { unit_of_measurement: "kWh" } },
  "sensor.fernwaerme_vorlauftemperatur": { state: "65.0", attributes: { device_class: "temperature", unit_of_measurement: "°C" } },
  "sensor.fernwaerme_rucklauftemperatur": { state: "31.0", attributes: { device_class: "temperature", unit_of_measurement: "°C" } },
  "sensor.fernwaerme_temperaturdifferenz": { state: "34.0", attributes: { device_class: "temperature_delta", unit_of_measurement: "°C" } },
  "sensor.fernwaerme_durchfluss": { state: "0.25", attributes: { unit_of_measurement: "m³/h" } },
  "sensor.fernwaerme_max_leistung": { state: "12.0", attributes: { device_class: "power", unit_of_measurement: "kW" } },
  "sensor.fernwaerme_heizleistung": { state: "4.1", attributes: { device_class: "power", unit_of_measurement: "kW" } },
};
const deDisc = H.discoverHydronicEntities({}, [{ stat_energy_from: "sensor.fernwaerme_energie" }], deStates, {});
assert.equal(deDisc.supplyEid, "sensor.fernwaerme_vorlauftemperatur");
assert.equal(deDisc.returnEid, "sensor.fernwaerme_rucklauftemperatur");
assert.equal(deDisc.coolingEid, "sensor.fernwaerme_temperaturdifferenz");
assert.equal(deDisc.volumeEid, "sensor.fernwaerme_durchfluss");
assert.equal(deDisc.powerEid, "sensor.fernwaerme_heizleistung", "max_leistung must be excluded");

const nlStates = {
  "sensor.stadsverwarming_verbruik": { state: "12", attributes: { unit_of_measurement: "GJ" } },
  "sensor.stadsverwarming_aanvoertemperatuur": { state: "68", attributes: { device_class: "temperature", unit_of_measurement: "°C" } },
  "sensor.stadsverwarming_retourtemperatuur": { state: "32", attributes: { device_class: "temperature", unit_of_measurement: "°C" } },
  "sensor.stadsverwarming_afkoeling": { state: "36", attributes: { device_class: "temperature_delta", unit_of_measurement: "°C" } },
  "sensor.stadsverwarming_debiet": { state: "0.2", attributes: { unit_of_measurement: "m³/h" } },
};
const nlDisc = H.discoverHydronicEntities({}, [{ stat_energy_from: "sensor.stadsverwarming_verbruik" }], nlStates, {});
assert.equal(nlDisc.supplyEid, "sensor.stadsverwarming_aanvoertemperatuur");
assert.equal(nlDisc.returnEid, "sensor.stadsverwarming_retourtemperatuur");
assert.equal(nlDisc.coolingEid, "sensor.stadsverwarming_afkoeling");
assert.equal(nlDisc.volumeEid, "sensor.stadsverwarming_debiet");

// Multi-source isolation: never pair meter A supply with meter B return
const multiStates = {
  "sensor.meter_a_energy": { state: "100", attributes: { unit_of_measurement: "kWh" } },
  "sensor.meter_a_supply_temp": { state: "65", attributes: { device_class: "temperature", unit_of_measurement: "°C" } },
  "sensor.meter_b_energy": { state: "200", attributes: { unit_of_measurement: "kWh" } },
  "sensor.meter_b_return_temp": { state: "28", attributes: { device_class: "temperature", unit_of_measurement: "°C" } },
};
const multiDisc = H.discoverHydronicEntities({}, [{ stat_energy_from: "sensor.meter_a_energy" }, { stat_energy_from: "sensor.meter_b_energy" }], multiStates, {});
assert.equal(multiDisc.supplyEid, "sensor.meter_a_supply_temp");
assert.equal(multiDisc.returnEid, null, "must not mix meter B return with meter A supply");

// 12) Open-Meteo hardening: default local_only = 0 fetches, opt-in sends no-referrer + CC BY 4.0, archive survives forecast failure
const recentDayKey = (daysAgo) => new Date(Date.now() - daysAgo * 86400000).toISOString().slice(0, 10);
const recentSeries = Array.from({ length: 20 }, (_, i) => {
  const key = recentDayKey(21 - i);
  const temp = -2 + i * 0.8;
  return { key, start: Date.parse(`${key}T00:00:00Z`), kwh: 50 - 2.4 * temp, temp };
});

H.clearOpenMeteoCache();
fetchCalls = [];
const cardDefaultLocal = new Card();
cardDefaultLocal.setConfig({ language: "en" });
cardDefaultLocal.hass = {
  language: "en",
  config: { latitude: 55.6761, longitude: 12.5683, location_name: "Home", currency: "EUR", time_zone: "UTC" },
  states: {},
  callWS: async (msg) => {
    if (msg.type === "energy/get_prefs") return { sources: [{ resource: "heat", stat_energy_from: "heat:d" }], fixed_costs: [] };
    if (msg.type === "energy/info") return { cost_sensors: {} };
    if (msg.type === "recorder/list_statistic_ids") return [];
    if (msg.type === "recorder/statistics_during_period") return { "heat:d": recentSeries.map((p) => ({ start: p.start, change: p.kwh })) };
    return {};
  },
};
await new Promise((r) => setTimeout(r, 30));
assert.equal(fetchCalls.length, 0, "default local_only must make 0 external fetches");

// Opt-in location_only ignores explicit sensor AND sends no-referrer + omits credentials + shows CC BY 4.0 link
H.clearOpenMeteoCache();
fetchCalls = [];
fetchHandler = async (url) => {
  if (url.includes("archive-api.open-meteo.com")) {
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ daily: { time: recentSeries.slice(0, -1).map((p) => p.key), temperature_2m_mean: recentSeries.slice(0, -1).map((p) => p.temp) } }) };
  }
  throw new Error("forecast timeout"); // archive MUST still be preserved!
};
let queriedStatIds = [];
const cardOm = new Card();
cardOm.setConfig({ language: "en", outdoor_temp_mode: "location_only", outdoor_temp_entity: "sensor.local_out" });
cardOm.hass = {
  language: "en",
  config: { latitude: 55.67612, longitude: 12.56834, location_name: "Copenhagen", currency: "EUR", time_zone: "UTC" },
  states: { "sensor.local_out": { state: "5", attributes: { unit_of_measurement: "°C" } } },
  callWS: async (msg) => {
    if (msg.type === "energy/get_prefs") return { sources: [{ resource: "heat", stat_energy_from: "heat:om" }], fixed_costs: [] };
    if (msg.type === "energy/info") return { cost_sensors: {} };
    if (msg.type === "recorder/list_statistic_ids") return [];
    if (msg.type === "recorder/statistics_during_period") {
      queriedStatIds.push(...(msg.statistic_ids || []));
      return { "heat:om": recentSeries.map((p) => ({ start: p.start, change: p.kwh })) };
    }
    return {};
  },
};
await new Promise((r) => setTimeout(r, 30));
assert.ok(!queriedStatIds.includes("sensor.local_out"), "location_only must ignore explicit sensor");
assert.ok(fetchCalls.length === 2);
assert.ok(fetchCalls.every((c) => c.hasSignal && c.referrerPolicy === "no-referrer" && c.credentials === "omit" && c.mode === "cors"));
const omHtml = getHtml(cardOm);
assert.ok(omHtml.includes("Open-Meteo.com") && omHtml.includes("creativecommons.org/licenses/by/4.0/"), "CC BY 4.0 attribution required");
assert.ok(!omHtml.includes("55.68") && !omHtml.includes("12.57") && !omHtml.includes("55.67612"), "never render coordinates");

// 13) WS retry backoff & non-fetch setConfig edits
let wsHits = 0;
const cardBackoff = new Card();
cardBackoff.setConfig({ language: "en" });
cardBackoff.hass = {
  language: "en",
  config: { time_zone: "UTC" },
  states: {},
  callWS: async () => { wsHits += 1; throw new Error("boom"); },
};
await new Promise((r) => setTimeout(r, 20));
const hitsAfterFirst = wsHits;
assert.ok(hitsAfterFirst >= 1);
cardBackoff.hass = { language: "en", config: { time_zone: "UTC" }, states: { "sensor.x": { state: "1" } }, callWS: async () => { wsHits += 1; throw new Error("boom"); } };
await new Promise((r) => setTimeout(r, 20));
assert.equal(wsHits, hitsAfterFirst, "error backoff must stop retry storm on hass updates");

// Changing only title must not trigger WS refetch
let titleWsHits = 0;
const cardTitle = new Card();
cardTitle.setConfig({ title: "A" });
cardTitle.hass = {
  language: "en",
  config: { time_zone: "UTC" },
  states: {},
  callWS: async (msg) => {
    titleWsHits += 1;
    if (msg.type === "energy/get_prefs") return { sources: [], fixed_costs: [] };
    return {};
  },
};
await new Promise((r) => setTimeout(r, 20));
const baseHits = titleWsHits;
cardTitle.setConfig({ title: "B" });
await new Promise((r) => setTimeout(r, 20));
assert.equal(titleWsHits, baseHits, "changing title must not refetch WS");

// 14) HA < 2027.1 detection & native GJ resolution from sum metadata
const cardLegacy = new Card();
cardLegacy.setConfig({ language: "en" });
cardLegacy.hass = {
  language: "en",
  config: { time_zone: "UTC" },
  states: {},
  callWS: async (msg) => {
    if (msg.type === "energy/get_prefs") return { energy_sources: [] }; // legacy schema (no .sources)
    return {};
  },
};
await new Promise((r) => setTimeout(r, 20));
assert.ok(getHtml(cardLegacy).includes("2027.1+"), "legacy HA must show 2027.1+ message");
assert.ok(!getHtml(cardLegacy).includes("/energy/heat"), "legacy HA must hide /energy/heat");

const cardGj = new Card();
cardGj.setConfig({ language: "de" });
cardGj.hass = {
  language: "de",
  config: { currency: "EUR", time_zone: "UTC" },
  states: {},
  callWS: async (msg) => {
    if (msg.type === "energy/get_prefs") return { sources: [{ resource: "heat", stat_energy_from: "ext:main", name: 'Fernwärme <b>"A"</b>' }], fixed_costs: [] };
    if (msg.type === "recorder/list_statistic_ids" && msg.statistic_type === "sum") return [{ statistic_id: "ext:main", unit_of_measurement: "GJ" }];
    if (msg.type === "recorder/statistics_during_period") return { "ext:main": [{ start: Date.parse(`${yestUtcKey}T00:00:00Z`), change: 1000 }] };
    return {};
  },
};
await new Promise((r) => setTimeout(r, 20));
assert.ok(getHtml(cardGj).includes("GJ") && getHtml(cardGj).includes("3,6") || getHtml(cardGj).includes("3.6"), "external GJ stat resolved from sum metadata");
assert.ok(getHtml(cardGj).includes("&lt;b&gt;&quot;A&quot;&lt;/b&gt;"));

// 15) Abort lifecycle on disconnectedCallback()
H.clearOpenMeteoCache();
let activeCtrlRef = null;
fetchHandler = () => new Promise(() => {});
const cardAbort = new Card();
cardAbort.setConfig({ language: "en", outdoor_temp_mode: "location_only" });
cardAbort.hass = {
  language: "en",
  config: { latitude: 55.68, longitude: 12.57, location_name: "Home", currency: "EUR", time_zone: "UTC" },
  states: {},
  callWS: async (msg) => {
    if (msg.type === "energy/get_prefs") return { sources: [{ resource: "heat", stat_energy_from: "heat:ab" }], fixed_costs: [] };
    if (msg.type === "energy/info") return { cost_sensors: {} };
    if (msg.type === "recorder/statistics_during_period") return { "heat:ab": recentSeries.map((p) => ({ start: p.start, change: p.kwh })) };
    return {};
  },
};
await new Promise((r) => setTimeout(r, 20));
activeCtrlRef = cardAbort._abortCtrl;
assert.ok(activeCtrlRef);
cardAbort.disconnectedCallback();
assert.equal(activeCtrlRef.aborted, true);
assert.equal(cardAbort._fetchTimer, null);

// 16) Dual-mode editor: HTML fallback re-i18n + <ha-form> auto-upgrade
const ed = new Editor();
let emitted = null;
ed.addEventListener("config-changed", (ev) => { emitted = ev.detail.config; });
ed.setConfig({ title: "Old", hdd_base_temp: 18 });
ed._emit("hdd_base_temp", "16.5", true);
assert.equal(emitted.hdd_base_temp, 16.5);
ed._emit("not_allowed", "evil", false);
assert.equal("not_allowed" in emitted, false);
ed._emit("title", "", false);
assert.equal("title" in emitted, false);
ed.setConfig({ language: "de" });
assert.ok(ed.shadowRoot.innerHTML.includes("Heizgrenztemperatur"), "fallback editor re-renders on language change");

// Fallback editor must rebuild when imperial units arrive via hass even when language is unchanged
const edImp = new Editor();
edImp.setConfig({ language: "en" });
assert.ok(edImp.shadowRoot.innerHTML.includes("(°C)") && edImp.shadowRoot.innerHTML.includes("(m²)"));
edImp.hass = { language: "en", config: { unit_system: { temperature: "°F", length: "mi" } }, states: {} };
assert.ok(edImp.shadowRoot.innerHTML.includes("(°F)"), "fallback editor must update to °F when hass arrives");
assert.ok(edImp.shadowRoot.innerHTML.includes("(ft²)"), "fallback editor must update to ft² when hass arrives");
assert.ok(edImp.shadowRoot.innerHTML.includes('min="40"') && edImp.shadowRoot.innerHTML.includes('placeholder="63"'));

// Register mock ha-form and verify auto-upgrade
class MockHaForm extends FakeHTMLElement {}
ctx.customElements.define("ha-form", MockHaForm);
const edHa = new Editor();
edHa.setConfig({ language: "en" });
assert.ok(edHa._form, "editor uses <ha-form> when registered");
assert.ok(Array.isArray(edHa._form.schema) && edHa._form.schema.length >= 4);

// 17) v0.4.0 analytics helpers: hockey-stick signature, anomaly, hourly rhythm, multi-year HDD, unit price, hydronic history, building intensity
const winter120 = Array.from({ length: 20 }, (_, i) => {
  const temp = -2 + i * 0.8;
  return { key: `2026-11-${String(i + 1).padStart(2, "0")}`, kwh: 50 - 2.4 * temp, temp };
});
const allWithSummer = [
  ...Array.from({ length: 5 }, (_, i) => ({ key: `2026-07-0${i + 1}`, kwh: 6 + (i % 2 ? 0.5 : 0), temp: 21 + i })),
  ...winter120,
];
const sigV4 = H.computeEnergySignature(winter120, 17, allWithSummer);
assert.equal(sigV4.reliable, true);
assert.equal(sigV4.dhwSource, "summer", "must use year-round summer warm days even when active 120d slice is winter-only");
assert.equal(sigV4.dhwBaseloadKwhDay, 6);
assert.ok(Array.isArray(sigV4.fitPolyline) && sigV4.fitPolyline.length >= 2, "piecewise fitPolyline expected");
assert.ok(sigV4.predictKwh(25) === 6, "warm prediction clamps at summer DHW baseload");
assert.ok(sigV4.predictKwh(0) > 49 && sigV4.predictKwh(0) < 51);
assert.ok(sigV4.latestDayCheck && sigV4.latestDayCheck.key === "2026-11-20");

// Weather-adjusted anomaly detection
const anomSeries = winter120.slice();
anomSeries.push({ key: "2026-11-21", kwh: 95, temp: 2 }); // expected ~45.2 -> spike!
const sigForAnom = H.computeEnergySignature(winter120, 17, winter120);
const anomHit = H.detectAbnormalDay(anomSeries, sigForAnom);
assert.equal(anomHit.abnormal, true);
assert.equal(anomHit.method, "signature");
const smallSpike = winter120.concat([{ key: "2026-11-21", kwh: 49, temp: 2 }]);
assert.equal(H.detectAbnormalDay(smallSpike, sigForAnom).abnormal, false);

// Same-weekday fallback anomaly (no outdoor temp)
const wdSeries = Array.from({ length: 6 }, (_, i) => ({
  key: new Date(Date.UTC(2026, 9, 5 + i * 7)).toISOString().slice(0, 10),
  kwh: 20,
  temp: null,
}));
wdSeries.push({ key: new Date(Date.UTC(2026, 9, 5 + 6 * 7)).toISOString().slice(0, 10), kwh: 45, temp: null });
const wdAnom = H.detectAbnormalDay(wdSeries, { reliable: false });
assert.equal(wdAnom.abnormal, true);
assert.equal(wdAnom.method, "weekday");

// Hourly profile: realistic 24h peak vs flat daily/24 vs midnight-only dump
const mkHourly = (fn, retFn) => {
  const energy = [];
  const ret = [];
  for (let d = 5; d >= 1; d--) {
    const dayMs = Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate() - d);
    for (let h = 0; h < 24; h++) {
      energy.push({ start: dayMs + h * 3600000, change: fn(h) });
      if (retFn) ret.push({ start: dayMs + h * 3600000, mean: retFn(h) });
    }
  }
  return { "heat:h": energy, ...(retFn ? { "sensor.ret": ret } : {}) };
};
const hrGood = H.computeHourlyProfile(mkHourly((h) => (h === 7 ? 4.2 : 1.5), (h) => 30 + (h === 7 ? 3 : 0)), ["heat:h"], "sensor.ret", "UTC");
assert.equal(hrGood.available, true);
assert.equal(hrGood.peakHour, 7);
assert.equal(hrGood.hasReturnTemp, true);

const hrFlat = H.computeHourlyProfile(mkHourly(() => 2.0), ["heat:h"], null, "UTC");
assert.equal(hrFlat.available, false, "flat daily/24 distribution must be rejected");

const hrMidnight = H.computeHourlyProfile(
  { "heat:h": [1, 2, 3, 4].map((d) => ({ start: Date.now() - d * 86400000, change: 40 })) },
  ["heat:h"],
  null,
  "UTC"
);
assert.equal(hrMidnight.available, false, "midnight-only dumps must be rejected");

// Multi-year HDD (2025 + 2026 pass, sparse 2024 dropped)
const multiYearRows = [
  ...Array.from({ length: 10 }, (_, i) => ({ key: `2024-01-${String(i + 1).padStart(2, "0")}`, kwh: 50, temp: 2 })),
  ...Array.from({ length: 30 }, (_, i) => ({ key: `2025-01-${String(i + 1).padStart(2, "0")}`, kwh: 39, temp: 7 })),
  ...Array.from({ length: 30 }, (_, i) => ({ key: `2026-01-${String(i + 1).padStart(2, "0")}`, kwh: 42, temp: 7 })),
];
const myHdd = H.computeMultiYearHdd(multiYearRows, 17);
assert.equal(myHdd.length, 2);
assert.equal(myHdd[0].year, "2025");
assert.equal(Math.round(myHdd[0].kwhPerHdd * 10) / 10, 3.9);
assert.equal(myHdd[1].year, "2026");
assert.equal(Math.round(myHdd[1].kwhPerHdd * 10) / 10, 4.2);

// Implied unit price, hydronic history (YTD + 12m fallback), building intensity (m² and ft²)
assert.equal(Math.round(H.computeImpliedUnitPrice(
  Array.from({ length: 10 }, (_, i) => ({ key: `2026-11-0${i}`, kwh: 10, cost: 2.5 })),
  []
) * 100) / 100, 0.25);

const curYr = new Date().getUTCFullYear();
const hhYtd = H.computeHydronicHistory(
  { "sensor.s": [{ start: Date.parse(`${curYr}-01-01T00:00:00Z`), mean: 60 }], "sensor.r": [{ start: Date.parse(`${curYr}-01-01T00:00:00Z`), mean: 30 }] },
  "sensor.s",
  "sensor.r",
  "UTC"
);
assert.equal(hhYtd.periodLabel, "ytd");
assert.equal(hhYtd.dtAvgC, 30);

const hh12m = H.computeHydronicHistory(
  { "sensor.r": [{ start: Date.parse(`${curYr - 1}-12-01T00:00:00Z`), mean: 32 }] },
  null,
  "sensor.r",
  "UTC"
);
assert.equal(hh12m.periodLabel, "12m");
assert.equal(hh12m.returnAvgC, 32);

const biM2 = H.computeBuildingIntensity(12000, { reliable: true, heatLossWPerK: 150 }, 150, "m²");
assert.equal(biM2.band, "good");
assert.equal(biM2.kwhPerAreaYr, 80);
assert.equal(biM2.wPerM2K, 1);
const biFt2 = H.computeBuildingIntensity(12000, { reliable: true, heatLossWPerK: 150 }, 1614.6, "ft²");
assert.equal(biFt2.areaUnit, "ft²");
assert.equal(biFt2.band, "good");

// 18) v0.4.0 UI behaviors: adaptive suggestion in local_only, compact collapsible mode, building intensity, semantic KPI more-info
const localTipHtml = getHtml(cardDefaultLocal);
assert.ok(localTipHtml.includes('data-section="insights"'), "insights section must render");
assert.ok(localTipHtml.includes("ins-tip-card") && localTipHtml.includes("local-only"), "missing outdoor in local_only must suggest Auto/sensor");

const cardCompact = new Card();
cardCompact.setConfig({ language: "en", compact: true, heated_area: 150, outdoor_temp_mode: "local_only" });
let moreInfoEvents = [];
cardCompact.addEventListener("hass-more-info", (ev) => moreInfoEvents.push(ev.detail.entityId));
cardCompact.hass = {
  language: "en",
  config: { latitude: 55.68, longitude: 12.57, location_name: "Home", currency: "EUR", time_zone: "UTC" },
  states: {
    "sensor.heat_total": { state: "5000", attributes: { unit_of_measurement: "kWh" } },
    "sensor.heat_return": { state: "31.5", attributes: { device_class: "temperature", unit_of_measurement: "°C" } },
  },
  callWS: async (msg) => {
    if (msg.type === "energy/get_prefs") return { sources: [{ resource: "heat", stat_energy_from: "sensor.heat_total", name: "Heat" }], fixed_costs: [] };
    if (msg.type === "energy/info") return { cost_sensors: {} };
    if (msg.type === "recorder/list_statistic_ids") return [{ statistic_id: "sensor.heat_total", unit_of_measurement: "kWh" }];
    if (msg.type === "recorder/statistics_during_period") {
      if (msg.period === "month") return { "sensor.heat_total": [{ start: Date.parse("2025-11-01T00:00:00Z"), change: 1000 }] };
      if (msg.period === "day") return { "sensor.heat_total": recentSeries.map((p) => ({ start: p.start, change: p.kwh })) };
      return {};
    }
    return {};
  },
};
await new Promise((r) => setTimeout(r, 30));
const cmpHtml = getHtml(cardCompact);
assert.ok(cmpHtml.includes('<details class="ins-details"'), "compact: true must render collapsed <details>");
assert.ok(cmpHtml.includes("Building intensity"), "heated_area must render Building intensity card");
assert.ok(cmpHtml.includes('<button type="button" class="kpi kpi-btn" data-more-info="sensor.heat_total"'), "entity-backed KPI must be semantic button");

// External-stat-only source must NOT emit data-more-info for missing entity
const extHtml = getHtml(cardGj);
assert.ok(!extHtml.includes('data-more-info="ext:main"'), "external stat absent from hass.states must not wire more-info");

// Editor heated_area & compact emit checks
const edV4 = new Editor();
let emittedV4 = null;
edV4.addEventListener("config-changed", (ev) => { emittedV4 = ev.detail.config; });
edV4.setConfig({ language: "en" });
edV4._emit("heated_area", "145", true);
assert.equal(emittedV4.heated_area, 145);
edV4._emit("compact", "true", false, true);
assert.equal(emittedV4.compact, true);
edV4._emit("compact", "false", false, true);
assert.equal(emittedV4.compact, false);

// 19) <ha-form> label/helper reactivity & imperial °F default hdd_base_temp
const edHaDyn = new Editor();
edHaDyn.setConfig({});
assert.ok(edHaDyn._form.computeLabel({ name: "hdd_base_temp" }).includes("°C"));
edHaDyn.hass = { language: "en", config: { unit_system: { temperature: "°F", length: "mi" } }, states: {} };
assert.ok(edHaDyn._form.computeLabel({ name: "hdd_base_temp" }).includes("°F"), "ha-form computeLabel must update to °F on hass");
assert.ok(edHaDyn._form.computeLabel({ name: "heated_area" }).includes("ft²"), "ha-form computeLabel must update to ft² on hass");
assert.ok(edHaDyn._form.computeHelper({ name: "heated_area" }).includes("ft²"), "ha-form computeHelper must update to ft² on hass");
edHaDyn.setConfig({ language: "da" });
assert.equal(edHaDyn._form.computeLabel({ name: "title" }), "Korttitel", "ha-form computeLabel must update on language change");
assert.ok(edHaDyn._form.computeLabel({ name: "hdd_base_temp" }).includes("Basistemperatur") && edHaDyn._form.computeLabel({ name: "hdd_base_temp" }).includes("°F"));

const cardImperial = new Card();
cardImperial.setConfig({ language: "en" });
assert.equal("hdd_base_temp" in cardImperial._config, false, "default config must not inject Celsius hdd_base_temp");
cardImperial.hass = {
  language: "en",
  config: { currency: "USD", time_zone: "UTC", unit_system: { temperature: "°F", length: "mi" } },
  states: {
    "sensor.outdoor_temp": { state: "41", attributes: { device_class: "temperature", unit_of_measurement: "°F" } },
  },
  callWS: async (msg) => {
    if (msg.type === "energy/get_prefs") return { sources: [{ resource: "heat", stat_energy_from: "heat:imp" }], fixed_costs: [] };
    if (msg.type === "energy/info") return { cost_sensors: {} };
    if (msg.type === "recorder/list_statistic_ids") {
      return msg.statistic_type === "mean" ? [{ statistic_id: "sensor.outdoor_temp", unit_class: "temperature" }] : [];
    }
    if (msg.type === "recorder/statistics_during_period") {
      return {
        "heat:imp": recentSeries.map((p) => ({ start: p.start, change: p.kwh })),
        "sensor.outdoor_temp": recentSeries.map((p) => ({ start: p.start, mean: p.temp })),
      };
    }
    return {};
  },
};
await new Promise((r) => setTimeout(r, 30));
const impHtml = getHtml(cardImperial);
assert.ok(impHtml.includes("100 W/K"), "imperial °F card with default config must compute 100 W/K (not treat 17 as 17 °F)");
assert.ok(!impHtml.includes("Collecting cool days"));
cardImperial.setConfig({ language: "en", hdd_base_temp: 63 });
await new Promise((r) => setTimeout(r, 20));
assert.ok(getHtml(cardImperial).includes("100 W/K"), "explicit °F hdd_base_temp: 63 must compute 100 W/K");

console.log("district-heating-insights-card tests: OK");
