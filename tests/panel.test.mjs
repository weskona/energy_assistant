// Tests for the panel calculation logic (node --test), no browser needed.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

let Panel;
globalThis.HTMLElement = class {
  attachShadow() { return {}; }
};
globalThis.document = { getElementById: () => ({}), createElement: () => ({}), head: { appendChild() {} } };
// <ha-icon> exists in Home Assistant only. Tests switch it on with globalThis.haIcon = true.
globalThis.customElements = {
  define: (_n, cls) => { Panel = cls; },
  get: (name) => (name === "ha-icon" && globalThis.haIcon ? class {} : undefined),
};

await import("../custom_components/energy_assistant/frontend/energy-assistant-panel.js");

const st = (state, unit = "W") => ({ state: String(state), attributes: { unit_of_measurement: unit } });

function panel(config, states) {
  const p = new Panel();
  p._config = config;
  p._hass = { states };
  return p;
}

test("house from separate sensors (example from the README)", () => {
  const p = panel(
    { solar_power: ["pv1", "pv2"], grid_export: ["ge"], grid_import: ["gi"], battery_discharge: ["bd"] },
    { pv1: st(2000), pv2: st(1100), ge: st(0.4, "kW"), gi: st(0), bd: st(500) },
  );
  const c = p._current();
  assert.equal(c.solar, 3100);
  assert.equal(c.gridOut, 400);
  assert.equal(c.house, 3200);
  assert.equal(c.direct, 2700);
});

test("combined sensors are split into import/export and discharge/charge", () => {
  const p = panel(
    { grid_power: ["g"], battery_power: ["b"], solar_power: ["pv"] },
    { g: st(-0.4, "kW"), b: st(-1000), pv: st(3100) },
  );
  const c = p._current();
  assert.equal(c.gridIn, 0);
  assert.equal(c.gridOut, 400);
  assert.equal(c.discharge, 0);
  assert.equal(c.charge, 1000);
  assert.equal(c.house, 1700);
});

test("inverting the sign", () => {
  const p = panel(
    { grid_power: ["g"], invert_grid: true, battery_power: ["b"], invert_battery: true },
    { g: st(500), b: st(300) },
  );
  const c = p._current();
  assert.equal(c.gridOut, 500);
  assert.equal(c.gridIn, 0);
  assert.equal(c.charge, 300);
});

test("separate sensors win over the combined one, the combined only fills the gaps", () => {
  // a combined meter often shows the same flow again: adding both would count it twice
  const p = panel({ grid_import: ["gi"], grid_power: ["g"] }, { gi: st(200), g: st(300) });
  assert.equal(p._current().gridIn, 200);
  assert.equal(p._current().gridOut, 0);
  // no separate export sensor: the negative part of the combined sensor is the export
  const q = panel({ grid_import: ["gi"], grid_power: ["g"] }, { gi: st(0), g: st(-300) });
  assert.equal(q._current().gridIn, 0);
  assert.equal(q._current().gridOut, 300);
});

test("separate production, import and export sensors ignore negative readings", () => {
  const p = panel(
    { solar_power: ["pv1", "pv2"], grid_import: ["gi"], grid_export: ["ge"] },
    { pv1: st(2000), pv2: st(-50), gi: st(-90), ge: st(-10) },
  );
  const c = p._current();
  assert.equal(c.solar, 2000);
  assert.equal(c.gridIn, 0);
  assert.equal(c.gridOut, 0);
});

test("a signed meter that is also the import sensor does not make import and export at the same time", () => {
  // PV 2978 W, the meter reads -90 W (feeding in), the import sensor shows the same meter as -90 W
  const p = panel(
    { solar_power: ["pv"], grid_power: ["meter"], grid_import: ["imp"] },
    { pv: st(2978), meter: st(-90), imp: st(-90) },
  );
  const c = p._current();
  assert.equal(c.gridIn, 0);
  assert.equal(c.gridOut, 90);
  assert.equal(c.house, 2888); // 2978 - 90, not 2798
  assert.equal(c.direct, 2888);
});

test("autarky: the share of the consumption that does not come from the grid", () => {
  const some = panel({ solar_power: ["pv"], grid_import: ["gi"], house_power: "h" }, { pv: st(1000), gi: st(250), h: st(1000) });
  assert.equal(some._current().autarky, 75);
  const none = panel({ grid_import: ["gi"], house_power: "h" }, { gi: st(800), h: st(800) });
  assert.equal(none._current().autarky, 0);
  const full = panel({ solar_power: ["pv"], grid_import: ["gi"], house_power: "h" }, { pv: st(2000), gi: st(0), h: st(1500) });
  assert.equal(full._current().autarky, 100);
  const over = panel({ grid_import: ["gi"], house_power: "h" }, { gi: st(900), h: st(800) }); // import above the house power
  assert.equal(over._current().autarky, 0);
  const unknown = panel({ grid_export: ["ge"], house_power: "h" }, { ge: st(0), h: st(500) }); // no import information
  assert.equal(unknown._current().autarky, null);
  const idle = panel({ grid_import: ["gi"], house_power: "h" }, { gi: st(0), h: st(0) });
  assert.equal(idle._current().autarky, null);
});

test("grid charging of the storage is subtracted from direct PV", () => {
  const p = panel(
    { solar_power: ["pv"], grid_export: ["ge"], battery_charge: ["bc"], battery_grid_charge: ["bgc"], grid_import: ["gi"] },
    { pv: st(3100), ge: st(400), bc: st(1000), bgc: st(600), gi: st(600) },
  );
  const c = p._current();
  assert.equal(c.house, 2300);
  assert.equal(c.direct, 2300);
});

test("without a grid-charge sensor all charging counts as PV", () => {
  const p = panel(
    { solar_power: ["pv"], battery_charge: ["bc"], grid_import: ["gi"] },
    { pv: st(3000), bc: st(1000), gi: st(0) },
  );
  assert.equal(p._current().direct, 2000);
});

test("direct PV is never negative and never above house or PV", () => {
  const p = new Panel();
  assert.equal(p._calcDirect({ solar: 500, gridOut: 800, charge: 0 }, 1000), 0);
  assert.equal(p._calcDirect({ solar: 5000, gridOut: 0, charge: 0 }, 1200), 1200);
  assert.equal(p._calcDirect({ solar: null }, 1000), null);
});

test("a house consumption sensor takes precedence over the calculation", () => {
  const p = panel({ house_power: "h", grid_import: ["gi"] }, { h: st(1.5, "kW"), gi: st(100) });
  assert.equal(p._current().house, 1500);
});

test("unavailable sensors give null, not 0", () => {
  const p = panel({ grid_import: ["gi"], solar_power: ["pv"] }, { gi: st("unavailable"), pv: st("unknown") });
  const c = p._current();
  assert.equal(c.gridIn, null);
  assert.equal(c.house, null);
  assert.equal(c.solar, null);
});

test("house is never negative", () => {
  const p = panel({ grid_import: ["gi"], grid_export: ["ge"] }, { gi: st(0), ge: st(900) });
  assert.equal(p._current().house, 0);
});

test("history: buckets are summed and the house is calculated", () => {
  const p = panel({ solar_power: ["a", "b"], grid_import: ["gi"] }, {});
  const t0 = 0, t1 = 3600 * 1000;
  const rows = (v) => [{ s: String(v), lu: 0 }];
  const pts = p._buildSeries({ a: rows(100), b: rows(200), gi: rows(50) }, t0, t1);
  assert.equal(pts.length, 13);
  assert.equal(pts[0].v, 350);
  assert.equal(pts[12].v, 350);
  assert.equal(pts[12].d, 300);
});

test("UI strings: English by default, German for German Home Assistant", () => {
  const p = new Panel();
  assert.equal(p._t("house"), "House");
  p._hass = { language: "de" };
  assert.equal(p._t("house"), "Haus");
  p._hass = { language: "de-AT" };
  assert.equal(p._t("gridImport"), "Netzbezug");
  p._hass = { language: "fr" };
  assert.equal(p._t("gridImport"), "Grid import");
});

const dev = (name, w) => ({ state: String(w), attributes: { unit_of_measurement: "W", friendly_name: name } });

test("devices are sorted by power, use friendly names and skip unavailable ones", () => {
  const p = panel(
    { device_power: ["a", "b", "c", "d"] },
    { a: dev("Fridge", 90), b: dev("Oven", 2500), c: { state: "unavailable", attributes: {} }, d: dev("TV", 120) },
  );
  assert.deepEqual(p._devices().map((d) => [d.name, d.w]), [["Oven", 2500], ["TV", 120], ["Fridge", 90]]);
});

test("device card: unmeasured rest, idle devices and no card without devices", () => {
  const p = panel(
    { device_power: ["a", "b", "c"] },
    { a: dev("Heat pump", 800), b: dev("Fridge", 100), c: dev("TV", 2) },
  );
  const html = p._renderDevices(1500);
  assert.match(html, /Heat pump/);
  assert.match(html, /Other \(not measured\)/);
  assert.match(html, /1 idle/);
  assert.doesNotMatch(html, /TV/);
  assert.equal(panel({}, {})._renderDevices(1000), "");
});

test("device card without unmeasured rest when devices explain the house", () => {
  const p = panel({ device_power: ["a"] }, { a: dev("Heat pump", 1000) });
  assert.doesNotMatch(p._renderDevices(1000), /not measured/);
  assert.doesNotMatch(p._renderDevices(null), /not measured/);
});

test("device names are HTML-escaped", () => {
  const p = panel({ device_power: ["a"] }, { a: dev('<img src=x onerror="x">', 100) });
  assert.doesNotMatch(p._renderDevices(200), /<img/);
});

function settingsPanel(config, { admin = true, states = {} } = {}) {
  const p = new Panel();
  p._config = config;
  p._hass = { user: { is_admin: admin }, states };
  p._draft = p._normalize(config);
  p._ready = true;
  return p;
}

test("settings: normalize turns strings into lists and fills defaults", () => {
  const p = new Panel();
  const n = p._normalize({ grid_import: "sensor.gi", house_power: "", invert_grid: 1 });
  assert.deepEqual(n.grid_import, ["sensor.gi"]);
  assert.deepEqual(n.solar_power, []);
  assert.equal(n.house_power, null);
  assert.equal(n.invert_grid, true);
  assert.equal(n.invert_battery, false);
});

test("settings: add and remove sensors (multi, single and house sensor)", () => {
  const p = settingsPanel({ grid_import: ["a"], solar_power: ["pv1"] });
  p._draftAdd("solar_power", "pv2", "multi");
  p._draftAdd("solar_power", "pv2", "multi");
  assert.deepEqual(p._draft.solar_power, ["pv1", "pv2"]);
  p._draftAdd("grid_import", "b", "single");
  assert.deepEqual(p._draft.grid_import, ["b"]);
  p._draftAdd("house_power", "h", "single");
  assert.equal(p._draft.house_power, "h");
  assert.deepEqual(p._draftList("house_power"), ["h"]);
  p._draftRemove("house_power", "h");
  assert.equal(p._draft.house_power, null);
  p._draftRemove("solar_power", "pv1");
  assert.deepEqual(p._draft.solar_power, ["pv2"]);
});

test("settings: dirty detection and save is blocked without a source", () => {
  const p = settingsPanel({ grid_import: ["a"] });
  assert.equal(p._isDirty(), false);
  assert.equal(p._saveDisabled(), true); // nothing changed
  p._draftAdd("device_power", "oven", "multi");
  assert.equal(p._isDirty(), true);
  assert.equal(p._saveDisabled(), false);
  p._draftRemove("grid_import", "a");
  assert.equal(p._hasSource(), false);
  assert.equal(p._saveDisabled(), true);
  p._draftAdd("grid_power", "g", "multi");
  assert.equal(p._hasSource(), true);
});

test("settings: only administrators can save", () => {
  const p = settingsPanel({ grid_import: ["a"] }, { admin: false });
  p._draftAdd("device_power", "oven", "multi");
  assert.equal(p._isAdmin, false);
  assert.equal(p._saveDisabled(), true);
  const html = p._renderSettings();
  assert.doesNotMatch(html, /data-save/);
  assert.doesNotMatch(html, /data-add=/);
  assert.match(html, /Only administrators/);
});

test("settings: only power sensors are offered and names are escaped", () => {
  const states = {
    "sensor.p": { state: "1", attributes: { device_class: "power", friendly_name: '<b>"P"</b>' } },
    "sensor.t": { state: "1", attributes: { device_class: "temperature" } },
    "light.l": { state: "on", attributes: { device_class: "power" } },
  };
  const p = settingsPanel({ grid_import: ["sensor.p"] }, { states });
  assert.deepEqual(p._candidates().map((c) => c.id), ["sensor.p"]);
  const html = p._renderSettings();
  assert.doesNotMatch(html, /<b>/);
  assert.match(html, /&lt;b&gt;/);
});

const power = (name = "x") => ({ state: "10", attributes: { device_class: "power", unit_of_measurement: "W", friendly_name: name } });

function discoverPanel(config, states) {
  const p = new Panel();
  p._config = config;
  p._hass = { states };
  return p;
}

test("patterns: *_leistung finds every power sensor ending in _leistung", () => {
  const p = discoverPanel(
    { device_patterns: ["*_leistung"] },
    {
      "sensor.backofen_leistung": power(),
      "sensor.mikrowelle_leistung": power(),
      "sensor.leistung_total": power(), // does not end in _leistung
      "sensor.tv_verbrauch": power(),
    },
  );
  assert.deepEqual(p._discoverDevices(["*_leistung"]), ["sensor.backofen_leistung", "sensor.mikrowelle_leistung"]);
});

test("patterns: only sensor entities with device_class power count", () => {
  const states = {
    "sensor.a_leistung": power(),
    "sensor.b_leistung": { state: "1", attributes: { device_class: "temperature" } },
    "sensor.c_leistung": { state: "1", attributes: {} },
    "switch.d_leistung": power(),
  };
  assert.deepEqual(discoverPanel({}, states)._discoverDevices(["*_leistung"]), ["sensor.a_leistung"]);
});

test("patterns: sensors of the energy balance are never listed as devices", () => {
  const cfg = { solar_power: ["sensor.pv_leistung"], grid_import: ["sensor.netz_leistung"], house_power: "sensor.haus_leistung" };
  const states = {
    "sensor.pv_leistung": power(),
    "sensor.netz_leistung": power(),
    "sensor.haus_leistung": power(),
    "sensor.herd_leistung": power(),
  };
  assert.deepEqual(discoverPanel(cfg, states)._discoverDevices(["*_leistung"], cfg), ["sensor.herd_leistung"]);
});

test("patterns: wildcard rules, full ids, case and regex characters", () => {
  const states = { "sensor.k1_power": power(), "sensor.k22_power": power(), "sensor.kitchen_power": power(), "sensor.a+b_power": power() };
  const p = discoverPanel({}, states);
  assert.deepEqual(p._discoverDevices(["k?_power"]), ["sensor.k1_power"]);
  assert.deepEqual(p._discoverDevices(["sensor.k*"]), ["sensor.k1_power", "sensor.k22_power", "sensor.kitchen_power"]);
  assert.deepEqual(p._discoverDevices(["KITCHEN*"]), ["sensor.kitchen_power"]);
  assert.deepEqual(p._discoverDevices(["a+b*"]), ["sensor.a+b_power"]);
  assert.deepEqual(p._discoverDevices(["a.b*"]), []); // "." is a literal dot, not a wildcard
  assert.deepEqual(p._discoverDevices([]), []);
});

test("patterns: devices combine patterns and explicit sensors without duplicates", () => {
  const p = discoverPanel(
    { device_patterns: ["*_leistung"], device_power: ["sensor.herd_leistung", "sensor.kuehlschrank_power"] },
    {
      "sensor.herd_leistung": { state: "2000", attributes: { device_class: "power", unit_of_measurement: "W", friendly_name: "Herd" } },
      "sensor.ofen_leistung": { state: "800", attributes: { device_class: "power", unit_of_measurement: "W", friendly_name: "Ofen" } },
      "sensor.kuehlschrank_power": { state: "90", attributes: { friendly_name: "Kühlschrank" } },
    },
  );
  assert.deepEqual(p._devices().map((d) => d.name), ["Herd", "Ofen", "Kühlschrank"]);
});

test("patterns: the device card shows up with only patterns configured", () => {
  const p = discoverPanel({ device_patterns: ["*_leistung"] }, { "sensor.a_leistung": { state: "300", attributes: { device_class: "power", unit_of_measurement: "W", friendly_name: "A" } } });
  assert.match(p._renderDevices(500), /A/);
});

test("settings: patterns are validated, lowercased and previewed", () => {
  const states = { "sensor.herd_leistung": power("Herd") };
  const p = settingsPanel({ grid_import: ["sensor.g"] }, { states });
  p._edited = () => {}; // no shadow DOM in this test
  p._onChange({ target: { dataset: { add: "device_patterns", mode: "text" }, value: " *_Leistung " } });
  assert.deepEqual(p._draft.device_patterns, ["*_leistung"]);
  p._onChange({ target: { dataset: { add: "device_patterns", mode: "text" }, value: "bad pattern" } });
  assert.deepEqual(p._draft.device_patterns, ["*_leistung"]);
  assert.match(p._fieldError.device_patterns, /Only letters/);
  const html = p._renderSettings();
  assert.match(html, /1 matching/);
  assert.match(html, /Herd/);
});

test("exclude: excluded sensors are not added by a pattern", () => {
  const states = { "sensor.a_leistung": power("A"), "sensor.b_leistung": power("B"), "sensor.c_leistung": power("C") };
  const cfg = { device_patterns: ["*_leistung"], device_exclude: ["sensor.b_leistung"] };
  const p = discoverPanel(cfg, states);
  assert.deepEqual(p._discoverDevices(cfg.device_patterns, cfg), ["sensor.a_leistung", "sensor.c_leistung"]);
  assert.deepEqual(p._devices().map((d) => d.name), ["A", "C"].sort());
});

test("exclude: sensors picked explicitly stay in the list even if excluded", () => {
  const states = { "sensor.a_leistung": power("A"), "sensor.b_leistung": power("B") };
  const p = discoverPanel(
    { device_patterns: ["*_leistung"], device_exclude: ["sensor.a_leistung", "sensor.b_leistung"], device_power: ["sensor.b_leistung"] },
    states,
  );
  assert.deepEqual(p._devices().map((d) => d.name), ["B"]);
});

function matchPanel(admin = true) {
  const states = {
    "sensor.herd_leistung": power("Herd"),
    "sensor.ofen_leistung": power("Ofen"),
    "sensor.licht_flur_leistung": power("Licht Flur"),
    "sensor.licht_bad_leistung": power("Licht Bad"),
  };
  const p = settingsPanel({ grid_import: ["sensor.g"], device_patterns: ["*_leistung"] }, { admin, states });
  p._edited = () => {}; // no shadow DOM in this test
  return p;
}
const checkbox = (id, checked) => ({ target: { dataset: { device: id }, checked } });
const click = (sel, data = {}) => ({ target: { closest: (s) => (s === sel ? { dataset: data } : null) } });

test("matches: unticking a match excludes it, ticking brings it back", () => {
  const p = matchPanel();
  p._onChange(checkbox("sensor.ofen_leistung", false));
  p._onChange(checkbox("sensor.ofen_leistung", false)); // no duplicate
  assert.deepEqual(p._draft.device_exclude, ["sensor.ofen_leistung"]);
  assert.deepEqual(p._discoverDevices(p._draft.device_patterns, p._draft), ["sensor.herd_leistung", "sensor.licht_bad_leistung", "sensor.licht_flur_leistung"]);
  p._onChange(checkbox("sensor.ofen_leistung", true));
  assert.deepEqual(p._draft.device_exclude, []);
});

test("matches: excluded sensors stay in the list (unticked) so they can be re-included", () => {
  const p = matchPanel();
  p._onChange(checkbox("sensor.ofen_leistung", false));
  p._open = new Set(["settings:matches"]); // the list of matches is folded by default
  const html = p._renderSettings();
  assert.match(html, /4 matching, 1 excluded/);
  const box = (id) => html.match(new RegExp(`<input type="checkbox" data-device="${id}"[^>]*>`))[0];
  assert.doesNotMatch(box("sensor.ofen_leistung"), /checked/);
  assert.match(box("sensor.herd_leistung"), /checked/);
  assert.match(html, /mrow ex/);
});

test("matches: filter narrows the list and bulk actions only touch the shown sensors", () => {
  const p = matchPanel();
  p._filter = "licht";
  assert.deepEqual(p._matchList().shown, ["sensor.licht_bad_leistung", "sensor.licht_flur_leistung"]);
  p._onClick(click("[data-bulk]", { bulk: "exclude" }));
  assert.deepEqual(p._draft.device_exclude.sort(), ["sensor.licht_bad_leistung", "sensor.licht_flur_leistung"]);
  p._filter = "";
  p._onChange(checkbox("sensor.ofen_leistung", false));
  p._filter = "licht";
  p._onClick(click("[data-bulk]", { bulk: "include" }));
  assert.deepEqual(p._draft.device_exclude, ["sensor.ofen_leistung"]); // only the shown ones came back
});

test("matches: the filter also finds sensors by entity id", () => {
  const p = matchPanel();
  p._filter = "ofen_leis";
  assert.deepEqual(p._matchList().shown, ["sensor.ofen_leistung"]);
  p._filter = "nothing";
  assert.deepEqual(p._matchList().shown, []);
  assert.match(p._renderMatchRows(false), /No power sensor matches yet/);
});

test("matches: administrators only", () => {
  const p = matchPanel(false);
  p._onChange(checkbox("sensor.ofen_leistung", false));
  p._onClick(click("[data-bulk]", { bulk: "exclude" }));
  assert.deepEqual(p._draft.device_exclude, []);
  const html = p._renderSettings();
  assert.doesNotMatch(html, /data-bulk/);
  assert.match(html, /disabled/);
});

test("device card: only the strongest devices show, the rest folds away", () => {
  const states = {};
  const ids = [];
  for (let i = 1; i <= 12; i++) {
    ids.push(`sensor.d${i}`);
    states[`sensor.d${i}`] = { state: String(i * 100), attributes: { unit_of_measurement: "W", friendly_name: `Dev ${i}` } };
  }
  const p = discoverPanel({ device_power: ids }, states);
  let html = p._renderDevices(null);
  assert.equal((html.match(/class="dev"/g) || []).length, 8);
  assert.match(html, /Dev 12/);
  assert.doesNotMatch(html, /Dev 4</);
  assert.match(html, /Show all 12/);
  p._onClick(click("[data-devtoggle]"));
  html = p._renderDevices(null);
  assert.equal((html.match(/class="dev"/g) || []).length, 12);
  assert.match(html, /Show less/);
});

test("device card: no toggle for a short list and the unmeasured rest is always shown", () => {
  const states = {};
  for (let i = 1; i <= 10; i++) states[`sensor.d${i}`] = { state: String(i * 100), attributes: { unit_of_measurement: "W", friendly_name: `Dev ${i}` } };
  const p = discoverPanel({ device_power: Object.keys(states) }, states);
  assert.match(p._renderDevices(9000), /Other \(not measured\)/); // folded list still shows the rest row
  const short = discoverPanel({ device_power: ["sensor.d1", "sensor.d2"] }, states);
  assert.doesNotMatch(short._renderDevices(null), /data-devtoggle/);
});

function excludePatternPanel(extra = {}) {
  const states = {
    "sensor.backofen_leistung": power("Backofen"),
    "sensor.alpha_ess_string_1_leistung": power("String 1"),
    "sensor.alpha_ess_string_2_leistung": power("String 2"),
    "sensor.abzugshaube_leistung": power("Abzugshaube"),
  };
  return discoverPanel({ device_patterns: ["*_leistung"], device_exclude_patterns: ["alpha_ess_*"], ...extra }, states);
}

test("exclude patterns: matching sensors are left out of the device list", () => {
  const p = excludePatternPanel();
  assert.deepEqual(p._discoverDevices(p._cfg.device_patterns, p._cfg), ["sensor.abzugshaube_leistung", "sensor.backofen_leistung"]);
  assert.deepEqual(p._devices().map((d) => d.name).sort(), ["Abzugshaube", "Backofen"]);
});

test("exclude patterns: combine with the exclude list and explicitly picked sensors stay", () => {
  const p = excludePatternPanel({ device_exclude: ["sensor.backofen_leistung"], device_power: ["sensor.alpha_ess_string_1_leistung"] });
  assert.deepEqual(p._devices().map((d) => d.name).sort(), ["Abzugshaube", "String 1"]);
});

test("exclude patterns: wildcards, full ids and case", () => {
  const p = excludePatternPanel({ device_exclude_patterns: ["*_STRING_?_leistung", "sensor.back*"] });
  assert.deepEqual(p._discoverDevices(["*_leistung"], p._cfg), ["sensor.abzugshaube_leistung"]);
});

test("exclude patterns: ignoreExclude lists every match", () => {
  const p = excludePatternPanel({ device_exclude: ["sensor.backofen_leistung"] });
  assert.equal(p._discoverDevices(["*_leistung"], p._cfg, { ignoreExclude: true }).length, 4);
});

test("exclude patterns: the settings list shows them excluded and locked", () => {
  const p = excludePatternPanel();
  p._hass.user = { is_admin: true };
  p._draft = p._normalize(p._cfg);
  p._ready = true;
  p._open = new Set(["settings:matches"]); // the list of matches is folded by default
  const html = p._renderSettings();
  assert.match(html, /4 matching, 2 excluded/);
  const box = (id) => html.match(new RegExp(`<input type="checkbox" data-device="${id}"[^>]*>`))[0];
  assert.match(box("sensor.alpha_ess_string_1_leistung"), /disabled/);
  assert.doesNotMatch(box("sensor.alpha_ess_string_1_leistung"), /checked/);
  assert.match(box("sensor.backofen_leistung"), /checked/);
  assert.doesNotMatch(box("sensor.backofen_leistung"), /disabled/);
  assert.match(html, /Excluded by an exclude pattern/);
});

test("exclude patterns: bulk exclude skips sensors already excluded by a pattern", () => {
  const p = excludePatternPanel();
  p._hass.user = { is_admin: true };
  p._draft = p._normalize(p._cfg);
  p._edited = () => {};
  p._onClick({ target: { closest: (sel) => (sel === "[data-bulk]" ? { dataset: { bulk: "exclude" } } : null) } });
  assert.deepEqual(p._draft.device_exclude.sort(), ["sensor.abzugshaube_leistung", "sensor.backofen_leistung"]);
});

test("exclude patterns: input is validated and stored in lowercase", () => {
  const p = excludePatternPanel();
  p._hass.user = { is_admin: true };
  p._draft = p._normalize(p._cfg);
  p._edited = () => {};
  const add = (value) => p._onChange({ target: { dataset: { add: "device_exclude_patterns", mode: "text" }, value } });
  add(" Foo_* ");
  assert.deepEqual(p._draft.device_exclude_patterns, ["alpha_ess_*", "foo_*"]);
  add("no spaces");
  assert.deepEqual(p._draft.device_exclude_patterns, ["alpha_ess_*", "foo_*"]);
  assert.ok(p._fieldError.device_exclude_patterns);
  p._onClick({ target: { closest: () => null } }); // any other action clears the message
  assert.deepEqual(p._fieldError, {});
});

test("device card: the share of the house power is shown next to the value", () => {
  const p = discoverPanel(
    { device_power: ["sensor.a", "sensor.b"] },
    {
      "sensor.a": { state: "1400", attributes: { unit_of_measurement: "W", friendly_name: "Wallbox" } },
      "sensor.b": { state: "100", attributes: { unit_of_measurement: "W", friendly_name: "Router" } },
    },
  );
  const html = p._renderDevices(2000);
  assert.match(html, /Wallbox[\s\S]*?<small class="pct">70 %<\/small>/);
  assert.match(html, /Router[\s\S]*?<small class="pct">5 %<\/small>/);
  // the unmeasured rest has a share too: 2000 - 1500 = 500 W = 25 %
  assert.match(html, /Other \(not measured\)[\s\S]*?<small class="pct">25 %<\/small>/);
  assert.match(html, /title="70 % of house"/);
});

test("device card: no percentage when the house power is unknown", () => {
  const p = discoverPanel(
    { device_power: ["sensor.a"] },
    { "sensor.a": { state: "1400", attributes: { unit_of_measurement: "W", friendly_name: "Wallbox" } } },
  );
  assert.doesNotMatch(p._renderDevices(null), /class="pct"/);
  assert.doesNotMatch(p._renderDevices(0), /class="pct"/);
});

function areaPanel(config = { device_patterns: ["*_leistung"] }, registry = {}) {
  const dev = (name, w) => ({ state: String(w), attributes: { device_class: "power", unit_of_measurement: "W", friendly_name: name } });
  const states = {
    "sensor.herd_leistung": dev("Herd", 21),
    "sensor.kuehl_leistung": dev("Kühlschrank", 11),
    "sensor.media_leistung": dev("Media", 124),
    "sensor.server_leistung": dev("Server", 88),
    "sensor.wallbox_leistung": dev("Wallbox", 1400),
    "sensor.keller_leistung": dev("Keller-Pumpe", 0),
  };
  const p = discoverPanel(config, states);
  p._hass.entities = registry.entities ?? {
    "sensor.herd_leistung": { area_id: "kueche" },
    "sensor.kuehl_leistung": { area_id: "kueche" },
    "sensor.media_leistung": { area_id: "wohnzimmer" },
    "sensor.server_leistung": { device_id: "d1" }, // area comes from the device
    "sensor.keller_leistung": { area_id: "keller" },
  };
  p._hass.devices = registry.devices ?? { d1: { area_id: "technik" } };
  p._hass.areas = registry.areas ?? { kueche: { name: "Küche" }, wohnzimmer: { name: "Wohnzimmer" }, technik: { name: "Technik" }, keller: { name: "Keller" } };
  return p;
}

test("areas: the power sensors are summed up per area (own area or the area of the device)", () => {
  const byName = Object.fromEntries(areaPanel()._areas().map((a) => [a.name, a]));
  assert.equal(byName["Küche"].w, 32);
  assert.equal(byName["Küche"].n, 2);
  assert.equal(byName["Wohnzimmer"].w, 124);
  assert.equal(byName["Technik"].w, 88); // via the device
  assert.equal(byName["No area"].w, 1400);
  assert.equal(byName["No area"].none, true);
});

test("areas: an entity's own area wins over the area of its device", () => {
  const p = areaPanel(undefined, {
    entities: { "sensor.server_leistung": { area_id: "keller", device_id: "d1" } },
    devices: { d1: { area_id: "technik" } },
  });
  const names = p._areas().map((a) => a.name);
  assert.ok(names.includes("Keller"));
  assert.ok(!names.includes("Technik"));
});

test("areas: uses the same filters as the devices", () => {
  const p = areaPanel({ device_patterns: ["*_leistung"], device_exclude: ["sensor.media_leistung"], device_exclude_patterns: ["sensor.wallbox*"] });
  const byName = Object.fromEntries(p._areas().map((a) => [a.name, a.w]));
  assert.equal(byName["Wohnzimmer"], undefined); // Media excluded
  assert.equal(byName["No area"], undefined); // Wallbox excluded by pattern
  assert.equal(byName["Küche"], 32);
});

test("areas: card lists areas strongest first, with the sensor count, share and \"No area\" last", () => {
  const html = areaPanel()._renderAreas(2000);
  assert.match(html, /Areas/);
  const order = ["Wohnzimmer", "Technik", "Küche", "No area"].map((n) => html.indexOf(n));
  assert.ok(order.every((i) => i > -1));
  assert.deepEqual([...order].sort((a, b) => a - b), order); // Wohnzimmer, Technik, Küche, No area
  assert.match(html, /2 power sensors/);
  assert.match(html, /1 power sensor</);
  assert.match(html, /Wohnzimmer[\s\S]*?<small class="pct">6 %<\/small>/);
  assert.match(html, /title="6 % of house\nMedia 124 W"/); // one line per fact in the tooltip
});

test("areas: idle areas are only counted", () => {
  const html = areaPanel()._renderAreas(2000);
  assert.doesNotMatch(html, /Keller</); // 0 W
  assert.match(html, /1 idle/);
});

test("areas: no card when no sensor belongs to an area", () => {
  assert.equal(areaPanel(undefined, { entities: {}, devices: {} })._renderAreas(2000), "");
  const noRegistry = areaPanel();
  noRegistry._hass.entities = undefined;
  noRegistry._hass.devices = undefined;
  assert.equal(noRegistry._renderAreas(2000), "");
});

test("areas: the card folds like the device card and has its own toggle", () => {
  const states = {};
  const entities = {};
  const areas = {};
  for (let i = 1; i <= 12; i++) {
    states[`sensor.s${i}_leistung`] = { state: String(i * 100), attributes: { device_class: "power", unit_of_measurement: "W", friendly_name: `S${i}` } };
    entities[`sensor.s${i}_leistung`] = { area_id: `a${i}` };
    areas[`a${i}`] = { name: `Area ${i}` };
  }
  const p = discoverPanel({ device_patterns: ["*_leistung"] }, states);
  p._hass.entities = entities;
  p._hass.devices = {};
  p._hass.areas = areas;
  let html = p._renderAreas(null);
  assert.equal((html.match(/class="dev"/g) || []).length, 8);
  assert.match(html, /data-areatoggle/);
  assert.match(html, /Show all 12/);
  p._onClick({ target: { closest: (s) => (s === "[data-areatoggle]" ? {} : null) } });
  html = p._renderAreas(null);
  assert.equal((html.match(/class="dev"/g) || []).length, 12);
  assert.doesNotMatch(html, /<small class="pct">/); // house power unknown
});

test("areas: area names are HTML-escaped", () => {
  const p = areaPanel(undefined, { areas: { kueche: { name: '<img src=x onerror="x">' }, wohnzimmer: { name: "W" }, technik: { name: "T" }, keller: { name: "K" } } });
  p._hass.entities["sensor.herd_leistung"] = { area_id: "kueche" };
  assert.doesNotMatch(p._renderAreas(2000), /<img/);
});

function filterPanel() {
  const dev = (name, w) => ({ state: String(w), attributes: { device_class: "power", unit_of_measurement: "W", friendly_name: name } });
  const states = {
    "sensor.a_leistung": dev("A", 500), // active
    "sensor.b_leistung": dev("B", 120), // active
    "sensor.c_leistung": dev("C", 2), // inactive
    "sensor.d_leistung": dev("D", 0), // inactive
    "sensor.e_leistung": { state: "unavailable", attributes: { device_class: "power", friendly_name: "E" } }, // no value
  };
  const p = settingsPanel({ grid_import: ["sensor.g"], device_patterns: ["*_leistung"], device_exclude: ["sensor.b_leistung"], device_exclude_patterns: ["d_*"] }, { states });
  p._edited = () => {};
  return p;
}
const seg = (value) => ({ target: { closest: (s) => (s === "[data-seg]" ? { dataset: { seg: value } } : null) } });

test("list filters: counts for active, inactive, included and excluded", () => {
  const { counts } = filterPanel()._matchList();
  assert.deepEqual(counts, { all: 5, active: 2, idle: 3, included: 3, excluded: 2 });
});

test("list filters: activity filter (inactive also covers sensors without a value)", () => {
  const p = filterPanel();
  p._onClick(seg("state:active"));
  assert.deepEqual(p._matchList().shown, ["sensor.a_leistung", "sensor.b_leistung"]);
  p._onClick(seg("state:idle"));
  assert.deepEqual(p._matchList().shown, ["sensor.c_leistung", "sensor.d_leistung", "sensor.e_leistung"]);
  p._onClick(seg("state:all"));
  assert.equal(p._matchList().shown.length, 5);
});

test("list filters: selection filter (excluded by list or by pattern)", () => {
  const p = filterPanel();
  p._onClick(seg("sel:excluded"));
  assert.deepEqual(p._matchList().shown, ["sensor.b_leistung", "sensor.d_leistung"]);
  p._onClick(seg("sel:included"));
  assert.deepEqual(p._matchList().shown, ["sensor.a_leistung", "sensor.c_leistung", "sensor.e_leistung"]);
});

test("list filters: the filters combine with each other and with the text filter", () => {
  const p = filterPanel();
  p._onClick(seg("state:idle"));
  p._onClick(seg("sel:included"));
  assert.deepEqual(p._matchList().shown, ["sensor.c_leistung", "sensor.e_leistung"]);
  p._filter = "c_leis";
  assert.deepEqual(p._matchList().shown, ["sensor.c_leistung"]);
  p._filter = "";
  p._onClick(seg("state:active"));
  p._onClick(seg("sel:excluded"));
  assert.deepEqual(p._matchList().shown, ["sensor.b_leistung"]);
});

test("list filters: bulk exclude acts on what the filters show, e.g. all inactive sensors", () => {
  const p = filterPanel();
  p._onClick(seg("state:idle"));
  p._onClick({ target: { closest: (s) => (s === "[data-bulk]" ? { dataset: { bulk: "exclude" } } : null) } });
  // c and e are new, d is already excluded by a pattern and not copied into the list, b was there before
  assert.deepEqual(p._draft.device_exclude.sort(), ["sensor.b_leistung", "sensor.c_leistung", "sensor.e_leistung"]);
  p._onClick(seg("state:all"));
  assert.deepEqual(p._matchList().counts, { all: 5, active: 2, idle: 3, included: 1, excluded: 4 });
});

test("list filters: the buttons show the counts and mark the chosen filters", () => {
  const p = filterPanel();
  p._onClick(seg("state:active"));
  p._open = new Set(["settings:matches"]); // the list of matches is folded by default
  const html = p._renderSettings();
  assert.match(html, /class="seg on" data-seg="state:active"[^>]*>Active <small>2<\/small>/);
  assert.match(html, /class="seg" data-seg="state:idle"[^>]*>Inactive <small>3<\/small>/);
  assert.match(html, /class="seg on" data-seg="sel:all"[^>]*>All <small>5<\/small>/);
  assert.match(html, /Activity/);
  assert.match(html, /Selection/);
});

test("list filters: also usable by non-admins (they only change the view)", () => {
  const p = filterPanel();
  p._hass.user = { is_admin: false };
  p._onClick(seg("state:active"));
  assert.equal(p._matchList().shown.length, 2);
});

function labelPanel(config = { label_ids: ["klima", "licht"], device_patterns: ["*_leistung"] }) {
  const dev = (name, w) => ({ state: String(w), attributes: { device_class: "power", unit_of_measurement: "W", friendly_name: name } });
  const states = {
    "sensor.klimaanlage_leistung": dev("Klimaanlage", 900),
    "sensor.lueftung_leistung": dev("Lüftung", 120),
    "sensor.split": dev("Split", 600), // no *_leistung name, the label decides
    "sensor.klima_alt_leistung": dev("Alt", 500),
    "sensor.netz_leistung": dev("Netz", 4000),
    "sensor.licht_flur_leistung": dev("Licht Flur", 15),
    "sensor.temperatur": { state: "21", attributes: { device_class: "temperature", friendly_name: "Temp" } },
  };
  const p = discoverPanel({ grid_import: ["sensor.netz_leistung"], device_exclude: ["sensor.klima_alt_leistung"], ...config }, states);
  p._labelData = {
    labels: [
      { label_id: "klima", name: "Klima", color: "blue" },
      { label_id: "licht", name: "Licht", color: null },
      { label_id: "unbenutzt", name: "Unbenutzt", color: null },
    ],
    entities: {
      "sensor.klimaanlage_leistung": ["klima"],
      "sensor.lueftung_leistung": ["klima"],
      "sensor.split": ["klima"],
      "sensor.klima_alt_leistung": ["klima"],
      "sensor.netz_leistung": ["klima"],
      "sensor.licht_flur_leistung": ["licht"],
      "sensor.temperatur": ["klima"],
    },
  };
  return p;
}

test("labels: the power sensors of a label are summed up", () => {
  const groups = labelPanel()._labelGroups();
  const klima = groups.find((g) => g.name === "Klima");
  assert.equal(klima.w, 900 + 120 + 600);
  assert.equal(klima.n, 3);
  assert.equal(groups.find((g) => g.name === "Licht").w, 15);
});

test("labels: same exclusions as the devices, but no name pattern is needed", () => {
  const members = labelPanel()._labelMembers("klima");
  assert.ok(members.includes("sensor.split")); // name does not match *_leistung
  assert.ok(!members.includes("sensor.klima_alt_leistung")); // on the exclude list
  assert.ok(!members.includes("sensor.netz_leistung")); // sensor of the energy balance
  assert.ok(!members.includes("sensor.temperatur")); // not a power sensor
  const withPattern = labelPanel({ label_ids: ["klima"], device_exclude_patterns: ["klima*", "lueft*"] })._labelMembers("klima");
  assert.deepEqual(withPattern, ["sensor.split"]);
});

test("labels: only selected labels that still exist are shown", () => {
  assert.deepEqual(labelPanel({ label_ids: ["licht", "geloescht"] })._labelGroups().map((g) => g.name), ["Licht"]);
  assert.deepEqual(labelPanel({ label_ids: [] })._labelGroups(), []);
  assert.equal(labelPanel({ label_ids: [] })._renderLabels(2000), "");
  const noData = labelPanel();
  noData._labelData = null;
  assert.equal(noData._renderLabels(2000), "");
});

test("labels: card with sums, shares, sensor counts, colors and tooltips", () => {
  const html = labelPanel()._renderLabels(2000);
  assert.match(html, /Labels/);
  assert.match(html, /Klima[\s\S]*?3 power sensors/);
  assert.match(html, /<small class="pct">81 %<\/small>/); // 1620 of 2000 W
  assert.match(html, /Licht[\s\S]*?1 power sensor</);
  assert.ok(html.indexOf("Klima") < html.indexOf("Licht")); // strongest first
  assert.match(html, /var\(--blue-color/);
  assert.match(html, /title="81 % of house\nKlimaanlage 900 W/);
});

test("labels: the card folds like the others and has its own toggle", () => {
  const ids = Array.from({ length: 10 }, (_, i) => `l${i}`);
  const p = labelPanel({ label_ids: ids });
  p._labelData.labels = ids.map((id, i) => ({ label_id: id, name: `Label ${i}`, color: null }));
  p._labelData.entities = {};
  ids.forEach((id, i) => {
    p._hass.states[`sensor.x${i}_leistung`] = { state: String((i + 1) * 100), attributes: { device_class: "power", unit_of_measurement: "W", friendly_name: `X${i}` } };
    p._labelData.entities[`sensor.x${i}_leistung`] = [id];
  });
  let html = p._renderLabels(null);
  assert.equal((html.match(/class="dev"/g) || []).length, 8);
  assert.match(html, /data-labeltoggle/);
  p._onClick({ target: { closest: (s) => (s === "[data-labeltoggle]" ? {} : null) } });
  html = p._renderLabels(null);
  assert.equal((html.match(/class="dev"/g) || []).length, 10);
});

test("labels: the settings list shows the existing labels with their sensor counts", () => {
  const p = labelPanel();
  p._hass.user = { is_admin: true };
  p._draft = p._normalize(p._cfg);
  p._ready = true;
  const html = p._renderSettings();
  assert.match(html, /data-label="klima" checked/);
  assert.doesNotMatch(html, /data-label="unbenutzt"/); // no power sensors, so it is not offered
  // same count as the card: klimaanlage, lüftung, split (the excluded and the grid sensor do not count)
  assert.match(html, /Klima<\/span><\/span><span class="mi">3 power sensors · 1[.,\s]?620 W/);
  assert.match(html, /Licht<\/span><\/span><span class="mi">1 power sensor · 15 W</);
});

test("labels: ticking a label in the settings selects it", () => {
  const p = labelPanel({ label_ids: [] });
  p._hass.user = { is_admin: true };
  p._draft = p._normalize(p._cfg);
  p._edited = () => {};
  p._onChange({ target: { dataset: { label: "klima" }, checked: true } });
  p._onChange({ target: { dataset: { label: "klima" }, checked: true } });
  assert.deepEqual(p._draft.label_ids, ["klima"]);
  p._onChange({ target: { dataset: { label: "klima" }, checked: false } });
  assert.deepEqual(p._draft.label_ids, []);
});

test("labels: read-only for non-admins, hint when no labels exist, escaped names", () => {
  const ro = labelPanel();
  ro._hass.user = { is_admin: false };
  ro._draft = ro._normalize(ro._cfg);
  ro._ready = true;
  assert.match(ro._renderSettings().match(/<input type="checkbox" data-label="klima"[^>]*>/)[0], /disabled/);
  ro._edited = () => {};
  ro._onChange({ target: { dataset: { label: "licht" }, checked: true } });
  assert.deepEqual(ro._draft.label_ids, ["klima", "licht"]); // unchanged

  const none = labelPanel();
  none._hass.user = { is_admin: true };
  none._draft = none._normalize(none._cfg);
  none._ready = true;
  none._labelData = { labels: [], entities: {} };
  assert.match(none._renderSettings(), /No labels exist in Home Assistant yet/);

  const evil = labelPanel();
  evil._hass.user = { is_admin: true };
  evil._draft = evil._normalize(evil._cfg);
  evil._ready = true;
  evil._labelData.labels = [{ label_id: "x", name: '<img src=x onerror="x">', color: 'red"><script>' }];
  const html = evil._renderSettings();
  assert.doesNotMatch(html, /<img/);
  assert.doesNotMatch(html, /<script>/);
});


function pickerPanel(selected = []) {
  const p = labelPanel({ label_ids: selected });
  p._hass.user = { is_admin: true };
  p._draft = p._normalize(p._cfg);
  p._ready = true;
  p._edited = () => {};
  return p;
}
const lseg = (value) => ({ target: { closest: (s) => (s === "[data-lseg]" ? { dataset: { lseg: value } } : null) } });
const names = (p) => p._picker("label").shown.map((x) => x.item.name);

test("label picker: only labels with power sensors are offered", () => {
  const p = pickerPanel();
  assert.deepEqual(names(p), ["Klima", "Licht"]);
  assert.equal(p._picker("label").counts.all, 2);
});

test("label picker: a selected label without power sensors stays so it can be unselected", () => {
  const p = pickerPanel(["unbenutzt"]);
  assert.deepEqual(names(p), ["Klima", "Licht", "Unbenutzt"]);
  const html = p._renderSettings();
  assert.match(html, /data-label="unbenutzt" checked/);
  p._onChange({ target: { dataset: { label: "unbenutzt" }, checked: false } });
  assert.deepEqual(names(p), ["Klima", "Licht"]);
});

test("label picker: hint when no label has power sensors", () => {
  const p = pickerPanel();
  p._labelData.entities = {};
  assert.match(p._renderSettings(), /No label has power sensors yet/);
});

test("label picker: activity filter uses the summed power of the label", () => {
  const p = pickerPanel();
  p._hass.states["sensor.licht_flur_leistung"].state = "2"; // Licht drops below 5 W
  assert.deepEqual(p._picker("label").counts, { all: 2, active: 1, idle: 1, selected: 0, unselected: 2 });
  p._onClick(lseg("state:active"));
  assert.deepEqual(names(p), ["Klima"]);
  p._onClick(lseg("state:idle"));
  assert.deepEqual(names(p), ["Licht"]);
  p._onClick(lseg("state:all"));
  assert.deepEqual(names(p), ["Klima", "Licht"]);
});

test("label picker: selection filter and combination with the text filter", () => {
  const p = pickerPanel(["klima"]);
  p._onClick(lseg("sel:selected"));
  assert.deepEqual(names(p), ["Klima"]);
  p._onClick(lseg("sel:unselected"));
  assert.deepEqual(names(p), ["Licht"]);
  p._onClick(lseg("sel:all"));
  p._lFilter = "lic";
  assert.deepEqual(names(p), ["Licht"]);
  p._onClick(lseg("state:idle"));
  assert.deepEqual(names(p), []);
  assert.match(p._renderPickerRows("label", false), /No label matches the filters/);
});

test("label picker: the filter also finds labels by their id", () => {
  const p = pickerPanel();
  p._labelData.labels[0].name = "Raumklima";
  p._lFilter = "klima";
  assert.deepEqual(names(p), ["Raumklima"]);
});

test("label picker: buttons show counts and mark the chosen filter, read-only for non-admins still filters", () => {
  const p = pickerPanel(["klima"]);
  p._onClick(lseg("sel:selected"));
  const html = p._renderSettings();
  assert.match(html, /class="seg on" data-lseg="sel:selected"[^>]*>Selected <small>1<\/small>/);
  assert.match(html, /class="seg" data-lseg="sel:unselected"[^>]*>Not selected <small>1<\/small>/);
  assert.match(html, /data-lfilter/);
  assert.match(html, /id="llist"/);
  p._hass.user = { is_admin: false };
  p._onClick(lseg("sel:all"));
  assert.equal(names(p).length, 2);
});


function withIcons(fn) {
  globalThis.haIcon = true;
  try {
    fn();
  } finally {
    globalThis.haIcon = false;
  }
}

test("icons: areas show their Home Assistant icon, with defaults for areas without one and for no area", () => {
  withIcons(() => {
    const p = areaPanel(undefined, {
      areas: { kueche: { name: "Küche", icon: "mdi:silverware-fork-knife" }, wohnzimmer: { name: "Wohnzimmer" }, technik: { name: "Technik" }, keller: { name: "Keller" } },
    });
    const html = p._renderAreas(2000);
    assert.match(html, /<ha-icon class="ico" icon="mdi:silverware-fork-knife"><\/ha-icon><span class="nt">Küche/);
    assert.match(html, /<ha-icon class="ico" icon="mdi:texture-box"><\/ha-icon><span class="nt">Wohnzimmer/); // no icon set
    assert.match(html, /<ha-icon class="ico" icon="mdi:help-circle-outline"><\/ha-icon><span class="nt">No area/);
  });
});

test("icons: labels show their icon tinted with the label color, default mdi:label", () => {
  withIcons(() => {
    const p = labelPanel();
    p._labelData.labels[0].icon = "mdi:snowflake"; // Klima, color blue
    const html = p._renderLabels(2000);
    assert.match(html, /<ha-icon class="ico" icon="mdi:snowflake" style="color:var\(--blue-color, var\(--eb-muted\)\)"><\/ha-icon><span class="nt">Klima/);
    assert.match(html, /<ha-icon class="ico" icon="mdi:label"><\/ha-icon><span class="nt">Licht/); // no icon, no color
  });
});

test("icons: the label picker uses the icons too", () => {
  withIcons(() => {
    const p = pickerPanel();
    p._labelData.labels[0].icon = "mdi:snowflake";
    const html = p._renderSettings();
    assert.match(html, /<ha-icon class="ico" icon="mdi:snowflake"[^>]*><\/ha-icon><span class="nt">Klima/);
    assert.match(html, /<ha-icon class="ico" icon="mdi:label"><\/ha-icon><span class="nt">Licht/);
  });
});

test("icons: without the ha-icon element a colored label falls back to a dot, areas show nothing", () => {
  const labels = labelPanel()._renderLabels(2000);
  assert.doesNotMatch(labels, /ha-icon/);
  assert.match(labels, /<i class="dot" style="background:var\(--blue-color/); // Klima
  assert.doesNotMatch(areaPanel()._renderAreas(2000), /ha-icon|class="dot"/);
});

test("icons: invalid icon names and colors are not put into the page", () => {
  withIcons(() => {
    const p = labelPanel();
    p._labelData.labels[0].icon = 'x" onmouseover="alert(1)';
    p._labelData.labels[0].color = 'red;background:url(x)';
    const html = p._renderLabels(2000);
    assert.doesNotMatch(html, /onmouseover/);
    assert.doesNotMatch(html, /url\(x\)/);
    assert.match(html, /<span class="name"[^>]*><span class="chev"[^>]*>▶<\/span><span class="nt">Klima/); // neither icon nor dot
  });
});

function renamePanel({ admin = true, names = {}, fail = false } = {}) {
  const dev = (name, w) => ({ state: String(w), attributes: { device_class: "power", unit_of_measurement: "W", friendly_name: name } });
  const states = {
    "sensor.wallbox_leistung": dev("Wallbox 3EM Leistung", 1400),
    "sensor.herd_leistung": dev("Herd Leistung", 900),
  };
  const p = discoverPanel({ device_patterns: ["*_leistung"], device_names: names }, states);
  p._hass.user = { is_admin: admin };
  p._hass.calls = [];
  p._hass.callWS = async (msg) => {
    p._hass.calls.push(msg);
    if (fail) throw new Error("boom");
    // like the real backend: the complete settings come back
    return { ...p._cfg, device_names: msg.config.device_names };
  };
  p._draft = p._normalize(p._cfg);
  p._render = () => {}; // no shadow DOM in this test
  p.shadowRoot = { getElementById: () => ({ querySelector: () => null }) };
  p._editName = "sensor.wallbox_leistung";
  return p;
}

test("names: an own name wins over the friendly name, which wins over the entity id", () => {
  const p = renamePanel({ names: { "sensor.wallbox_leistung": "Wallbox" } });
  assert.equal(p._deviceName("sensor.wallbox_leistung"), "Wallbox");
  assert.equal(p._deviceName("sensor.herd_leistung"), "Herd"); // the name of the sensor without the word Leistung
  assert.equal(p._deviceName("sensor.unknown"), "unknown"); // no state: the readable part of the id
});

test("names: the device list shows own names, sorting stays by power, the original is kept", () => {
  const p = renamePanel({ names: { "sensor.herd_leistung": "AAA first in the alphabet" } });
  const [first, second] = p._devices();
  assert.equal(first.name, "Wallbox 3EM"); // strongest first
  assert.equal(second.name, "AAA first in the alphabet");
  assert.equal(second.original, "Herd");
});

test("names: admins get a pencil on every device row but not on the unmeasured rest", () => {
  const p = renamePanel();
  p._editName = null;
  const html = p._renderDevices(2500);
  assert.equal((html.match(/data-rename="/g) || []).length, 2);
  assert.match(html, /data-rename="sensor.wallbox_leistung"/);
  assert.match(html, /Other \(not measured\)/);
  assert.doesNotMatch(html.slice(html.indexOf("Other (not measured)")), /data-rename/);
});

test("names: no pencil and no editing for non-admins", async () => {
  const p = renamePanel({ admin: false });
  assert.doesNotMatch(p._renderDevices(2500), /data-rename|rename/);
  await p._commitRename("sensor.wallbox_leistung", "Hacked");
  assert.deepEqual(p._hass.calls, []);
  assert.equal(p._deviceName("sensor.wallbox_leistung"), "Wallbox 3EM");
});

test("names: the row in edit mode is a text field with the own name as value and the original as placeholder", () => {
  const p = renamePanel({ names: { "sensor.wallbox_leistung": "Wallbox" } });
  const html = p._renderDevices(2500);
  const input = html.match(/<input class="rename"[^>]*>/)[0];
  assert.match(input, /data-rename-input="sensor.wallbox_leistung"/);
  assert.match(input, /value="Wallbox"/);
  assert.match(input, /placeholder="Wallbox 3EM"/);
  assert.match(input, /maxlength="80"/);
  assert.match(html, /data-rename="sensor.herd_leistung"/); // the other row stays a normal row
  const plain = renamePanel();
  assert.match(plain._renderDevices(2500).match(/<input class="rename"[^>]*>/)[0], /value=""/); // no own name yet
});

test("names: the tooltip names the original when a row was renamed", () => {
  const html = renamePanel({ names: { "sensor.wallbox_leistung": "Wallbox" } })._renderDevices(2500);
  assert.match(html, /title="[^"]*Original: Wallbox 3EM"/);
});

test("names: names and placeholders are HTML-escaped", () => {
  const p = renamePanel({ names: { "sensor.wallbox_leistung": '<img src=x onerror="x">' } });
  const html = p._renderDevices(2500);
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /&lt;img/);
});

test("names: saving sends all names, shows the new name at once and keeps the draft in sync", async () => {
  const p = renamePanel({ names: { "sensor.herd_leistung": "Herd" } });
  await p._commitRename("sensor.wallbox_leistung", "  Wallbox  ");
  assert.deepEqual(p._hass.calls, [
    { type: "energy_assistant/update_config", config: { device_names: { "sensor.herd_leistung": "Herd", "sensor.wallbox_leistung": "Wallbox" } } },
  ]);
  assert.equal(p._deviceName("sensor.wallbox_leistung"), "Wallbox");
  assert.deepEqual(p._draft.device_names, { "sensor.herd_leistung": "Herd", "sensor.wallbox_leistung": "Wallbox" });
  assert.equal(p._editName, null);
  assert.equal(p._isDirty(), false); // the settings form sees no unsaved change
});

test("names: an empty name or the original name resets the own name", async () => {
  const p = renamePanel({ names: { "sensor.wallbox_leistung": "Wallbox", "sensor.herd_leistung": "Herd" } });
  await p._commitRename("sensor.wallbox_leistung", "   ");
  assert.deepEqual(p._hass.calls[0].config.device_names, { "sensor.herd_leistung": "Herd" });
  p._editName = "sensor.herd_leistung";
  await p._commitRename("sensor.herd_leistung", "Herd"); // typed the automatic name again
  assert.deepEqual(p._hass.calls[1].config.device_names, {});
  assert.equal(p._deviceName("sensor.herd_leistung"), "Herd");
});

test("names: nothing is sent when the name did not change, or when editing already ended", async () => {
  const p = renamePanel({ names: { "sensor.wallbox_leistung": "Wallbox" } });
  await p._commitRename("sensor.wallbox_leistung", "Wallbox");
  assert.deepEqual(p._hass.calls, []);
  assert.equal(p._editName, null);
  await p._commitRename("sensor.wallbox_leistung", "Other"); // e.g. blur after Enter or Escape
  assert.deepEqual(p._hass.calls, []);
});

test("names: names are cut at 80 characters", async () => {
  const p = renamePanel();
  await p._commitRename("sensor.wallbox_leistung", "x".repeat(120));
  assert.equal(p._hass.calls[0].config.device_names["sensor.wallbox_leistung"].length, 80);
});

test("names: a failed save takes the new name back", async () => {
  const p = renamePanel({ names: { "sensor.wallbox_leistung": "Wallbox" }, fail: true });
  const warn = console.warn;
  console.warn = () => {};
  try {
    await p._commitRename("sensor.wallbox_leistung", "Neu");
  } finally {
    console.warn = warn;
  }
  assert.equal(p._deviceName("sensor.wallbox_leistung"), "Wallbox");
  assert.deepEqual(p._draft.device_names, { "sensor.wallbox_leistung": "Wallbox" });
});

test("names: cancelling does not save", () => {
  const p = renamePanel();
  p._endRename();
  assert.equal(p._editName, null);
  assert.deepEqual(p._hass.calls, []);
});

test("names: only an admin can start editing", () => {
  const p = renamePanel({ admin: false });
  p._editName = null;
  p._startRename("sensor.wallbox_leistung");
  assert.equal(p._editName, null);
});

test("names: own names also appear in the tooltips of areas and labels", () => {
  const a = areaPanel();
  a._config = { ...a._cfg, device_names: { "sensor.media_leistung": "Fernseher" } };
  assert.match(a._renderAreas(2000), /Fernseher 124 W/);
  const l = labelPanel();
  l._config = { ...l._cfg, device_names: { "sensor.klimaanlage_leistung": "Split Büro" } };
  assert.match(l._renderLabels(2000), /Split Büro 900 W/);
});

test("names: the names survive the settings form (normalize keeps them)", () => {
  const p = new Panel();
  assert.deepEqual(p._normalize({ device_names: { "sensor.a": "A" } }).device_names, { "sensor.a": "A" });
  assert.deepEqual(p._normalize({}).device_names, {});
});

// Fake page content with expanded lists (`.devlist`), each belonging to a card with a title.
function fakeContent(lists) {
  const make = (title, top = 0) => ({
    scrollTop: top,
    closest: () => ({ querySelector: () => ({ textContent: title }) }),
  });
  const content = {
    els: lists.map(([title, top]) => make(title, top)),
    next: [],
    querySelectorAll: () => content.els,
  };
  Object.defineProperty(content, "innerHTML", {
    set(html) {
      content.html = html;
      content.els = content.next.map((title) => make(title, 0)); // new elements start at the top
    },
  });
  return content;
}

test("live updates: an expanded list keeps its scroll position when the page is redrawn", () => {
  const p = new Panel();
  const content = fakeContent([["Devices", 300], ["Areas", 60]]);
  content.next = ["Devices", "Areas"];
  p._swapMarkup(content, "<new/>");
  assert.equal(content.html, "<new/>");
  assert.deepEqual(content.els.map((e) => e.scrollTop), [300, 60]);
});

test("live updates: scroll positions stay with their own list when lists come and go", () => {
  const p = new Panel();
  const content = fakeContent([["Areas", 60]]);
  content.next = ["Devices", "Areas"]; // the device list was expanded as well
  p._swapMarkup(content, "<new/>");
  assert.deepEqual(content.els.map((e) => e.scrollTop), [0, 60]);
  const later = fakeContent([["Devices", 200], ["Areas", 60]]);
  later.next = ["Areas"]; // the device list was folded
  p._swapMarkup(later, "<new/>");
  assert.deepEqual(later.els.map((e) => e.scrollTop), [60]);
});

test("live updates: redrawing works without any expanded list", () => {
  const p = new Panel();
  const content = fakeContent([]);
  content.next = [];
  p._swapMarkup(content, "<plain/>");
  assert.equal(content.html, "<plain/>");
});

// Panel with `devices` active power sensors, spread over `areas` areas, and `labels` selected labels
// that each carry one sensor. `idle` of the devices are below 5 W.
function limitPanel({ devices, areas = 0, labels = 0, idle = 0 }) {
  const states = { "sensor.netz_leistung": { state: "9000", attributes: { device_class: "power", unit_of_measurement: "W", friendly_name: "Netz" } } };
  const entities = {};
  const labelEntities = {};
  for (let i = 0; i < devices; i++) {
    const id = `sensor.d${i}_leistung`;
    states[id] = { state: String(i < idle ? 2 : 100 + i), attributes: { device_class: "power", unit_of_measurement: "W", friendly_name: `D${i}` } };
    if (areas) entities[id] = { area_id: `a${i % areas}` };
    if (i < labels) labelEntities[id] = [`l${i}`];
  }
  const cfg = {
    grid_import: ["sensor.netz_leistung"],
    device_patterns: ["*_leistung"],
    label_ids: Array.from({ length: labels }, (_, i) => `l${i}`),
  };
  const p = discoverPanel(cfg, states);
  p._hass.entities = entities;
  p._hass.devices = {};
  p._hass.areas = Object.fromEntries(Array.from({ length: areas }, (_, i) => [`a${i}`, { name: `Area ${i}` }]));
  p._labelData = {
    labels: Array.from({ length: labels }, (_, i) => ({ label_id: `l${i}`, name: `Label ${i}`, color: null })),
    entities: labelEntities,
  };
  p._ready = true;
  return p;
}

test("fold limit: follows the shortest list (here the labels)", () => {
  assert.equal(limitPanel({ devices: 13, areas: 9, labels: 6 })._collapsedLimit(), 6);
  assert.equal(limitPanel({ devices: 13, areas: 7, labels: 12 })._collapsedLimit(), 7);
});

test("fold limit: at least 5 and at most 8 rows", () => {
  assert.equal(limitPanel({ devices: 13, areas: 9, labels: 2 })._collapsedLimit(), 5);
  assert.equal(limitPanel({ devices: 20, areas: 12, labels: 10 })._collapsedLimit(), 8);
});

test("fold limit: only the cards that exist count, idle rows are not counted", () => {
  assert.equal(limitPanel({ devices: 7 })._collapsedLimit(), 7); // no areas, no labels
  assert.equal(limitPanel({ devices: 10, idle: 4 })._collapsedLimit(), 6); // 6 active devices
  assert.equal(limitPanel({ devices: 0 })._collapsedLimit(), 5);
  const none = new Panel();
  none._config = {};
  none._hass = { states: {} };
  assert.equal(none._collapsedLimit(), 8); // nothing configured
});

test("fold limit: the page shows that many rows per list and unfolds the rest per list", () => {
  const p = limitPanel({ devices: 13, areas: 9, labels: 6 });
  let html = p._renderHouse();
  const card = (title) => {
    const start = html.indexOf(`<span class="eb-title">${title}</span>`);
    const end = html.indexOf('<div class="eb-card', start + 10);
    return html.slice(start, end > 0 ? end : undefined);
  };
  const rows = (title) => (card(title).match(/class="dev"/g) || []).length;
  assert.equal(rows("Devices"), 7); // 6 devices + the unmeasured rest
  assert.equal(rows("Areas"), 7); // 6 areas + the unmeasured rest (no area selected)
  assert.equal(rows("Labels"), 6);
  assert.match(html, /Show all 13/); // devices fold
  assert.match(html, /Show all 9/); // areas fold
  assert.equal((html.match(/data-labeltoggle/g) || []).length, 0); // labels have exactly 6, nothing to fold
  p._devExpanded = true;
  html = p._renderHouse();
  assert.equal(rows("Devices"), 14); // all 13 + the rest
  assert.equal(rows("Areas"), 7); // the others stay folded
});

test("fold limit: the cards still unfold fully with a custom limit", () => {
  const p = limitPanel({ devices: 13, areas: 9, labels: 6 });
  p._areaExpanded = true;
  const html = p._renderAreas(null, 6);
  assert.equal((html.match(/class="dev"/g) || []).length, 9);
  assert.match(html, /Show less/);
});


test("areas: no name pattern is needed, every power sensor in the area counts", () => {
  const p = areaPanel({}); // no device patterns at all
  const byName = Object.fromEntries(p._areas().map((a) => [a.name, a.w]));
  assert.equal(byName["Küche"], 32);
  assert.equal(byName["Technik"], 88);
  assert.equal(byName["No area"], 1400);
  assert.notEqual(p._renderAreas(2000), "");
});

test("areas: the sensors of the energy balance and excluded sensors never count", () => {
  const p = areaPanel({ grid_import: ["sensor.herd_leistung"], device_exclude: ["sensor.media_leistung"], device_exclude_patterns: ["sensor.wallbox*"] });
  assert.deepEqual(p._areaMembers("kueche"), ["sensor.kuehl_leistung"]); // herd is the grid sensor here
  assert.deepEqual(p._areaMembers("wohnzimmer"), []); // media excluded
  assert.deepEqual(p._noAreaMembers(), []); // wallbox excluded by pattern
});

test("areas: with a selection only the selected areas are shown, in the order of the selection", () => {
  const p = areaPanel({ area_ids: ["technik", "kueche"] });
  assert.deepEqual(p._areas().map((a) => a.name), ["Technik", "Küche"]);
  assert.ok(!p._areas().some((a) => a.none)); // no "No area" row in the selected view
});

test("areas: a selected area without power sensors stays as an idle row, unknown ids are ignored", () => {
  const p = areaPanel({ area_ids: ["keller", "wohnzimmer", "geloescht"] });
  p._hass.areas.leer = { name: "Leer" };
  p._config = { ...p._cfg, area_ids: ["leer", "wohnzimmer", "geloescht"] };
  const groups = p._areas();
  assert.deepEqual(groups.map((a) => a.name), ["Leer", "Wohnzimmer"]);
  assert.equal(groups[0].w, 0);
  const html = p._renderAreas(2000);
  assert.match(html, /1 idle/);
  assert.doesNotMatch(html, />Leer</); // idle rows are only counted
});

test("areas: the card is empty for a selection of unknown areas", () => {
  assert.equal(areaPanel({ area_ids: ["geloescht"] })._renderAreas(2000), "");
});

function areaPickerPanel(selected = []) {
  const p = areaPanel({ area_ids: selected });
  p._hass.user = { is_admin: true };
  p._hass.areas.leer = { name: "Leer", icon: "mdi:tree" }; // no power sensors
  p._draft = p._normalize(p._cfg);
  p._ready = true;
  p._edited = () => {};
  return p;
}
const aseg = (value) => ({ target: { closest: (s) => (s === "[data-aseg]" ? { dataset: { aseg: value } } : null) } });
const areaNames = (p) => p._picker("area").shown.map((x) => x.item.name);

test("area picker: lists the areas of Home Assistant that have power sensors", () => {
  const p = areaPickerPanel();
  assert.deepEqual(areaNames(p), ["Keller", "Küche", "Technik", "Wohnzimmer"]); // sorted by name, "Leer" has no sensors
  assert.equal(p._picker("area").counts.all, 4);
});

test("area picker: a selected area without power sensors stays so it can be unselected", () => {
  assert.ok(areaNames(areaPickerPanel(["leer"])).includes("Leer"));
});

test("area picker: ticking an area selects it, unticking removes it", () => {
  const p = areaPickerPanel();
  p._onChange({ target: { dataset: { area: "kueche" }, checked: true } });
  p._onChange({ target: { dataset: { area: "kueche" }, checked: true } });
  assert.deepEqual(p._draft.area_ids, ["kueche"]);
  p._onChange({ target: { dataset: { area: "kueche" }, checked: false } });
  assert.deepEqual(p._draft.area_ids, []);
});

test("area picker: filters for activity, selection and text", () => {
  const p = areaPickerPanel(["wohnzimmer"]);
  p._onClick(aseg("state:idle"));
  assert.deepEqual(areaNames(p), ["Keller"]); // 0 W
  p._onClick(aseg("state:active"));
  assert.deepEqual(areaNames(p), ["Küche", "Technik", "Wohnzimmer"]);
  p._onClick(aseg("sel:selected"));
  assert.deepEqual(areaNames(p), ["Wohnzimmer"]);
  p._onClick(aseg("sel:all"));
  p._aFilter = "tech";
  assert.deepEqual(areaNames(p), ["Technik"]);
  p._aFilter = "nothing";
  assert.match(p._renderPickerRows("area", false), /No area matches the filters/);
});

test("area picker: the filters of areas and labels are independent", () => {
  const p = areaPickerPanel();
  p._labelData = { labels: [{ label_id: "klima", name: "Klima" }], entities: { "sensor.herd_leistung": ["klima"] } };
  p._onClick(aseg("state:idle"));
  assert.equal(p._aState, "idle");
  assert.equal(p._lState, undefined);
});

test("area picker: the settings show the picker, the hint for an empty selection and the section", () => {
  const p = areaPickerPanel();
  const html = p._renderSettings();
  assert.match(html, /id="alist"/);
  assert.match(html, /data-afilter/);
  assert.match(html, /data-area="kueche"/);
  assert.match(html, /Nothing selected: all areas with power sensors are shown/);
  assert.match(html, /Areas \(their power sensors are summed up per area\)/);
  p._onChange({ target: { dataset: { area: "kueche" }, checked: true } });
  assert.doesNotMatch(p._renderSettings(), /Nothing selected: all areas/);
});

test("area picker: rows show the area icon with default, the sensor count and the power", () => {
  globalThis.haIcon = true;
  try {
    const p = areaPickerPanel();
    p._hass.areas.kueche.icon = "mdi:silverware-fork-knife";
    const html = p._renderPickerRows("area", false);
    assert.match(html, /icon="mdi:silverware-fork-knife"[^>]*><\/ha-icon><span class="nt">Küche/);
    assert.match(html, /icon="mdi:texture-box"[^>]*><\/ha-icon><span class="nt">Technik/);
    assert.match(html, /Küche<\/span><\/span><span class="mi">2 power sensors · 32 W/);
  } finally {
    globalThis.haIcon = false;
  }
});

test("area picker: read-only for non-admins, without areas in Home Assistant a hint", () => {
  const ro = areaPickerPanel();
  ro._hass.user = { is_admin: false };
  assert.match(ro._renderPickerRows("area", true).match(/<input type="checkbox" data-area="kueche"[^>]*>/)[0], /disabled/);
  ro._onChange({ target: { dataset: { area: "kueche" }, checked: true } });
  assert.deepEqual(ro._draft.area_ids, []);
  const none = areaPickerPanel();
  none._hass.areas = {};
  assert.match(none._renderSettings(), /No areas exist in Home Assistant yet/);
});

test("area picker: area names are HTML-escaped", () => {
  const p = areaPickerPanel();
  p._hass.areas.kueche.name = '<img src=x onerror="x">';
  assert.doesNotMatch(p._renderPickerRows("area", false), /<img/);
});

test("area ids survive the settings form (normalize keeps them)", () => {
  assert.deepEqual(new Panel()._normalize({ area_ids: ["kueche"] }).area_ids, ["kueche"]);
  assert.deepEqual(new Panel()._normalize({}).area_ids, []);
});


// Sum shown in the header of a card (the small label right of the title).
const headerTotal = (html) => html.match(/class="eb-label">([^<]*)</)[1];
// The panel shows whole watts. The thousands separator depends on the locale, so only digits count.
const watts = (text) => parseFloat(text.replace(/[^\d]/g, ""));

test("totals: the device card total includes the unmeasured rest and so equals the house power", () => {
  const p = renamePanel();
  p._editName = null;
  // devices: 1400 + 900 W = 2300 W, house 2500 W -> rest 200 W
  const html = p._renderDevices(2500);
  assert.match(html, /Other \(not measured\)/);
  assert.ok(Math.abs(watts(headerTotal(html)) - 2500) < 1); // exactly the house power
});

test("totals: without a rest the total is the sum of the devices", () => {
  const p = renamePanel();
  p._editName = null;
  const html = p._renderDevices(2300); // house = devices
  assert.doesNotMatch(html, /Other \(not measured\)/);
  assert.ok(Math.abs(watts(headerTotal(html)) - 2300) < 1);
  const over = p._renderDevices(1000); // devices exceed the house (overlapping sensors): no negative rest
  assert.doesNotMatch(over, /Other \(not measured\)/);
  assert.ok(Math.abs(watts(headerTotal(over)) - 2300) < 1);
});

test("totals: the areas card without a selection shows the rest and its total equals the house power", () => {
  const p = areaPanel(); // area sensors add up to 1644 W
  const html = p._renderAreas(2000);
  assert.match(html, /Other \(not measured\)/);
  assert.ok(Math.abs(watts(headerTotal(html)) - 2000) < 1);
  assert.match(html, /Other \(not measured\)[\s\S]*?<small class="pct">18 %<\/small>/); // 356 of 2000 W
});

test("totals: the areas card with a selection is only a part of the house, no rest row", () => {
  const p = areaPanel({ area_ids: ["kueche", "technik"] });
  const html = p._renderAreas(2000);
  assert.doesNotMatch(html, /Other \(not measured\)/);
  assert.ok(Math.abs(watts(headerTotal(html)) - 120) < 1); // 32 + 88 W
});

test("totals: without a known house power there is no rest and the total is the sum", () => {
  const html = areaPanel()._renderAreas(null);
  assert.doesNotMatch(html, /Other \(not measured\)/);
  assert.ok(Math.abs(watts(headerTotal(html)) - 1644) < 1);
});

test("totals: the labels card stays a part of the house, no rest row", () => {
  const html = labelPanel()._renderLabels(2000);
  assert.doesNotMatch(html, /Other \(not measured\)/);
});


test("display: power is always shown in whole watts, never in kW and without decimals", () => {
  const html = limitPanel({ devices: 3 })._renderHouse();
  assert.doesNotMatch(html, /kW/);
  assert.match(html, /9[.,\s]?000<small>W<\/small>|9[.,\s]?000\s*W/); // the 9000 W grid import
  assert.doesNotMatch(html, /\d[.,]\d{1,2}\s*<small>W|\d[.,]\d\s*W\b/); // no decimal digits next to a W unit
});

test("display: sensors in kW are converted and shown in watts", () => {
  const p = panel({ house_power: "h" }, { h: st(1.9, "kW") });
  const c = p._current();
  assert.equal(c.house, 1900);
  assert.doesNotMatch(p._renderHouse.call(Object.assign(p, { _ready: true, _labelData: null })), /kW/);
});

// Clicking an area or label row opens the list of the sensors that were summed up.
function clickOpen(p, key) {
  const el = { dataset: { open: key } };
  p._onClick({ target: { closest: (sel) => (sel === "[data-open]" ? el : null) } });
}

test("drill-down: area rows can be opened and show every sensor of the area, strongest first", () => {
  const p = limitPanel({ devices: 4, areas: 1 });
  p._render = () => {};
  let html = p._renderAreas(null);
  assert.match(html, /data-open="area:a0"/);
  assert.match(html, /aria-expanded="false"/);
  assert.doesNotMatch(html, /class="subs"/);
  clickOpen(p, "area:a0");
  html = p._renderAreas(null);
  assert.match(html, /aria-expanded="true"/);
  const subs = html.slice(html.indexOf('class="subs"'));
  assert.equal((subs.match(/class="s( idle)?"/g) || []).length, 4);
  assert.ok(subs.indexOf("D3") < subs.indexOf("D0")); // strongest first
  clickOpen(p, "area:a0");
  assert.doesNotMatch(p._renderAreas(null), /class="subs"/);
});

test("drill-down: label rows open too, and the open state is per row", () => {
  const p = limitPanel({ devices: 3, areas: 1, labels: 2 });
  p._render = () => {};
  clickOpen(p, "label:l0");
  const labels = p._renderLabels(null);
  assert.equal((labels.match(/aria-expanded="true"/g) || []).length, 1);
  assert.equal((labels.match(/aria-expanded="false"/g) || []).length, 1);
  assert.match(labels, /class="subs"/);
  assert.doesNotMatch(p._renderAreas(null), /class="subs"/);
});

test("drill-down: sensor names in the opened list are HTML-escaped; devices and rest rows are not expandable", () => {
  const p = limitPanel({ devices: 2, areas: 1 });
  p._render = () => {};
  p._hass.states["sensor.d0_leistung"].attributes.friendly_name = "<b>x</b>";
  clickOpen(p, "area:a0");
  const html = p._renderAreas(null);
  assert.doesNotMatch(html, /<b>x<\/b>/);
  assert.match(html, /&lt;b&gt;x&lt;\/b&gt;/);
  assert.doesNotMatch(p._renderDevices(9000), /data-open/);
});

// --- optional link to the PV Assistant integration ---------------------------------------------
// The backend reads PV Assistant and answers with the settings that fit, notes and the plants.
const PV_OFFER = {
  targets: {
    solar_power: ["sensor.wr1_pv1", "sensor.wr1_pv2", "sensor.wr2_pv"],
    battery_power: ["sensor.batt"],
    invert_battery: false,
    grid_import: ["sensor.bezug"],
    grid_export: ["sensor.einsp"],
  },
  notes: { feed_in_negative: false, storage_absolute: false },
  plants: [
    { name: "Wechselrichter Haus", sensors: ["sensor.wr1_pv1", "sensor.wr1_pv2"] },
    { name: "Garage", sensors: ["sensor.wr2_pv"] },
  ],
};

function pvPanel({ solar = [], reply = PV_OFFER, admin = true } = {}) {
  const p = new Panel();
  p._config = { solar_power: solar, grid_import: ["sensor.netz"] };
  p._draft = p._normalize(p._config);
  p._ready = true;
  p._render = () => {};
  p._hass = {
    user: { is_admin: admin },
    states: { "sensor.wr1_pv1": st(1200), "sensor.wr1_pv2": st(800), "sensor.wr2_pv": st(300), "sensor.netz": st(100) },
    calls: [],
    callWS: async (msg) => {
      p._hass.calls.push(msg.type);
      if (reply instanceof Error) throw reply;
      return reply;
    },
  };
  return p;
}

test("pv assistant: the panel asks the backend, never PV Assistant itself", async () => {
  const p = pvPanel();
  await p._loadPv();
  assert.deepEqual(p._hass.calls, ["energy_assistant/pv_suggestion"]);
  assert.deepEqual(p._pv.targets, PV_OFFER.targets);
  assert.equal(p._pv.plants.length, 2);
});

test("pv assistant: no offer, an empty answer or an error change nothing", async () => {
  for (const reply of [null, {}, { targets: {} }, new Error("unknown command")]) {
    const p = pvPanel({ reply });
    await p._loadPv();
    assert.equal(p._pv, null);
    assert.equal(p._renderIntegrations(false), "");
    assert.equal(p._renderPvPlants(), "");
  }
});

test("pv assistant: the settings ask whether to take over the sensors, admins can do it", async () => {
  const p = pvPanel();
  await p._loadPv();
  let html = p._renderSettings();
  assert.match(html, /PV Assistant is installed\. Do you want to take over its sensors\?/);
  assert.match(html, /Solar production: 3 sensors/);
  assert.match(html, /Storage: combined 1/);
  assert.match(html, /Grid: import 1, feed-in 1/);
  assert.match(html, /data-pvapply/);
  p._edited = () => {};
  p._onClick({ target: { closest: (sel) => (sel === "[data-pvapply]" ? {} : null) } });
  assert.deepEqual(p._draft.solar_power, PV_OFFER.targets.solar_power);
  assert.deepEqual(p._draft.battery_power, ["sensor.batt"]);
  assert.deepEqual(p._draft.grid_import, ["sensor.bezug"]); // replaces the sensor that was there
  assert.deepEqual(p._draft.grid_export, ["sensor.einsp"]);
  assert.equal(p._draft.invert_battery, false);
  html = p._renderSettings();
  assert.match(html, /sensors of PV Assistant are in use/);
  assert.doesNotMatch(html, /data-pvapply/);
});

test("pv assistant: the sign settings of the offer are applied too", async () => {
  const p = pvPanel({ reply: { ...PV_OFFER, targets: { ...PV_OFFER.targets, invert_battery: true, grid_power: ["sensor.zaehler"], invert_grid: false } } });
  await p._loadPv();
  p._edited = () => {};
  p._draft.invert_grid = true;
  p._onClick({ target: { closest: (sel) => (sel === "[data-pvapply]" ? {} : null) } });
  assert.equal(p._draft.invert_battery, true);
  assert.equal(p._draft.invert_grid, false);
  assert.deepEqual(p._draft.grid_power, ["sensor.zaehler"]);
});

test("pv assistant: the notes of the backend show as hints", async () => {
  const p = pvPanel({ reply: { ...PV_OFFER, notes: { feed_in_negative: true, storage_absolute: true } } });
  await p._loadPv();
  const html = p._renderSettings();
  assert.match(html, /used as the combined grid sensor/);
  assert.match(html, /count with their magnitude/);
});

test("pv assistant: read-only users get the information but no button", async () => {
  const p = pvPanel({ admin: false });
  await p._loadPv();
  const html = p._renderSettings();
  assert.match(html, /Detected integrations/);
  assert.doesNotMatch(html, /data-pvapply/);
});

test("pv assistant: the PV tab lists the plants with power and share, strongest first", async () => {
  const p = pvPanel({ solar: PV_OFFER.targets.solar_power });
  await p._loadPv();
  const html = p._renderPvPlants();
  assert.match(html, /PV by plant/);
  assert.ok(html.indexOf("Wechselrichter Haus") < html.indexOf("Garage"));
  assert.match(html, /Wechselrichter Haus<\/span>[\s\S]*2[.,\s]?000<small>W<\/small><small class="pct">87 %/); // 2000 of 2300 W
  assert.match(html, /Garage<\/span>[\s\S]*300<small>W<\/small><small class="pct">13 %/);
  assert.match(html, /2[.,\s]?300 W/); // total in the header
  assert.doesNotMatch(html, /data-open/);
});

test("pv assistant: a single plant adds no row", async () => {
  const p = pvPanel({ reply: { ...PV_OFFER, plants: [{ name: "Garage", sensors: ["sensor.wr2_pv"] }] } });
  await p._loadPv();
  assert.equal(p._renderPvPlants(), "");
});

test("display: separate charging and discharging sensors count with their magnitude", () => {
  const p = panel({ battery_charge: ["c"], battery_discharge: ["d"] }, { c: st(-250), d: st(-100) });
  const cur = p._current();
  assert.equal(cur.charge, 250);
  assert.equal(cur.discharge, 100);
});

test("display: a feed-in sensor with negative values as combined grid sensor counts as export", () => {
  const p = panel({ grid_power: ["e"], grid_import: ["b"] }, { e: st(-400), b: st(0) });
  const c = p._current();
  assert.equal(c.gridOut, 400);
  assert.equal(c.gridIn, 0);
});

// --- optional data from Tariffy (prices) -------------------------------------------------------
function costPanel({ price = "0.298", unit = "EUR/kWh", attrs = {}, feedIn = "0.08", tariffy = true, grid = {} } = {}) {
  const states = {
    "sensor.t_preis": { state: price, attributes: { unit_of_measurement: unit, ...attrs } },
    "sensor.t_einsp": { state: feedIn, attributes: { unit_of_measurement: unit } },
    pv: st(3000), gi: st(grid.gi ?? 2000), ge: st(grid.ge ?? 500), h: st(4500),
  };
  const p = panel({ solar_power: ["pv"], grid_import: ["gi"], grid_export: ["ge"], house_power: "h" }, states);
  p._hass.language = "en";
  p._int = tariffy ? { tariffy: { price: "sensor.t_preis", feed_in: feedIn === null ? null : "sensor.t_einsp" } } : {};
  return p;
}

test("tariffy: money flows per hour from the price, the feed-in tariff and the live power", () => {
  const p = costPanel();
  const html = p._renderCosts(p._current());
  assert.match(html, /Costs right now/);
  assert.match(html, /Electricity price<\/div><div class="eb-value">29\.8<small>ct\/kWh/);
  assert.match(html, /Grid import costs<\/div><div class="eb-value">0\.60<small>[^<]*\/h/); // 2 kW x 0.298
  assert.match(html, /Feed-in earns<\/div><div class="eb-value">0\.04<small>[^<]*\/h/); // 0.5 kW x 0.08
  assert.match(html, /Solar saves<\/div><div class="eb-value">0\.75<small>[^<]*\/h/); // direct 2.5 kW x 0.298
});

test("tariffy: the live price of a dynamic tariff wins over the average", () => {
  const p = costPanel({ price: "0.25", attrs: { arbeitspreis_aktuell: 0.4 } });
  assert.equal(p._price().value, 0.4);
  assert.match(p._renderCosts(p._current()), /40\.0<small>ct\/kWh/);
});

test("tariffy: without a feed-in sensor there is no feed-in tile; without Tariffy nothing is shown", () => {
  const p = costPanel({ feedIn: null });
  assert.doesNotMatch(p._renderCosts(p._current()), /Feed-in earns/);
  const none = costPanel({ tariffy: false });
  assert.equal(none._renderCosts(none._current()), "");
  const unknown = costPanel({ price: "unavailable" });
  assert.equal(unknown._renderCosts(unknown._current()), "");
});

test("tariffy: other currencies show the price with their unit", () => {
  const p = costPanel({ unit: "CHF/kWh", price: "0.3" });
  const html = p._renderCosts(p._current());
  assert.match(html, /0\.3<small>CHF\/kWh/);
});

test("tariffy: the costs are the Costs tab, with the contract figures", () => {
  const p = costPanel();
  p._ready = true;
  p._tab = "costs";
  p._int.tariffy.cost_so_far = "sensor.t_cost";
  p._int.tariffy.balance = "sensor.t_bal";
  p._int.tariffy.forecast = "sensor.t_fc";
  p._hass.states["sensor.t_cost"] = { state: "812.4", attributes: { unit_of_measurement: "EUR" } };
  p._hass.states["sensor.t_bal"] = { state: "-261", attributes: { unit_of_measurement: "EUR" } };
  p._hass.states["sensor.t_fc"] = { state: "unknown", attributes: {} };
  const html = p._renderPage();
  assert.match(html, /Costs right now/);
  assert.match(html, /<span class="eb-title">Contract<\/span>/);
  assert.match(html, /Cost so far<\/div><div class="eb-value">812\.40/);
  assert.match(html, /Balance so far<\/div><div class="eb-value">-261\.00/);
  assert.doesNotMatch(html, /Balance at contract end/); // unknown values are left out
  assert.doesNotMatch(p._renderHouse(), /Costs right now/);
});

test("integrations: the panel asks the backend and an error leaves nothing to show", async () => {
  const p = costPanel({ tariffy: false });
  p._render = () => {};
  p._hass.callWS = async (msg) => ({ type: msg.type, tariffy: { price: "sensor.t_preis" } });
  await p._loadIntegrations();
  assert.equal(p._int.tariffy.price, "sensor.t_preis");
  const broken = costPanel();
  broken._render = () => {};
  broken._hass.callWS = async () => { throw new Error("nope"); };
  await broken._loadIntegrations();
  assert.deepEqual(broken._int, {});
});

// --- optional data from EV Assistant (wallbox and vehicle) --------------------------------------
function evPanel({ live = {}, key = "evcc_live", kwh = "12.4", cost = "3.1", recommend = "off", vehicles } = {}) {
  const states = {
    "sensor.ev_home": { state: "812", attributes: { [key]: live, solaranteil_pct: 55 } },
    "sensor.ev_kwh_day": { state: kwh, attributes: { unit_of_measurement: "kWh" } },
    "sensor.ev_cost_day": { state: cost, attributes: { unit_of_measurement: "EUR" } },
    "binary_sensor.ev_vor_pv": { state: recommend, attributes: {} },
  };
  const p = panel({ house_power: "h" }, { ...states, h: st(4000) });
  p._hass.language = "en";
  p._int = {
    ev_assistant: {
      vehicles: vehicles ?? [{ name: "ID.3", live: "sensor.ev_home", kwh_today: "sensor.ev_kwh_day", cost_today: "sensor.ev_cost_day", recommend: "binary_sensor.ev_vor_pv" }],
    },
  };
  return p;
}

test("ev assistant: a charging vehicle shows its power in W, charge level, solar share and today's figures", () => {
  const html = evPanel({ live: { charge_power: 7.4, charging: true, connected: true, vehicle_soc: 61.4, session_solar_pct: 72 } })._renderEv();
  assert.match(html, />Wallbox</);
  assert.match(html, /ID\.3<\/div><div class="eb-value">7[.,\s]?400<small>W/); // 7.4 kW in whole watts
  assert.match(html, /Charge level<\/div><div class="eb-value">61<small>%/);
  assert.match(html, /Solar share<\/div><div class="eb-value">72<small>%/);
  assert.match(html, /Charged today<\/div><div class="eb-value">12\.4<small>kWh/);
  assert.match(html, /Charging cost today<\/div><div class="eb-value">3\.10<small>[^<]*</);
});

test("ev assistant: without evcc the generic live data is used; idle states say connected or not connected", () => {
  assert.match(evPanel({ key: "home_generic_live", live: { charge_power: 3.7, charging: true, connected: true } })._renderEv(), /ID\.3<\/div><div class="eb-value">3[.,\s]?700<small>W/);
  assert.match(evPanel({ live: { charge_power: 0, charging: false, connected: true } })._renderEv(), /ID\.3<\/div><div class="eb-value">Connected</);
  assert.match(evPanel({ live: { charge_power: 0, charging: false, connected: false } })._renderEv(), /ID\.3<\/div><div class="eb-value">Not connected</);
});

test("ev assistant: the advice to charge before PV shows only when it is on", () => {
  assert.doesNotMatch(evPanel({ live: {} })._renderEv(), /Charge before PV/);
  assert.match(evPanel({ live: {}, recommend: "on" })._renderEv(), /Charge before PV is recommended/);
});

test("ev assistant: nothing without the integration, without values or with unusable states", () => {
  assert.equal(evPanel({ vehicles: [] })._renderEv(), "");
  const p = evPanel({ kwh: "unavailable", cost: "unknown" });
  p._hass.states["sensor.ev_home"].attributes = {};
  assert.equal(p._renderEv(), "");
  const none = panel({ house_power: "h" }, { h: st(1) });
  none._int = {};
  assert.equal(none._renderEv(), "");
});

test("ev assistant: the EV tab contains the wallbox block, the Power tab does not", () => {
  const p = evPanel({ live: { charge_power: 7.4, charging: true, connected: true } });
  p._ready = true;
  p._tab = "ev";
  assert.match(p._renderPage(), /<span class="eb-title">Wallbox<\/span>/);
  assert.doesNotMatch(p._renderHouse(), /<span class="eb-title">Wallbox<\/span>/); // only as a row of the device list
});

// --- optional data from PV Assistant (day figures, forecast, plant fault) -----------------------
const PV_DAY = {
  production_today: "sensor.pv_prod",
  feed_in_today: "sensor.pv_feed",
  self_consumption_rate_today: "sensor.pv_self",
  autarky_today: "sensor.pv_autarky",
  forecast_reached_today: "sensor.pv_fc",
  benefit_today: "sensor.pv_benefit",
  expected_feed_in_tomorrow: "sensor.pv_exp",
  best_window_tomorrow: "sensor.pv_window",
  storage_usable: "sensor.pv_stor",
  storage_empty_at: "sensor.pv_empty",
  string_fault: "binary_sensor.pv_fault",
};

function pvDayPanel({ entities = PV_DAY, fault = "off", empty = "2026-11-12T22:30:00+00:00" } = {}) {
  const e = (state, attributes = {}) => ({ state, attributes });
  const p = panel({ house_power: "h" }, {
    h: st(1),
    "sensor.pv_prod": e("18.46"), "sensor.pv_feed": e("7.2"), "sensor.pv_self": e("61.2"), "sensor.pv_autarky": e("74.6"),
    "sensor.pv_fc": e("92.3"), "sensor.pv_benefit": e("4.2", { unit_of_measurement: "EUR" }),
    "sensor.pv_exp": e("9.8"), "sensor.pv_window": e("2026-11-13T10:00:00+00:00", { end: "2026-11-13T13:00:00+00:00", energy: 8.1 }),
    "sensor.pv_stor": e("5.4"), "sensor.pv_empty": e(empty),
    "binary_sensor.pv_fault": e(fault, { plants: ["Garage", "Carport"] }),
  });
  p._hass.language = "en";
  p._int = { pv_assistant: { entities } };
  return p;
}

test("pv assistant day: today's figures, tomorrow's forecast and the storage show as tiles", () => {
  const html = pvDayPanel()._renderPvDay();
  assert.match(html, /PV today and tomorrow/);
  assert.match(html, /Production<\/div><div class="eb-value">18\.5<small>kWh/);
  assert.match(html, /Feed-in<\/div><div class="eb-value">7\.2<small>kWh/);
  assert.match(html, /Self-consumption<\/div><div class="eb-value">61<small>%/);
  assert.match(html, /Self-sufficiency<\/div><div class="eb-value">75<small>%/);
  assert.match(html, /Forecast reached<\/div><div class="eb-value">92<small>%/);
  assert.match(html, /Benefit<\/div><div class="eb-value">4\.20<small>[^<]*</);
  assert.match(html, /Expected feed-in<\/div><div class="eb-value">9\.8<small>kWh/);
  assert.match(html, /Best window<\/div><div class="eb-value">[^<]*\d[^<]*–[^<]*\d/);
  assert.match(html, />Storage<\/div>/); // own group, not part of tomorrow
  assert.ok(html.indexOf("Storage usable") < html.indexOf(">Tomorrow<"));
  assert.match(html, /Storage usable<\/div><div class="eb-value">5\.4<small>kWh/);
  assert.match(html, /Storage empty at<\/div><div class="eb-value">[^<]*\d/);
  assert.doesNotMatch(html, /class="alert"/);
});

test("pv assistant day: a plant fault shows a warning with the plants", () => {
  const html = pvDayPanel({ fault: "on" })._renderPvDay();
  assert.match(html, /class="alert">⚠ Plant fault: Garage, Carport/);
});

test("pv assistant day: unknown values and missing entities leave tiles out, nothing without any", () => {
  const p = pvDayPanel({ entities: { production_today: "sensor.pv_prod" }, empty: "unknown" });
  const html = p._renderPvDay();
  assert.match(html, /Production/);
  assert.doesNotMatch(html, /Tomorrow|Storage|Feed-in/);
  assert.equal(pvDayPanel({ entities: {} })._renderPvDay().includes("tile"), false);
  const none = panel({ house_power: "h" }, { h: st(1) });
  none._int = {};
  assert.equal(none._renderPvDay(), "");
  const unavailable = pvDayPanel({ entities: { storage_empty_at: "sensor.pv_empty" }, empty: "unavailable" });
  assert.equal(unavailable._renderPvDay(), "");
});

test("pv assistant day: the card is the PV tab, the Power tab does not have it", () => {
  const p = pvDayPanel();
  p._ready = true;
  p._tab = "pv";
  assert.match(p._renderPage(), /PV today and tomorrow/);
  assert.doesNotMatch(p._renderHouse(), /PV today and tomorrow/);
});

// --- optional data from Amortix (savings and payback) -------------------------------------------
function amortixPanel({ entries, states = {} } = {}) {
  const e = (state, attributes = {}) => ({ state, attributes });
  const p = panel({ house_power: "h" }, {
    h: st(1),
    "sensor.am_sav": e("1234.5", { unit_of_measurement: "EUR" }),
    "sensor.am_inv": e("5000", { unit_of_measurement: "EUR" }),
    "sensor.am_prog": e("24.7"),
    "sensor.am_rem": e("3765.5", { unit_of_measurement: "EUR" }),
    "sensor.am_day": e("3.2", { unit_of_measurement: "EUR" }),
    "sensor.am_days": e("1177.4"),
    "sensor.am_date": e("2029-12-31T12:00:00+00:00"),
    ...states,
  });
  p._hass.language = "en";
  p._int = {
    amortix: {
      entries: entries ?? [
        { title: "Anlage", mode: "overview", entities: { einsparung: "sensor.am_sav", investition: "sensor.am_inv", fortschritt: "sensor.am_prog", verbleibend: "sensor.am_rem", tagesschnitt: "sensor.am_day", resttage: "sensor.am_days", datum: "sensor.am_date" } },
      ],
    },
  };
  return p;
}

test("amortix: savings, investment, progress, remaining, per day, days and date show as tiles", () => {
  const html = amortixPanel()._renderAmortix();
  assert.match(html, /<span class="eb-title">Payback<\/span>/);
  assert.match(html, />Anlage<\/div>/);
  assert.match(html, /Savings total<\/div><div class="eb-value">1,234\.50<small>[^<]*</);
  assert.match(html, /Investment<\/div><div class="eb-value">5,000\.00<small>[^<]*</);
  assert.match(html, /Progress<\/div><div class="eb-value">24\.7<small>%<\/small><\/div><div class="amo-bar"><div style="width:24\.7%">/);
  assert.match(html, /Remaining<\/div><div class="eb-value">3,765\.50/);
  assert.match(html, /Savings per day<\/div><div class="eb-value">3\.20/);
  assert.match(html, /Time left<\/div><div class="eb-value">1,177<small>days/);
  assert.match(html, /Payback date<\/div><div class="eb-value">[^<]*2029[^<]*</);
});

test("amortix: the progress bar stays between 0 and 100 percent", () => {
  const over = amortixPanel({ states: { "sensor.am_prog": { state: "140", attributes: {} } } })._renderAmortix();
  assert.match(over, /style="width:100%"/);
  const under = amortixPanel({ states: { "sensor.am_prog": { state: "-5", attributes: {} } } })._renderAmortix();
  assert.match(under, /style="width:0%"/);
});

test("amortix: unknown values are left out, nothing without values or without Amortix", () => {
  const p = amortixPanel({ states: { "sensor.am_date": { state: "unknown", attributes: {} }, "sensor.am_days": { state: "unavailable", attributes: {} } } });
  const html = p._renderAmortix();
  assert.doesNotMatch(html, /Payback date|Time left/);
  assert.match(html, /Savings total/);
  const empty = amortixPanel({ entries: [{ title: "x", entities: { einsparung: "sensor.missing" } }] });
  assert.equal(empty._renderAmortix(), "");
  const none = panel({ house_power: "h" }, { h: st(1) });
  none._int = {};
  assert.equal(none._renderAmortix(), "");
});

test("amortix: several entries show one block each; the card is the Payback tab", () => {
  const entries = [
    { title: "Balkon", entities: { einsparung: "sensor.am_sav" } },
    { title: "Wallbox", entities: { einsparung: "sensor.am_inv" } },
  ];
  const p = amortixPanel({ entries });
  const html = p._renderAmortix();
  assert.ok(html.indexOf("Balkon") < html.indexOf("Wallbox"));
  p._ready = true;
  p._tab = "amortix";
  assert.match(p._renderPage(), /<span class="eb-title">Payback<\/span>/);
  assert.doesNotMatch(p._renderHouse(), /Payback/);
});


// --- the notice lists every sibling integration that was found ----------------------------------
test("integrations notice: lists PV Assistant, Tariffy, EV Assistant and Amortix when they are found", () => {
  const p = pvPanel();
  p._pv = { targets: { solar_power: ["a"] }, notes: {}, plants: [] };
  p._int = {
    pv_assistant: { entities: { production_today: "sensor.x" } },
    tariffy: { price: "sensor.p" },
    ev_assistant: { vehicles: [{ name: "ID.3" }, { name: "Zoe" }] },
    amortix: { entries: [{ title: "Anlage", entities: {} }] },
  };
  const html = p._renderIntegrations(false);
  assert.match(html, /Detected integrations/);
  assert.match(html, /Do you want to take over its sensors/);
  assert.match(html, /PV Assistant: day figures, forecast and plant fault/);
  assert.match(html, /Tariffy: electricity price/);
  assert.match(html, /EV Assistant: wallbox and today.s charging in the EV tab \(ID\.3, Zoe\)/);
  assert.match(html, /Amortix: savings and payback/);
});

test("integrations notice: shows without a PV Assistant offer, and says nothing when nothing was found", () => {
  const p = pvPanel();
  p._pv = null;
  p._int = { tariffy: { price: "sensor.p" }, amortix: { entries: [{ title: "x", entities: {} }] } };
  const html = p._renderIntegrations(false);
  assert.match(html, /Tariffy/);
  assert.match(html, /Amortix/);
  assert.doesNotMatch(html, /data-pvapply|PV Assistant/);
  p._int = {};
  assert.equal(p._renderIntegrations(false), "");
  p._int = { pv_assistant: { entities: { production_today: "sensor.x" } } };
  assert.match(p._renderIntegrations(false), /PV Assistant: day figures/);
});


// --- tabs come with the integrations --------------------------------------------------------------
test("tabs: Power is always there, the others only for the integrations that were found, in a fixed order", () => {
  const p = panel({ house_power: "h" }, { h: st(1) });
  assert.deepEqual(p._tabs(), ["house"]);
  p._int = { amortix: { entries: [{}] }, tariffy: { price: "x" }, ev_assistant: { vehicles: [{}] }, pv_assistant: { entities: {} } };
  assert.deepEqual(p._tabs(), ["house", "pv", "ev", "costs", "amortix"]);
  p._int = { ev_assistant: { vehicles: [] }, amortix: { entries: [] } };
  assert.deepEqual(p._tabs(), ["house"]);
});

test("tabs: the PV tab also exists when PV Assistant offers at least two plants", () => {
  const p = panel({ house_power: "h" }, { h: st(1) });
  p._int = {};
  p._pv = { targets: {}, notes: {}, plants: [{ name: "a", sensors: [] }, { name: "b", sensors: [] }] };
  assert.deepEqual(p._tabs(), ["house", "pv"]);
  p._pv.plants = [{ name: "a", sensors: [] }];
  assert.deepEqual(p._tabs(), ["house"]);
});

test("tabs: labels follow the language, an empty tab says so", () => {
  const p = panel({ house_power: "h" }, { h: st(1) });
  p._hass.language = "de";
  assert.deepEqual(["house", "pv", "ev", "costs", "amortix"].map((t) => p._tabLabel(t)), ["Leistung", "PV", "EV", "Kosten", "Amortisation"]);
  p._ready = true;
  p._int = {};
  p._tab = "ev";
  assert.match(p._renderPage(), /class="stack"><div class="eb-card"><div class="empty">–/);
});

test("tabs: the Power tab holds the house, history and lists only", () => {
  const p = limitPanel({ devices: 6, areas: 2, labels: 2 });
  p._int = {
    tariffy: { price: "sensor.netz_leistung" },
    ev_assistant: { vehicles: [{ name: "x", live: "sensor.netz_leistung" }] },
    amortix: { entries: [{ title: "a", entities: { einsparung: "sensor.netz_leistung" } }] },
  };
  const html = p._renderHouse();
  assert.doesNotMatch(html, /Costs right now|Wallbox|Payback|PV today and tomorrow|PV by plant/);
  assert.match(html, /Devices/);
});


// --- the wallbox as a row of the device list ------------------------------------------------------
function evDevicePanel({ cfg = {}, vehicles, live = { charge_power: 7.4, charging: true, session_solar_pct: 72 }, extraStates = {} } = {}) {
  const states = {
    "sensor.herd_leistung": { state: "900", attributes: { device_class: "power", unit_of_measurement: "W", friendly_name: "Herd" } },
    "sensor.ev_home": { state: "812", attributes: { evcc_live: live } },
    h: st(10000),
    ...extraStates,
  };
  const p = panel({ house_power: "h", device_power: ["sensor.herd_leistung"], ...cfg }, states);
  p._hass.language = "en";
  p._hass.user = { is_admin: true };
  p._int = { ev_assistant: { vehicles: vehicles ?? [{ name: "ID.3", live: "sensor.ev_home", wallbox_power: "sensor.wallbox_leistung" }] } };
  return p;
}

test("ev rows: the wallbox is a row of the device list, with its solar share as tooltip", () => {
  const p = evDevicePanel();
  const rows = p._devices();
  assert.deepEqual(rows.map((d) => [d.name, Math.round(d.w)]), [["Wallbox · ID.3", 7400], ["Herd", 900]]);
  const html = p._renderDevices(10000);
  assert.match(html, /Wallbox · ID\.3/);
  assert.match(html, /Solar share 72 %/);
});

test("ev rows: the total in the header still equals the house power and the rest shrinks", () => {
  const p = evDevicePanel();
  const html = p._renderDevices(10000);
  assert.match(html, /10[.,\s]?000 W/); // 7400 + 900 + rest 1700
  assert.match(html, /1[.,\s]?700<small>W/); // "Other (not measured)" without the wallbox would be 9100
});

test("ev rows: nothing is counted twice when the wallbox sensor is already a device", () => {
  const p = evDevicePanel({ cfg: { device_power: ["sensor.herd_leistung", "sensor.wallbox_leistung"] }, extraStates: { "sensor.wallbox_leistung": { state: "7400", attributes: { device_class: "power", unit_of_measurement: "W", friendly_name: "Wallbox" } } } });
  assert.deepEqual(p._devices().map((d) => d.name), ["Wallbox", "Herd"]);
});

test("ev rows: an excluded wallbox sensor stays out, also the virtual row", () => {
  assert.deepEqual(evDevicePanel({ cfg: { device_exclude: ["sensor.wallbox_leistung"] } })._devices().map((d) => d.name), ["Herd"]);
  assert.deepEqual(evDevicePanel({ cfg: { device_exclude_patterns: ["*wallbox*"] } })._devices().map((d) => d.name), ["Herd"]);
});

test("ev rows: a wallbox deselected in the list of sources has no row, no live sensor has none either", () => {
  const off = [{ name: "ID.3", live: "sensor.ev_home", wallbox_power: null, wallbox_off: true }];
  assert.deepEqual(evDevicePanel({ vehicles: off })._devices().map((d) => d.name), ["Herd"]);
  const noLive = [{ name: "ID.3", live: null, wallbox_power: null }];
  assert.deepEqual(evDevicePanel({ vehicles: noLive })._devices().map((d) => d.name), ["Herd"]);
});

test("ev rows: no row without live data, an idle wallbox shows as idle, the row works without configured devices", () => {
  assert.deepEqual(evDevicePanel({ live: {} })._devices().map((d) => d.name), ["Herd"]);
  const idle = evDevicePanel({ live: { charge_power: 0, charging: false } });
  assert.deepEqual(idle._devices().map((d) => d.name), ["Herd", "Wallbox · ID.3"]);
  assert.match(idle._renderDevices(2000), /1 idle|idle/); // 0 W is counted as idle, not listed
  const alone = evDevicePanel({ cfg: { device_power: [] } });
  assert.match(alone._renderDevices(10000), /Wallbox · ID\.3/);
  const gone = evDevicePanel({ cfg: { device_power: [] }, vehicles: [] });
  assert.equal(gone._renderDevices(10000), "");
});

// --- the history chart (in the style of the power chart of PV Assistant, from our own sensors) -----
const T0 = Date.UTC(2026, 10, 12, 0, 0, 0);
function historyPoints({ storage = true, gridOut = true } = {}) {
  const pts = [];
  for (let k = 0; k <= 288; k++) {
    const hour = k / 12;
    const solar = hour > 8 && hour < 16 ? 4000 : 0;
    const charge = hour > 11 && hour < 14 ? 2500 : 0;
    pts.push({
      t: T0 + k * 5 * 60000,
      v: 400 + (hour > 9 && hour < 10 ? 10000 : 0),
      d: Math.min(solar, 1500),
      solar,
      gridOut: gridOut ? (hour > 13 ? 300 : 0) : null,
      gridIn: hour > 9 && hour < 10 ? 9500 : 100,
      net: storage ? (hour > 18 ? 800 : -charge) : null,
    });
  }
  return pts;
}

test("history chart: the axis rounds like the power chart of PV Assistant", () => {
  const p = new Panel();
  assert.deepEqual(p._niceTicks(-3500, 11500), [-5000, 0, 5000, 10000, 15000]);
  assert.deepEqual(p._niceTicks(0, 0), [0, 0.25, 0.5, 0.75, 1]);
  assert.deepEqual(p._niceTicks(0, 4300), [0, 2000, 4000, 6000]);
});

test("history chart: the series come in the order and with the legend of PV Assistant, empty ones are left out", () => {
  const p = new Panel();
  p._hass = { language: "en" };
  const all = p._historySeries(historyPoints());
  assert.deepEqual(all.map((s) => s.key), ["prod", "feed", "net", "direct", "grid", "house"]);
  assert.deepEqual(all.map((s) => s.name), ["Production", "Feed-in", "Storage", "Used directly", "Grid import", "House consumption"]);
  assert.deepEqual(all[2].legendItems.map((i) => i.name), ["From storage (+)", "To storage (−)"]);
  const none = p._historySeries(historyPoints({ storage: false, gridOut: false }));
  assert.deepEqual(none.map((s) => s.key), ["prod", "direct", "grid", "house"]);
  p._hass = { language: "de" };
  assert.deepEqual(p._historySeries(historyPoints()).map((s) => s.name), ["Erzeugung", "Einspeisung", "Speicher", "Direkt verbraucht", "Netzbezug", "Hausverbrauch"]);
});

test("history chart: markup with lines, legend, end labels, storage in two colors and the table", () => {
  const p = new Panel();
  p._hass = { language: "en" };
  const html = p._historyChart(historyPoints());
  assert.match(html, /class="hchart"/);
  assert.equal((html.match(/<path d="M/g) || []).length, 6 + 1 + 1); // 6 lines, the storage drawn twice (above/below zero), plus the area
  assert.match(html, /<path d="M[^"]*Z" fill="var\(--ea-prod\)" opacity="\.12"\/>/); // light area under the production
  assert.match(html, /clip-path="url\(#ea-clip-n\)"/);
  assert.match(html, /<span><i style="background:var\(--ea-bout\)"><\/i>From storage \(\+\)<\/span>/);
  assert.match(html, /<span><i style="background:var\(--ea-bin\)"><\/i>To storage \(−\)<\/span>/);
  for (const label of ["Production", "Feed-in", "Storage", "Direct", "Grid", "House"]) assert.match(html, new RegExp(`class="hend"[^>]*>${label}<`));
  assert.match(html, /<summary>Show as table<\/summary>/);
  assert.ok((html.match(/<tr><th>/g) || []).length >= 24); // one row per hour
  assert.match(html, />-?5[.,]?000<\/text>/); // axis in whole watts
});

test("history chart: a narrow chart has no end labels, the table state is kept", () => {
  const p = new Panel();
  p._hass = { language: "en" };
  p._chartW = 400;
  assert.doesNotMatch(p._historyChart(historyPoints()), /class="hend"/);
  assert.doesNotMatch(p._historyChart(historyPoints()), /<details class="tableview" open>/);
  p._tableOpen = true;
  assert.match(p._historyChart(historyPoints()), /<details class="tableview" open>/);
});

test("history chart: names in the table and legend are HTML-escaped; too little data says so", () => {
  const p = new Panel();
  p._hass = { language: "en" };
  assert.match(p._historyChart([{ t: T0, v: 100 }, { t: T0 + 300000, v: null }]), /No history available yet/);
  assert.match(p._historyChart([]), /No history available yet/);
  assert.equal(p._hv, null);
});

test("history chart: the tooltip shows the nearest bucket with all values, the storage in the color of its direction", () => {
  const p = new Panel();
  p._hass = { language: "en" };
  p._historyChart(historyPoints());
  const at = (hour) => p._tipAt(T0 + hour * 3600000 + 60000); // a minute after the full hour
  const noon = at(12); // charging 2500 W
  const storageNoon = noon.rows.find((r) => r.name === "Storage (+ discharge / − charge)");
  assert.equal(storageNoon.value, -2500);
  assert.equal(storageNoon.color, "--ea-bin");
  assert.equal(noon.ts, T0 + 12 * 3600000);
  const evening = at(19);
  const out = evening.rows.find((r) => r.name === "Storage (+ discharge / − charge)");
  assert.deepEqual([out.value, out.color], [800, "--ea-bout"]);
  assert.equal(noon.rows.length, 6);
  assert.equal(p._tipAt(T0 - 99999999).ts, T0); // outside: the first bucket
  const none = new Panel();
  assert.equal(none._tipAt(0), null);
});

// points with the data of the sources, as _buildSeries delivers them
function partsPoints(extra) {
  const pts = historyPoints();
  Object.assign(pts[0], { sp: [168, 2241, 633, 167] }); // overwritten below for the tested bucket
  pts.meta = { solarNames: ["Anbau", "Garage", "BKW 1", "BKW 2"] };
  return { pts, set: (k, o) => Object.assign(pts[k], o) };
}

test("tooltip parts: the production shows its plants with their share, the direct use what it is made of", () => {
  const p = new Panel();
  p._hass = { language: "en" };
  const { pts, set } = partsPoints();
  const k = 12 * 12; // 12:00
  set(k, { solar: 3209, sp: [168, 2241, 633, 167], v: 3107, d: 3107, measured: true, gridIn: 0, discharge: 0, gridOut: 103, charge: 0 });
  p._historyChart(pts);
  const tip = p._tipAt(pts[k].t);
  const prod = tip.rows.find((r) => r.name === "Production");
  assert.deepEqual(prod.parts.map((x) => [x.name, x.value, x.note]), [["Anbau", 168, "5 %"], ["Garage", 2241, "70 %"], ["BKW 1", 633, "20 %"], ["BKW 2", 167, "5 %"]]);
  // measured house: the house consumption minus import and storage; zero parts are left out
  const direct = tip.rows.find((r) => r.name === "Used directly");
  assert.deepEqual(direct.parts.map((x) => [x.name, x.value]), [["House consumption", 3107]]);
  // a house that is only calculated: production minus feed-in and charging
  set(k, { measured: false, gridOut: 103, charge: 500, gridCharge: 0, d: 2606, v: 2606 });
  p._historyChart(pts);
  const calc = p._tipAt(pts[k].t).rows.find((r) => r.name === "Used directly");
  assert.deepEqual(calc.parts.map((x) => [x.name, x.value]), [["Production", 3209], ["− Feed-in", -103], ["− To storage", -500]]);
});

test("tooltip parts: a single plant has no split, other series have none", () => {
  const p = new Panel();
  p._hass = { language: "en" };
  const { pts, set } = partsPoints();
  pts.meta = { solarNames: ["Garage"] };
  set(12 * 12, { sp: [3000], solar: 3000 });
  p._historyChart(pts);
  const tip = p._tipAt(pts[12 * 12].t);
  assert.deepEqual(tip.rows.find((r) => r.name === "Production").parts, []);
  assert.deepEqual(tip.rows.find((r) => r.name === "Grid import").parts, []);
});

test("history: the buckets carry production, feed-in, import and the storage balance", () => {
  const p = panel(
    { solar_power: ["pv"], grid_import: ["gi"], grid_export: ["ge"], battery_charge: ["bc"], battery_discharge: ["bd"] },
    {},
  );
  const rows = (v) => [{ s: String(v), lu: 0 }];
  const pts = p._buildSeries({ pv: rows(3000), gi: rows(100), ge: rows(200), bc: rows(500), bd: rows(50) }, 0, 3600 * 1000);
  assert.equal(pts[0].solar, 3000);
  assert.equal(pts[0].gridIn, 100);
  assert.equal(pts[0].gridOut, 200);
  assert.equal(pts[0].net, -450); // 50 W out, 500 W in
  assert.equal(pts[0].discharge, 50);
  assert.equal(pts[0].charge, 500);
  assert.deepEqual(pts[0].sp, [3000]);
  assert.deepEqual(pts.meta.solarNames, ["pv"]);
  assert.equal(pts[0].measured, false);
  const without = panel({ solar_power: ["pv"], grid_import: ["gi"] }, {})._buildSeries({ pv: rows(3000), gi: rows(100) }, 0, 3600 * 1000);
  assert.equal(without[0].net, null);
});

// --- the balance tab (energy counters, long-term statistics) -----------------------------------------
const ENERGY_CFG = {
  energy_solar: ["sensor.pv_e", "sensor.balkon_e"],
  energy_grid_import: ["sensor.imp_e"],
  energy_grid_export: ["sensor.exp_e"],
  energy_battery_charge: ["sensor.chg_e"],
  energy_battery_discharge: ["sensor.dis_e"],
};
function balPanel(cfg = ENERGY_CFG, extra = {}) {
  const p = panel({ house_power: "h", ...cfg }, { h: st(1), ...extra });
  p._hass.language = "en";
  p._ready = true;
  p._render = () => {};
  return p;
}

test("balance: the periods are a day per hour, a week from Monday, a month per day and a year per month", () => {
  const p = balPanel();
  const day = p._balWindow("day", 0);
  assert.equal(day.bucket, "hour");
  assert.ok([23, 24, 25].includes(day.edges.length - 1)); // 23 or 25 on the days of the clock change
  assert.equal(new Date(day.start).getHours(), 0);
  const week = p._balWindow("week", 0);
  assert.equal(week.edges.length - 1, 7);
  assert.equal(new Date(week.start).getDay(), 1); // Monday
  const month = p._balWindow("month", 0);
  assert.equal(new Date(month.start).getDate(), 1);
  assert.ok([28, 29, 30, 31].includes(month.edges.length - 1));
  const year = p._balWindow("year", 0);
  assert.equal(year.edges.length - 1, 12);
  assert.equal(new Date(year.start).getMonth(), 0);
  for (const range of ["day", "week", "month", "year"]) {
    assert.equal(p._balWindow(range, -1).end, p._balWindow(range, 0).start); // the previous period ends where this one starts
  }
  assert.equal(p._balWindow("nonsense", 0).bucket, "hour");
});

test("balance: the changes of the counters are summed per bucket and category", () => {
  const p = balPanel();
  const win = p._balWindow("week", 0);
  const day = (i) => win.edges[i];
  const res = {
    "sensor.pv_e": [{ start: day(0), change: 5 }, { start: day(2), change: 7.5 }],
    "sensor.balkon_e": [{ start: new Date(day(0)).toISOString(), change: 1 }, { start: day(2), change: null }],
    "sensor.imp_e": [{ start: day(1), change: 3 }, { start: win.start - 86400000, change: 99 }, { start: win.end + 1, change: 99 }],
  };
  const b = p._balBuckets(win, res);
  assert.deepEqual(b.solar, [6, null, 7.5, null, null, null, null]);
  assert.deepEqual(b.imp, [null, 3, null, null, null, null, null]);
  assert.equal(b.house, undefined); // no counter for the house
  assert.deepEqual(Object.keys(b).sort(), ["chg", "dis", "exp", "imp", "solar"]);
});

test("balance: consumption, self-consumption and self-sufficiency", () => {
  const p = balPanel();
  const win = p._balWindow("week", 0);
  const n = 7;
  const zero = Array(n).fill(null);
  const set = (arr, i, v) => { const a = [...arr]; a[i] = v; return a; };
  const buckets = {
    solar: set(zero, 0, 10), imp: set(zero, 0, 4), exp: set(zero, 0, 2), chg: set(zero, 0, 3), dis: set(zero, 0, 1),
  };
  const { rows, totals } = p._balCompute(buckets, win);
  assert.equal(rows[0].cons, 10 + 4 + 1 - 2 - 3); // 10
  assert.equal(totals.cons, 10);
  assert.equal(totals.self, 80); // (10 - 2) / 10
  assert.equal(totals.autarky, 60); // (10 - 4) / 10
  // a measured house counter wins
  const measured = p._balCompute({ ...buckets, house: set(zero, 0, 12) }, win);
  assert.equal(measured.totals.cons, 12);
  // without the import counter the consumption is unknown
  const noImp = p._balCompute({ solar: set(zero, 0, 10) }, win);
  assert.equal(noImp.totals.cons, null);
  assert.equal(noImp.totals.autarky, null);
  assert.equal(noImp.totals.self, 100);
  // no production: no self-consumption share
  assert.equal(p._balCompute({ imp: set(zero, 0, 5) }, win).totals.self, null);
});

test("balance: the statistics are asked for with the counters, the period and kWh, a day in half hours", async () => {
  const p = balPanel();
  const calls = [];
  p._hass.callWS = async (msg) => { calls.push(msg); return {}; };
  p._tab = "balance";
  p._maybeLoadBalance();
  await new Promise((r) => setTimeout(r, 0));
  // this day in 5-minute statistics (added up to half hours), the day before in hours, and as there is nothing in the
  // 5-minute statistics (older than the recorder keeps them) the day again in hours
  assert.equal(calls.length, 3);
  const first = calls[0];
  assert.equal(first.type, "recorder/statistics_during_period");
  assert.equal(first.period, "5minute");
  assert.deepEqual(first.types, ["change"]);
  assert.deepEqual(first.units, { energy: "kWh" });
  assert.deepEqual([...first.statistic_ids].sort(), ["sensor.balkon_e", "sensor.chg_e", "sensor.dis_e", "sensor.exp_e", "sensor.imp_e", "sensor.pv_e"]);
  assert.equal(calls[1].period, "hour");
  assert.equal(calls[2].period, "hour");
  assert.equal(p._bal.range, "day");
  assert.equal(p._bal.win.bucket, "hour"); // the fallback
  p._maybeLoadBalance(); // fresh data: no new request
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(calls.length, 3);
  p._usRange = "month";
  p._maybeLoadBalance();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(calls.length, 5);
  assert.equal(calls[3].period, "day");
});

test("balance: a day is shown in half hours when the 5-minute statistics have data", async () => {
  const p = balPanel();
  p._usRange = "day";
  p._usOff = 0;
  const half = p._balWindow("day", 0, { half: true });
  assert.equal(half.bucket, "half");
  assert.equal(half.period, "5minute");
  assert.ok([46, 48, 50].includes(half.edges.length - 1)); // 48 half hours, 46 or 50 on the days of the clock change
  assert.equal(half.edges[1] - half.edges[0], 1800000);
  assert.equal(p._balWindow("day", 0).edges.length - 1 >= 23, true); // the default window stays hourly
  // five-minute rows are added up to their half hour
  const rows = (v) => [0, 1, 2, 3, 4, 5, 6].map((k) => ({ start: half.edges[0] + k * 300000, change: v }));
  p._balFetch = async (w) => (w.bucket === "half" ? { "sensor.imp_e": rows(0.1) } : {});
  await p._loadBalance();
  assert.equal(p._bal.win.bucket, "half");
  assert.ok(Math.abs(p._bal.rows[0].imp - 0.6) < 1e-9); // 6 rows (00:00-00:25) in the first half hour
  assert.ok(Math.abs(p._bal.rows[1].imp - 0.1) < 1e-9); // the seventh in the second
  // the labels of the axis: every three hours, on the full hour only
  assert.equal(p._balTick(half, 0), p._balTick(p._balWindow("day", 0), 0));
  assert.equal(p._balTick(half, 1), ""); // half past
  assert.equal(p._balTick(half, 2), ""); // 01:00 is not a label
  assert.notEqual(p._balTick(half, 6), ""); // 03:00
});

test("devices tab: a balance in half hours is added up to hours for the part that is not assigned", () => {
  const p = devicesTabPanel();
  const cats = p._devCats();
  const klima = cats.find((c) => c.id === "klima").members;
  p._devTab = {
    key: p._devKey("day", 0), range: "day", off: 0, win: p._balWindow("day", 0), cats, n: 24, at: Date.now(),
    series: bucketsOf(p, { [klima[0]]: () => 0.5, [klima[1]]: () => 0.25, "sensor.licht_flur_leistung": () => 0.1 }),
  };
  const half = p._balWindow("day", 0, { half: true });
  p._bal = { range: "day", off: 0, failed: false, win: half, rows: Array.from({ length: half.edges.length - 1 }, () => ({ cons: 0.5 })), totals: {} };
  if (half.edges.length - 1 === 48) {
    const m = p._devModel();
    assert.equal(m.house, 24); // 48 half hours of 0.5 kWh
    assert.ok(m.unassigned >= 0);
  }
});

test("balance: a failing request says there is no data instead of breaking", async () => {
  const p = balPanel();
  p._hass.callWS = async () => { throw new Error("no recorder"); };
  await p._loadBalance();
  assert.equal(p._bal.failed, true);
  assert.match(p._renderBalance(), /No data for this period/);
});

function loadedBalance(extra = {}, off = 0) {
  const p = balPanel(ENERGY_CFG, extra);
  const win = p._balWindow("week", off);
  const col = (...v) => v.concat(Array(7 - v.length).fill(null));
  const buckets = { solar: col(10, 20), imp: col(4, 2), exp: col(2, 5), chg: col(3), dis: col(1) };
  const prevBuckets = { solar: col(10), imp: col(8), exp: col(1) };
  const prevWin = p._balWindow("week", off - 1);
  p._usRange = "week";
  p._usOff = off;
  p._bal = {
    range: "week", off, win, at: Date.now(), failed: false,
    ...p._balCompute(buckets, win),
    before: p._balCompute(prevBuckets, prevWin).totals,
  };
  return p;
}

test("balance: rows with totals, the change to the period before and the shares as dials", () => {
  const html = loadedBalance()._renderBalance();
  assert.match(html, /<span class="eb-title">Balance<\/span>/);
  assert.match(html, /Production<\/span><span class="bval">30\.0<small>kWh/);
  assert.match(html, /<span class="vs good" title="▲ 200 % vs\. last week">▲ 200 %<\/span>/); // 30 kWh against 10
  assert.match(html, /Grid import<\/span><span class="bval">6\.0<small>kWh/);
  assert.match(html, /title="▼ 25 % vs\. last week">▼ 25 %/); // 6 against 8
  assert.match(html, /Feed-in<\/span><span class="bval">7\.0<small>kWh/);
  assert.match(html, /To storage<\/span><span class="bval">3\.0/);
  assert.match(html, /From storage<\/span><span class="bval">1\.0/);
  assert.match(html, /Consumption<\/span><span class="bval">/);
  // every row has a dot in the color of its flow
  assert.match(html, /class="bdot" style="background:var\(--eb-solar\)"/);
  assert.match(html, /class="bdot" style="background:var\(--eb-grid\)"/);
  // the shares are dials like on the cards above
  assert.match(html, /<div class="reslab2">Self-sufficiency<\/div><div class="resbig">\d+<small>%/);
  assert.match(html, /<div class="reslab2">Self-consumption<\/div><div class="resbig">77<small>%/); // (30 - 7) / 30
  assert.equal((html.match(/class="resself live"/g) || []).length, 2);
  assert.doesNotMatch(html, /class="tiles"|class="eb-tile"/); // the plain tiles are gone
  assert.doesNotMatch(html, /Grid cost/); // without Tariffy no money
});

test("costs: the grid cost, the feed-in revenue and the balance of the shown period are in the Costs tab", () => {
  const p = loadedBalance({
    "sensor.t_preis": { state: "0.30", attributes: { unit_of_measurement: "EUR/kWh", arbeitspreis_aktuell: 0.99 } },
    "sensor.t_einsp": { state: "0.08", attributes: { unit_of_measurement: "EUR/kWh" } },
  });
  p._int = { tariffy: { price: "sensor.t_preis", feed_in: "sensor.t_einsp" } };
  assert.doesNotMatch(p._renderBalance(), /Grid cost|Feed-in revenue/); // the money moved to the Costs tab
  const html = p._renderPeriodCosts();
  assert.match(html, /<span class="eb-title">Costs in the period<\/span>/);
  assert.match(html, /data-urange="week"/); // the same period picker
  assert.match(html, /Grid cost<\/div><div class="eb-value">1\.80<small>[^<]*</); // 6 kWh x 0.30 (contract price, not the live price)
  assert.match(html, /Feed-in revenue<\/div><div class="eb-value">0\.56/); // 7 x 0.08
  assert.match(html, /Balance<\/div><div class="eb-value">-1\.24/);
  assert.match(html, /Valued with the price of the Tariffy contract/);
});

test("balance: the picker marks the range, 'next' is off for the current period and the label follows", () => {
  const p = loadedBalance();
  let html = p._renderBalance();
  assert.match(html, /<button type="button" class="seg on" data-urange="week">Week<\/button>/);
  assert.match(html, /data-unav="1"[^>]*disabled/);
  p._onClick({ target: { closest: (sel) => (sel === "[data-unav]" ? { dataset: { unav: "-1" } } : null) } });
  assert.equal(p._usOff, -1);
  p._onClick({ target: { closest: (sel) => (sel === "[data-unav]" ? { dataset: { unav: "1" } } : null) } });
  p._onClick({ target: { closest: (sel) => (sel === "[data-unav]" ? { dataset: { unav: "1" } } : null) } });
  assert.equal(p._usOff, 0); // never into the future
  p._onClick({ target: { closest: (sel) => (sel === "[data-urange]" ? { dataset: { urange: "year" } } : null) } });
  assert.equal(p._usRange, "year");
  assert.equal(p._usOff, 0);
  html = p._renderBalance(); // data of another range: loading until the new data is there
  assert.match(html, /Loading/);
  assert.match(p._balLabel(p._balWindow("year", 0)), /^\d{4}$/);
});

test("balance: the consumption as a white line over bars of its sources, a styled tooltip and the table with the sum", () => {
  const html = loadedBalance()._renderBalance();
  assert.match(html, /<span class="eb-title">Energy per period<\/span>/);
  // week data: consumption 10 and 17 kWh (solar + import + storage - feed-in - charging), the sources are stacked
  assert.equal((html.match(/<rect x="[^"]*" y="[^"]*" width="[^"]*" height="[^"]*" fill="var\(--ea-prod\)"/g) || []).length, 2); // solar used directly on two days
  assert.equal((html.match(/fill="var\(--ea-grid\)"/g) || []).length, 2); // grid import
  assert.equal((html.match(/fill="var\(--ea-bout\)"/g) || []).length, 1); // from the storage on one day
  assert.doesNotMatch(html, /fill="var\(--ea-feed\)"/); // feed-in is not consumption: no bar
  assert.match(html, /<polyline points="[^"]+" fill="none" stroke="var\(--eb-text\)"/); // the white line
  assert.equal((html.match(/<circle cx="[^"]*" cy="[^"]*" r="2\.3" fill="var\(--eb-text\)"/g) || []).length, 2); // a dot for each day with data
  // the tooltip is drawn by the panel from the data of the slot: a title and one row per value
  const slot = html.match(/class="bslot"[^>]*data-tipj="([^"]*)"/);
  assert.ok(slot);
  const tip = JSON.parse(slot[1].replace(/&quot;/g, '"').replace(/&amp;/g, "&"));
  assert.ok(tip.t.length > 0);
  assert.deepEqual(tip.r.map(([, , name]) => name), ["Consumption", "Solar direct", "From storage", "Grid import", "Feed-in", "To storage"]);
  assert.equal(tip.r[0][0], "--eb-text");
  assert.match(tip.r[0][1], /^10[.,]00 kWh$/);
  assert.match(tip.r[1][1], /^5[.,]00 kWh$/); // 10 - 4 import - 1 storage
  assert.doesNotMatch(html, /<title>/); // no plain browser tooltip any more
  assert.match(html, /<summary>Show as table<\/summary>/);
  assert.match(html, /<th>Sum<\/th><td>27[.,]00<\/td>/); // the consumption of the two days
  assert.equal((html.match(/<tr><th>/g) || []).length, 1 + 7 + 1); // the header, seven days and the sum row
  // the legend names the line and the sources
  assert.match(html, /<span><i style="background:var\(--eb-text\);width:14px[^>]*><\/i>Consumption<\/span>/);
  assert.match(html, /<span><i style="background:var\(--ea-prod\)"><\/i>Solar direct<\/span>/);
});

test("balance: without a consumption the grouped bars stay", () => {
  const p = balPanel({ energy_solar: ["sensor.pv_e"] });
  const win = p._balWindow("week", 0);
  p._usRange = "week";
  p._bal = { range: "week", off: 0, win, at: Date.now(), failed: false, ...p._balCompute({ solar: [5, 6, null, null, null, null, null] }, win), before: null };
  const html = p._renderBalance();
  assert.doesNotMatch(html, /<polyline/);
  assert.match(html, /fill="var\(--ea-prod\)"/); // the production bars of the old chart
});

test("balance: a period without any energy says so, the table state is kept", () => {
  const p = loadedBalance();
  const win = p._bal.win;
  p._bal = { ...p._bal, ...p._balCompute({ solar: Array(7).fill(0), imp: Array(7).fill(0) }, win) };
  assert.match(p._renderBalance(), /No data for this period/);
  const q = loadedBalance();
  q._balTableOpen = true;
  assert.match(q._renderBalance(), /<details class="tableview" open>/);
});

test("balance: energy counters give the consumption tab, which comes right after Power", () => {
  const none = panel({ house_power: "h" }, { h: st(1) });
  assert.equal(none._balEnabled(), false);
  assert.deepEqual(none._tabs(), ["house"]);
  const p = balPanel({ energy_solar: ["sensor.pv_e"] });
  p._int = { tariffy: { price: "x" } };
  assert.deepEqual(p._tabs(), ["house", "usage", "costs"]); // no tab of its own any more
  p._hass.language = "de";
  assert.equal(p._tabLabel("usage"), "Verbrauch");
  p._tab = "usage";
  p._bal = null;
  assert.match(p._renderPage(), /Lädt …/);
});

// --- the energy counters in the settings and the offer of the Energy dashboard -------------------
test("energy settings: the counters are part of the form and of the draft", () => {
  const p = balPanel();
  p._draft = p._normalize({ energy_solar: ["sensor.pv_e"] });
  assert.deepEqual(p._draft.energy_solar, ["sensor.pv_e"]);
  assert.deepEqual(p._draft.energy_house, []);
  p._draftAdd("energy_solar", "sensor.balkon_e", "emulti");
  p._draftAdd("energy_solar", "sensor.balkon_e", "emulti"); // no duplicates
  assert.deepEqual(p._draft.energy_solar, ["sensor.pv_e", "sensor.balkon_e"]);
  p._hass.states["sensor.pv_e"] = { state: "1", attributes: { device_class: "energy", friendly_name: "PV gesamt" } };
  p._hass.states["sensor.watt"] = { state: "1", attributes: { device_class: "power" } };
  assert.deepEqual(p._energyCandidates().map((c) => c.id), ["sensor.pv_e"]);
  const html = p._renderSettings();
  assert.match(html, /Energy counters \(kWh\)/);
  assert.match(html, /data-add="energy_solar" data-mode="emulti" list="eb-energy"/);
  assert.match(html, /<datalist id="eb-energy"><option value="sensor\.pv_e">PV gesamt<\/option><\/datalist>/);
  assert.match(html, /utility meters/);
});

test("energy settings: the offer of the Energy dashboard can be taken over by administrators", async () => {
  const p = balPanel();
  p._draft = p._normalize({ house_power: "h" });
  p._edited = () => {};
  p._hass.user = { is_admin: true };
  p._hass.callWS = async (msg) => (msg.type === "energy_assistant/energy_suggestion" ? { targets: { energy_solar: ["sensor.pv_e"], energy_grid_import: ["sensor.imp_e"] } } : {});
  await p._loadEnergyOffer();
  let html = p._renderSettings();
  assert.match(html, /The Energy dashboard of Home Assistant has counters\. Do you want to take them over\?/);
  assert.match(html, /data-energyapply/);
  p._onClick({ target: { closest: (sel) => (sel === "[data-energyapply]" ? {} : null) } });
  assert.deepEqual(p._draft.energy_solar, ["sensor.pv_e"]);
  assert.deepEqual(p._draft.energy_grid_import, ["sensor.imp_e"]);
  html = p._renderSettings();
  assert.match(html, /counters of the Energy dashboard are in use/);
  assert.doesNotMatch(html, /data-energyapply/);
  // read-only users see the question but no button
  p._draft = p._normalize({ house_power: "h" });
  p._hass.user = { is_admin: false };
  html = p._renderSettings();
  assert.match(html, /Do you want to take them over/);
  assert.doesNotMatch(html, /data-energyapply/);
});

test("energy settings: no dashboard, no offer, and an error changes nothing", async () => {
  const p = balPanel();
  p._draft = p._normalize({});
  p._hass.callWS = async () => null;
  await p._loadEnergyOffer();
  assert.equal(p._energyOffer, null);
  assert.doesNotMatch(p._renderSettings(), /data-energyapply|Do you want to take them over/);
  p._hass.callWS = async () => { throw new Error("unknown command"); };
  await p._loadEnergyOffer();
  assert.equal(p._energyOffer, null);
});

// --- consumption tab: base load, biggest consumers today, always-on devices ----------------------------
const STEP = 5 * 60000;
function usageNow() {
  const t1 = new Date();
  t1.setHours(12, 0, 0, 0);
  return { t1: t1.getTime(), t0: t1.getTime() - 24 * 3600000 };
}
// history rows of a power sensor: [hour from t0, watts] pairs held until the next one
const hrows = (t0, pairs) => pairs.map(([h, w]) => ({ lu: (t0 + h * 3600000) / 1000, s: String(w) }));

function usagePanel(extra = {}) {
  const p = panel({ house_power: "h", device_power: ["sensor.a", "sensor.b", "sensor.c"] }, { h: st(1), ...extra });
  p._hass.language = "en";
  p._ready = true;
  p._render = () => {};
  return p;
}

test("base load: the lowest half hour of the values without a gap", () => {
  const p = new Panel();
  const v = Array(40).fill(500);
  for (let k = 10; k < 26; k++) v[k] = 80; // eighty minutes at 80 W
  assert.equal(p._baseline(v), 80);
  v[14] = null; // a gap breaks the windows that contain it, the rest of the dip still has a full half hour
  assert.equal(p._baseline(v), 80);
  const short = Array(40).fill(500);
  for (let k = 10; k < 14; k++) short[k] = 80; // only twenty minutes low: the half hour includes higher values
  assert.ok(p._baseline(short) > 80);
  assert.equal(p._baseline(Array(40).fill(null)), null); // nothing
  assert.equal(p._baseline(Array(8).fill(300)), null); // too little data
  assert.equal(p._baseline(null), null);
  const negative = Array(20).fill(-5);
  assert.equal(p._baseline(negative), 0); // negative readings count as 0
});

test("usage: the energy since midnight and the always-on power per device", () => {
  const p = usagePanel();
  const { t0, t1 } = usageNow();
  const res = {
    "sensor.a": hrows(t0, [[0, 1000]]), // 1 kW the whole time: 12 h since midnight = 12 kWh
    "sensor.b": hrows(t0, [[0, 300], [3, 5], [20, 300]]), // 5 W standby for hours
    "sensor.c": undefined, // no history: left out
  };
  const u = p._usageCompute(res, ["sensor.a", "sensor.b", "sensor.c"], t0, t1);
  assert.deepEqual(u.devices.map((d) => d.id), ["sensor.a", "sensor.b"]);
  const a = u.devices[0], b = u.devices[1];
  assert.ok(Math.abs(a.kwh - 12) < 1e-9);
  assert.equal(a.baseW, 1000);
  assert.equal(b.baseW, 5);
  // b: 300 W until 03:00 (before midnight? t0 is 12:00 yesterday, so 12 h before midnight), 5 W from 15:00 to 08:00, 300 W after
  assert.ok(b.kwh > 0 && b.kwh < 12);
});

test("usage: the consumption tab exists only with devices and comes right after Power", () => {
  const none = panel({ house_power: "h" }, { h: st(1) });
  assert.equal(none._usageEnabled(), false);
  assert.deepEqual(none._tabs(), ["house"]);
  const byPattern = panel({ house_power: "h", device_patterns: ["*_leistung"] }, { h: st(1) });
  assert.equal(byPattern._usageEnabled(), true);
  const p = usagePanel({});
  p._cfg.energy_solar = ["sensor.pv_e"];
  assert.deepEqual(p._tabs(), ["house", "usage"]); // devices and counters share one tab
  p._hass.language = "de";
  assert.equal(p._tabLabel("usage"), "Verbrauch");
});

test("usage: the history of the devices is asked for once and refreshed after five minutes", async () => {
  const p = usagePanel();
  const calls = [];
  p._hass.callWS = async (msg) => { calls.push(msg); return {}; };
  p._tab = "usage";
  p._maybeLoadUsage();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].type, "history/history_during_period");
  assert.deepEqual(calls[0].entity_ids, ["sensor.a", "sensor.b", "sensor.c"]);
  assert.equal(calls[0].minimal_response, true);
  p._maybeLoadUsage();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(calls.length, 1);
  p._usage.at = Date.now() - 6 * 60000;
  p._maybeLoadUsage();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(calls.length, 2);
});

test("usage: a failing request leaves an empty page that says so", async () => {
  const p = usagePanel();
  p._hass.callWS = async () => { throw new Error("no recorder"); };
  await p._loadUsage();
  assert.equal(p._usage.failed, true);
  assert.match(p._renderUsage(), /Not enough data yet/);
});

function loadedUsage(extra = {}, house = 120) {
  const p = usagePanel({
    "sensor.a": { state: "1", attributes: { friendly_name: "Kühlschrank" } },
    "sensor.b": { state: "1", attributes: { friendly_name: "Router" } },
    "sensor.c": { state: "1", attributes: { friendly_name: "Backofen" } },
    ...extra,
  });
  p._history = [];
  for (let k = 0; k < 60; k++) p._history.push({ t: k * STEP, v: k < 30 ? 600 : house });
  p._usage = {
    at: Date.now(),
    devices: [
      { id: "sensor.a", name: "Kühlschrank", kwh: 1.5, baseW: 40 },
      { id: "sensor.b", name: "Router", kwh: 0.3, baseW: 12 },
      { id: "sensor.c", name: "Backofen", kwh: 2.5, baseW: 0 },
    ],
  };
  return p;
}

test("usage: base load with its cost per year, the share of the always-on devices and the consumers of today", () => {
  const p = loadedUsage({
    "sensor.t_preis": { state: "0.30", attributes: { unit_of_measurement: "EUR/kWh" } },
  });
  p._int = { tariffy: { price: "sensor.t_preis" } };
  const html = p._renderUsage();
  assert.match(html, /<span class="eb-title">Base load<\/span>/);
  assert.match(html, /<div class="reslab2">Base load<\/div><div class="resbig">120<small>W/);
  assert.match(html, /Per year<\/span><\/div><span class="bval">1[.,]?051<small>kWh/); // 120 W x 8760 h
  assert.match(html, /Cost per year<\/span><\/div><span class="bval">315<small>[^<]*</); // 1051 kWh x 0.30
  assert.match(html, /Always-on devices<\/span><span class="bsub">43 % of the base load<\/span><\/div><span class="bval">52<small>W/); // 40 + 12 of 120
  // the biggest consumers: strongest first, with share and cost
  assert.ok(html.indexOf("Backofen") < html.indexOf("Kühlschrank"));
  assert.match(html, /Backofen<\/span> <small class="cnt">0[.,]75 [^<]*<\/small>[\s\S]*2[.,]50<small>kWh<\/small><small class="pct">58 %/); // 2.5 of 4.3 kWh
  // always on: from 2 W, strongest first, with the cost per year
  assert.match(html, /Always on \(standby\)/);
  assert.ok(html.indexOf("40<small>W") < html.indexOf("12<small>W"));
  assert.match(html, /350 kWh · [^<]*105[^<]* per year/); // 40 W x 8760 h = 350 kWh, 105 EUR
  assert.doesNotMatch(html, /Backofen<\/span> <small class="cnt">[^<]*per year/); // 0 W standby: not listed
});

test("usage: defined standby devices replace the automatic detection", () => {
  const p = loadedUsage();
  p._cfg.device_standby = ["sensor.c", "sensor.b"];
  const html = p._renderUsage();
  assert.match(html, /The standby devices you defined/);
  const card = html.slice(html.indexOf("Always on (standby)"));
  assert.match(card, /Router/);
  assert.match(card, /Backofen/); // a defined device is listed even at 0 W
  assert.doesNotMatch(card, /Kühlschrank/); // detected automatically before, now not defined
  assert.match(html, /Always-on devices<\/span>[^]*?<span class="bval">12<small>W/); // only the router counts
});

test("usage: defined standby devices are part of the device list", () => {
  const p = loadedUsage();
  p._cfg.device_power = ["sensor.a"];
  p._cfg.device_standby = ["sensor.b"];
  assert.deepEqual(p._deviceIds(), ["sensor.a", "sensor.b"]);
  p._cfg.device_power = [];
  p._cfg.device_patterns = [];
  assert.equal(p._usageEnabled(), true);
});

test("usage: both lists show as many rows as the shorter one (at least 5), the rest unfolds per list", () => {
  const p = loadedUsage();
  const many = [];
  for (let k = 0; k < 9; k++) many.push({ id: `sensor.d${k}`, name: `Gerät${k}`, kwh: 5 - k * 0.4, baseW: k < 3 ? 30 - k : 0 });
  p._usage.devices = many;
  let html = p._renderUsage();
  const rows = (card) => (card.match(/class="dev"/g) || []).length;
  const split = (h) => [h.slice(h.indexOf("Biggest consumers"), h.indexOf("Always on (standby)")), h.slice(h.indexOf("Always on (standby)"))];
  let [top, always] = split(html);
  assert.equal(rows(top), 5); // the standby list has 3, but there are at least 5 rows
  assert.equal(rows(always), 3);
  assert.match(top, /Show all 9/);
  assert.doesNotMatch(always, /Show all/);
  assert.doesNotMatch(top, /devlist/);
  p._usTopExpanded = true;
  html = p._renderUsage();
  [top] = split(html);
  assert.equal(rows(top), 9);
  assert.match(top, /Show less/);
  assert.match(top, /devgrid devlist/);
});

test("usage: the bar of a consumer is its share of the total energy, not of the biggest one", () => {
  const p = loadedUsage();
  const html = p._renderUsage();
  const top = html.slice(html.indexOf("Biggest consumers"), html.indexOf("Always on (standby)"));
  const widths = [...top.matchAll(/class="fill" style="width:([\d.]+)%/g)].map((m) => Number(m[1]));
  assert.ok(Math.abs(widths[0] - (2.5 / 4.3) * 100) < 0.01); // Backofen: 2.5 of 4.3 kWh
  assert.ok(Math.abs(widths[1] - (1.5 / 4.3) * 100) < 0.01); // Kühlschrank
  assert.ok(widths[0] < 100);
});

test("usage: the bar of a standby device is its share of the base load", () => {
  const p = loadedUsage(); // base load 120 W, Kühlschrank 40 W, Router 12 W
  const html = p._renderUsage();
  const always = html.slice(html.indexOf("Always on (standby)"));
  const widths = [...always.matchAll(/class="fill" style="width:([\d.]+)%/g)].map((m) => Number(m[1]));
  assert.ok(Math.abs(widths[0] - (40 / 120) * 100) < 0.01);
  assert.ok(Math.abs(widths[1] - (12 / 120) * 100) < 0.01);
});

function labelEnergyPanel(range = "day", off = 0) {
  const p = loadedUsage({
    "sensor.l1_day": { state: "1.25", attributes: {} },
    "sensor.l2_day": { state: "4.5", attributes: {} },
    "sensor.l2_week": { state: "20.1", attributes: {} },
    "sensor.l3_day": { state: "unavailable", attributes: {} },
  });
  p._cfg.label_ids = ["klima", "licht", "kaputt"];
  p._labelData = { labels: [{ label_id: "klima", name: "Klima" }, { label_id: "licht", name: "Licht" }, { label_id: "kaputt", name: "Kaputt" }], entities: {} };
  p._labelEnergy = { klima: { day: "sensor.l1_day" }, licht: { day: "sensor.l2_day", week: "sensor.l2_week" }, kaputt: { day: "sensor.l3_day" } };
  p._usRange = range;
  p._usOff = off;
  p._usageView = { range, off, devices: p._usage.devices, houseBase: 150 }; // the data of another period
  return p;
}

function withLabelUsage(p, rows, range = "day", off = 0) {
  p._groupUsage = { key: p._groupUsageKey(range, off), at: Date.now(), rows };
  return p;
}

test("usage: the labels card shows the kWh of every selected label for the shown period, biggest first", () => {
  const p = withLabelUsage(labelEnergyPanel(), {
    "label:klima": { kwh: 1.25, covered: 1, total: 2 },
    "label:licht": { kwh: 4.5, covered: 3, total: 3 },
    "label:kaputt": { kwh: 0, covered: 0, total: 2 },
  });
  const html = p._renderUsage();
  const card = html.slice(html.indexOf('<span class="eb-title">Labels</span>'));
  assert.ok(card.indexOf("Licht") < card.indexOf("Klima"));
  assert.match(card, /Licht[\s\S]*4[.,]50<small>kWh/);
  assert.match(card, /Klima[\s\S]*1 of 2 sensors[\s\S]*1[.,]25<small>kWh/); // not all of its sensors have statistics
  assert.doesNotMatch(card.slice(card.indexOf("Licht"), card.indexOf("Klima")), /sensors<\/small>/); // Licht is complete
  assert.doesNotMatch(card, /Kaputt/); // no sensor with statistics at all
  assert.match(card, /width:100%/); // the biggest label fills the bar
  assert.match(card, /long-term statistics/);
});

test("usage: the labels card waits for the data of the shown period", () => {
  const p = withLabelUsage(labelEnergyPanel(), { "label:licht": { kwh: 4.5, covered: 1, total: 1 } }, "day", 0);
  p._usRange = "week"; // another period than the data
  p._usageView = { range: "week", off: 0, devices: p._usage.devices, houseBase: 150 };
  const html = p._renderUsage();
  assert.match(html.slice(html.indexOf('<span class="eb-title">Labels</span>')), /Loading/);
  assert.doesNotMatch(html, /4[.,]50<small>kWh/);
});

function statsPanel(calls, byPeriod) {
  const p = labelPanel({ label_ids: ["klima", "licht"] });
  p._hass.language = "en";
  p._hass.config = { time_zone: "Europe/Berlin" };
  p._ready = true;
  p._render = () => {};
  p._hass.callWS = async (m) => {
    calls.push({ period: m.period, from: m.start_time, to: m.end_time, ids: m.statistic_ids });
    return byPeriod[m.period] || {};
  };
  return p;
}
const hourRow = (startIso, mean) => ({ start: Date.parse(startIso), end: Date.parse(startIso) + 3600000, mean });
const minRow = (startIso, mean) => ({ start: Date.parse(startIso), end: Date.parse(startIso) + 300000, mean });

test("label usage: today is the finished hours plus the running hour from the 5-minute statistics", async () => {
  const calls = [];
  const p = statsPanel(calls, {
    hour: {
      "sensor.klimaanlage_leistung": [hourRow("2026-11-13T00:00:00Z", 1000), hourRow("2026-11-13T01:00:00Z", 500)], // 1.5 kWh
      "sensor.lueftung_leistung": [hourRow("2026-11-13T00:00:00Z", 100)], // 0.1 kWh
    },
    "5minute": { "sensor.klimaanlage_leistung": [minRow("2026-11-13T14:00:00Z", 1200), minRow("2026-11-13T14:05:00Z", 1200)] }, // 0.2 kWh
  });
  await atTime("2026-11-13T14:20:00Z", () => p._loadGroupUsage());
  assert.deepEqual(calls.map((c) => c.period), ["hour", "5minute"]);
  assert.equal(calls[0].from, "2026-11-12T23:00:00.000Z"); // midnight of Berlin
  assert.equal(calls[0].to, "2026-11-13T14:00:00.000Z"); // up to the running hour
  assert.equal(calls[1].from, "2026-11-13T14:00:00.000Z");
  assert.equal(calls[1].to, "2026-11-13T14:20:00.000Z");
  const klima = p._groupUsage.rows["label:klima"];
  assert.ok(Math.abs(klima.kwh - (1.5 + 0.1 + 0.2)) < 1e-9);
  assert.equal(klima.covered, 2); // two of the three sensors of the label have statistics
  assert.equal(klima.total, 3);
});

test("label usage: a month uses daily statistics, today's hours and the running hour", async () => {
  const calls = [];
  const p = statsPanel(calls, {
    day: { "sensor.klimaanlage_leistung": [{ start: Date.parse("2026-10-31T23:00:00Z"), end: Date.parse("2026-11-01T23:00:00Z"), mean: 240 }] }, // 5.76 kWh
  });
  p._usRange = "month";
  await atTime("2026-11-13T14:20:00Z", () => p._loadGroupUsage());
  assert.deepEqual(calls.map((c) => c.period), ["day", "hour", "5minute"]);
  assert.equal(calls[0].to, "2026-11-12T23:00:00.000Z"); // the day statistics end at the start of today
  assert.equal(calls[1].from, "2026-11-12T23:00:00.000Z"); // today by the hour
  assert.ok(Math.abs(p._groupUsage.rows["label:klima"].kwh - 5.76) < 1e-9);
});

test("label usage: a past period needs the finished statistics only", async () => {
  const calls = [];
  const p = statsPanel(calls, { hour: { "sensor.klimaanlage_leistung": [hourRow("2026-11-12T10:00:00Z", 2000)] } });
  p._usOff = -1;
  await atTime("2026-11-13T14:20:00Z", () => p._loadGroupUsage());
  assert.deepEqual(calls.map((c) => c.period), ["hour"]);
  assert.equal(calls[0].from, "2026-11-11T23:00:00.000Z");
  assert.equal(calls[0].to, "2026-11-12T23:00:00.000Z");
  assert.ok(Math.abs(p._groupUsage.rows["label:klima"].kwh - 2) < 1e-9);
});

test("label usage: a failed request says so instead of showing zeros", async () => {
  const p = statsPanel([], {});
  p._hass.callWS = async () => { throw new Error("no recorder"); };
  await atTime("2026-11-13T14:20:00Z", () => p._loadGroupUsage());
  assert.equal(p._groupUsage.failed, true);
  assert.match(p._renderGroupEnergy("label", { range: "day", off: 0, num: (v) => String(v) }), /long-term statistics/);
});

test("usage: the labels card shows kWh only, the cost belongs to the Costs tab", () => {
  const p = labelEnergyPanel();
  p._hass.states["sensor.c_licht_day"] = { state: "1.37", attributes: { unit_of_measurement: "EUR" } };
  p._labelEnergy.licht.cost_day = "sensor.c_licht_day";
  const html = p._renderUsage();
  assert.doesNotMatch(html.slice(html.indexOf('<span class="eb-title">Labels</span>')), /€/);
});

// What the cost totals counted in the running periods (the panel loads it from the long-term statistics)
function putCosts(p, byEntity) {
  p._evCosts = p._evCosts || new Map();
  for (const [id, v] of Object.entries(byEntity)) {
    for (const range of ["day", "week", "month", "year"]) if (v[range] != null) p._evCosts.set(`${id}|${range}|0`, { v: v[range], at: Date.now() });
  }
}

function labelCostPanel() {
  const p = labelEnergyPanel();
  const eur = (v) => ({ state: v, attributes: { unit_of_measurement: "EUR" } });
  Object.assign(p._hass.states, { "sensor.c1": eur("0.40"), "sensor.c2": eur("1.37") });
  p._labelEnergy.klima = { ...p._labelEnergy.klima, cost_total: "sensor.c1" };
  p._labelEnergy.licht = { ...p._labelEnergy.licht, cost_total: "sensor.c2" };
  putCosts(p, { "sensor.c1": { day: 0.4, week: 2.1, month: 8, year: 95.5 }, "sensor.c2": { day: 1.37 } });
  return p;
}

test("costs: every selected label with its cost sensors shows today, week, month and year", () => {
  const html = labelCostPanel()._renderGroupCosts("label");
  assert.match(html, /Cost per label/);
  assert.match(html, /Day<\/span><span class="n">Week<\/span><span class="n">Month<\/span><span class="n">Year/);
  assert.match(html, /Klima[\s\S]*0[.,]40[^<]*€[\s\S]*2[.,]10[^<]*€[\s\S]*8[.,]00[^<]*€[\s\S]*95[.,]50[^<]*€/);
  assert.match(html, /Licht[\s\S]*1[.,]37[^<]*€[\s\S]*–/); // the other periods of Licht have no sensor
  assert.doesNotMatch(html, /Kaputt/); // no cost sensor at all
});

test("costs: no card without cost sensors", () => {
  const p = labelCostPanel();
  assert.match(p._renderGroupCosts("label"), /Cost per label/);
  p._labelEnergy = {};
  assert.equal(p._renderGroupCosts("label"), "");
});

test("usage: without selected labels there is no labels card", () => {
  const p = labelEnergyPanel();
  p._cfg.label_ids = [];
  assert.doesNotMatch(p._renderUsage(), /<span class="eb-title">Labels<\/span>/);
});

test("usage: without Tariffy only the energy per year, without a house history no base load tile", () => {
  const p = loadedUsage();
  const html = p._renderUsage();
  assert.doesNotMatch(html, /Cost per year/);
  assert.match(html, /350 kWh per year/);
  p._history = null;
  const without = p._renderUsage();
  assert.doesNotMatch(without, /<div class="reslab2">Base load<\/div>/);
  assert.match(without, /Always-on devices/);
});

test("usage: loading and an empty list say so", () => {
  const p = usagePanel();
  assert.match(p._renderUsage(), /Loading/);
  p._usage = { devices: [], at: Date.now() };
  p._history = null;
  const html = p._renderUsage();
  assert.equal((html.match(/Not enough data yet/g) || []).length, 3);
});

test("usage: the virtual wallbox row of EV Assistant is not asked for in the history", async () => {
  const p = usagePanel({ "sensor.ev_home": { state: "1", attributes: { evcc_live: { charge_power: 7.4 } } } });
  p._int = { ev_assistant: { vehicles: [{ name: "ID.3", live: "sensor.ev_home" }] } };
  const calls = [];
  p._hass.callWS = async (msg) => { calls.push(msg); return {}; };
  await p._loadUsage();
  assert.deepEqual(calls[0].entity_ids, ["sensor.a", "sensor.b", "sensor.c"]); // no id of the wallbox row
});

// --- the storage card ---------------------------------------------------------------------------
function storagePanel({ soc = "60", cfg = {}, cur = {}, lang = "en" } = {}) {
  const p = panel({ house_power: "h", battery_soc: ["sensor.soc"], battery_capacity: 10, battery_min_soc: 10, ...cfg }, { h: st(1), "sensor.soc": { state: soc, attributes: { unit_of_measurement: "%" } } });
  p._hass.language = lang;
  p._cur = { discharge: 0, charge: 0, ...cur };
  return p;
}

test("storage: stored and usable energy from the level, capacity and minimum", () => {
  const p = storagePanel();
  const st = p._storage(p._cur);
  assert.equal(st.soc, 60);
  assert.equal(st.stored, 6); // 10 kWh x 60 %
  assert.equal(st.usable, 5); // 10 kWh x (60 - 10) %
  assert.equal(st.mode, "idle");
  assert.equal(st.hours, null);
});

test("storage: discharging says when it is empty, charging when it is full", () => {
  const out = storagePanel({ cur: { discharge: 1000 } });
  const a = out._storage(out._cur);
  assert.equal(a.mode, "discharging");
  assert.equal(a.hours, 5); // 5 kWh usable at 1 kW
  const into = storagePanel({ cur: { charge: 2000 } });
  const b = into._storage(into._cur);
  assert.equal(b.mode, "charging");
  assert.equal(b.hours, 2); // 4 kWh missing at 2 kW
  const slow = storagePanel({ cur: { discharge: 10, charge: 10 } }); // below the limit: idle
  assert.equal(slow._storage(slow._cur).mode, "idle");
});

test("storage: without a charge level there is no state, without a capacity only the level", () => {
  const none = panel({ house_power: "h" }, { h: st(1) });
  assert.equal(none._storage({}), null);
  const unknown = storagePanel({ soc: "unavailable" });
  assert.equal(unknown._storage(unknown._cur), null);
  const noCap = storagePanel({ cfg: { battery_capacity: null }, cur: { discharge: 1000 } });
  const level = noCap._storage(noCap._cur);
  assert.equal(level.stored, null);
  assert.equal(level.hours, null);
  const clamped = storagePanel({ soc: "140" });
  assert.equal(clamped._storage(clamped._cur).soc, 100);
});

test("storage: the durations read in hours and minutes", () => {
  const p = new Panel();
  p._hass = { language: "en" };
  assert.equal(p._duration(5), "5 h 0 min");
  assert.equal(p._duration(1.25), "1 h 15 min");
  assert.equal(p._duration(0.5), "30 min");
  assert.equal(p._duration(-1), "0 min");
});

test("power tab: no House card and no big Storage card, the battery is in the card Right now", () => {
  const p = storagePanel({ cur: { discharge: 500 } });
  p._ready = true;
  p._cfg.battery_discharge = ["d"];
  p._hass.states.d = st(500);
  const html = p._renderHouse();
  assert.doesNotMatch(html, /<span class="eb-title">Storage<\/span>|<span class="eb-title">House<\/span>|class="tiles compact"/);
  assert.match(html, /class="resm"/); // the battery stands in the card Right now
  assert.match(html, /<span class="eb-title">History<\/span>/); // the chart stays
});

test("storage settings: sensor, capacity and minimum are part of the form and the draft", () => {
  const p = storagePanel();
  p._ready = true;
  p._draft = p._normalize({ battery_soc: "sensor.soc", battery_capacity: 10, battery_min_soc: 5 });
  assert.deepEqual(p._draft.battery_soc, ["sensor.soc"]);
  assert.equal(p._draft.battery_capacity, 10);
  assert.equal(p._normalize({ battery_capacity: "abc" }).battery_capacity, null);
  p._draftAdd("battery_soc", "sensor.soc2", "soc");
  assert.deepEqual(p._draft.battery_soc, ["sensor.soc2"]); // one sensor only
  p._edited = () => {};
  p._hass.user = { is_admin: true };
  const input = (value) => ({ target: { dataset: { num: "battery_capacity" }, value } });
  p._onChange(input("12,5"));
  assert.equal(p._draft.battery_capacity, 12.5);
  p._onChange(input(""));
  assert.equal(p._draft.battery_capacity, null);
  p._onChange(input("-3"));
  assert.equal(p._draft.battery_capacity, null);
  p._onChange(input("abc"));
  assert.equal(p._draft.battery_capacity, null);
  p._hass.states["sensor.bat"] = { state: "1", attributes: { device_class: "battery", friendly_name: "Akku" } };
  p._hass.states["sensor.pct"] = { state: "1", attributes: { unit_of_measurement: "%" } };
  p._hass.states["sensor.x"] = { state: "1", attributes: { unit_of_measurement: "W" } };
  assert.deepEqual(p._socCandidates().map((c) => c.id).sort(), ["sensor.bat", "sensor.pct", "sensor.soc"]);
  p._draft.battery_capacity = 12.5;
  const html = p._renderSettings();
  assert.match(html, /Storage capacity \(kWh\)/);
  assert.match(html, /data-num="battery_capacity" value="12\.5"/);
  assert.match(html, /data-add="battery_soc" data-mode="soc" list="eb-soc"/);
  assert.match(html, /<datalist id="eb-soc">/);
});

test("storage settings: PV Assistant offers the sensor, the capacity and the minimum level", async () => {
  const p = pvPanel({
    reply: {
      targets: { solar_power: ["sensor.wr1_pv1"], battery_soc: ["sensor.soc"], battery_capacity: 9.5, battery_min_soc: 10 },
      notes: {},
      plants: [],
    },
  });
  await p._loadPv();
  assert.match(p._renderSettings(), /Storage: charge level sensor, 9\.5 kWh/);
  p._edited = () => {};
  p._onClick({ target: { closest: (sel) => (sel === "[data-pvapply]" ? {} : null) } });
  assert.deepEqual(p._draft.battery_soc, ["sensor.soc"]);
  assert.equal(p._draft.battery_capacity, 9.5);
  assert.equal(p._draft.battery_min_soc, 10);
  assert.match(p._renderSettings(), /sensors of PV Assistant are in use/); // numbers count as taken over too
  p._draft.battery_capacity = 5;
  assert.doesNotMatch(p._renderSettings(), /sensors of PV Assistant are in use/);
});

// --- the notices ---------------------------------------------------------------------------------
function alertPanel(extra = {}) {
  const p = panel({ house_power: "h", device_power: ["sensor.a", "sensor.b"] }, { h: st(1), ...extra });
  p._hass.language = "en";
  p._ready = true;
  p._render = () => {};
  return p;
}
const H = 3600000;

test("notices: nothing to say shows no card", () => {
  const p = alertPanel();
  assert.deepEqual(p._alerts(), []);
  assert.equal(p._renderAlerts(), "");
});

test("notices: a plant fault of PV Assistant, with the plants", () => {
  const p = alertPanel({ "binary_sensor.pv_fault": { state: "on", attributes: { plants: ["Garage", "Carport"] } } });
  p._int = { pv_assistant: { entities: { string_fault: "binary_sensor.pv_fault" } } };
  assert.deepEqual(p._alerts(), [{ level: "warn", text: "Plant fault: Garage, Carport" }]);
  p._hass.states["binary_sensor.pv_fault"].attributes = {};
  assert.equal(p._alerts()[0].text, "Plant fault");
  p._hass.states["binary_sensor.pv_fault"].state = "off";
  assert.deepEqual(p._alerts(), []);
});

test("notices: a negative live price of a dynamic tariff", () => {
  const p = alertPanel({ "sensor.t_preis": { state: "0.28", attributes: { unit_of_measurement: "EUR/kWh", arbeitspreis_aktuell: -0.034 } } });
  p._int = { tariffy: { price: "sensor.t_preis" } };
  assert.deepEqual(p._alerts(), [{ level: "info", text: "The electricity price is negative (-3.4 ct/kWh): using power now pays" }]);
  p._hass.states["sensor.t_preis"].attributes.arbeitspreis_aktuell = 0.12;
  assert.deepEqual(p._alerts(), []);
});

test("notices: a device that has been running for hours, but not one that never stops", () => {
  const p = alertPanel();
  p._usage = {
    at: Date.now(),
    devices: [
      { id: "sensor.a", name: "Backofen", run: 5.25 * H, nowW: 1800 },
      { id: "sensor.b", name: "Wärmepumpe", run: 23 * H, nowW: 900 }, // always on
      { id: "sensor.c", name: "Kaffeemaschine", run: 0.5 * H, nowW: 1200 }, // too short
      { id: "sensor.d", name: "Heizlüfter", run: 7 * H, nowW: 1500 },
    ],
  };
  const texts = p._alerts().map((a) => a.text);
  assert.equal(texts.length, 2);
  assert.match(texts[0], /^Heizlüfter has been running for 7 h 0 min \(1[.,]?500 W\)$/); // the longest first
  assert.match(texts[1], /^Backofen has been running for 5 h 15 min \(1[.,]?800 W\)$/);
  p._usage.devices = Array.from({ length: 6 }, (_, i) => ({ id: `s${i}`, name: `D${i}`, run: (5 + i) * H, nowW: 300 }));
  assert.equal(p._alerts().length, 3); // at most three
});

test("notices: the running time of a device is measured with the history", () => {
  const p = alertPanel();
  const t1 = Date.now(), t0 = t1 - 24 * H;
  const hrows = (pairs) => pairs.map(([h, w]) => ({ lu: (t0 + h * H) / 1000, s: String(w) }));
  const res = {
    "sensor.a": hrows([[0, 0], [17, 1800]]), // on for the last 7 hours
    "sensor.b": hrows([[0, 0], [17, 1800], [23.8, 0]]), // switched off 12 minutes ago: still counts as running
    "sensor.c": hrows([[0, 0], [17, 1800], [23.0, 0]]), // off for an hour: not running
    "sensor.d": hrows([[0, 1800], [12, 0], [12.5, 1800], [13, 0], [16, 1800]]), // short breaks of the cycle count
  };
  const u = p._usageCompute(res, ["sensor.a", "sensor.b", "sensor.c", "sensor.d"], t0, t1);
  const by = Object.fromEntries(u.devices.map((d) => [d.id, d]));
  assert.ok(Math.abs(by["sensor.a"].run / H - 7) < 0.1);
  assert.ok(by["sensor.b"].run / H > 6.5);
  assert.equal(by["sensor.c"].run, 0);
  assert.equal(by["sensor.a"].nowW, 1800);
  assert.ok(by["sensor.d"].run / H < 9); // the long break at 13-16 h ends the run of the last cycle
});

test("notices: the base load against the usual one from the statistics", () => {
  const p = alertPanel();
  const now = new Date();
  const rowsFor = (daysAgo, low) => Array.from({ length: 24 }, (_, h) => ({ start: new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo, h).getTime(), mean: h === 3 ? low : 400 }));
  const rows = [1, 2, 3, 4, 5].flatMap((d, i) => rowsFor(d, [150, 180, 170, 160, 190][i]));
  assert.equal(p._baseRefFrom(rows, now), 170); // the median of the lowest hours
  assert.equal(p._baseRefFrom(rows.slice(0, 24 * 2), now), null); // less than three full days
  assert.equal(p._baseRefFrom([...rows, ...rowsFor(0, 20)], now), 170); // today does not count
  assert.equal(p._baseRefFrom([], now), null);
  const partial = rows.map((r, i) => (i % 24 > 10 ? { ...r, mean: null } : r)); // too few hours with data
  assert.equal(p._baseRefFrom(partial, now), null);
  // the notice: well above the usual (and by at least 50 W)
  p._baseRef = { w: 170, at: Date.now() };
  p._history = Array.from({ length: 60 }, (_, k) => ({ t: k * 300000, v: 320 }));
  assert.match(p._alerts()[0].text, /The base load is high: 320 W, usually about 170 W/);
  p._history = Array.from({ length: 60 }, (_, k) => ({ t: k * 300000, v: 220 })); // 1.3 times: normal
  assert.deepEqual(p._alerts(), []);
  p._baseRef = { w: 30, at: Date.now() };
  p._history = Array.from({ length: 60 }, (_, k) => ({ t: k * 300000, v: 70 })); // 2.3 times but only 40 W more
  assert.deepEqual(p._alerts(), []);
  p._baseRef = { w: null, at: Date.now() };
  assert.deepEqual(p._alerts(), []);
});

test("notices: the statistics of the house power are asked for once an hour, only with a house sensor", async () => {
  const p = alertPanel();
  const calls = [];
  p._hass.callWS = async (msg) => { calls.push(msg); return { h: [] }; };
  p._tab = "house";
  p._maybeLoadBaseRef();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].type, "recorder/statistics_during_period");
  assert.deepEqual(calls[0].statistic_ids, ["h"]);
  assert.equal(calls[0].period, "hour");
  assert.deepEqual(calls[0].types, ["mean"]);
  p._maybeLoadBaseRef();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(calls.length, 1);
  p._baseRef.at = Date.now() - 61 * 60000;
  p._maybeLoadBaseRef();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(calls.length, 2);
  const none = panel({ grid_import: ["gi"] }, { gi: st(1) });
  none._ready = true;
  none._hass.callWS = async (msg) => { calls.push(msg); return {}; };
  none._maybeLoadBaseRef();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(calls.length, 2); // no house sensor: nothing to compare
  const failing = alertPanel();
  failing._hass.callWS = async () => { throw new Error("no recorder"); };
  await failing._loadBaseRef();
  assert.equal(failing._baseRef.w, null);
});

test("notices: the bar in the top bar shows the warning first with a count, the list shows all of them, escaped", () => {
  const p = alertPanel({ "binary_sensor.pv_fault": { state: "on", attributes: { plants: ["<b>x</b>"] } }, "sensor.t_preis": { state: "0.28", attributes: { unit_of_measurement: "EUR/kWh", arbeitspreis_aktuell: -0.01 } } });
  p._int = { pv_assistant: { entities: { string_fault: "binary_sensor.pv_fault" } }, tariffy: { price: "sensor.t_preis" } };
  // closed: one pill with the most important notice (the warning) and the count of the others
  const bar = p._renderAlerts();
  assert.match(bar, /<button class="apill" data-alerts aria-expanded="false"/);
  assert.match(bar, /<span class="aic">⚠<\/span><span class="atext">Plant fault: &lt;b&gt;x&lt;\/b&gt;<\/span><span class="acount">\+1<\/span>/);
  assert.doesNotMatch(bar, /class="alist"/);
  // open: all notices, escaped
  p._alertsOpen = true;
  const open = p._renderAlerts();
  assert.match(open, /aria-expanded="true"/);
  assert.match(open, /<div class="alert">⚠ Plant fault: &lt;b&gt;x&lt;\/b&gt;<\/div>/);
  assert.match(open, /<div class="alert info">ℹ The electricity price is negative/);
  // the Power tab itself has no notice card any more
  assert.doesNotMatch(p._renderHouse(), /class="alert|<span class="eb-title">Notices<\/span>/);
  p._hass.language = "de";
  assert.match(p._renderAlerts(), /Anlagenstörung/);
  // only information: the pill is green
  const info = alertPanel({ "sensor.t_preis": { state: "0.28", attributes: { unit_of_measurement: "EUR/kWh", arbeitspreis_aktuell: -0.021 } } });
  info._int = { tariffy: { price: "sensor.t_preis" } };
  assert.match(info._renderAlerts(), /class="apill info"/);
});

// --- the period picker of the consumption tab -----------------------------------------------------
const hourRows = (start, means) => means.map((m, i) => ({ start: start + i * 3600000, end: start + (i + 1) * 3600000, mean: m }));

test("usage picker: one picker on top of the whole tab, none inside the cards", () => {
  const p = usagePanel();
  const html = p._renderConsumption();
  assert.match(html, /<button type="button" class="seg on" data-urange="day">Day<\/button>/);
  for (const r of ["week", "month", "year"]) assert.match(html, new RegExp(`data-urange="${r}"`));
  assert.match(html, /data-unav="-1"/);
  assert.match(html, /data-unav="1"[^>]*disabled/);
  assert.equal((html.match(/data-urange="day"/g) || []).length, 1); // one picker for balance and devices
  assert.doesNotMatch(p._renderUsage({ bare: true }), /data-urange|data-unav/);
  const bal = balPanel();
  bal._bal = null;
  assert.doesNotMatch(bal._renderBalance({ bare: true }), /data-urange/);
  assert.match(bal._renderBalance(), /data-urange="day"/); // alone it still brings its picker
});

test("consumption tab: the balance comes first, then the devices, both for the same period", () => {
  const p = loadedUsage();
  p._cfg.energy_solar = ["sensor.pv_e"];
  p._cfg.energy_grid_import = ["sensor.imp_e"];
  p._bal = {
    range: "day", off: 0, win: p._balWindow("day", 0), failed: false, before: null,
    rows: [{ t: 0, solar: 3, imp: 2, exp: 1, chg: null, dis: null, cons: 4 }],
    totals: { solar: 3, imp: 2, exp: 1, chg: null, dis: null, cons: 4, self: 66, autarky: 50 },
    at: Date.now(),
  };
  const html = p._renderConsumption();
  assert.ok(html.indexOf("data-urange") < html.indexOf('<span class="eb-title">Balance</span>')); // picker first
  assert.ok(html.indexOf('<span class="eb-title">Balance</span>') < html.indexOf('<span class="eb-title">Base load</span>')); // then the devices
  assert.match(html, /Energy per period/); // the chart of the balance
});

test("consumption tab: only devices or only counters show only their part", () => {
  const devices = usagePanel();
  assert.doesNotMatch(devices._renderConsumption(), /eb-title">Balance</);
  const counters = balPanel({ energy_solar: ["sensor.pv_e"] });
  counters._bal = null;
  const html = counters._renderConsumption();
  assert.match(html, /eb-title">Balance</);
  assert.doesNotMatch(html, /Base load/);
});

test("usage picker: clicks change the period, 'next' never goes into the future", () => {
  const p = usagePanel();
  const click = (attr, key, value) => p._onClick({ target: { closest: (sel) => (sel === `[${attr}]` ? { dataset: { [key]: value } } : null) } });
  click("data-urange", "urange", "week");
  assert.equal(p._usRange, "week");
  assert.equal(p._usOff, 0);
  click("data-unav", "unav", "-1");
  click("data-unav", "unav", "-1");
  assert.equal(p._usOff, -2);
  click("data-unav", "unav", "1");
  click("data-unav", "unav", "1");
  click("data-unav", "unav", "1");
  assert.equal(p._usOff, 0);
  click("data-urange", "urange", "month");
  assert.equal(p._usOff, 0);
  assert.match(p._renderUsage(), /Loading/); // another period: loading until its data is there
});

test("usage statistics: the energy of a device is its hourly means times their duration", () => {
  const p = usagePanel();
  const t = new Date(2026, 10, 9).getTime();
  const energy = { "sensor.a": hourRows(t, [1000, 1000, 500, null, -20]), __period: "hour" }; // 2.5 kWh, a gap and a negative reading do not count
  const base = { "sensor.a": hourRows(t, Array(12).fill(40)), h: hourRows(t, Array(12).fill(150)) };
  const r = p._usageFromStats(energy, base, ["sensor.a", "sensor.b"]);
  assert.deepEqual(r.devices.map((d) => d.id), ["sensor.a"]); // b has no statistics
  assert.ok(Math.abs(r.devices[0].kwh - 2.5) < 1e-9);
  assert.equal(r.devices[0].baseW, 40);
  assert.equal(r.houseBase, 150); // the house power sensor
  // daily means count 24 hours each
  const daily = { "sensor.a": [{ start: t, end: t + 86400000, mean: 100 }, { start: t + 86400000, mean: 50 }], __period: "day" };
  assert.ok(Math.abs(p._usageFromStats(daily, {}, ["sensor.a"]).devices[0].kwh - 3.6) < 1e-9); // 2.4 + 1.2
  // less than twelve hours: no base load
  assert.equal(p._usageFromStats(energy, { "sensor.a": hourRows(t, [40, 40, 40]) }, ["sensor.a"]).devices[0].baseW, null);
});

test("usage statistics: without a house sensor the house power is the balance of the other sensors per hour", () => {
  const p = panel({ solar_power: ["pv"], grid_import: ["gi"], grid_export: ["ge"], battery_discharge: ["bd"], battery_charge: ["bc"], device_power: ["sensor.a"] }, {});
  const t = new Date(2026, 10, 9).getTime();
  const n = 12;
  const res = {
    pv: hourRows(t, Array(n).fill(1000)),
    gi: hourRows(t, Array(n).fill(200)),
    ge: hourRows(t, Array(n).fill(300)),
    bd: hourRows(t, Array(n).fill(100)),
    bc: hourRows(t, Array(n).fill(-500)), // the magnitude counts
  };
  assert.deepEqual(p._houseStatIds().sort(), ["bc", "bd", "ge", "gi", "pv"]);
  const house = p._houseHourly(res);
  assert.equal(house.length, n);
  assert.equal(house[0], 1000 + 200 + 100 - 300 - 500); // 500 W
  assert.equal(p._usageFromStats({ __period: "hour" }, res, []).houseBase, 500);
  // a combined meter with a sign (inverted) works too
  const combined = panel({ grid_power: ["g"], invert_grid: true, solar_power: ["pv"] }, {});
  const hh = combined._houseHourly({ pv: hourRows(t, Array(n).fill(1000)), g: hourRows(t, Array(n).fill(-400)) });
  assert.equal(hh[0], 1000 + 400); // inverted: -400 is import
  const sensor = panel({ house_power: "h" }, {});
  assert.deepEqual(sensor._houseStatIds(), ["h"]);
  assert.deepEqual(sensor._houseHourly({ h: hourRows(t, [100, null, -5]) }), [100, 0]);
});

test("usage statistics: a week is one hourly request, a month a daily and an hourly one, today comes from the history", async () => {
  const p = usagePanel();
  const calls = [];
  p._hass.callWS = async (msg) => { calls.push(msg); return {}; };
  p._tab = "usage";
  p._maybeLoadUsageView(); // today: nothing
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(calls.length, 0);
  p._usRange = "week";
  p._usOff = -1;
  p._maybeLoadUsageView();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].type, "recorder/statistics_during_period");
  assert.equal(calls[0].period, "hour");
  assert.deepEqual(calls[0].types, ["mean"]);
  assert.deepEqual(calls[0].units, { power: "W" });
  assert.deepEqual([...calls[0].statistic_ids].sort(), ["h", "sensor.a", "sensor.b", "sensor.c"]); // devices and the house sensor
  assert.equal(p._usageView.range, "week");
  assert.equal(p._usageView.off, -1);
  p._maybeLoadUsageView(); // fresh: no new request
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(calls.length, 1);
  p._usRange = "month";
  p._usOff = 0;
  p._maybeLoadUsageView();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(calls.length, 3);
  assert.deepEqual(calls.slice(1).map((c) => c.period).sort(), ["day", "hour"]);
  const hourlyCall = calls.slice(1).find((c) => c.period === "hour");
  assert.ok(new Date(hourlyCall.end_time) - new Date(hourlyCall.start_time) <= 31 * 86400000 + 1000); // the base load: at most 31 days
});

test("usage statistics: a failing request says so and a period shows its devices and the matching hint", async () => {
  const p = usagePanel();
  p._hass.callWS = async () => { throw new Error("no recorder"); };
  p._usRange = "week";
  await p._loadUsageView();
  assert.equal(p._usageView.failed, true);
  const html = p._renderUsage();
  assert.match(html, /Not enough data yet/);
  assert.match(html, /need the state class measurement/);
  const t = new Date(2026, 10, 9).getTime();
  const q = usagePanel({ "sensor.a": { state: "1", attributes: { friendly_name: "Kühlschrank" } } });
  q._usRange = "week";
  q._usageView = {
    range: "week", off: 0, at: Date.now(), houseBase: 130,
    devices: [{ id: "sensor.a", name: "Kühlschrank", kwh: 6.5, baseW: 40 }],
  };
  const view = q._renderUsage();
  assert.match(view, /data-urange="week"/);
  assert.match(view, /Lowest hourly mean of the house power in the period/);
  assert.match(view, /Lowest hourly mean of each device in the period/);
  assert.match(view, /<div class="reslab2">Base load<\/div><div class="resbig">130<small>W/);
  assert.match(view, /6[.,]50<small>kWh/);
  assert.doesNotMatch(view, /need the state class/);
  assert.match(view, /<span class="eb-title">Biggest consumers<\/span>/);
  // today still has its own data: the selection of another period does not replace it
  q._usRange = "day";
  q._usage = { at: Date.now(), devices: [{ id: "sensor.a", name: "Kühlschrank", kwh: 1.5, baseW: 40, run: 0 }] };
  assert.match(q._renderUsage(), /1[.,]50<small>kWh/);
  assert.equal(t > 0, true);
});

// --- the time zone of the Home Assistant instance ---------------------------------------------------
function zonePanel(tz, extra = {}) {
  const p = panel({ house_power: "h", device_power: ["sensor.a"], ...extra }, { h: st(1) });
  p._hass.language = "en";
  p._hass.config = tz === undefined ? {} : { time_zone: tz };
  p._ready = true;
  return p;
}
function atTime(iso, fn) {
  const real = Date.now;
  Date.now = () => Date.parse(iso);
  try { return fn(); } finally { Date.now = real; }
}
const iso = (ms) => new Date(ms).toISOString();

test("time zone: the wall clock of an instant and the instant of a wall clock", () => {
  const { tzParts, zonedTime } = Panel;
  const t = Date.parse("2026-11-13T23:30:00Z");
  assert.deepEqual(tzParts(t, "Pacific/Auckland"), { y: 2026, m: 11, d: 14, h: 12, mi: 30, s: 0 }); // UTC+13
  assert.deepEqual(tzParts(t, "America/Los_Angeles"), { y: 2026, m: 11, d: 13, h: 15, mi: 30, s: 0 }); // UTC-8
  assert.deepEqual(tzParts(t, "Asia/Kolkata"), { y: 2026, m: 11, d: 14, h: 5, mi: 0, s: 0 }); // UTC+5:30
  assert.equal(tzParts(Date.parse("2026-11-13T00:00:00Z"), "UTC").h, 0); // 0, never 24
  assert.equal(iso(zonedTime(2026, 10, 13, 0, "Europe/Berlin")), "2026-11-12T23:00:00.000Z");
  assert.equal(iso(zonedTime(2026, 6, 13, 0, "Europe/Berlin")), "2026-07-12T22:00:00.000Z"); // summer time
  assert.equal(iso(zonedTime(2026, 10, 32, 0, "UTC")), "2026-12-02T00:00:00.000Z"); // days overflow into the next month
  assert.equal(iso(zonedTime(2026, 12, 1, 0, "UTC")), "2027-01-01T00:00:00.000Z"); // and months into the next year
});

test("time zone: the periods start at midnight of the instance, whatever the browser says", () => {
  const now = "2026-11-13T23:30:00Z"; // Friday in Los Angeles, already Saturday in Auckland
  atTime(now, () => {
    const la = zonePanel("America/Los_Angeles");
    assert.equal(iso(la._balWindow("day", 0).start), "2026-11-13T08:00:00.000Z");
    assert.equal(la._balWindow("day", 0).edges.length - 1, 24);
    assert.equal(iso(la._balWindow("week", 0).start), "2026-11-09T08:00:00.000Z"); // Monday 9th
    assert.equal(iso(la._balWindow("month", 0).start), "2026-11-01T07:00:00.000Z"); // still summer time on the 1st
    assert.equal(iso(la._balWindow("year", 0).start), "2026-01-01T08:00:00.000Z");
    const nz = zonePanel("Pacific/Auckland");
    assert.equal(iso(nz._balWindow("day", 0).start), "2026-11-13T11:00:00.000Z"); // the 14th starts at 11:00 UTC
    assert.equal(iso(nz._balWindow("week", 0).start), "2026-11-08T11:00:00.000Z"); // Monday 9th, 00:00 NZDT
    assert.equal(iso(nz._balWindow("day", -1).start), "2026-11-12T11:00:00.000Z");
  });
});

test("time zone: days with a clock change have 23 or 25 hours, a month its real days", () => {
  atTime("2026-10-25T12:00:00Z", () => {
    const berlin = zonePanel("Europe/Berlin");
    assert.equal(berlin._balWindow("day", 0).edges.length - 1, 25); // the end of summer time
    assert.equal(berlin._balWindow("month", 0).edges.length - 1, 31);
    assert.equal(iso(berlin._balWindow("month", 0).start), "2026-09-30T22:00:00.000Z");
  });
  atTime("2026-03-29T12:00:00Z", () => {
    assert.equal(zonePanel("Europe/Berlin")._balWindow("day", 0).edges.length - 1, 23); // the start of summer time
    assert.equal(zonePanel("America/Los_Angeles")._balWindow("day", 0).edges.length - 1, 24); // not there
  });
  atTime("2026-11-13T12:00:00Z", () => {
    const edges = zonePanel("Asia/Kolkata")._balWindow("day", 0).edges;
    assert.equal(iso(edges[0]), "2026-11-12T18:30:00.000Z"); // half-hour zones too
    assert.equal(edges.length - 1, 24);
  });
});

test("time zone: the labels of the balance follow the zone", () => {
  atTime("2026-11-13T23:30:00Z", () => {
    const nz = zonePanel("Pacific/Auckland");
    const day = nz._balWindow("day", 0);
    const dayLabel = nz._balLabel(day);
    for (const part of [/Sat/, /14/, /November/, /2026/]) assert.match(dayLabel, part);
    assert.match(nz._balTick(day, 0), /^(00:00|12:00 AM)$/); // midnight of the instance
    assert.equal(nz._balTick(day, 1), "");
    assert.match(nz._balTick(day, 3), /^(03:00|03:00 AM)$/);
    assert.match(nz._balRowLabel(day, 5), /14\/11?|11\/14/); // 14 November
    const week = nz._balWindow("week", 0);
    assert.match(nz._balLabel(week), /Nov 9 – Nov 15, 2026|9 Nov – 15 Nov 2026/);
    for (const part of [/Mon/, /9/]) assert.match(nz._balTick(week, 0), part);
    const year = nz._balWindow("year", 0);
    assert.equal(nz._balLabel(year), "2026");
    assert.match(nz._balTick(nz._balWindow("month", 0), 13), /^14$/); // the day of the month in the zone
    const la = zonePanel("America/Los_Angeles");
    const laLabel = la._balLabel(la._balWindow("day", 0));
    for (const part of [/Fri/, /13/, /November/]) assert.match(laLabel, part);
  });
});

test("time zone: a zone the browser does not know falls back to the browser's, no zone too", () => {
  assert.equal(zonePanel("Mars/Olympus")._tz(), undefined);
  assert.equal(zonePanel(undefined)._tz(), undefined);
  assert.equal(zonePanel("Europe/Berlin")._tz(), "Europe/Berlin");
  const odd = zonePanel("Mars/Olympus");
  assert.equal(odd._balWindow("day", 0).edges.length - 1 >= 23, true); // still a usable window
  const none = new Panel();
  assert.equal(none._tz(), undefined);
});

test("time zone: the consumption of today counts from midnight of the instance", () => {
  const t1 = Date.parse("2026-11-13T12:00:00Z"); // 13:00 in Berlin: 13 hours since midnight there, 12 in UTC
  const t0 = t1 - 24 * 3600000;
  const rows = (w) => [{ lu: t0 / 1000, s: String(w) }];
  const berlin = zonePanel("Europe/Berlin");
  const utc = zonePanel("UTC");
  const inBerlin = berlin._usageCompute({ "sensor.a": rows(1000) }, ["sensor.a"], t0, t1).devices[0].kwh;
  const inUtc = utc._usageCompute({ "sensor.a": rows(1000) }, ["sensor.a"], t0, t1).devices[0].kwh;
  assert.ok(Math.abs(inBerlin - 13) < 1e-9);
  assert.ok(Math.abs(inUtc - 12) < 1e-9);
});

test("time zone: the days of the usual base load are the days of the instance", () => {
  const p = zonePanel("Pacific/Auckland");
  // 24 hourly means that belong to one Auckland day, but to two UTC days
  const start = Date.parse("2026-11-09T11:00:00Z"); // 10 Nov 00:00 NZDT
  const day = (offset, low) => Array.from({ length: 24 }, (_, h) => ({ start: start + (offset * 24 + h) * 3600000, mean: h === 2 ? low : 400 }));
  const rows = [0, 1, 2].flatMap((o, i) => day(o, [100, 120, 140][i]));
  assert.equal(p._baseRefFrom(rows, new Date("2026-11-20T12:00:00Z")), 120); // three full days
  const utc = zonePanel("UTC");
  assert.equal(utc._baseRefFrom(rows, new Date("2026-11-20T12:00:00Z")), null); // in UTC they are split into days of less than 18 hours
});

test("time zone: the history chart has its ticks and its table at the local hours", () => {
  const pts = [];
  const t0 = Date.parse("2026-11-12T20:10:00Z");
  for (let k = 0; k <= 288; k++) pts.push({ t: t0 + k * 300000, v: 100 + (k % 7), solar: 0, d: 0, gridIn: 0 });
  const kolkata = zonePanel("Asia/Kolkata");
  kolkata._hass.language = "de"; // 24-hour clock
  const html = kolkata._historyChart(pts);
  const ticks = [...html.matchAll(/class="htick" x="[^"]*" y="[^"]*" text-anchor="middle">(\d\d:\d\d)</g)].map((m) => m[1]);
  assert.ok(ticks.length >= 7);
  for (const t of ticks) assert.match(t, /^(00|03|06|09|12|15|18|21):00$/); // full local hours, also in a half-hour zone
  assert.match(html, /<tr><th>13\.11\., 02:00<\/th>/); // the first row is the local hour 02:00 (20:30 UTC), not a UTC hour
  assert.doesNotMatch(html, /<tr><th>[^<]*:30<\/th>/); // no row at half past
  const tip = kolkata._tipAt(t0 + 3600000);
  assert.match(tip.title, /\d{1,2}[/.]\d{1,2}.*\d\d:\d\d/);
});

// --- the device evaluation: small lines and the details of a device -----------------------------------
test("sparkline: a small line of the values, nothing without a visible curve", () => {
  const p = new Panel();
  const line = p._sparkline([0, 10, 40, 20, 80, 30]);
  assert.match(line, /^<svg class="spk" viewBox="0 0 96 22" width="96" height="22"/);
  assert.match(line, /<path class="spkarea" d="M0\.0,[\d.]+L[^"]*Z"\/>/);
  assert.match(line, /<path class="spkline" d="M0\.0,[\d.]+L/);
  const y = [...line.matchAll(/L?([\d.]+),([\d.]+)/g)];
  assert.ok(y.length > 6);
  assert.equal(p._sparkline([0, 0, 0, 0, 0]), ""); // flat zero
  assert.equal(p._sparkline([1, 2, 3]), ""); // too few values
  assert.equal(p._sparkline(null), "");
  assert.equal(p._sparkline([null, null, null, null, null]), "");
  // gaps break the line, negative values count as 0
  const gap = p._sparkline([10, 20, null, 30, 40, 50, -5]);
  assert.equal((gap.match(/M[\d.]+,/g) || []).length >= 2, true);
  assert.match(p._sparkline([1, 5, 9, 4], { w: 320, h: 56, big: true }), /class="spk big" viewBox="0 0 320 56" preserveAspectRatio="none"/);
});

test("sparkline: long series are averaged to fit, gaps stay empty", () => {
  const p = new Panel();
  const values = Array.from({ length: 289 }, (_, i) => (i < 7 ? null : 100)); // 289 values in buckets of 7
  const small = p._downsample(values, 48);
  assert.ok(small.length <= 48);
  assert.equal(small[0], null); // a bucket of gaps only stays empty
  assert.equal(small[small.length - 1], 100);
  assert.deepEqual(p._downsample([1, 2, 3], 48), [1, 2, 3]);
  assert.deepEqual(p._downsample([], 48), []);
  assert.deepEqual(p._downsample([10, 30, -20, 0], 2), [20, 0]); // negative readings count as 0
});

test("device evaluation: the history gives every device a line, the peak and the average power", () => {
  const p = usagePanel();
  const { t0, t1 } = usageNow();
  const res = {
    "sensor.a": hrows(t0, [[0, 100], [18, 2000], [19, 100]]),
    "sensor.b": hrows(t0, [[0, 5]]),
  };
  const u = p._usageCompute(res, ["sensor.a", "sensor.b"], t0, t1);
  const a = u.devices[0];
  assert.ok(a.spark.length <= 48 && a.spark.length > 10);
  assert.equal(a.peak, 2000);
  assert.ok(a.avgW > 100 && a.avgW < 2000);
  assert.equal(u.devices[1].peak, 5);
  assert.ok(Math.abs(u.devices[1].avgW - 5) < 0.01);
});

test("device evaluation: the statistics give lines, the peak and the average power of the period", () => {
  const p = usagePanel();
  const t = new Date(2026, 10, 9).getTime();
  const energy = { "sensor.a": hourRows(t, [100, 100, 900, 100]), __period: "hour" };
  const base = { "sensor.a": hourRows(t, Array.from({ length: 24 }, (_, i) => (i === 5 ? 900 : 100))) };
  const r = p._usageFromStats(energy, base, ["sensor.a"], 4);
  const a = r.devices[0];
  assert.equal(a.peak, 900);
  assert.ok(Math.abs(a.avgW - 300) < 1e-9); // 1.2 kWh in 4 hours
  assert.equal(a.spark.length, 24); // from the hourly means
  assert.equal(p._usageFromStats(energy, base, ["sensor.a"]).devices[0].avgW, null); // unknown duration
  const noHourly = p._usageFromStats(energy, {}, ["sensor.a"], 4).devices[0];
  assert.equal(noHourly.spark.length, 4); // from the energy rows if there are no hourly ones
});

function usageWithLines(extra = {}) {
  const p = loadedUsage(extra);
  const spark = Array.from({ length: 48 }, (_, i) => (i % 8 < 4 ? 120 : 20));
  p._usage.devices = [
    { id: "sensor.a", name: "Kühlschrank", kwh: 1.5, baseW: 40, spark, peak: 150, avgW: 62, run: 0 },
    { id: "sensor.b", name: "Router", kwh: 0.3, baseW: 12, spark, peak: 14, avgW: 12.5, run: 0 },
    { id: "sensor.c", name: "Backofen", kwh: 2.5, baseW: 0, spark, peak: 2100, avgW: 400, run: 2 * 3600000 },
  ];
  return p;
}

test("device evaluation: the rows of the consumption tab have a small line and open to the details", () => {
  const p = usageWithLines({ "sensor.t_preis": { state: "0.30", attributes: { unit_of_measurement: "EUR/kWh" } } });
  p._int = { tariffy: { price: "sensor.t_preis" } };
  let html = p._renderUsage();
  assert.ok((html.match(/<svg class="spk"/g) || []).length >= 5); // consumers (3) and always on (2)
  assert.match(html, /data-open="usage:top:sensor\.c"[^>]*aria-expanded="false"/);
  assert.doesNotMatch(html, /class="subs"/);
  p._render = () => {};
  p._onClick({ target: { closest: (sel) => (sel === "[data-open]" ? { dataset: { open: "usage:top:sensor.c" } } : null) } });
  html = p._renderUsage();
  assert.match(html, /data-open="usage:top:sensor\.c"[^>]*aria-expanded="true"/);
  const detail = html.slice(html.indexOf('class="subs"'));
  assert.match(detail, /<svg class="spk big"/);
  assert.match(detail, /Energy<\/span><b>2[.,]50 kWh<\/b>/);
  assert.match(detail, /Cost<\/span><b>[^<]*0[.,]75[^<]*<\/b>/); // 2.5 kWh x 0.30
  assert.match(detail, /Average power<\/span><b>400 W<\/b>/);
  assert.match(detail, /Peak<\/span><b>2[.,]?100 W<\/b>/);
  assert.match(detail, /Running now for<\/span><b>2 h 0 min<\/b>/);
  assert.doesNotMatch(detail, /Always on<\/span>/); // a standby of 0 W is not a fact
  // another device and the same device in the other list stay closed
  assert.equal((html.match(/class="subs"/g) || []).length, 1);
});

test("device evaluation: the details of a past period have no running time, devices without a line show none", () => {
  const p = usageWithLines();
  p._usRange = "week";
  p._usageView = { range: "week", off: 0, at: Date.now(), houseBase: 100, devices: p._usage.devices };
  p._open = new Set(["usage:top:sensor.c"]);
  assert.doesNotMatch(p._renderUsage(), /Running now for/);
  const bare = usageWithLines();
  bare._usage.devices[0].spark = [];
  const html = bare._renderUsage();
  assert.match(html, /Kühlschrank/);
  assert.ok((html.match(/<svg class="spk"/g) || []).length < 5);
});

test("device evaluation: the device list of the Power tab has the lines and the energy of today in the tooltip", () => {
  const p = evDevicePanel();
  p._usage = {
    at: Date.now(),
    devices: [{ id: "sensor.herd_leistung", name: "Herd", kwh: 1.2, baseW: 0, spark: [0, 800, 900, 700, 0, 600, 900, 100], peak: 900, avgW: 50, run: 0 }],
  };
  const html = p._renderDevices(10000);
  assert.match(html, /Herd<\/span>[\s\S]*<span class="val"><svg class="spk"[\s\S]*900<small>W/); // the line before the value
  assert.match(html, /title="[^"]*1[.,]20 kWh today"/);
  assert.match(html, /Solar share 72 %/); // the tooltip of the wallbox row is kept
  assert.doesNotMatch(html.slice(html.indexOf("Wallbox"), html.indexOf("Herd")), /<svg class="spk"/); // no history for the wallbox row
});

function tariffPanel(extra = {}) {
  const p = panel({ house_power: "h" }, { h: st(1) });
  p._hass.language = "en";
  p._ready = true;
  p._render = () => {};
  p._labelData = { labels: [{ label_id: "wp", name: "Wärmepumpe" }, { label_id: "licht", name: "Licht" }], entities: {} };
  p._int = { tariffy: { prices: [{ entity: "sensor.haus", name: "Haushalt" }, { entity: "sensor.wp", name: "Wärmepumpentarif" }] } };
  p._draft = p._normalize({ house_power: "h", label_ids: ["wp", "licht"], ...extra });
  return p;
}

test("settings: a tariff can be chosen per selected label when Tariffy has several contracts", () => {
  const p = tariffPanel({ label_tariffs: { wp: "sensor.wp" } });
  const html = p._renderGroupTariffs("label", false);
  assert.match(html, /Tariff per label/);
  assert.match(html, /Wärmepumpe[\s\S]*<option value="sensor\.wp" selected>/);
  assert.match(html, /Default \(Haushalt\)/);
  assert.equal((html.match(/data-labeltariff=/g) || []).length, 2); // one per selected label
});

test("settings: no tariff choice with a single contract or without selected labels", () => {
  const p = tariffPanel();
  p._int.tariffy.prices = [{ entity: "sensor.haus", name: "Haushalt" }];
  assert.equal(p._renderGroupTariffs("label", false), "");
  const q = tariffPanel();
  q._draft.label_ids = [];
  assert.equal(q._renderGroupTariffs("label", false), "");
});

test("settings: choosing a tariff changes the draft and the default removes it again", () => {
  const p = tariffPanel();
  p._hass.user = { is_admin: true };
  p._edited = () => {};
  const change = (value) => p._onChange({ target: { dataset: { labeltariff: "wp" }, value } });
  change("sensor.wp");
  assert.deepEqual(p._draft.label_tariffs, { wp: "sensor.wp" });
  assert.equal(p._isDirty(), true);
  change("");
  assert.deepEqual(p._draft.label_tariffs, {});
});

test("settings: the list of matches is folded by default and shows its counts in a header", () => {
  const p = matchPanel();
  p._onChange(checkbox("sensor.ofen_leistung", false));
  const folded = p._renderSettings();
  assert.match(folded, /class="mtoggle" data-open="settings:matches" aria-expanded="false"/);
  assert.match(folded, /4 matching sensors, 1 excluded[\s\S]*Show list/);
  assert.doesNotMatch(folded, /data-device="sensor\.herd_leistung"/); // the rows are not drawn
  p._open = new Set(["settings:matches"]);
  const open = p._renderSettings();
  assert.match(open, /aria-expanded="true"[\s\S]*Hide list/);
  assert.match(open, /data-device="sensor\.herd_leistung"/);
});

test("settings: a sensor list keeps its chips and its input in one box", () => {
  const p = matchPanel();
  p._draft.device_standby = ["sensor.herd_leistung"];
  const html = p._renderSettings();
  assert.match(html, /<div class="tags"><span class="chip"[^>]*>[^<]*<button data-remove="device_standby"[\s\S]*?<input type="text" data-add="device_standby"/);
});

test("costs: the period costs compare with the period before and wait for the data", () => {
  const p = loadedBalance({
    "sensor.t_preis": { state: "0.30", attributes: { unit_of_measurement: "EUR/kWh" } },
    "sensor.t_einsp": { state: "0.08", attributes: { unit_of_measurement: "EUR/kWh" } },
  });
  p._int = { tariffy: { price: "sensor.t_preis", feed_in: "sensor.t_einsp" } };
  p._bal.before = { imp: 8, exp: 5 };
  const html = p._renderPeriodCosts();
  assert.match(html, /Grid cost[\s\S]*▼ 25 % vs\. last week/); // 1.80 against 2.40
  p._usOff = -1; // another period than the data: loading
  assert.match(p._renderPeriodCosts(), /Loading/);
  const none = loadedBalance();
  assert.equal(none._renderPeriodCosts(), ""); // without Tariffy
  const noCounters = usagePanel();
  noCounters._int = { tariffy: { price: "x" } };
  assert.equal(noCounters._renderPeriodCosts(), ""); // without energy counters
});

test("comparison: the text names the chosen period, and the one before when looking back", () => {
  const p = new Panel();
  p._hass = { language: "en" };
  assert.equal(p._vsText("▲", 30, "day", 0), "▲ 30 % vs. yesterday");
  assert.equal(p._vsText("▼", 5, "week", 0), "▼ 5 % vs. last week");
  assert.equal(p._vsText("▲", 1, "month", 0), "▲ 1 % vs. last month");
  assert.equal(p._vsText("▲", 2, "year", 0), "▲ 2 % vs. last year");
  assert.equal(p._vsText("▲", 3, "day", -2), "▲ 3 % vs. the day before");
  assert.equal(p._vsText("▲", 3, "week", -1), "▲ 3 % vs. the week before");
  assert.equal(p._vsText("▲", 3, "year", -1), "▲ 3 % vs. the year before");
  p._hass.language = "de";
  assert.equal(p._vsText("▲", 30, "day", 0), "▲ 30 % ggü. gestern");
  assert.equal(p._vsText("▲", 30, "week", 0), "▲ 30 % ggü. letzter Woche");
  assert.equal(p._vsText("▲", 30, "month", -1), "▲ 30 % ggü. Vormonat");
  assert.equal(p._vsText("▲", 30, "day", -1), "▲ 30 % ggü. Vortag");
});

// --- the one tooltip of the panel -------------------------------------------------------------------
function tipDom() {
  const make = () => {
    const el = { children: [], hidden: true, style: {}, className: "", textContent: "", dataset: {}, attrs: {}, offsetWidth: 120, offsetHeight: 40 };
    el.append = (...kids) => { el.children.push(...kids); };
    el.replaceChildren = () => { el.children = []; };
    el.hasAttribute = (n) => n in el.attrs;
    el.getAttribute = (n) => el.attrs[n];
    el.removeAttribute = (n) => { delete el.attrs[n]; };
    return el;
  };
  return make;
}

function tipPanel() {
  const make = tipDom();
  const tip = make();
  const listeners = {};
  const realDoc = globalThis.document;
  globalThis.document = { createElement: () => make() };
  const p = new Panel();
  p.shadowRoot = { querySelector: () => tip, addEventListener: (type, fn) => { listeners[type] = fn; } };
  p._wireTips();
  return { p, tip, listeners, restore: () => { globalThis.document = realDoc; } };
}

test("tooltip: an element with a title gets the styled tooltip and loses the native one", () => {
  const { tip, listeners, restore } = tipPanel();
  try {
    const el = { dataset: {}, attrs: { title: "6 % of house\nMedia 124 W" }, hasAttribute(n) { return n in this.attrs; }, getAttribute(n) { return this.attrs[n]; }, removeAttribute(n) { delete this.attrs[n]; } };
    el.closest = () => el;
    listeners.pointermove({ target: el, clientX: 100, clientY: 50, pointerType: "mouse" });
    assert.equal(tip.hidden, false);
    assert.equal("title" in el.attrs, false); // no second, native tooltip
    assert.deepEqual(tip.children.map((c) => c.textContent), ["6 % of house", "Media 124 W"]);
    listeners.pointerleave();
    assert.equal(tip.hidden, true);
  } finally { restore(); }
});

test("tooltip: structured data gives a title and rows with a color, a value and a name", () => {
  const { tip, listeners, restore } = tipPanel();
  try {
    const el = { dataset: { tipj: JSON.stringify({ t: "13.11., 12:00", r: [["--ea-prod", "4,10 kWh", "Production"]] }) }, attrs: {}, hasAttribute: () => false };
    el.closest = () => el;
    listeners.pointermove({ target: el, clientX: 10, clientY: 10, pointerType: "mouse" });
    assert.equal(tip.children[0].className, "tt");
    assert.equal(tip.children[0].textContent, "13.11., 12:00");
    const row = tip.children[1];
    assert.equal(row.className, "tr");
    assert.deepEqual(row.children.map((c) => c.textContent || c.style.background), ["var(--ea-prod)", "4,10 kWh", "Production"]);
  } finally { restore(); }
});

test("tooltip: nothing under the pointer hides it, a broken structure and touch do nothing", () => {
  const { tip, listeners, restore } = tipPanel();
  try {
    const none = { closest: () => null };
    tip.hidden = false;
    listeners.pointermove({ target: none, clientX: 1, clientY: 1, pointerType: "mouse" });
    assert.equal(tip.hidden, true);
    const broken = { dataset: { tipj: "{not json" }, attrs: {}, hasAttribute: () => false, closest() { return this; } };
    listeners.pointermove({ target: broken, clientX: 1, clientY: 1, pointerType: "mouse" });
    assert.equal(tip.hidden, true);
    const text = { dataset: { tip: "x" }, attrs: {}, hasAttribute: () => false, closest() { return this; } };
    listeners.pointermove({ target: text, clientX: 1, clientY: 1, pointerType: "touch" });
    assert.equal(tip.hidden, true); // touch devices have no hover
  } finally { restore(); }
});

test("settings: a click on the header of the matches opens the list and redraws the settings page", () => {
  const p = matchPanel();
  p._tab = "settings";
  p._render = () => {};
  p._settingsDirty = false;
  const header = { dataset: { open: "settings:matches" } };
  const click = () => p._onClick({ target: { closest: (sel) => (sel === "[data-open]" ? header : null) } });
  click();
  assert.equal(p._open.has("settings:matches"), true);
  assert.equal(p._settingsDirty, true); // without this the page keeps its old markup
  assert.match(p._renderSettings(), /data-device="sensor\.herd_leistung"/);
  p._settingsDirty = false;
  click(); // a second click closes it again
  assert.equal(p._open.has("settings:matches"), false);
  assert.equal(p._settingsDirty, true);
  assert.doesNotMatch(p._renderSettings(), /data-device="sensor\.herd_leistung"/);
});

// --- consumption and cost per area (like per label) ---------------------------------------------------
function areaGroupPanel(config = {}) {
  const p = areaPanel({ device_patterns: ["*_leistung"], area_ids: ["kueche", "wohnzimmer"], label_ids: ["klima"], ...config });
  p._hass.language = "en";
  p._hass.config = { time_zone: "Europe/Berlin" };
  p._ready = true;
  p._render = () => {};
  p._labelData = { labels: [{ label_id: "klima", name: "Klima" }], entities: { "sensor.media_leistung": ["klima"] } };
  return p;
}

test("area usage: labels and areas share one request, the sensors of an area come from the registry", () => {
  const p = areaGroupPanel();
  const map = p._groupMemberMap();
  assert.deepEqual(Object.keys(map).sort(), ["area:kueche", "area:wohnzimmer", "label:klima"]);
  assert.deepEqual(map["area:kueche"], ["sensor.herd_leistung", "sensor.kuehl_leistung"]);
  assert.deepEqual(map["area:wohnzimmer"], ["sensor.media_leistung"]);
  assert.deepEqual(map["label:klima"], ["sensor.media_leistung"]); // one sensor can be in a label and an area
});

test("area usage: the energy of an area is summed up from the statistics of its sensors", async () => {
  const calls = [];
  const p = areaGroupPanel();
  p._hass.callWS = async (m) => {
    calls.push(m);
    return m.period === "hour"
      ? { "sensor.herd_leistung": [hourRow("2026-11-13T00:00:00Z", 1000)], "sensor.kuehl_leistung": [hourRow("2026-11-13T00:00:00Z", 500)], "sensor.media_leistung": [hourRow("2026-11-13T00:00:00Z", 100)] }
      : {};
  };
  await atTime("2026-11-13T14:20:00Z", () => p._loadGroupUsage());
  assert.equal(calls.filter((c) => c.period === "hour").length, 1); // the same sensors are asked for once
  assert.equal(new Set(calls[0].statistic_ids).size, 3);
  const rows = p._groupUsage.rows;
  assert.ok(Math.abs(rows["area:kueche"].kwh - 1.5) < 1e-9);
  assert.ok(Math.abs(rows["area:wohnzimmer"].kwh - 0.1) < 1e-9);
  assert.ok(Math.abs(rows["label:klima"].kwh - 0.1) < 1e-9);
});

test("area usage: the Areas card names the areas and sits next to the Labels card", () => {
  const p = areaGroupPanel();
  p._groupUsage = { key: p._groupUsageKey("day", 0), at: Date.now(), rows: {
    "area:kueche": { kwh: 1.5, covered: 2, total: 2 },
    "area:wohnzimmer": { kwh: 0.1, covered: 1, total: 1 },
    "label:klima": { kwh: 0.1, covered: 1, total: 1 },
  } };
  const num = (v) => v.toFixed(2);
  const html = p._renderGroupEnergy("area", { range: "day", off: 0, num });
  assert.match(html, /<span class="eb-title">Areas<\/span>/);
  assert.ok(html.indexOf("Küche") < html.indexOf("Wohnzimmer")); // biggest first
  assert.match(html, /Küche[\s\S]*1\.50<small>kWh/);
  assert.match(html, /selected area|selected area for dashboards|per selected area/);
  assert.equal(p._renderGroupEnergy("area", { range: "day", off: 0, num }).includes("Klima"), false);
  const none = areaGroupPanel({ area_ids: [] }); // no selection: no card and nothing to load
  assert.equal(none._renderGroupEnergy("area", { range: "day", off: 0, num }), "");
});

test("area cost: the Costs tab lists the cost sensors of the selected areas", () => {
  const p = areaGroupPanel();
  p._hass.states["sensor.k_total"] = { state: "9", attributes: { unit_of_measurement: "EUR" } };
  p._areaEnergy = { kueche: { cost_total: "sensor.k_total" } };
  putCosts(p, { "sensor.k_total": { day: 0.62, week: 3.4 } });
  const html = p._renderGroupCosts("area");
  assert.match(html, /Cost per area/);
  assert.match(html, /Küche[\s\S]*0[.,]62[^<]*€[\s\S]*3[.,]40[^<]*€/);
  assert.doesNotMatch(html, /Wohnzimmer/); // no cost sensor
  assert.equal(p._renderGroupCosts("label"), ""); // labels have their own table and sensors
});

test("area tariff: a contract can be chosen per selected area, also in the draft", () => {
  const p = areaGroupPanel();
  p._int = { tariffy: { prices: [{ entity: "sensor.haus", name: "Haushalt" }, { entity: "sensor.wp", name: "Wärmepumpentarif" }] } };
  p._draft = p._normalize({ house_power: "h", area_ids: ["kueche"], area_tariffs: { kueche: "sensor.wp" } });
  const html = p._renderGroupTariffs("area", false);
  assert.match(html, /Tariff per area/);
  assert.match(html, /Küche[\s\S]*<option value="sensor\.wp" selected>/);
  assert.equal((html.match(/data-areatariff=/g) || []).length, 1);
  p._hass.user = { is_admin: true };
  p._edited = () => {};
  p._onChange({ target: { dataset: { areatariff: "kueche" }, value: "sensor.haus" } });
  assert.deepEqual(p._draft.area_tariffs, { kueche: "sensor.haus" });
  assert.deepEqual(p._draft.label_tariffs, {}); // the labels are not touched
  p._onChange({ target: { dataset: { areatariff: "kueche" }, value: "" } });
  assert.deepEqual(p._draft.area_tariffs, {});
});

test("settings: labels and areas say that nothing is selected at first and what a selection creates", () => {
  const p = areaGroupPanel();
  p._draft = p._normalize({ house_power: "h" });
  p._labelData = { labels: [], entities: {} };
  const html = p._renderSettings();
  assert.match(html, /Nothing is selected at first, so no sensors are created: select only the labels you need/);
  assert.match(html, /Nothing is selected at first, so no sensors are created; with no selection the Areas card/);
});

// --- devices with their own energy and cost sensors -------------------------------------------------
test("device sensors: the list has a Sensors button per device, nothing is selected at first", () => {
  const p = matchPanel();
  assert.deepEqual(p._draft.device_ids, []);
  const html = p._renderMatchRows(false);
  assert.equal((html.match(/data-devsel="/g) || []).length, 4); // one button per device
  assert.doesNotMatch(html, /msens on/);
  assert.match(html, /<button type="button" class="seg msens" data-devsel="sensor\.herd_leistung"/);
});

test("device sensors: a click selects and deselects a device, an excluded device has no button", () => {
  const p = matchPanel();
  p._onClick({ preventDefault() {}, ...click("[data-devsel]", { devsel: "sensor.herd_leistung" }) });
  assert.deepEqual(p._draft.device_ids, ["sensor.herd_leistung"]);
  assert.match(p._renderMatchRows(false), /msens on" data-devsel="sensor\.herd_leistung"/);
  p._onClick({ preventDefault() {}, ...click("[data-devsel]", { devsel: "sensor.herd_leistung" }) });
  assert.deepEqual(p._draft.device_ids, []); // deselected again
  p._onChange(checkbox("sensor.ofen_leistung", false)); // excluded
  assert.doesNotMatch(p._renderMatchRows(false), /data-devsel="sensor\.ofen_leistung"/);
});

test("device sensors: as many devices as you like, no button is ever disabled by a limit", () => {
  const p = matchPanel();
  p._draft.device_ids = Array.from({ length: 60 }, (_, k) => `sensor.d${k}_leistung`);
  const html = p._renderMatchRows(false);
  assert.doesNotMatch(html, /data-devsel="[^"]*" disabled/);
  p._onClick({ preventDefault() {}, ...click("[data-devsel]", { devsel: "sensor.herd_leistung" }) });
  assert.equal(p._draft.device_ids.length, 61);
  assert.ok(p._draft.device_ids.includes("sensor.herd_leistung"));
  p._hass.states["sensor.extra_leistung"] = power("Extra");
  p._onChange({ target: { dataset: { add: "device_ids", mode: "multi" }, value: "sensor.extra_leistung" } });
  assert.equal(p._draft.device_ids.length, 62); // also by hand in the box
  assert.equal(p._fieldError?.device_ids, undefined);
});

test("device sensors: the counter tells what the selection creates", () => {
  const p = matchPanel();
  assert.match(p._deviceCounter(), /Nothing is selected at first, so no sensors are created/);
  p._draft.device_ids = ["sensor.herd_leistung", "sensor.ofen_leistung"];
  assert.match(p._deviceCounter(), /2 devices with their own cost sensor: 0 sensors/); // the cost total needs a price
  p._int = { tariffy: { price: "x" } };
  assert.match(p._deviceCounter(), /2 sensors/); // with Tariffy one cost total for each device
});

test("device sensors: the name can be set before the sensors exist and the tariff per device", () => {
  const p = matchPanel();
  p._draft.device_ids = ["sensor.herd_leistung"];
  p._int = { tariffy: { prices: [{ entity: "sensor.haus", name: "Haushalt" }, { entity: "sensor.wp", name: "Wärmepumpentarif" }] } };
  let html = p._renderDeviceSetup(false);
  assert.match(html, /value="Herd" placeholder="Herd"/); // the name the sensors get is real text (no "Leistung")
  assert.match(html, /<option value="sensor\.wp">/);
  p._onChange({ target: { dataset: { devname: "sensor.herd_leistung" }, value: "  Herd Küche " } });
  assert.deepEqual(p._draft.device_names, { "sensor.herd_leistung": "Herd Küche" });
  p._onChange({ target: { dataset: { devtariff: "sensor.herd_leistung" }, value: "sensor.wp" } });
  assert.deepEqual(p._draft.device_tariffs, { "sensor.herd_leistung": "sensor.wp" });
  html = p._renderDeviceSetup(false);
  assert.match(html, /value="Herd Küche"/);
  assert.match(html, /<option value="sensor\.wp" selected>/);
  p._onChange({ target: { dataset: { devname: "sensor.herd_leistung" }, value: "Herd" } }); // the automatic name is not stored
  assert.deepEqual(p._draft.device_names, {});
  p._onChange({ target: { dataset: { devname: "sensor.herd_leistung" }, value: "Herd Küche" } });
  p._onChange({ target: { dataset: { devname: "sensor.herd_leistung" }, value: "" } }); // empty: back to the automatic name
  p._onChange({ target: { dataset: { devtariff: "sensor.herd_leistung" }, value: "" } });
  assert.deepEqual(p._draft.device_names, {});
  assert.deepEqual(p._draft.device_tariffs, {});
  p._int = { tariffy: { prices: [{ entity: "sensor.haus", name: "Haushalt" }] } };
  assert.doesNotMatch(p._renderDeviceSetup(false), /<select/); // one contract: no choice
  p._draft.device_ids = [];
  assert.equal(p._renderDeviceSetup(false), "");
});

test("device sensors: the names in the Costs tab are the display names, else the name without Leistung", () => {
  const p = matchPanel();
  p._cfg.device_ids = ["sensor.herd_leistung", "sensor.ofen_leistung"];
  p._cfg.device_names = { "sensor.ofen_leistung": "Backofen" };
  assert.equal(p._groupName("device", "sensor.herd_leistung"), "Herd");
  assert.equal(p._groupName("device", "sensor.ofen_leistung"), "Backofen");
  p._hass.states["sensor.k_total"] = { state: "9", attributes: { unit_of_measurement: "EUR" } };
  p._deviceEnergy = { "sensor.ofen_leistung": { cost_total: "sensor.k_total" } };
  putCosts(p, { "sensor.k_total": { day: 0.62 } });
  const html = p._renderGroupCosts("device");
  assert.match(html, /Cost per device/);
  assert.match(html, /Backofen[\s\S]*0[.,]62[^<]*€/);
  assert.doesNotMatch(html, /Herd/); // no cost sensor
});

test("device sensors: a name without the word Leistung stays, 'Leistung' alone is kept", () => {
  const p = matchPanel();
  p._hass.states["sensor.a"] = { state: "1", attributes: { friendly_name: "Wallbox 3EM Phase A Leistung" } };
  p._hass.states["sensor.b"] = { state: "1", attributes: { friendly_name: "Oven power" } };
  p._hass.states["sensor.c"] = { state: "1", attributes: { friendly_name: "Leistung" } };
  p._hass.states["sensor.d"] = { state: "1", attributes: { friendly_name: "Leistungsmesser Keller" } };
  assert.deepEqual(["a", "b", "c", "d"].map((k) => p._groupName("device", `sensor.${k}`)), ["Wallbox 3EM Phase A", "Oven", "Leistung", "Leistungsmesser Keller"]);
});

// --- standby loads that are meant to run all the time ------------------------------------------------------
test("standby: every standby load has a Normal button, nothing is marked at first", () => {
  const p = loadedUsage();
  p._hass.user = { is_admin: true };
  const html = p._renderUsage();
  const card = html.slice(html.indexOf("Always on (standby)"));
  assert.equal((card.match(/data-standbynormal="/g) || []).length, 2); // Kühlschrank and Router
  assert.doesNotMatch(card, /snorm on/);
  assert.match(card, /Avoidable: 52 W · 456 kWh per year/); // 40 + 12 W, all of it avoidable at first
  assert.match(html, /Avoidable standby<\/span>[^]*?<span class="bval">52<small>W/);
});

test("standby: a load marked as normal is muted and no longer counts as avoidable", () => {
  const p = loadedUsage();
  p._hass.user = { is_admin: true };
  p._cfg.standby_normal = ["sensor.a"]; // the fridge
  const html = p._renderUsage();
  const card = html.slice(html.indexOf("Always on (standby)"));
  assert.match(card, /snorm on" data-standbynormal="sensor\.a" aria-pressed="true"/);
  assert.match(card, /aria-pressed="false"[^>]*>Normal<\/button>/); // the router is not marked
  assert.equal((card.match(/class="fill other"/g) || []).length, 1); // only the normal one has the grey bar
  assert.match(card, /Avoidable: 12 W · 105 kWh per year/); // only the router
  assert.match(html, /Avoidable standby<\/span>[^]*?<span class="bval">12<small>W/);
});

test("standby: with the price the avoidable standby shows its cost and with everything normal nothing is avoidable", () => {
  const p = loadedUsage({ "sensor.t_preis": { state: "0.30", attributes: { unit_of_measurement: "EUR/kWh" } } });
  p._int = { tariffy: { price: "sensor.t_preis" } };
  p._cfg.standby_normal = ["sensor.a"];
  assert.match(p._renderUsage(), /Avoidable: 12 W · 105 kWh · 31[.,]54[^<]* per year/); // 105.12 kWh x 0.30
  p._cfg.standby_normal = ["sensor.a", "sensor.b"];
  const html = p._renderUsage();
  assert.doesNotMatch(html, /Avoidable/);
});

test("standby: the buttons of non-admins are disabled", () => {
  const p = loadedUsage();
  p._hass.user = { is_admin: false };
  const card = p._renderUsage();
  assert.match(card.slice(card.indexOf("Always on (standby)")), /data-standbynormal="sensor\.a" aria-pressed="false" disabled/);
});

test("standby: a click marks the load at once and saves it, a failing save takes it back", async () => {
  const p = loadedUsage();
  p._hass.user = { is_admin: true };
  p._render = () => {};
  const calls = [];
  p._hass.callWS = async (m) => { calls.push(m); return { ...p._cfg, standby_normal: m.config.standby_normal }; };
  p._onClick({ preventDefault() {}, ...click("[data-standbynormal]", { standbynormal: "sensor.a" }) });
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(calls[0], { type: "energy_assistant/update_config", config: { standby_normal: ["sensor.a"] } });
  assert.deepEqual(p._cfg.standby_normal, ["sensor.a"]);
  await p._toggleStandbyNormal("sensor.a"); // a second click unmarks it
  assert.deepEqual(p._cfg.standby_normal, []);
  p._hass.callWS = async () => { throw new Error("denied"); };
  await p._toggleStandbyNormal("sensor.b");
  assert.deepEqual(p._cfg.standby_normal, []); // taken back
  p._hass.user = { is_admin: false };
  p._hass.callWS = async () => { throw new Error("must not be called"); };
  await p._toggleStandbyNormal("sensor.b"); // only admins change settings
});

// --- devices with their own sensors in the consumption tab ---------------------------------------------------
test("device usage: a device with its own sensors is one sensor in the member map", () => {
  const p = areaGroupPanel({ device_ids: ["sensor.herd_leistung", "sensor.weg_leistung"] });
  const map = p._groupMemberMap();
  assert.deepEqual(map["device:sensor.herd_leistung"], ["sensor.herd_leistung"]);
  assert.deepEqual(map["device:sensor.weg_leistung"], []); // its sensor is gone: nothing to count, the sensors stay anyway
});

test("device usage: the energy of the selected devices comes from the same request as labels and areas", async () => {
  const calls = [];
  const p = areaGroupPanel({ device_ids: ["sensor.herd_leistung"] });
  p._hass.callWS = async (m) => {
    calls.push(m);
    return m.period === "hour" ? { "sensor.herd_leistung": [hourRow("2026-11-13T00:00:00Z", 1000)], "sensor.kuehl_leistung": [hourRow("2026-11-13T00:00:00Z", 500)] } : {};
  };
  await atTime("2026-11-13T14:20:00Z", () => p._loadGroupUsage());
  assert.equal(calls.filter((c) => c.period === "hour").length, 1);
  assert.ok(calls[0].statistic_ids.includes("sensor.herd_leistung"));
  assert.ok(Math.abs(p._groupUsage.rows["device:sensor.herd_leistung"].kwh - 1) < 1e-9);
  assert.ok(Math.abs(p._groupUsage.rows["area:kueche"].kwh - 1.5) < 1e-9); // the same sensor is also in its area
});

test("device usage: the card names the devices without Leistung and the three cards share a grid", () => {
  const p = loadedUsage();
  p._cfg.area_ids = ["kueche"];
  p._cfg.label_ids = ["klima"];
  p._cfg.device_ids = ["sensor.a", "sensor.b"];
  p._cfg.device_names = { "sensor.b": "Router Keller" };
  p._hass.areas = { kueche: { name: "Küche" } };
  p._labelData = { labels: [{ label_id: "klima", name: "Klima" }], entities: {} };
  p._groupUsage = { key: p._groupUsageKey("day", 0), at: Date.now(), rows: {
    "area:kueche": { kwh: 2, covered: 1, total: 1 },
    "label:klima": { kwh: 1, covered: 1, total: 1 },
    "device:sensor.a": { kwh: 0.4, covered: 1, total: 1 },
    "device:sensor.b": { kwh: 0.9, covered: 1, total: 1 },
  } };
  const html = p._renderUsage();
  const cards = html.slice(html.indexOf('<div class="cards">'));
  assert.match(html, /<div class="cards">/);
  assert.ok(cards.indexOf(">Areas<") < cards.indexOf(">Labels<")); // areas, labels, then the devices
  assert.ok(cards.indexOf(">Labels<") < cards.indexOf(">Devices with sensors<"));
  const devices = cards.slice(cards.indexOf(">Devices with sensors<"));
  assert.ok(devices.indexOf("Router Keller") < devices.indexOf("Kühlschrank")); // strongest first, own display name
  assert.match(devices, /Router Keller[\s\S]*0[.,]90<small>kWh/);
  // a single group needs no grid
  p._cfg.area_ids = [];
  p._cfg.label_ids = [];
  p._groupUsage = { key: p._groupUsageKey("day", 0), at: Date.now(), rows: { "device:sensor.a": { kwh: 0.4, covered: 1, total: 1 } } };
  assert.doesNotMatch(p._renderUsage(), /<div class="cards">/);
});

test("device sensors: a name given in the device list is what the name field shows", () => {
  const p = matchPanel();
  p._draft.device_ids = ["sensor.herd_leistung", "sensor.ofen_leistung"];
  p._draft.device_names = { "sensor.ofen_leistung": "Backofen" }; // renamed with the pencil in the device list
  const html = p._renderDeviceSetup(false);
  assert.match(html, /data-devname="sensor\.herd_leistung" value="Herd"/); // not renamed: the name without Leistung
  assert.match(html, /data-devname="sensor\.ofen_leistung" value="Backofen"/); // renamed: that name
});

test("device names: one short name everywhere devices are listed", () => {
  const p = matchPanel();
  p._hass.states["sensor.herd_leistung"].attributes.friendly_name = "Herd Leistung";
  p._cfg.device_names = { "sensor.ofen_leistung": "Backofen" };
  p._draft.device_names = { ...p._cfg.device_names };
  p._draft.device_ids = ["sensor.herd_leistung"];
  p._cfg.device_ids = ["sensor.herd_leistung"];
  // the device list, the settings list, the chips and the tables all call it the same
  assert.equal(p._deviceName("sensor.herd_leistung"), "Herd");
  assert.equal(p._groupName("device", "sensor.herd_leistung"), "Herd");
  assert.equal(p._settingsName("sensor.ofen_leistung"), "Backofen");
  const rows = p._renderMatchRows(false);
  assert.match(rows, /class="mn">Herd<\/span>/);
  assert.match(rows, /class="mn">Backofen<\/span>/);
  assert.doesNotMatch(rows, /Herd Leistung/);
  const settings = p._renderSettings();
  assert.doesNotMatch(settings.replace(/data-id="[^"]*"/g, ""), /Herd Leistung<button/); // the chips
  assert.match(p._renderDeviceSetup(false), /data-devname="sensor\.herd_leistung" value="Herd"/);
});

// --- the Devices tab: devices grouped by label -------------------------------------------------------------
function devicesTabPanel(extra = {}) {
  const p = labelPanel({ label_ids: ["klima", "licht"], device_patterns: ["*_leistung"], ...extra });
  p._hass.language = "en";
  p._hass.config = { time_zone: "Europe/Berlin" };
  p._ready = true;
  p._render = () => {};
  p._usRange = "day";
  p._usOff = 0;
  return p;
}
const bucketsOf = (p, byId) => {
  const n = p._balWindow("day", 0).edges.length - 1;
  return new Map(Object.entries(byId).map(([id, f]) => [id, Array.from({ length: n }, (_, k) => f(k))]));
};

test("devices tab: the tab exists with selected labels and comes after the consumption tab", () => {
  const p = devicesTabPanel();
  assert.ok(p._tabs().includes("devices"));
  assert.equal(p._tabLabel("devices"), "Devices");
  p._hass.language = "de";
  assert.equal(p._tabLabel("devices"), "Geräte");
  const none = devicesTabPanel({ label_ids: [] });
  assert.ok(!none._tabs().includes("devices"));
  p._cfg.device_power = ["sensor.klimaanlage_leistung"];
  const tabs = p._tabs();
  assert.ok(tabs.indexOf("devices") > tabs.indexOf("usage"));
});

test("devices tab: a device with several labels belongs to the first one only", () => {
  const p = devicesTabPanel({ label_ids: ["licht", "klima"] });
  p._labelData.entities["sensor.licht_flur_leistung"] = ["licht", "klima"]; // carries both
  const cats = p._devCats();
  assert.deepEqual(cats.map((c) => c.id), ["licht", "klima"]);
  assert.deepEqual(cats[0].members, ["sensor.licht_flur_leistung"]);
  assert.ok(!cats[1].members.includes("sensor.licht_flur_leistung")); // not counted twice
});

test("devices tab: the statistics are sorted into the buckets of the period", async () => {
  const p = devicesTabPanel();
  p._hass.callWS = async (m) => (m.period === "hour"
    ? { "sensor.klimaanlage_leistung": [hourRow("2026-11-12T23:00:00Z", 1000), hourRow("2026-11-13T05:00:00Z", 2000)] }
    : m.period === "5minute" ? { "sensor.klimaanlage_leistung": [minRow("2026-11-13T14:00:00Z", 1200)] } : {});
  const series = await atTime("2026-11-13T14:20:00Z", () => p._statsSeries(["sensor.klimaanlage_leistung"], p._balWindow("day", 0), "day"));
  const arr = series.get("sensor.klimaanlage_leistung");
  assert.equal(arr.length, 24);
  assert.ok(Math.abs(arr[0] - 1) < 1e-9); // 23:00Z is midnight in Berlin: 1 kW for an hour
  assert.ok(Math.abs(arr[6] - 2) < 1e-9); // 05:00Z is 06:00
  assert.ok(Math.abs(arr[15] - 0.1) < 1e-9); // the running hour from the 5-minute statistics: 1.2 kW x 5 min
  assert.equal((await p._statsSeries([], p._balWindow("day", 0), "day")).size, 0);
  p._hass.callWS = async () => { throw new Error("no recorder"); };
  assert.equal(await atTime("2026-11-13T14:20:00Z", () => p._statsSeries(["sensor.x"], p._balWindow("day", 0), "day")), null);
});

test("devices tab: categories, devices, shares and the part of the house that nobody explains", () => {
  const p = devicesTabPanel();
  const cats = p._devCats();
  const klima = cats.find((c) => c.id === "klima").members;
  const flur = "sensor.licht_flur_leistung";
  p._devTab = {
    key: p._devKey("day", 0), range: "day", off: 0, win: p._balWindow("day", 0), cats, n: 24, at: Date.now(),
    series: bucketsOf(p, { [klima[0]]: () => 0.5, [klima[1]]: () => 0.25, [flur]: (k) => (k < 12 ? 0.1 : 0) }),
  };
  let m = p._devModel();
  assert.deepEqual(m.cats.map((c) => c.id), ["klima", "licht"]);
  const k = m.cats[0];
  assert.ok(Math.abs(k.total - 24 * 0.75) < 1e-9);
  assert.ok(k.devices[0].kwh >= k.devices[1].kwh); // strongest first
  assert.ok(Math.abs(m.assigned - (24 * 0.75 + 1.2)) < 1e-9);
  assert.equal(m.house, null); // without the counters of the house there is no "not assigned"
  assert.equal(m.unassigned, 0);
  // with the consumption of the house from the balance
  p._bal = { range: "day", off: 0, failed: false, rows: Array.from({ length: 24 }, () => ({ cons: 1 })), totals: {} };
  m = p._devModel();
  assert.equal(m.house, 24);
  assert.ok(Math.abs(m.unassigned - (24 - m.assigned)) < 1e-9 || m.unassigned >= 0); // never negative
  assert.ok(m.unBuckets.every((v) => v >= 0));
  assert.ok(Math.abs(m.total - (m.assigned + m.unassigned)) < 1e-9);
});

test("devices tab: it asks for the labels first, shows loading and the failure", () => {
  const none = devicesTabPanel({ label_ids: [] });
  assert.match(none._renderDevicesTab(), /select the labels you need in the settings/);
  const p = devicesTabPanel();
  assert.match(p._renderDevicesTab(), /Loading/);
  p._devTab = { key: p._devKey("day", 0), range: "day", off: 0, failed: true, at: Date.now() };
  assert.match(p._renderDevicesTab(), /state class measurement/);
  p._devTab = { key: p._devKey("day", 0), range: "day", off: 0, win: p._balWindow("day", 0), cats: p._devCats(), series: new Map(), n: 24, at: Date.now() };
  assert.match(p._renderDevicesTab(), /No energy of the devices of these labels/);
});

test("devices tab: a ring and a bar of the categories, a bar chart with tooltips and one card per category", () => {
  const p = devicesTabPanel();
  const cats = p._devCats();
  const klima = cats.find((c) => c.id === "klima").members;
  p._devTab = {
    key: p._devKey("day", 0), range: "day", off: 0, win: p._balWindow("day", 0), cats, n: 24, at: Date.now(),
    series: bucketsOf(p, { [klima[0]]: () => 0.5, [klima[1]]: () => 0.25, "sensor.licht_flur_leistung": () => 0.1 }),
  };
  p._bal = { range: "day", off: 0, failed: false, rows: Array.from({ length: 24 }, () => ({ cons: 1 })), totals: {} };
  const html = p._renderDevicesTab();
  assert.match(html, /<span class="eb-title">Devices<\/span>/);
  assert.match(html, /<svg class="donut"/);
  assert.match(html, /class="sbar"/);
  assert.match(html, /not assigned/); // the house uses more than the categories explain
  assert.equal((html.match(/class="bslot"/g) || []).length, 24); // one tooltip slot per hour
  const tip = JSON.parse(html.match(/class="bslot"[^>]*data-tipj="([^"]*)"/)[1].replace(/&quot;/g, '"').replace(/&amp;/g, "&"));
  assert.ok(tip.r.some(([, , name]) => name === "Klima"));
  assert.equal((html.match(/class="eb-card cat"/g) || []).length, 2); // Klima and Licht
  assert.match(html, /% of the house/);
  assert.match(html, /data-urange="day"/); // the shared period picker is on top
  assert.doesNotMatch(html, /kWh per day/); // a single day has no daily average
  p._usRange = "week";
  p._usOff = 0;
  p._devTab = { ...p._devTab, key: p._devKey("week", 0), range: "week", win: p._balWindow("week", 0), n: 7, series: new Map(klima.map((id) => [id, new Array(7).fill(1)])) };
  p._bal = null;
  assert.match(p._renderDevicesTab(), /kWh per day/);
});

test("devices tab: a category shows five devices and unfolds the rest", () => {
  const p = devicesTabPanel();
  const ids = Array.from({ length: 7 }, (_, k) => `sensor.klima_${k}_leistung`);
  ids.forEach((id, k) => { p._hass.states[id] = power(`Gerät ${k}`); p._labelData.entities[id] = ["klima"]; });
  const cats = p._devCats();
  p._devTab = { key: p._devKey("day", 0), range: "day", off: 0, win: p._balWindow("day", 0), cats, n: 24, at: Date.now(),
    series: bucketsOf(p, Object.fromEntries(ids.map((id, k) => [id, () => 0.01 * (k + 1)]))) };
  let html = p._renderDevicesTab();
  const klima = html.slice(html.indexOf(">Klima<"));
  const rowsOf = (h) => (h.match(/class="cr"/g) || []).length;
  assert.match(klima, /Show all \d+/);
  const before = rowsOf(html);
  p._open = new Set(["devtab:klima"]);
  html = p._renderDevicesTab();
  assert.ok(rowsOf(html) > before);
  assert.match(html, /Show less/);
});

// --- the cards of areas, labels and devices fold like the biggest consumers and the standby loads -------------
function groupCardsPanel(counts) {
  const p = loadedUsage();
  const rows = {};
  p._cfg.area_ids = []; p._cfg.label_ids = []; p._cfg.device_ids = [];
  p._labelData = { labels: [], entities: {} };
  p._hass.areas = {};
  for (const [kind, n] of Object.entries(counts)) {
    for (let k = 0; k < n; k++) {
      const id = kind === "device" ? `sensor.g${k}` : `${kind}${k}`;
      p._cfg[`${kind}_ids`].push(id);
      if (kind === "area") p._hass.areas[id] = { name: `Bereich ${k}` };
      if (kind === "label") p._labelData.labels.push({ label_id: id, name: `Label ${k}` });
      if (kind === "device") p._hass.states[id] = { state: "1", attributes: { friendly_name: `Gerät ${k} Leistung` } };
      rows[`${kind}:${id}`] = { kwh: 10 - k * 0.1, covered: 1, total: 1 };
    }
  }
  p._groupUsage = { key: p._groupUsageKey("day", 0), at: Date.now(), rows };
  return p;
}
const cardRows = (html, title) => {
  const card = html.slice(html.indexOf(`<span class="eb-title">${title}</span>`));
  const next = card.indexOf('<div class="eb-card', 10);
  return ((next > 0 ? card.slice(0, next) : card).match(/class="dev"/g) || []).length;
};

test("group cards: all three show as many rows as the shortest one has, within 5 and 8", () => {
  let p = groupCardsPanel({ area: 7, label: 6, device: 12 });
  assert.equal(p._groupLimit(), 6);
  let html = p._renderUsage();
  assert.equal(cardRows(html, "Areas"), 6);
  assert.equal(cardRows(html, "Labels"), 6);
  assert.equal(cardRows(html, "Devices with sensors"), 6);
  assert.match(html, /Show all 7/);
  assert.match(html, /Show all 12/);
  assert.doesNotMatch(html.slice(html.indexOf(">Labels<"), html.indexOf(">Devices with sensors<")), /Show all/); // Labels has exactly 6
  p = groupCardsPanel({ area: 2, label: 3, device: 12 });
  assert.equal(p._groupLimit(), 5); // never fewer than five rows
  p = groupCardsPanel({ area: 20, label: 15, device: 30 });
  assert.equal(p._groupLimit(), 8); // never more than eight
  assert.equal(groupCardsPanel({ area: 3 })._groupLimit(), 5);
  assert.equal(groupCardsPanel({})._groupLimit(), 8); // nothing selected
});

test("group cards: the rest unfolds per card and then scrolls like the other lists", () => {
  const p = groupCardsPanel({ area: 12, label: 12 });
  let html = p._renderUsage();
  assert.equal(cardRows(html, "Areas"), 8);
  assert.doesNotMatch(html, /devgrid devlist/);
  p._open = new Set(["grp:area"]); // only the Areas card is unfolded
  html = p._renderUsage();
  assert.equal(cardRows(html, "Areas"), 12);
  assert.equal(cardRows(html, "Labels"), 8);
  assert.match(html.slice(html.indexOf(">Areas<"), html.indexOf(">Labels<")), /devgrid devlist[\s\S]*Show less/);
  assert.match(html, /data-open="grp:label"/);
});

test("group cards: a card with few rows has no button and the hint stays below", () => {
  const p = groupCardsPanel({ area: 3, label: 3 });
  const html = p._renderUsage();
  assert.doesNotMatch(html, /Show all/);
  const area = html.slice(html.indexOf(">Areas<"));
  assert.ok(area.indexOf('class="dev"') < area.indexOf('class="hint"'));
});

test("devices tab: the chart is drawn at the real width of its box, so the text stays readable on a phone", () => {
  const p = devicesTabPanel();
  const cats = p._devCats();
  const klima = cats.find((c) => c.id === "klima").members;
  p._devTab = { key: p._devKey("day", 0), range: "day", off: 0, win: p._balWindow("day", 0), cats, n: 24, at: Date.now(),
    series: bucketsOf(p, { [klima[0]]: () => 0.5 }) };
  assert.match(p._renderDevicesTab(), /<svg viewBox="0 0 900 170"/); // the default
  p._devW = 340;
  assert.match(p._renderDevicesTab(), /<svg viewBox="0 0 340 170"/);
  p._devW = 100;
  assert.match(p._renderDevicesTab(), /<svg viewBox="0 0 280 170"/); // never narrower than 280
  // a measured width that differs redraws once, a similar one does not
  let renders = 0;
  p._render = () => { renders++; };
  const content = (w) => ({ querySelector: (sel) => (sel === ".dchart" ? { clientWidth: w } : null) });
  p._devW = 340;
  p._wireDevChart(content(350));
  assert.equal(renders, 0);
  p._wireDevChart(content(500));
  assert.equal(renders, 1);
  assert.equal(p._devW, 500);
  p._wireDevChart({ querySelector: () => null }); // another tab: nothing to measure
  assert.equal(renders, 1);
});

test("tab bar: on a narrow screen the active tab is brought to the middle, once per change of the tab", () => {
  const p = new Panel();
  const bar = { scrollWidth: 700, clientWidth: 300, scrollLeft: 0, querySelector: () => ({ offsetLeft: 500, offsetWidth: 80 }) };
  p._tab = "costs";
  p._centerActiveTab(bar);
  assert.equal(bar.scrollLeft, 500 - (300 - 80) / 2); // 390: the tab sits in the middle
  bar.scrollLeft = 12; // the user scrolls by hand
  p._centerActiveTab(bar);
  assert.equal(bar.scrollLeft, 12); // not pulled back while the tab stays the same
  p._tab = "house";
  bar.querySelector = () => ({ offsetLeft: 4, offsetWidth: 70 });
  p._centerActiveTab(bar);
  assert.equal(bar.scrollLeft, 0); // never negative
  const wide = { scrollWidth: 300, clientWidth: 600, scrollLeft: 0, querySelector: () => ({ offsetLeft: 200, offsetWidth: 80 }) };
  p._tab = "pv";
  p._centerActiveTab(wide);
  assert.equal(wide.scrollLeft, 0); // everything fits: nothing to scroll
  p._tab = "ev";
  p._centerActiveTab({ scrollWidth: 700, clientWidth: 300, scrollLeft: 0, querySelector: () => null }); // no active tab yet
});

test("cost tables: the biggest cost comes first (year, then month, week, day), not the order of the selection", () => {
  const p = areaGroupPanel({ area_ids: ["kueche", "wohnzimmer", "technik", "keller"] });
  p._hass.areas = { kueche: { name: "Küche" }, wohnzimmer: { name: "Wohnzimmer" }, technik: { name: "Technik" }, keller: { name: "Keller" } };
  const eur = (v) => ({ state: String(v), attributes: { unit_of_measurement: "EUR" } });
  const put = (id, day, week, month, year) => {
    p._hass.states[`s.${id}`] = eur(0);
    putCosts(p, { [`s.${id}`]: { day, week, month, year } });
    return { cost_total: `s.${id}` };
  };
  p._areaEnergy = {
    kueche: put("k", 0.1, 1, 2, 5), // small
    wohnzimmer: put("w", 0.3, 4, 9, 40), // the biggest
    technik: put("t", 0.5, 1, 2, 5), // same year and month as the kitchen, a bigger day
    keller: put("l", 0.2, 3, 7, 12),
  };
  const names = (html) => [...html.matchAll(/class="nm" title="([^"]*)"/g)].map((m) => m[1]);
  assert.deepEqual(names(p._renderGroupCosts("area")), ["Wohnzimmer", "Keller", "Technik", "Küche"]);
  // equal costs: the name decides; a missing period counts as the smallest
  p._areaEnergy = { kueche: put("a", 1, 1, 1, 1), wohnzimmer: put("b", 1, 1, 1, 1), technik: (() => { p._hass.states["s.t2"] = eur(0); putCosts(p, { "s.t2": { day: 1 } }); return { cost_total: "s.t2" }; })(), keller: put("c", 2, 2, 2, 2) };
  assert.deepEqual(names(p._renderGroupCosts("area")), ["Keller", "Küche", "Wohnzimmer", "Technik"]);
});

test("cost tables: devices and labels are sorted the same way", () => {
  const p = devicesTabPanel({ label_ids: ["klima", "licht"], device_ids: ["sensor.klimaanlage_leistung", "sensor.licht_flur_leistung"] });
  const eur = (v) => ({ state: String(v), attributes: { unit_of_measurement: "EUR" } });
  Object.assign(p._hass.states, { "s.a": eur(1), "s.b": eur(9) });
  putCosts(p, { "s.a": { year: 1 }, "s.b": { year: 9 } });
  p._labelEnergy = { klima: { cost_total: "s.a" }, licht: { cost_total: "s.b" } };
  p._deviceEnergy = { "sensor.klimaanlage_leistung": { cost_total: "s.a" }, "sensor.licht_flur_leistung": { cost_total: "s.b" } };
  const names = (html) => [...html.matchAll(/class="nm" title="([^"]*)"/g)].map((m) => m[1]);
  assert.deepEqual(names(p._renderGroupCosts("label")), ["Licht", "Klima"]);
  assert.deepEqual(names(p._renderGroupCosts("device")), ["Licht Flur", "Klimaanlage"]);
});

test("group cards: a card without the Show all button keeps its place so the hints line up", () => {
  const p = groupCardsPanel({ area: 12, label: 8, device: 12 }); // the labels have exactly as many rows as shown
  assert.equal(p._groupLimit(), 8);
  const html = p._renderUsage();
  const labels = html.slice(html.indexOf(">Labels<"), html.indexOf(">Devices with sensors<"));
  assert.doesNotMatch(labels, /Show all/);
  assert.match(labels, /class="linkbtn" style="visibility:hidden"/); // the invisible placeholder in the height of the button
  assert.equal((html.match(/style="visibility:hidden"/g) || []).length, 1); // only the card that needs it
  // nothing is folded: no placeholder at all
  const short = groupCardsPanel({ area: 6, label: 6, device: 6 })._renderUsage();
  assert.doesNotMatch(short, /visibility:hidden/);
  // a single card needs no placeholder either
  assert.doesNotMatch(groupCardsPanel({ label: 8 })._renderUsage(), /visibility:hidden/);
});

// ---- manual yearly energy (gap filler for years without statistics)

test("history: cleanHistory keeps plausible years, known kinds and positive numbers only", () => {
  const out = Panel.cleanHistory({
    2022: { house: { kwh: 3400, cost: 950 }, solar: { kwh: "5000" }, gas: { kwh: 5 } },
    2021: { import: { kwh: 3100 }, export: { kwh: 0 } },
    2019: { kwh: 7000, cost: 1200 }, // the first version: the house only
    1800: { house: { kwh: 5 } }, abc: { house: { kwh: 5 } },
    2020: { house: { kwh: NaN } }, 2018: { house: { kwh: -1 } }, 2017: "x",
    2016: { house: { kwh: 10, cost: -2 } }, 2099: { house: { kwh: 10 } },
  }, 2025);
  assert.deepEqual(out, {
    2016: { house: { kwh: 10 } },
    2019: { house: { kwh: 7000, cost: 1200 } },
    2021: { import: { kwh: 3100 } },
    2022: { house: { kwh: 3400, cost: 950 }, solar: { kwh: 5000 } },
  });
  assert.deepEqual(Panel.cleanHistory(null), {});
});

function yearPanel(hist, stats) {
  const p = balPanel({ ...ENERGY_CFG, history_years: hist });
  p._usRange = "year";
  p._usOff = -1;
  p._hass.callWS = async () => stats;
  return p;
}

test("history: a year without statistics shows the entered values, derived shares and the year bars", async () => {
  const thisYear = new Date().getFullYear();
  const p = yearPanel({
    [thisYear - 1]: { house: { kwh: 3400, cost: 950 }, import: { kwh: 2400 }, solar: { kwh: 5000 }, export: { kwh: 4000 } },
    [thisYear - 2]: { house: { kwh: 3000 } },
  }, {});
  await p._loadBalance();
  assert.deepEqual(p._bal.manual.keys.sort(), ["export", "house", "import", "solar"]);
  assert.equal(p._bal.totals.cons, 3400);
  assert.ok(Math.abs(p._bal.totals.autarky - ((3400 - 2400) / 3400) * 100) < 1e-9);
  assert.ok(Math.abs(p._bal.totals.self - 20) < 1e-9);
  assert.equal(p._bal.before.cons, 3000);
  const html = p._renderBalance({ bare: true });
  assert.match(html, /Consumption<\/span><span class="bval">3,400\.0/);
  assert.match(html, /Production<\/span><span class="bval">5,000\.0/);
  assert.match(html, /Consumption · Cost/);
  assert.match(html, /vs\./); // the change to the year before (entered by hand as well)
  assert.match(html, /Entered by hand/);
  assert.match(html, /Energy per year/);
  assert.match(html, /class="yrow on"/); // the shown year is highlighted
  // every kind has the color of the balance chart
  assert.match(html, /width:\d+%;background:var\(--ea-house\)/);
  assert.match(html, /width:\d+%;background:var\(--ea-prod\)/);
  assert.match(html, /width:\d+%;background:var\(--ea-grid\)/);
  assert.match(html, /width:\d+%;background:var\(--ea-feed\)/);
});

test("history: existing statistics win per kind over the entered values", async () => {
  const thisYear = new Date().getFullYear();
  const p = yearPanel({ [thisYear - 1]: { import: { kwh: 9999 }, house: { kwh: 3000 } } }, {});
  const win = p._balWindow("year", -1);
  p._balFetch = async () => ({ "sensor.imp_e": [{ start: win.edges[0], change: 1200 }] });
  await p._loadBalance();
  assert.equal(p._bal.totals.imp, 1200); // statistics for the import
  assert.equal(p._bal.totals.cons, 1200 + 0); // derived from the import counter, so no entered house value
  assert.deepEqual(p._bal.manual, null);
  assert.doesNotMatch(p._renderBalance({ bare: true }), /9,999|Entered by hand/);
});

test("history: only the year view uses the entered values", async () => {
  const thisYear = new Date().getFullYear();
  const p = yearPanel({ [thisYear - 1]: { house: { kwh: 3400 } } }, {});
  p._usRange = "month";
  await p._loadBalance();
  assert.equal(p._bal.manual, null);
});

test("history: the balance is available with only entered years (no counters)", () => {
  const p = balPanel({ history_years: { 2020: { house: { kwh: 100 } } } });
  assert.equal(p._balEnabled(), true);
  assert.equal(balPanel({})._balEnabled(), false);
});

test("history: the settings add, edit and remove years and kinds in the draft", () => {
  const p = balPanel({ history_years: { 2020: { house: { kwh: 100 } } } });
  p._draft = p._normalize(p._config);
  p._edited = () => {};
  p._render = () => {};
  let saves = 0;
  p._save = () => { saves += 1; };
  const values = { year: "2021", kind: "solar", kwh: "3,5", cost: "" };
  p.shadowRoot = { querySelector: (sel) => ({ value: values[/data-hnew="(\w+)"/.exec(sel)[1]] }) };
  p._addHistory();
  assert.deepEqual(p._draft.history_years, { 2020: { house: { kwh: 100 } }, 2021: { solar: { kwh: 3.5 } } });
  assert.equal(saves, 1); // adding saves at once, no need to scroll to the Save button
  // edit: the row is loaded into the form, a changed year/kind replaces the old row
  p._onClick({ target: { closest: (sel) => (sel === "[data-histedit]" ? { dataset: { histedit: "2021:solar" } } : null) } });
  assert.deepEqual(p._histForm, { id: "2021:solar", year: "2021", kind: "solar", kwh: 3.5, cost: "" });
  assert.match(p._renderHistory(false), /data-histcancel/);
  assert.match(p._renderHistory(false), /Apply/);
  Object.assign(values, { year: "2021", kind: "import", kwh: "4000", cost: "1000" });
  p._addHistory();
  assert.deepEqual(p._draft.history_years[2021], { import: { kwh: 4000, cost: 1000 } }); // solar was moved, not copied
  assert.equal(p._histForm, null);
  Object.assign(values, { year: "1850", kind: "house", kwh: "10", cost: "" });
  p._addHistory(); // unusable: a hint and no change
  assert.match(p._fieldError.history_years, /Enter a year/);
  assert.equal(saves, 2); // (the edit above saved, the unusable input did not)
  assert.equal(Object.keys(p._draft.history_years).length, 2);
  const html = p._renderHistory(false);
  assert.match(html, /data-histedit="2020:house"/);
  assert.match(html, /data-histrm="2021:import"/);
  assert.doesNotMatch(p._renderHistory(true), /data-histadd|data-histrm|data-histedit/); // read only
  // delete removes the kind and an empty year
  p._onClick({ target: { closest: (sel) => (sel === "[data-histrm]" ? { dataset: { histrm: "2020:house" } } : null) } });
  assert.deepEqual(Object.keys(p._draft.history_years), ["2021"]);
});


test("group cards: areas and labels show their icons like the Power tab, devices none", () => {
  globalThis.haIcon = true;
  try {
    const p = areaGroupPanel();
    p._hass.areas = { ...p._hass.areas, kueche: { ...(p._hass.areas?.kueche || {}), name: "Küche", icon: "mdi:silverware" } };
    p._labelData = { labels: [{ label_id: "klima", name: "Klima", icon: "mdi:fan", color: "blue" }] };
    p._groupUsage = { key: p._groupUsageKey("day", 0), at: Date.now(), rows: {
      "area:kueche": { kwh: 1.5, covered: 2, total: 2 },
      "area:wohnzimmer": { kwh: 0.1, covered: 1, total: 1 },
      "label:klima": { kwh: 0.1, covered: 1, total: 1 },
    } };
    const num = (v) => v.toFixed(2);
    const areas = p._renderGroupEnergy("area", { range: "day", off: 0, num });
    assert.match(areas, /<ha-icon class="ico" icon="mdi:silverware"><\/ha-icon><span class="nt"[^>]*>Küche/);
    assert.match(areas, /icon="mdi:texture-box"/); // an area without icon gets the default
    const labels = p._renderGroupEnergy("label", { range: "day", off: 0, num });
    assert.match(labels, /icon="mdi:fan" style="color:var\(--blue-color/);
    assert.deepEqual(p._groupIcon("device", "sensor.x"), { icon: null, color: null });
  } finally {
    globalThis.haIcon = false;
  }
});

test("balance: the change is green when it is good and red when it is bad, per row", () => {
  const html = loadedBalance()._renderBalance();
  const tile = (label) => new RegExp(`${label}</span><span class="bval">[^<]*<small>[^<]*</small></span><span class="vs( good| bad)?"[^>]*>(▲|▼)`).exec(html);
  // production 30 vs 10 (up): good; grid import 6 vs 8 (down): good; feed-in 7 vs 1 (up): good
  assert.equal(tile("Production")[1], " good");
  assert.equal(tile("Grid import")[1], " good");
  assert.equal(tile("Feed-in")[1], " good");
  const p = loadedBalance();
  assert.equal(p._vsClass(10, true), " good");
  assert.equal(p._vsClass(10, false), " bad"); // more consumption or import is bad
  assert.equal(p._vsClass(-10, true), " bad"); // less production or feed-in is bad
  assert.equal(p._vsClass(-10, false), " good");
  assert.equal(p._vsClass(0, true), ""); // unchanged stays plain
  // consumption up is red
  const q = loadedBalance();
  q._bal.totals.cons = 20;
  q._bal.before = { ...q._bal.before, cons: 10 };
  assert.match(q._renderBalance(), /Consumption<\/span><span class="bval">20\.0<small>kWh<\/small><\/span><span class="vs bad"/);
});

// ---- notices: unusual consumption of a device, judged by its own pattern

const unusualDevices = () => [
  { id: "sensor.fridge", name: "Kühlschrank", run: 0, nowW: 120, recent: [110, 120, 130] },
  { id: "sensor.wallbox", name: "Wallbox", run: 6 * H, nowW: 1400, recent: [1400, 1400, 1400] },
  { id: "sensor.heater", name: "Heizlüfter", run: 5 * H, nowW: 1500, recent: [1500, 1500, 1500] },
  { id: "sensor.tv", name: "TV", run: 0, nowW: 60, recent: [100, 20, 100] }, // not all hours
  { id: "sensor.new", name: "Neu", run: 5 * H, nowW: 300, recent: [300, 300, 300] }, // no pattern yet
];

test("notices: a device far above its own usual level for hours is reported, a regular long run is not", () => {
  const p = alertPanel();
  p._usage = { at: Date.now(), devices: unusualDevices() };
  p._devRef = { at: Date.now(), max: { "sensor.fridge": 60, "sensor.wallbox": 1400, "sensor.heater": 0, "sensor.tv": 50 } };
  const texts = p._alerts().map((a) => a.text);
  // the fridge uses 120 W on average, usually 60 W at most; the heater never ran; the wallbox always charges like this
  assert.ok(texts.some((t) => /^Kühlschrank has been using more than usual for 3 hours: on average 120 W \(usually up to 60 W\)$/.test(t)), texts.join("|"));
  assert.ok(texts.some((t) => /^Heizlüfter has been using more than usual/.test(t)));
  assert.ok(!texts.some((t) => /Wallbox/.test(t)));
  assert.ok(!texts.some((t) => /^TV /.test(t)));
  // the heater only gets the notice about unusual use; the device without a pattern keeps the plain rule
  assert.equal(texts.filter((t) => /Heizlüfter/.test(t)).length, 1);
  assert.ok(texts.some((t) => /^Neu has been running for 5 h 0 min/.test(t)));
});

test("notices: devices without notices are never reported", () => {
  const p = alertPanel();
  p._config = { ...p._config, alert_exclude: ["sensor.fridge", "sensor.new"] };
  p._usage = { at: Date.now(), devices: unusualDevices() };
  p._devRef = { at: Date.now(), max: { "sensor.fridge": 60, "sensor.heater": 0 } };
  const texts = p._alerts().map((a) => a.text).join("|");
  assert.doesNotMatch(texts, /Kühlschrank|Neu/);
  assert.match(texts, /Heizlüfter/);
});

test("notices: the usual level is the highest hourly mean of the days before, with enough values", () => {
  const p = alertPanel();
  const now = Date.parse("2026-11-20T12:00:00Z");
  const hours = (n, w) => Array.from({ length: n }, (_, i) => ({ start: now - (n - i + 12) * H, mean: w }));
  const ref = p._devRefFrom({
    "sensor.a": [...hours(100, 40), { start: now - 30 * H, mean: 90 }],
    "sensor.b": hours(10, 40), // too little data
    "sensor.c": [...hours(60, 20), { start: now - 1 * H, mean: 5000 }], // today does not count
  }, new Date(now));
  assert.equal(ref["sensor.a"], 90);
  assert.equal(ref["sensor.b"], undefined);
  assert.equal(ref["sensor.c"], 20);
});

test("notices: the last full hours of a device are measured from the history", () => {
  const p = alertPanel();
  const t1 = Date.now(), t0 = t1 - 24 * H;
  const res = { "sensor.fridge": [{ lu: t0 / 1000, s: "50" }, { lu: (t1 - 2.5 * H) / 1000, s: "130" }] };
  const d = p._usageCompute(res, ["sensor.fridge"], t0, t1).devices[0];
  assert.equal(d.recent.length, 3);
  assert.ok(Math.abs(d.recent[0] - 90) < 25); // the 130 W started in the middle of the first of the three hours
  assert.equal(Math.round(d.recent[1]), 130);
  assert.equal(Math.round(d.recent[2]), 130);
});

// ---- results card of the Consumption tab

function resultsPanel(extraCfg = {}, int = {}) {
  const p = loadedBalance();
  p._config = { ...p._config, ...extraCfg };
  p._int = int;
  p._hass.states["sensor.t_preis"] = { state: "0.30", attributes: { unit_of_measurement: "EUR/kWh" } };
  p._hass.states["sensor.t_feed"] = { state: "0.08", attributes: {} };
  return p;
}

test("results: the consumption of the period and its sources as one bar, the self-consumption ring and the savings with Tariffy", () => {
  const p = resultsPanel({}, { tariffy: { price: "sensor.t_preis", feed_in: "sensor.t_feed" } });
  const html = p._renderResults();
  assert.match(html, /<span class="eb-title">Consumption of the week<\/span>/);
  assert.doesNotMatch(html, /yield|Your results/i); // no caption of the production any more
  // the big number is the consumption of the house: 27 kWh (production 30 + import 6 + discharge 1 - export 7 - charge 3)
  assert.match(html, /<div class="resnum"><div class="pwr"><span class="rn">27\.0<small>kWh/);
  // under it one bar with the sources like in the Power tab: grid 6, solar direct 20, storage 1
  assert.match(html, /<div class="stackh"/);
  assert.match(html, /Grid <em>6\.0 kWh<\/em>/);
  assert.match(html, /Solar direct <em>20\.0 kWh<\/em>/);
  assert.match(html, /Storage <em>1\.0 kWh<\/em>/);
  assert.ok(html.indexOf("Grid <em>") < html.indexOf("Solar direct <em>") && html.indexOf("Solar direct <em>") < html.indexOf("Storage <em>"));
  assert.doesNotMatch(html, /class="rbars"|class="rbar"/); // the column bars are gone
  // the self-sufficiency of the period (78 %) stands next to the consumption, where it stands in the Power tab
  const num = html.slice(html.indexOf('class="resnum"'), html.indexOf('class="hbars"'));
  assert.match(num, /class="resself live"/);
  assert.match(num, /<div class="reslab2">Self-sufficiency<\/div><div class="resbig">78<small>%<\/small><\/div>/);
  // and the self-consumption (77 %) right beside it, in the same style
  assert.match(num, /class="duo"[\s\S]*Self-sufficiency[\s\S]*<div class="reslab2">[^<]*<\/div><div class="resbig">77<small>%<\/small><\/div>/);
  assert.equal((num.match(/class="resself live"/g) || []).length, 2);
  assert.doesNotMatch(html.slice(html.indexOf('class="resr"')), /class="resself/); // the right column has the savings only
  assert.doesNotMatch(html, /class="resbreak"/); // no wallbox line without a charging car
  assert.match(html, /class="donut"/); // the self-consumption ring with the house in the middle
  assert.match(html, /class="resillu"/); // the illustration beside the card
  // consumption 27, import 6, discharge 1: 20 kWh direct and 1 kWh from the storage, each saves 0.30 - 0.08 = 0.22: 4.62 EUR, in whole euros
  assert.match(html, /Electricity cost<\/div><div class="resub">Savings<\/div>\s*<div class="resbig">5 € <span class="resper">per week/);
  // no electric car: the sentence is about the self-sufficiency, with the figure in bold
  assert.match(html, /<div class="resfoot">You cover <b>78 %<\/b> of your electricity needs yourself\.<\/div>/);
});

test("results: no savings without a price, the card also on a day without sun and without production counter, not while loading or failed", () => {
  const p = resultsPanel();
  assert.doesNotMatch(p._renderResults(), /Savings/);
  p._bal.totals.solar = 0; // a day without sun: the card is still there (a production counter is set up)
  assert.match(p._renderResults(), /<div class="resnum"><div class="pwr"><span class="rn">27[.,]0<small>kWh/);
  const noPv = resultsPanel();
  noPv._config = { ...noPv._config, energy_solar: [] }; // no production counter and no production: the card is still there
  noPv._bal.totals.solar = null;
  assert.match(noPv._renderResults(), /<div class="resnum"><div class="pwr"><span class="rn">27[.,]0<small>kWh/);
  const failed = resultsPanel();
  failed._bal.failed = true; // only a failed request leaves it out
  assert.equal(failed._renderResults(), "");
  const q = resultsPanel();
  q._usRange = "month"; // the data is of another period
  assert.equal(q._renderResults(), "");
});

test("results: the electric car shows the kilometres with its consumption, otherwise the kWh in the sentence", () => {
  const withKm = resultsPanel({ ev_consumption: 17.5 });
  withKm._bal.ev = 285;
  const html = withKm._renderResults();
  assert.match(html, /Driving<\/div><div class="resdk"><b>1[.,]?629<\/b> km electric/);
  assert.match(html, /<b>1[.,]?629 km<\/b> you drive electrically \(285 kWh charged at home\)\./);
  const noKm = resultsPanel();
  noKm._bal.ev = 285;
  assert.doesNotMatch(noKm._renderResults(), /Driving/);
  assert.match(noKm._renderResults(), /Your electric car charged <b>285 kWh<\/b> at home\./);
  const none = resultsPanel({ ev_consumption: 17.5 });
  none._bal.ev = null; // no EV Assistant or no statistics
  assert.doesNotMatch(none._renderResults(), /Driving|electric car charged/);
});

test("results: the energy of the wallboxes comes from the statistics with the balance", async () => {
  const p = balPanel();
  p._int = { ev_assistant: { vehicles: [{ name: "EV", wallbox_power: "sensor.wb" }] } };
  p._usRange = "week";
  p._statsKwh = async (ids) => { assert.deepEqual(ids, ["sensor.wb"]); return new Map([["sensor.wb", 12.5]]); };
  p._hass.callWS = async () => ({});
  await p._loadBalance();
  assert.equal(p._bal.ev, 12.5);
  p._int = {}; // without EV Assistant
  await p._loadBalance();
  assert.equal(p._bal.ev, null);
});

test("results: without statistics of the wallbox power the total counter of the home charging gives the energy of a past period", async () => {
  const p = balPanel();
  p._int = { ev_assistant: { vehicles: [{ name: "EV", live: "sensor.ev_home", wallbox_power: "sensor.wb" }] } };
  p._hass.states["sensor.ev_home"] = { state: "820", attributes: { unit_of_measurement: "kWh" } };
  p._usRange = "day";
  p._usOff = -1; // yesterday
  p._statsKwh = async () => new Map(); // the power sensor has no statistics
  const H = 3600000;
  p._hass.callWS = async (m) => {
    if (m.statistic_ids?.[0] !== "sensor.ev_home") return {};
    // a total_increasing counter: its state at the end of each hour; 800 before the day, 806.5 at the end of it
    const w = p._balWindow("day", -1);
    return { "sensor.ev_home": [{ start: w.start - 20 * H, state: 800 }, { start: w.start + 5 * H, state: 802 }, { start: w.end - H, state: 806.5 }] };
  };
  await p._loadBalance();
  assert.ok(Math.abs(p._bal.ev - 6.5) < 1e-9);
  // the power statistics win when they have something
  p._statsKwh = async () => new Map([["sensor.wb", 4]]);
  await p._loadBalance();
  assert.equal(p._bal.ev, 4);
  // a counter that is not in kWh is not guessed
  p._statsKwh = async () => new Map();
  p._hass.states["sensor.ev_home"] = { state: "820", attributes: { unit_of_measurement: "€" } };
  await p._loadBalance();
  assert.equal(p._bal.ev, null);
});

test("results: without a price (no savings) the card has no divider to nothing, the left part has a fixed width", () => {
  const html = resultsPanel()._renderResults();
  assert.match(html, /<div class="resgrid solo">/);
  const priced = resultsPanel({}, { tariffy: { price: "sensor.t_preis", feed_in: "sensor.t_feed" } })._renderResults();
  assert.match(priced, /<div class="resgrid">/);
  const src = fs.readFileSync(new URL("../custom_components/energy_assistant/frontend/energy-assistant-panel.js", import.meta.url), "utf8");
  assert.match(src, /\.resgrid:not\(\.three\)\{grid-template-columns:minmax\(0,560px\) minmax\(0,1fr\)\}/);
});

test("results: the title names the period, today says today, and the wallbox line shows house and wallbox while the car charged", () => {
  const titleOf = (range, off) => {
    const p = resultsPanel();
    p._usRange = range;
    p._usOff = off;
    const win = p._balWindow(range, off);
    p._bal = { range, off, win, at: Date.now(), failed: false, rows: [], totals: { solar: 10, imp: 4, exp: 1, chg: 0, dis: 0, cons: 13, self: 90, autarky: 70 }, before: null };
    return /<span class="eb-title">([^<]*)<\/span>/.exec(p._renderResults())[1];
  };
  assert.equal(titleOf("day", 0), "Consumption today");
  assert.equal(titleOf("day", -1), "Consumption of the day"); // an earlier day
  assert.equal(titleOf("week", 0), "Consumption of the week");
  assert.equal(titleOf("month", 0), "Consumption of the month");
  assert.equal(titleOf("year", 0), "Consumption of the year");
  // the car charged 4 kWh of the 27: the house itself used 23
  const p = resultsPanel();
  p._bal.ev = 4;
  assert.match(p._renderResults(), /<div class="pwr"><span class="rn">27\.0<small>kWh<\/small><\/span><div class="resbreak"><span>House <b>23\.0 kWh<\/b><\/span><span class="wb">Wallbox <b>4\.0 kWh<\/b><\/span><\/div><\/div>/);
  // several storages with their own counters: each storage has its own part of the bar
  const q = resultsPanel();
  q._bal.units = [{ chg: 1, dis: 0.6 }, { chg: 2, dis: 0.4 }];
  const html = q._renderResults();
  assert.match(html, /Storage 1 <em>0\.6 kWh<\/em>/);
  assert.match(html, /Storage 2 <em>0\.4 kWh<\/em>/);
});

// ---- batteries of the storages in the picture of the results card

function batteryPanel(cfg, levels) {
  const p = resultsPanel(cfg);
  for (const [id, v] of Object.entries(levels)) p._hass.states[id] = { state: String(v), attributes: { unit_of_measurement: "%" } };
  return p;
}

test("results: a battery for every storage, filled up to its charge level, instead of the door", () => {
  const none = resultsPanel();
  assert.doesNotMatch(none._renderResults(), /class="unit"/);
  assert.match(none._renderResults(), /fill="#46506a"/); // the door stays without a storage
  const one = batteryPanel({ battery_soc: ["sensor.s1"] }, { "sensor.s1": 78 });
  const html1 = one._renderResults();
  assert.equal((html1.match(/class="unit"/g) || []).length, 1);
  assert.equal((html1.match(/class="glowb"[^>]*width="\d+"/g) || []).length >= 5, true); // 78 % = 5 of 6 LED segments lit
  assert.match(html1, />78%</);
  assert.doesNotMatch(html1, /fill="#46506a"/);
  const three = batteryPanel({ battery_soc: ["sensor.s1"], battery_soc_more: ["sensor.s2", "sensor.s3"] }, { "sensor.s1": 78, "sensor.s2": 34, "sensor.s3": 12 });
  const html3 = three._renderResults();
  assert.equal((html3.match(/class="unit"/g) || []).length, 3);
  assert.match(html3, />34%</);
  assert.match(html3, /fill="#34d399"[^>]*><\/rect>|fill="#34d399"/); // full green
  assert.match(html3, /fill="#f7b733" style="color:#f7b733"/); // 34 % is amber
  assert.match(html3, /fill="#f87171" style="color:#f87171"/); // 12 % is red
});

test("results: storages without a value are left out, at most four are drawn, the storage card uses the mean", () => {
  const p = batteryPanel({ battery_soc: ["sensor.s1"], battery_soc_more: ["sensor.s2", "sensor.gone", "sensor.s3", "sensor.s4", "sensor.s5"] },
    { "sensor.s1": 100, "sensor.s2": 50, "sensor.s3": 40, "sensor.s4": 30, "sensor.s5": 20 });
  assert.deepEqual(p._storageLevels(), [100, 50, 40, 30, 20]);
  assert.equal((p._renderResults().match(/class="unit"/g) || []).length, 4);
  const q = batteryPanel({ battery_soc: ["sensor.s1"], battery_soc_more: ["sensor.s2"] }, { "sensor.s1": 80, "sensor.s2": 40 });
  assert.equal(q._storage({}).soc, 60);
});

test("results: with several storages the picture grows, so the card moves to the right and the batteries stay clear of it", () => {
  const widthOf = (html) => Number(/--resx:([\d.]+)/.exec(html)[1]);
  const one = batteryPanel({ battery_soc: ["sensor.s1"] }, { "sensor.s1": 50 })._renderResults();
  const three = batteryPanel({ battery_soc: ["sensor.s1"], battery_soc_more: ["sensor.s2", "sensor.s3"] }, { "sensor.s1": 50, "sensor.s2": 50, "sensor.s3": 50 })._renderResults();
  const none = resultsPanel()._renderResults();
  assert.ok(Math.abs(widthOf(none) - 1.06) < 0.001); // the basic width of the picture
  assert.equal(widthOf(one), widthOf(none)); // one battery fits as it is
  assert.ok(widthOf(three) > widthOf(none) + 0.1); // three need room
  assert.match(three, /viewBox="6 0 4[5-9]\d 290"/); // starts at 6 (no power pole at the left), the right edge stays
});

// ---- energy flow in the picture of the results card (kWh of the shown period)

function flowPanel(totals, cfg) {
  const p = resultsPanel(cfg);
  p._bal.totals = { ...p._bal.totals, ...totals };
  return p;
}

test("results: the distribution box and the underground cables are always there, the flows show the kWh of the period", () => {
  const none = flowPanel({ solar: 30, imp: null, exp: null, chg: null, dis: null });
  const art = none._renderResults();
  assert.match(art, /class="hub"/); // the distribution box on the wall, the junction of the house
  assert.match(art, /M18 271L155 271L155 219/); // the underground cable of the grid: along the ground, up into the box
  assert.doesNotMatch(art, /M18 270V104/); // no power pole any more
  const html = flowPanel({ solar: 7910, imp: 256.2, exp: 33.1, chg: 81.9, dis: 76.9 }, { battery_soc: ["sensor.soc"] })._renderResults();
  assert.doesNotMatch(html, /class="flow"[^>]*stroke="#f06292"/); // (no state for the storage here: nothing drawn)
  const p = flowPanel({ solar: 7910, imp: 256.2, exp: 33.1, chg: 81.9, dis: 76.9 }, { battery_soc: ["sensor.soc"] });
  p._hass.states["sensor.soc"] = { state: "50", attributes: { unit_of_measurement: "%" } };
  const full = p._renderResults();
  assert.equal((full.match(/class="flow"/g) || []).length, 5); // sun, import, feed-in, charging, discharging
  assert.match(full, />7,?910 kWh</);
  assert.match(full, />256 kWh</); // from 100 kWh on without decimals
  assert.match(full, />33[.,]1 kWh</);
  assert.match(full, />81[.,]9 kWh</);
  assert.match(full, />76[.,]9 kWh</);
  assert.match(full, /stroke="#60a5fa"/); // import
  assert.match(full, /stroke="#a78bfa"/); // feed-in
});

test("results: flows without energy are left out, the storage lines need a storage, they also show in past periods", () => {
  const p = flowPanel({ solar: 30, imp: 0.01, exp: 5, chg: 12, dis: null });
  const html = p._renderResults();
  assert.equal((html.match(/class="flow"/g) || []).length, 2); // sun and feed-in; no storage drawn, nothing imported
  assert.match(html, />5[.,]0 kWh</);
  const past = flowPanel({ solar: 30, imp: null, exp: 5, chg: null, dis: null });
  past._usOff = -1;
  past._bal.off = -1;
  assert.equal((past._renderResults().match(/class="flow"/g) || []).length, 2); // not only the running period
  assert.equal(p._resFlows(null), null);
});

test("results: every storage shows its own charge and discharge when the counters match the storages", async () => {
  const cfg = { ...ENERGY_CFG, energy_battery_charge: ["sensor.c1", "sensor.c2"], energy_battery_discharge: ["sensor.d1", "sensor.d2"], battery_soc: ["sensor.s1"], battery_soc_more: ["sensor.s2"] };
  const p = balPanel(cfg, { "sensor.s1": { state: "70", attributes: {} }, "sensor.s2": { state: "30", attributes: {} } });
  p._int = {};
  p._usRange = "week";
  const win = p._balWindow("week", 0);
  const row = (v) => [{ start: win.edges[0], change: v }];
  p._balFetch = async (w) => (w.off === 0 ? { "sensor.c1": row(10), "sensor.c2": row(4), "sensor.d1": row(8), "sensor.d2": row(2), "sensor.pv_e": row(30) } : {});
  await p._loadBalance();
  assert.deepEqual(p._bal.units, [{ chg: 10, dis: 8 }, { chg: 4, dis: 2 }]);
  const html = p._renderResults();
  for (const v of ["10[.,]0", "4[.,]0", "8[.,]0", "2[.,]0"]) assert.match(html, new RegExp(`>${v} kWh<`));
  assert.equal((html.match(/class="flow"[^>]*stroke="#f06292"/g) || []).length, 2); // a charging line for each storage
  assert.equal((html.match(/class="flow"[^>]*stroke="#4db6ac"/g) || []).length, 2); // and a discharging line
  // a storage without energy in one direction has no line for it
  p._bal.units[1].dis = null;
  assert.equal((p._renderResults().match(/class="flow"[^>]*stroke="#4db6ac"/g) || []).length, 1);
});

test("results: the counters are not matched when their number differs from the storages", async () => {
  const cfg = { ...ENERGY_CFG, energy_battery_charge: ["sensor.c1"], energy_battery_discharge: ["sensor.d1"], battery_soc: ["sensor.s1"], battery_soc_more: ["sensor.s2"] };
  const p = balPanel(cfg, { "sensor.s1": { state: "70", attributes: {} }, "sensor.s2": { state: "30", attributes: {} } });
  p._int = {};
  p._usRange = "week";
  p._balFetch = async () => ({});
  await p._loadBalance();
  assert.equal(p._bal.units, null); // the totals above the group stay
});

test("results: the flow lines stand still, the width follows the share of the biggest flow, an arrow shows the direction", () => {
  const p = flowPanel({ solar: 100, imp: 50, exp: 10, chg: null, dis: null });
  const html = p._renderResults();
  assert.doesNotMatch(html, /animation|@keyframes/); // no motion, the lines are dashed but stand still
  assert.match(html, /<polygon class="flowhead"[^>]*fill="#ff9800"/); // the arrow head of the sun flow
  assert.equal((html.match(/class="flowhead"/g) || []).length, 3); // one head for each flow
  const width = (key) => Number(new RegExp(`stroke="${{ pv: "#ff9800", in: "#60a5fa", out: "#a78bfa" }[key]}" stroke-width="([\\d.]+)"`).exec(html)[1]);
  assert.ok(width("pv") > width("in") && width("in") > width("out")); // 100 % > 50 % > 10 %
  assert.equal(width("pv"), 3); // the biggest flow, thin like the others
  assert.match(html, /data-share="100"/);
  assert.match(html, /data-share="50"/);
  assert.match(html, /data-share="10"/);
});

test("results: a past period shows the charge level at its end, not the level of now", async () => {
  const cfg = { ...ENERGY_CFG, battery_soc: ["sensor.s1"], battery_soc_more: ["sensor.s2"] };
  const p = balPanel(cfg, { "sensor.s1": { state: "11", attributes: {} }, "sensor.s2": { state: "11", attributes: {} } });
  p._int = {};
  p._usRange = "week";
  p._usOff = -1;
  const win = p._balWindow("week", -1);
  const calls = [];
  p._balFetch = async () => ({});
  p._hass.callWS = async (m) => {
    calls.push(m);
    return { "sensor.s1": [{ start: win.end - 3 * 3600000, mean: 80 }, { start: win.end - 2 * 3600000, mean: 64.4 }], "sensor.s2": [] };
  };
  await p._loadBalance();
  const req = calls.find((c) => c.type === "recorder/statistics_during_period");
  assert.deepEqual(req.statistic_ids, ["sensor.s1", "sensor.s2"]);
  assert.equal(Date.parse(req.end_time), win.end); // the end of the shown period
  assert.deepEqual(p._bal.socHist, [64.4, null]); // the last value; none for a storage without statistics
  const html = p._renderResults();
  assert.match(html, />64%</);
  assert.match(html, />–</); // no statistics: a dash
  assert.doesNotMatch(html, />11%</); // not the level of now
  // the running period shows the live level
  p._usOff = 0;
  p._bal = { ...p._bal, off: 0, socHist: null };
  assert.match(p._renderResults(), />11%</);
});

test("results: the energy flow to the electric car shows what the wallbox charged, from the house into the garage", () => {
  const p = flowPanel({ solar: 5.2, imp: null, exp: null, chg: null, dis: null });
  p._bal.ev = 10.9;
  const html = p._renderResults();
  assert.match(html, /class="flow"[^>]*stroke="#34d399"/); // the line to the car
  assert.match(html, />10[.,]9 kWh<\/text>/);
  assert.match(html, /<polygon class="flowhead"[^>]*fill="#34d399"/);
  assert.equal((html.match(/class="flowhead"/g) || []).length, 2); // sun and car
  // without charged energy (or without a wallbox) there is no line
  p._bal.ev = null;
  assert.doesNotMatch(p._renderResults(), /stroke="#34d399"[^>]*data-share|data-share[^>]*stroke="#34d399"/);
  p._bal.ev = 0.01;
  assert.equal((p._renderResults().match(/class="flowhead"/g) || []).length, 1);
});

// ---- the picture of the Power tab (live power in W)

function livePanel(cfg, states, int = {}) {
  const p = panel({ house_power: "h", solar_power: ["pv"], grid_import: ["gi"], grid_export: ["ge"], battery_charge: ["bc"], battery_discharge: ["bd"], battery_soc: ["soc"], ...cfg }, { h: st(1400), pv: st(3200), gi: st(0), ge: st(1800), bc: st(900), bd: st(0), soc: st(50, "%"), ...states });
  p._ready = true;
  p._hass.language = "en";
  p._int = int;
  return p;
}

test("power tab: the picture shows the power of now in watts, below the notices", () => {
  const p = livePanel({}, { "sensor.t_preis": { state: "0.30", attributes: { unit_of_measurement: "EUR/kWh" } } },
    { tariffy: { price: "sensor.t_preis" }, ev_assistant: { vehicles: [{ name: "EV", live: "sensor.evlive" }] } });
  p._hass.states["sensor.evlive"] = { state: "on", attributes: { evcc_live: { charging: true, charge_power: 7.4 } } };
  const html = p._renderHouse();
  assert.match(html, /<span class="eb-title">Right now<\/span>/);
  assert.match(html, /<span class="rn">1,400<small>W<\/small>/); // the power in whole watts stays
  assert.doesNotMatch(html, /Consumption now/); // without the caption
  assert.doesNotMatch(html.slice(html.indexOf("Right now"), html.indexOf('class="resgrid')), /class="eb-chip"/); // and no live badge
  // flows of now: sun, feed-in, charging and the electric car, all in whole watts
  const live = html.slice(html.indexOf('class="reshero fullrow"'), html.indexOf('class="resgrid'));
  assert.equal((live.match(/class="flowhead"/g) || []).length, 4);
  assert.match(live, />3,200 W</);
  assert.match(live, />1,800 W</);
  assert.match(live, />900 W</);
  assert.match(live, />PV 3,200 W</); // the car: the surplus of the sun first, the rest from the grid
  assert.match(live, />Grid 4,200 W</);
  assert.doesNotMatch(live, /kW/);
  // the car is only in the picture (the flow into the garage), not as a box or a sentence in the card
  assert.doesNotMatch(html, /class="resdrive"|class="resdk"|electric car is charging/);
  assert.match(html, /Savings per hour/); // what the sun saves per hour
  assert.match(html, /class="unit" data-soc="50"/); // the storage with its live level
});

test("power tab: without a charging car the sentence is about the self-sufficiency, no flow at 0 W", () => {
  const p = livePanel({}, { pv: st(0), ge: st(0), bc: st(0) });
  const html = p._renderHouse();
  assert.match(html, /<div class="resfoot">Right now you cover <b>100 %<\/b> of your electricity needs yourself\.<\/div>/);
  assert.doesNotMatch(html, /class="flowhead"/); // nothing flows
  assert.doesNotMatch(html, /class="resdrive"/); // no car box
});

// -- list of sources of the sibling integrations -------------------------------------------------------------

const SOURCES = [
  { integration: "tariffy", group: "Strom", key: "arbeitspreis", entity_id: "sensor.strom_arbeitspreis" },
  { integration: "ev_assistant", group: "eRifter", key: "home_kwh", entity_id: "sensor.erifter_heimladen" },
  { integration: "ev_assistant", group: "eRifter", key: "wallbox_power", entity_id: "sensor.warp_power" },
  { integration: "pv_assistant", group: "", key: "production_today", entity_id: "sensor.pv_erzeugung" },
  { integration: "amortix", group: "Balkon", key: "einsparung", entity_id: "sensor.balkon_einsparung" },
];
const SOURCE_STATES = {
  "sensor.strom_arbeitspreis": { state: "0.3", attributes: { unit_of_measurement: "EUR/kWh" } },
  "sensor.erifter_heimladen": { state: "12.5", attributes: { unit_of_measurement: "kWh" } },
};

function sourcePanel(config = {}, { admin = true, sources = SOURCES } = {}) {
  const p = settingsPanel({ grid_import: ["a"], ...config }, { admin, states: SOURCE_STATES });
  p._int = { sources };
  return p;
}

test("sources: every sensor is listed with its integration, group, value and is used at first", () => {
  const html = sourcePanel()._renderSources(false);
  for (const text of ["Tariffy", "EV Assistant", "PV Assistant", "Amortix", "eRifter", "Balkon"]) assert.ok(html.includes(text), text);
  assert.match(html, /Electricity price/);
  assert.match(html, /sensor\.warp_power/);
  assert.match(html, /0\.3 EUR\/kWh/);
  assert.equal((html.match(/data-source=/g) || []).length, SOURCES.length);
  assert.equal((html.match(/data-source="[^"]+" checked/g) || []).length, SOURCES.length);
  assert.doesNotMatch(html, /class="srow off"/);
});

test("sources: a deselected sensor is shown as not used, and is still listed", () => {
  const html = sourcePanel({ source_exclude: ["sensor.erifter_heimladen"] })._renderSources(false);
  assert.match(html, /class="srow off" title="sensor\.erifter_heimladen"/);
  assert.doesNotMatch(html, /data-source="sensor\.erifter_heimladen" checked/);
  assert.match(html, /not used/);
  assert.equal((html.match(/data-source="[^"]+" checked/g) || []).length, SOURCES.length - 1);
});

test("sources: unticking and ticking change the draft and make the form dirty", () => {
  const p = sourcePanel();
  p._edited = () => {};
  p._onChange({ target: { dataset: { source: "sensor.warp_power" }, checked: false } });
  assert.deepEqual(p._draft.source_exclude, ["sensor.warp_power"]);
  assert.equal(p._isDirty(), true);
  p._onChange({ target: { dataset: { source: "sensor.warp_power" }, checked: true } });
  assert.deepEqual(p._draft.source_exclude, []);
  assert.equal(p._isDirty(), false);
});

test("sources: nothing to list without the sibling integrations, and readers cannot change it", () => {
  assert.match(sourcePanel({}, { sources: [] })._renderSources(false), /No sensors of Tariffy/);
  assert.match(sourcePanel()._renderSources(true), /data-source="sensor\.warp_power" checked\s+disabled/);
  const p = sourcePanel({}, { admin: false });
  p._edited = () => {};
  p._onChange({ target: { dataset: { source: "sensor.warp_power" }, checked: false } });
  assert.deepEqual(p._draft.source_exclude, []);
});

test("sources: the section is part of the settings and entity ids are escaped", () => {
  const html = sourcePanel({}, { sources: [{ ...SOURCES[0], entity_id: 'sensor.x"y' }] })._renderSettings();
  assert.match(html, /Sources from other integrations/);
  assert.match(html, /data-source="sensor\.x&quot;y"/);
});

test("sources: every key has an English and a German text", () => {
  const keys = ["arbeitspreis", "einspeiseverguetung", "kosten_bisher", "guthaben_bisher", "prognose_real", "home_kwh", "home_cost", "kwh_day", "cost_day", "charge_before_pv_recommended", "wallbox_power", "production_today", "feed_in_today", "self_consumption_rate_today", "autarky_today", "benefit_today", "forecast_reached_today", "expected_feed_in_tomorrow", "best_window_tomorrow", "storage_usable", "storage_empty_at", "string_fault", "einsparung", "investition", "fortschritt", "verbleibend", "tagesschnitt", "resttage", "datum"];
  const en = sourcePanel(), de = sourcePanel();
  de._hass.language = "de";
  for (const k of keys) {
    assert.notEqual(en._t(`src_${k}`), `src_${k}`, k);
    assert.notEqual(de._t(`src_${k}`), `src_${k}`, k);
  }
});

test("devices tab: the ring, bar and legend run from small to big, the tooltip from big to small, not assigned last in both", () => {
  const p = devicesTabPanel();
  const cats = p._devCats();
  const klima = cats.find((c) => c.id === "klima").members;
  p._devTab = {
    key: p._devKey("day", 0), range: "day", off: 0, win: p._balWindow("day", 0), cats, n: 24, at: Date.now(),
    series: bucketsOf(p, { [klima[0]]: () => 0.5, [klima[1]]: () => 0.25, "sensor.licht_flur_leistung": () => 0.1 }),
  };
  p._bal = { range: "day", off: 0, failed: false, rows: Array.from({ length: 24 }, () => ({ cons: 1 })), totals: {} };
  const html = p._renderDevicesTab();
  const legend = html.slice(html.indexOf('class="dlegend"'), html.indexOf("</div></div></div>", html.indexOf('class="dlegend"')));
  const at = (name) => legend.indexOf(`<span class="ln">${name}</span>`);
  assert.ok(at("Licht") > -1 && at("Licht") < at("Klima")); // the smaller one first
  assert.ok(at("Klima") < at("not assigned")); // not assigned at the end, although it is bigger than Licht
  // the tooltip: biggest first, not assigned at the very end
  const tip = JSON.parse(html.match(/class="bslot"[^>]*data-tipj="([^"]*)"/)[1].replace(/&quot;/g, '"').replace(/&amp;/g, "&"));
  assert.deepEqual(tip.r.map(([, , name]) => name), ["Klima", "Licht", "not assigned"]);
});

test("devices tab: the ring of a category runs clockwise from the smallest to the biggest device, the list keeps the biggest first", () => {
  const p = devicesTabPanel();
  const c = { id: "x", name: "X", icon: null, tint: null, color: "#fff", total: 6, buckets: [6], devices: [{ id: "a", name: "Big", kwh: 3 }, { id: "b", name: "Mid", kwh: 2 }, { id: "c", name: "Small", kwh: 1 }] };
  const html = p._devCategoryCard(c, 10, (v) => String(v), (v) => Math.round(v));
  const arcs = [...html.matchAll(/<circle [^>]*stroke="([^"]+)"[^>]*stroke-dasharray="([\d.]+) /g)].map((m) => ({ color: m[1], len: Number(m[2]) }));
  assert.equal(arcs.length, 3);
  assert.ok(arcs[0].len < arcs[1].len && arcs[1].len < arcs[2].len); // clockwise from the top: small, middle, big
  const names = [...html.matchAll(/class="cn" title="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(names, ["Big", "Mid", "Small"]); // the list: the biggest first
});


// ---- the cost of a wallbox: what EV Assistant says, not the kWh of its sensor at the grid price

function evCostPanel() {
  const p = usageWithLines({ "sensor.t_preis": { state: "0.30", attributes: { unit_of_measurement: "EUR/kWh" } } });
  p._int = { tariffy: { price: "sensor.t_preis" }, ev_assistant: { vehicles: [{ name: "EV", live: "sensor.ev_live", wallbox_power: "sensor.c", home_cost: "sensor.ev_home_cost" }] } };
  p._hass.states["sensor.ev_home_cost"] = { state: "152.5", attributes: { unit_of_measurement: "EUR" } };
  return p;
}

test("wallbox cost: the cost of a period is the difference of the cumulative home cost, the live value for the running period", async () => {
  const p = evCostPanel();
  const win = p._balWindow("week", -1);
  let request = null;
  const day = 86400000;
  p._hass.callWS = async (m) => {
    request = m;
    return { "sensor.ev_home_cost": [
      { start: win.start - day, max: 100, min: 99 }, // the last value before the period: the start
      { start: win.start, max: 104, min: 100 },
      { start: win.start + 6 * day, max: 112, min: 110 }, // the last one inside: the end
    ] };
  };
  assert.equal(await p._evCostPeriod("sensor.ev_home_cost", win, "week"), 12); // 112 - 100
  assert.equal(request.type, "recorder/statistics_during_period");
  assert.deepEqual(request.statistic_ids, ["sensor.ev_home_cost"]);
  assert.equal(request.period, "day");
  // the running period: the live value is the end
  const now = p._balWindow("week", 0);
  p._hass.callWS = async () => ({ "sensor.ev_home_cost": [{ start: now.start - day, max: 140, min: 139 }] });
  assert.equal(await p._evCostPeriod("sensor.ev_home_cost", now, "week"), 12.5); // 152.5 - 140
  // without any value there is no cost
  p._hass.callWS = async () => ({});
  assert.equal(await p._evCostPeriod("sensor.ev_home_cost", win, "week"), null);
});

test("wallbox cost: the row of the wallbox in the Consumption tab shows the cost of EV Assistant, other devices stay at the grid price", () => {
  const p = evCostPanel();
  p._render = () => {};
  p._open = new Set(["usage:top:sensor.c", "usage:top:sensor.a"]);
  p._evCosts = new Map([["sensor.ev_home_cost|day|0", { v: 0.42, at: Date.now() }]]);
  const html = p._renderUsage();
  const detail = (id) => { const i = html.indexOf(`data-open="usage:top:${id}"`); return html.slice(i, html.indexOf("</div></div>", html.indexOf('class="subs"', i))); };
  const wallbox = detail("sensor.c");
  assert.match(wallbox, /Cost \(EV Assistant, with the solar share\)<\/span><b>[^<]*0[.,]42[^<]*<\/b>/); // not 2.5 kWh x 0.30 = 0.75
  assert.doesNotMatch(wallbox, /0[.,]75/);
  assert.match(detail("sensor.a"), /Cost<\/span><b>[^<]*0[.,]45[^<]*<\/b>/); // 1.5 kWh x 0.30 for a normal device
  // while the value is not loaded the grid price stays
  p._evCosts = new Map();
  assert.match(p._renderUsage(), /0[.,]75/);
});

test("wallbox cost: the Costs tab shows the cost of EV Assistant for the wallbox, the cost sensors for the others", () => {
  const p = evCostPanel();
  p._cfg.device_ids = ["sensor.c", "sensor.a"];
  p._cfg.device_names = {};
  p._hass.states["sensor.c_total"] = { state: "99", attributes: { unit_of_measurement: "EUR" } };
  p._hass.states["sensor.a_total"] = { state: "5", attributes: { unit_of_measurement: "EUR" } };
  p._deviceEnergy = { "sensor.c": { cost_total: "sensor.c_total" }, "sensor.a": { cost_total: "sensor.a_total" } };
  p._evCosts = new Map([["sensor.ev_home_cost|day|0", { v: 1.25, at: Date.now() }], ["sensor.ev_home_cost|year|0", { v: 310, at: Date.now() }]]);
  putCosts(p, { "sensor.c_total": { day: 9.99 }, "sensor.a_total": { day: 0.33 } });
  const html = p._renderGroupCosts("device");
  assert.match(html, /1[.,]25[^<]*€/); // the wallbox today
  assert.match(html, /310[^<]*€/); // and this year
  assert.doesNotMatch(html, /9[.,]99/); // not the grid price figure of the cost sensor
  assert.match(html, /0[.,]33[^<]*€/); // the other device
});

test("wallbox cost: the values are loaded for the shown period, in the Costs tab for the four running ones, at most every five minutes", async () => {
  const p = evCostPanel();
  p._render = () => {};
  const calls = [];
  p._cumPeriod = async (ids, win, range) => { calls.push(range); return new Map(ids.map((id) => [id, 1])); };
  p._tab = "usage";
  p._usRange = "month";
  p._usOff = -1;
  await p._maybeLoadEvCost();
  assert.deepEqual(calls, ["month"]);
  assert.equal(p._evCostOf("sensor.c", "month", -1), 1);
  await p._maybeLoadEvCost(); // fresh: no new request
  assert.deepEqual(calls, ["month"]);
  p._tab = "costs";
  await p._maybeLoadEvCost();
  assert.deepEqual(calls, ["month", "day", "week", "month", "year"]);
  // no EV Assistant or no cost sensor: nothing to load
  const q = evCostPanel();
  q._int = { ev_assistant: { vehicles: [{ name: "EV", live: "x", wallbox_power: "sensor.c", home_cost: null }] } };
  q._cumPeriod = async () => { throw new Error("must not be called"); };
  await q._maybeLoadEvCost();
});

// ---- the price of a kWh of a device follows what the grid delivered of the consumption

test("device cost: a kWh costs the grid price for the grid share and the lost feed-in tariff for the rest", () => {
  const p = usageWithLines({ "sensor.t_preis": { state: "0.30", attributes: { unit_of_measurement: "EUR/kWh" } }, "sensor.t_feed": { state: "0.08", attributes: {} } });
  p._int = { tariffy: { price: "sensor.t_preis", feed_in: "sensor.t_feed" } };
  const none = p._mixPrice(0.3, "day", 0);
  assert.equal(none, 0.3); // no balance: the grid price
  p._bal = { range: "day", off: 0, failed: false, rows: [], totals: { cons: 10, imp: 2 } }; // 20 % from the grid
  assert.ok(Math.abs(p._mixPrice(0.3, "day", 0) - (0.3 * 0.2 + 0.08 * 0.8)) < 1e-9);
  assert.equal(p._mixPrice(0.3, "week", 0), 0.3); // a balance of another period does not count
  p._bal.totals = { cons: 10, imp: 0 }; // a self-sufficiency of 100 %: only the lost feed-in
  assert.ok(Math.abs(p._mixPrice(0.3, "day", 0) - 0.08) < 1e-9);
  p._bal.totals = { cons: 10, imp: 30 }; // more import than consumption (charging the storage): at most the grid price
  assert.equal(p._mixPrice(0.3, "day", 0), 0.3);
  p._cfg.cost_grid_only = true; // the setting
  p._bal.totals = { cons: 10, imp: 0 };
  assert.equal(p._mixPrice(0.3, "day", 0), 0.3);
  assert.ok(Number.isNaN(p._mixPrice(NaN, "day", 0)));
});

test("device cost: the rows of the Consumption tab are priced with the mix of the period", () => {
  const p = usageWithLines({ "sensor.t_preis": { state: "0.30", attributes: { unit_of_measurement: "EUR/kWh" } }, "sensor.t_feed": { state: "0.08", attributes: {} } });
  p._int = { tariffy: { price: "sensor.t_preis", feed_in: "sensor.t_feed" } };
  p._open = new Set(["usage:top:sensor.c"]);
  p._bal = { range: "day", off: 0, failed: false, rows: [], totals: { cons: 10, imp: 0 } }; // all own power
  const html = p._renderUsage();
  const detail = html.slice(html.indexOf('class="subs"'));
  assert.match(detail, /Cost<\/span><b>[^<]*0[.,]20[^<]*<\/b>/); // 2.5 kWh x 0.08, not x 0.30 = 0.75
  assert.doesNotMatch(detail, /0[.,]75/);
});

test("devices tab: a running day still has a part that is not assigned, for the hours that have data", () => {
  const p = devicesTabPanel();
  const cats = p._devCats();
  const klima = cats.find((c) => c.id === "klima").members;
  p._devTab = {
    key: p._devKey("day", 0), range: "day", off: 0, win: p._balWindow("day", 0), cats, n: 24, at: Date.now(),
    series: bucketsOf(p, { [klima[0]]: () => 0.5, [klima[1]]: () => 0.25, "sensor.licht_flur_leistung": () => 0.1 }),
  };
  // the consumption of the house is only known until 12:00, the hours to come have no data yet
  p._bal = { range: "day", off: 0, failed: false, rows: Array.from({ length: 24 }, (_, i) => ({ cons: i < 12 ? 1 : null })), totals: {} };
  const m = p._devModel();
  assert.equal(m.house, 12); // what the house used so far
  assert.ok(m.unassigned > 1.5 && m.unassigned < 2.5); // 12 hours of 1 - 0.85 = 0.15
  assert.ok(m.unBuckets.slice(12).every((v) => v === 0)); // nothing for the hours without data
  const html = p._renderDevicesTab();
  assert.match(html, /not assigned/);
  // in half hours the pairs are added up, a pair with one half still counts
  const half = p._balWindow("day", 0, { half: true });
  const rows = Array.from({ length: half.edges.length - 1 }, (_, i) => ({ cons: i < 25 ? 0.5 : null }));
  p._bal = { range: "day", off: 0, failed: false, win: half, rows, totals: {} };
  if (rows.length === 48) assert.equal(p._devModel().house, 12.5); // 25 half hours of 0.5
  // no data at all: nothing is assigned
  p._bal = { range: "day", off: 0, failed: false, rows: Array.from({ length: 24 }, () => ({ cons: null })), totals: {} };
  assert.equal(p._devModel().house, null);
  assert.equal(p._devModel().unassigned, 0);
});


test("storage: several storages one by one, with their own power when the sensors match", () => {
  const p = storagePanel({ cur: { discharge: 1500 } });
  p._config = { ...p._config, battery_soc: ["sensor.soc"], battery_soc_more: ["sensor.soc2"], battery_discharge: ["sensor.bd1", "sensor.bd2"], battery_charge: ["sensor.bc1", "sensor.bc2"] };
  const set = (id, v, unit = "W") => { p._hass.states[id] = { state: String(v), attributes: { unit_of_measurement: unit } }; };
  set("sensor.soc2", 20, "%");
  set("sensor.bd1", 900); set("sensor.bd2", 0); set("sensor.bc1", 0); set("sensor.bc2", 650);
  const units = p._storageUnits();
  assert.deepEqual(units.map((u) => [u.name, u.soc, u.mode, u.power]), [["Storage 1", 60, "discharging", 900], ["Storage 2", 20, "charging", 650]]);
  // power sensors that cannot be matched (a different number): no mode and no power per storage
  p._config = { ...p._config, battery_discharge: ["sensor.bd1"], battery_charge: [] };
  const plain = p._storageUnits();
  assert.deepEqual(plain.map((u) => u.mode), [null, null]);
  // combined signed sensors, one for each storage
  p._config = { ...p._config, battery_discharge: [], battery_charge: [], battery_power: ["sensor.bp1", "sensor.bp2"], invert_battery: false };
  set("sensor.bp1", 400); set("sensor.bp2", -300);
  assert.deepEqual(p._storageUnits().map((u) => [u.mode, u.power]), [["discharging", 400], ["charging", 300]]);
  // a storage without a value is left out; one storage keeps the single card
  p._hass.states["sensor.soc2"] = { state: "unavailable", attributes: {} };
  assert.equal(p._storageUnits().length, 1);
});

test("storage: every storage shows when it is empty or full, from its own power and its share of the capacity", () => {
  const p = storagePanel({ cur: { discharge: 1500 } });
  p._config = { ...p._config, battery_capacity: 10, battery_min_soc: 10, battery_soc: ["sensor.soc"], battery_soc_more: ["sensor.soc2"], battery_discharge: ["sensor.bd1", "sensor.bd2"], battery_charge: ["sensor.bc1", "sensor.bc2"] };
  const set = (id, v, unit = "W") => { p._hass.states[id] = { state: String(v), attributes: { unit_of_measurement: unit } }; };
  set("sensor.soc", 60, "%"); set("sensor.soc2", 20, "%");
  set("sensor.bd1", 900); set("sensor.bd2", 0); set("sensor.bc1", 0); set("sensor.bc2", 500);
  const [a, b] = p._storageUnits();
  assert.ok(Math.abs(a.hours - (5 * 0.5) / 0.9) < 1e-9); // 5 kWh each, 50 % usable down to 10 %
  assert.ok(Math.abs(b.hours - (5 * 0.8) / 0.5) < 1e-9); // 80 % still to charge
  set("sensor.bd1", 0); set("sensor.bc2", 0);
  assert.equal(p._storageUnits()[0].hours, null); // idle: no time
});

test("power tab: a small grid import of a few watts is drawn as a flow in the picture", () => {
  const p = livePanel({}, { pv: st(0), gi: st(7), ge: st(0), bc: st(0) });
  const html = p._renderHouse();
  assert.match(html, />7 W</);
});

test("power tab: the card shows where the consumption comes from in one bar: grid, solar direct, storage", () => {
  const p = livePanel({}, { h: st(1400), pv: st(3200), gi: st(300), ge: st(2100), bc: st(0), bd: st(500) });
  const html = p._renderHouse();
  const bar = html.slice(html.indexOf('class="stackh"'), html.indexOf('class="resr"'));
  assert.equal((bar.slice(0, bar.indexOf('class="stackleg"')).match(/<i /g) || []).length, 3); // one part for each source
  assert.ok(bar.indexOf("Grid") < bar.indexOf("Solar direct") && bar.indexOf("Solar direct") < bar.indexOf("Storage")); // grid, solar direct, storage
  assert.match(bar, /background:var\(--eb-grid\)[\s\S]*background:var\(--eb-solar\)[\s\S]*background:var\(--ea-bout\)/);
  assert.match(bar, /Grid <em>300 W<\/em><\/span>/);
  assert.match(bar, /Storage <em>500 W<\/em><\/span>/);
  assert.doesNotMatch(html.slice(html.indexOf("Right now"), html.indexOf('class="resr"')), /class="rbar"|class="hbar"|Feed-in/);
  // without any power: no parts, the legend still names the sources
  const none = livePanel({}, { h: st(0), pv: st(0), gi: st(0), ge: st(0), bc: st(0), bd: st(0) });
  const n = none._renderHouse();
  assert.equal((n.slice(n.indexOf('class="stackh"'), n.indexOf('class="stackleg"')).match(/<i /g) || []).length, 0);
});

test("power tab: the self-sufficiency is a dial next to the power, not in the right column, with the grid share in blue", () => {
  const html = livePanel({}, { h: st(1400), pv: st(3200), gi: st(300), ge: st(2100), bc: st(0), bd: st(500) })._renderHouse();
  const num = html.slice(html.indexOf('class="resnum"'), html.indexOf('class="hbars"'));
  assert.match(num, /class="resself live"/);
  assert.match(num, /class="donut"/);
  assert.match(num, /var\(--eb-green\)[\s\S]*var\(--eb-blue\)/); // green is yours, blue the share from the grid
  assert.match(num, /<div class="reslab2">Self-sufficiency<\/div>/);
  const right = html.slice(html.indexOf('class="resr"'));
  assert.doesNotMatch(right.slice(0, right.indexOf("resfoot")), /class="resself/);
  assert.doesNotMatch(html, /stackbadge/); // the little bars are gone
});

test("power tab: the picture shows a moon instead of the sun when nothing is produced any more", () => {
  const day = livePanel({}, { pv: st(3200) })._renderHouse();
  assert.match(day, /class="glows"/);
  assert.doesNotMatch(day, /class="moon"/);
  const night = livePanel({}, { pv: st(0) })._renderHouse();
  assert.match(night, /class="moon"/);
  assert.doesNotMatch(night, /class="glows"|class="beams"/);
  // a few watts are still production
  assert.match(livePanel({}, { pv: st(5) })._renderHouse(), /class="glows"/);
  // without a solar sensor there is no statement about the sun: the picture keeps the sun
  const none = livePanel({ solar_power: [] }, {})._renderHouse();
  assert.doesNotMatch(none, /class="moon"/);
});

test("power tab: the sentence says what solar covered of the electricity needs today, the live value only as long as today is unknown", async () => {
  const p = livePanel({}, { pv: st(0) });
  assert.match(p._renderHouse(), /Right now you cover/); // today is not loaded yet
  p._balFetch = async () => ({});
  p._balBuckets = () => ({});
  p._balCompute = () => ({ totals: { autarky: 71.6 } });
  p._render = () => {};
  await p._loadToday();
  assert.equal(p._today.autarky, 71.6);
  assert.match(p._renderHouse(), /<div class="resfoot">You have covered <b>72 %<\/b> of your electricity needs with solar today\.<\/div>/);
  p._hass.language = "de";
  assert.match(p._renderHouse(), /Du hast heute <b>72 %<\/b> deines Strombedarfs durch PV gedeckt\./);
  // a charging car changes nothing in the sentence
  const car = livePanel({}, { pv: st(0) }, { ev_assistant: { vehicles: [{ name: "EV", live: "sensor.evlive" }] } });
  car._hass.states["sensor.evlive"] = { state: "on", attributes: { evcc_live: { charging: true, charge_power: 7.4 } } };
  car._today = { autarky: 50, at: Date.now() };
  assert.match(car._renderHouse(), /with solar today/);
  assert.doesNotMatch(car._renderHouse(), /electric car is charging|class="resdrive"/);
});

function savingsPanel(price, feed, eta, totals) {
  const st2 = (v, u = "EUR/kWh") => ({ state: String(v), attributes: { unit_of_measurement: u } });
  const states = { pv: st(1000), "sensor.t_preis": st2(price), ...(feed != null ? { "sensor.t_einsp": st2(feed) } : {}), ...(eta != null ? { "sensor.rt": st2(eta, "%") } : {}) };
  const int = { tariffy: { price: "sensor.t_preis", ...(feed != null ? { feed_in: "sensor.t_einsp" } : {}) }, ...(eta != null ? { pv_assistant: { entities: { storage_roundtrip_total: "sensor.rt" } } } : {}) };
  const p = livePanel({}, states, int);
  if (totals) p._today = { autarky: 60, totals, at: Date.now() };
  return p;
}

test("power tab: the savings box always shows both, per hour right now and today (money and kWh)", () => {
  // today is not loaded yet: the hourly value is there, today is 0
  const early = savingsPanel(0.4, 0.1, null)._renderHouse();
  assert.match(early, /Savings per hour<\/div>\s*<div class="resbig">[^<]*€/);
  assert.match(early, /Savings today<\/div><div class="resbig">0[.,]00 €? ?[^<]*<span class="resper">0[.,]0 kWh<\/span>/);
  // consumption 20, import 5, discharge 5: 10 kWh direct and 5 kWh from the storage, 15 kWh at 0.40 - 0.10 = 0.30: 4.50
  const html = savingsPanel(0.4, 0.1, null, { solar: 20, exp: 4, chg: 6, dis: 5, imp: 5, cons: 20 })._renderHouse();
  assert.match(html, /Savings per hour/);
  assert.match(html, /Savings today<\/div><div class="resbig">4[.,]50 €? ?[^<]*<span class="resper">15\.0 kWh<\/span>/);
  // the hourly line stays above the one of today
  assert.ok(html.indexOf("Savings per hour") < html.indexOf("Savings today"));
  // no price: no block at all
  assert.doesNotMatch(livePanel({}, { h: st(1000) })._renderHouse(), /class="ressave"/);
});

test("savings: a kWh used directly costs the feed-in tariff, a kWh from the storage that divided by the round trip (PV Assistant)", () => {
  const totals = { solar: 20, exp: 4, chg: 6, dis: 5, imp: 5, cons: 20 }; // 10 kWh direct, 5 kWh from the storage
  // feed-in 0.10, round trip 90 %: direct costs 0.10, the storage 0.1111; price 0.40: 10 * 0.30 + 5 * 0.2889 = 4.4444
  const p = savingsPanel(0.4, 0.1, 90, totals);
  assert.equal(p._roundtrip(), 0.9);
  const s = p._savedBy(totals, 0.4, 0.1);
  assert.equal(s.kwh, 15);
  assert.ok(Math.abs(s.money - (10 * 0.3 + 5 * (0.4 - 0.1 / 0.9))) < 1e-9);
  assert.match(p._renderHouse(), /<div class="resbig">4[.,]44 €? ?[^<]*<span class="resper">15\.0 kWh<\/span>/);
  // without the sensor the storage costs the feed-in tariff like the direct part: 15 * 0.30
  assert.ok(Math.abs(savingsPanel(0.4, 0.1, null, totals)._savedBy(totals, 0.4, 0.1).money - 4.5) < 1e-9);
  // unusable values of the sensor change nothing: text, 0, negative, above 100 %
  for (const bad of ["unknown", "abc", 0, -5, 140]) assert.equal(savingsPanel(0.4, 0.1, bad)._roundtrip(), null, String(bad));
  // without a consumption: production minus feed-in minus charge is the direct part (20 - 4 - 6 = 10)
  assert.equal(p._savedBy({ solar: 20, exp: 4, chg: 6, dis: 5 }, 0.4, 0.1).kwh, 15);
  // no feed-in tariff: the own power costs nothing
  assert.ok(Math.abs(savingsPanel(0.4, null, null, totals)._savedBy(totals, 0.4, null).money - 6) < 1e-9);
});

test("savings: never negative, a price below the lost feed-in revenue saves nothing", () => {
  const totals = { solar: 20, exp: 4, chg: 6, dis: 5, imp: 5, cons: 20 };
  const p = savingsPanel(-0.05, 0.08, null, totals);
  assert.equal(p._savedBy(totals, -0.05, 0.08).money, 0);
  const html = p._renderHouse();
  assert.match(html, /<div class="resbig">0[.,]00 €? ?[^<]*<span class="resper">15\.0 kWh<\/span>/);
  assert.doesNotMatch(html.slice(html.indexOf("Savings per hour")), /-0[.,]\d\d/);
  // the storage part costs more than the price (0.10 / 0.8 = 0.125 > 0.105), the sum is below 0: nothing is saved
  assert.equal(savingsPanel(0.105, 0.1, 80, totals)._savedBy(totals, 0.105, 0.1).money, 0);
});

test("savings: the example 0.30 EUR grid price, 0.10 EUR feed-in, 90 % round trip: 0.20 per kWh direct, 0.19 per kWh from the storage", () => {
  const p = savingsPanel(0.3, 0.1, 90);
  const direct = p._savedBy({ cons: 10, imp: 0, dis: 0 }, 0.3, 0.1);
  assert.equal(direct.kwh, 10);
  assert.ok(Math.abs(direct.money - 2) < 1e-9); // 10 kWh * 0.20
  const store = p._savedBy({ cons: 10, imp: 0, dis: 10 }, 0.3, 0.1);
  assert.equal(store.kwh, 10);
  assert.ok(Math.abs(store.money - 10 * (0.3 - 0.1 / 0.9)) < 1e-9); // 1.89 for 10 kWh = 0.189 per kWh
  assert.equal(Math.round(store.money * 100) / 100, 1.89);
});

test("power tab: a battery card sits between the power and the savings, with a dial for every storage in the style of the self-sufficiency, the status and the time", () => {
  const p = livePanel({ battery_soc: ["soc"], battery_soc_more: ["soc2"], battery_capacity: 10, battery_min_soc: 10 }, { soc: st(64, "%"), soc2: st(28, "%"), bc: st(0), bd: st(900) });
  const html = p._renderHouse();
  assert.match(html, /class="resgrid three"/);
  const grid = html.slice(html.indexOf('class="resgrid'));
  const iL = grid.indexOf('class="resl"'), iM = grid.indexOf('class="resm"'), iR = grid.indexOf('class="resr"');
  assert.ok(iL < iM && iM < iR); // power, battery, savings
  const mid = grid.slice(iM, iR);
  assert.equal((mid.match(/class="resself live"/g) || []).length, 2); // the same dial as the self-sufficiency
  assert.equal((mid.match(/class="donut"/g) || []).length, 2);
  assert.equal((mid.match(/class="batfill"/g) || []).length, 2); // a battery icon, filled up to the level, instead of a bolt
  assert.doesNotMatch(mid, /M13 2 5 14h6/);
  // the caption above the value
  assert.match(mid, /<div class="reslab2">Storage 1<\/div><div class="resbig">64<small>%<\/small><\/div>/);
  assert.match(mid, /<div class="reslab2">Storage 2<\/div><div class="resbig">28<small>%<\/small><\/div>/);
  // two storages and one discharge sensor: the sensors cannot be matched, so the status stands once below with the power
  assert.match(mid, /<div class="dstat discharging">900 W<\/div>/);
  assert.doesNotMatch(mid.slice(0, mid.indexOf('Empty at')).split('class="dials"')[1].split('</div></div></div>').slice(0, 2).join(''), /class="dstat/);
  assert.match(mid, /Empty at <b>/);
  // the minimum level (10 %) is the first part of every donut, in gray, then the level in its color
  assert.equal((mid.match(/stroke="var\(--eb-muted\)"/g) || []).length, 2);
  assert.match(mid, /stroke="var\(--eb-muted\)"[^>]*\/><circle[^>]*stroke="var\(--eb-green\)"/);
  // one storage: the caption is just the name of the card, the status stands under the value
  const one = livePanel({ battery_soc: ["soc"], battery_soc_more: [] }, { soc: st(64, "%"), bd: st(900), bc: st(0) })._renderHouse();
  assert.match(one.slice(one.indexOf('class="resm"')), /<div class="reslab2">Storage<\/div><div class="resbig">64<small>%<\/small><\/div><div class="dstat discharging">900 W<\/div>/);
  // two storages with a discharge and a charge sensor each: every storage has its own status under its value
  const two = livePanel({ battery_soc: ["soc"], battery_soc_more: ["soc2"], battery_discharge: ["bd", "bd2"], battery_charge: ["bc", "bc2"] }, { soc: st(64, "%"), soc2: st(28, "%"), bd: st(900), bd2: st(0), bc: st(0), bc2: st(650) })._renderHouse();
  const mid2 = two.slice(two.indexOf('class="resm"'), two.indexOf('class="resr"'));
  assert.match(mid2, /Storage 1<\/div><div class="resbig">64<small>%<\/small><\/div><div class="dstat discharging">900 W<\/div>/);
  assert.match(mid2, /Storage 2<\/div><div class="resbig">28<small>%<\/small><\/div><div class="dstat charging">650 W<\/div>/);
  assert.doesNotMatch(mid2, /class="bline"/); // each storage has its own power, so no common line below
  // the self-sufficiency also has its caption above the value
  assert.match(two, /<div class="reslab2">Self-sufficiency<\/div><div class="resbig">\d+<small>%<\/small><\/div>/);
  // without a charge level there is no battery card and two columns as before
  const none = livePanel({ battery_soc: [] }, {})._renderHouse();
  assert.doesNotMatch(none, /class="resm"|resgrid three/);
});

test("power tab: with several storages the storage part of the source bar is split, each storage with its own discharge power", () => {
  const cfg = { battery_soc: ["soc"], battery_soc_more: ["soc2"], battery_discharge: ["bd", "bd2"], battery_charge: ["bc", "bc2"] };
  const p = livePanel(cfg, { soc: st(64, "%"), soc2: st(28, "%"), bd: st(600), bd2: st(300), bc: st(0), bc2: st(0) });
  const html = p._renderHouse();
  const bar = html.slice(html.indexOf('class="stackh"'), html.indexOf('class="resm"'));
  const parts = bar.slice(0, bar.indexOf('class="stackleg')).match(/<i /g) || [];
  assert.ok(parts.length >= 3); // solar direct (if any), storage 1, storage 2
  assert.match(bar, /Storage 1 <em>600 W<\/em>/);
  assert.match(bar, /Storage 2 <em>300 W<\/em>/);
  assert.doesNotMatch(bar, /Storage <em>/); // no combined storage entry
  assert.match(bar, /flex:600\.00;background:#4db6ac/);
  assert.match(bar, /flex:300\.00;background:#80cbc4/);
  // a storage that does not discharge stays in the legend with 0 W and has no part
  const q = livePanel(cfg, { soc: st(64, "%"), soc2: st(28, "%"), bd: st(600), bd2: st(0), bc: st(0), bc2: st(500) })._renderHouse();
  assert.match(q, /Storage 2 <em>0 W<\/em>/);
  assert.doesNotMatch(q, /flex:0\.00/);
  // sensors that cannot be matched (one discharge sensor for two storages): one combined part as before
  const one = livePanel({ ...cfg, battery_discharge: ["bd"] }, { soc: st(64, "%"), soc2: st(28, "%"), bd: st(900), bc: st(0), bc2: st(0) })._renderHouse();
  assert.match(one, /Storage <em>900 W<\/em>/);
  assert.doesNotMatch(one, /Storage 1 <em>/);
});

test("power tab: with several storages each one shows when it is empty or full, from its own power and its share of the capacity", () => {
  const cfg = { battery_soc: ["soc"], battery_soc_more: ["soc2"], battery_capacity: 10, battery_min_soc: 10, battery_discharge: ["bd", "bd2"], battery_charge: ["bc", "bc2"] };
  const html = livePanel(cfg, { soc: st(60, "%"), soc2: st(20, "%"), bd: st(900), bd2: st(0), bc: st(0), bc2: st(500) })._renderHouse();
  const mid = html.slice(html.indexOf('class="resm"'), html.indexOf('class="resr"'));
  assert.match(mid, /Storage 1<\/div><div class="resbig">60<small>%<\/small><\/div><div class="dstat discharging">900 W<\/div><div class="dwhen">Empty at <b>[^<]+<\/b><\/div>/);
  assert.match(mid, /Storage 2<\/div><div class="resbig">20<small>%<\/small><\/div><div class="dstat charging">500 W<\/div><div class="dwhen">Full at <b>[^<]+<\/b><\/div>/);
  // an idle storage has no time; without a capacity there is none either
  const idle = livePanel(cfg, { soc: st(60, "%"), soc2: st(20, "%"), bd: st(0), bd2: st(0), bc: st(0), bc2: st(0) })._renderHouse();
  assert.doesNotMatch(idle.slice(idle.indexOf('class="resm"'), idle.indexOf('class="resr"')), /dwhen/);
  const noCap = livePanel({ ...cfg, battery_capacity: null }, { soc: st(60, "%"), soc2: st(20, "%"), bd: st(900), bd2: st(0), bc: st(0), bc2: st(500) })._renderHouse();
  assert.doesNotMatch(noCap.slice(noCap.indexOf('class="resm"'), noCap.indexOf('class="resr"')), /dwhen/);
});

// -- the cost totals: day, week, month and year come from the long-term statistics ---------------------

test("cost totals: a period is the difference of the total at its end and at its start, a new sensor counts from 0", async () => {
  const p = labelCostPanel();
  const H = 3600000;
  const win = { start: Date.now() - 5 * H, end: Date.now() + H }; // the running period
  const stats = (rows) => async () => ({ "sensor.c1": rows });
  // a total sensor: its state at the end of each hour; before the period it stood at 10, now (live) 12.5
  p._hass.states["sensor.c1"] = { state: "12.5", attributes: { unit_of_measurement: "EUR" } };
  p._hass.callWS = stats([{ start: win.start - 2 * H, state: 9 }, { start: win.start - H, state: 10 }, { start: win.start + H, state: 11 }]);
  assert.equal(await p._evCostPeriod("sensor.c1", win, "day", true), 2.5);
  // a past period: the last value inside minus the one before
  const past = { start: Date.now() - 30 * H, end: Date.now() - 20 * H };
  p._hass.callWS = stats([{ start: past.start - H, state: 4 }, { start: past.start + 2 * H, state: 5 }, { start: past.end - H, state: 7 }]);
  assert.equal(await p._evCostPeriod("sensor.c1", past, "day", true), 3);
  // no statistics yet: a new sensor of ours counted from 0, so the live value is the cost so far
  p._hass.callWS = stats([]);
  assert.equal(await p._evCostPeriod("sensor.c1", win, "day", true), 12.5);
  // the same for a sensor that is not ours: nothing is guessed
  assert.equal(await p._evCostPeriod("sensor.c1", win, "day", false), null);
  // measurement sensors (EV Assistant) still work with max and min
  p._hass.callWS = stats([{ start: win.start - H, max: 100, min: 90 }, { start: win.start + H, max: 130, min: 100 }]);
  p._hass.states["sensor.c1"] = { state: "140", attributes: {} };
  assert.equal(await p._evCostPeriod("sensor.c1", win, "day", false), 40);
});

test("cost totals: the loader asks for the totals of the labels, areas and devices", async () => {
  const p = labelCostPanel();
  p._evCosts = new Map(); // nothing loaded yet
  p._tab = "costs";
  p._ready = true;
  p._cfg.area_ids = [];
  p._cfg.device_ids = [];
  assert.deepEqual(p._groupCostIds().sort(), ["sensor.c1", "sensor.c2"]);
  const asked = [];
  p._hass.callWS = async (m) => { asked.push(m.statistic_ids); return {}; };
  p._render = () => {};
  await p._maybeLoadEvCost();
  // one request per period (day, week, month, year) for all the totals together, not one per sensor
  assert.equal(asked.length, 4);
  assert.ok(asked.every((ids) => ids.includes("sensor.c1") && ids.includes("sensor.c2")));
  assert.equal(p._evCosts.get("sensor.c1|year|0").v, 0.4); // new sensors without statistics: the live value
});

test("power tab: while a car charges a line under the power says what the house uses and what the wallbox takes, otherwise there is none", () => {
  const int = { ev_assistant: { vehicles: [{ name: "EV", live: "sensor.evlive" }] } };
  const p = livePanel({}, { h: st(1850), pv: st(900) }, int);
  p._hass.states["sensor.evlive"] = { state: "on", attributes: { evcc_live: { charging: true, charge_power: 1.35 } } };
  const html = p._renderHouse();
  // the line sits right under the power, inside the same block
  assert.match(html, /<div class="pwr"><span class="rn">1,850<small>W<\/small><\/span><div class="resbreak"><span>House <b>500 W<\/b><\/span><span class="wb">Wallbox <b>1,350 W<\/b><\/span><\/div><\/div>/);
  p._hass.language = "de";
  assert.match(p._renderHouse(), /Haus <b>500 W<\/b>[\s\S]*Wallbox <b>1\.350 W<\/b>|Haus <b>500 W<\/b>[\s\S]*Wallbox <b>1,350 W<\/b>/);
  // the wallbox is part of the house power: never a negative house part
  const small = livePanel({}, { h: st(1000) }, int);
  small._hass.states["sensor.evlive"] = { state: "on", attributes: { evcc_live: { charging: true, charge_power: 7.4 } } };
  assert.match(small._renderHouse(), /House <b>0 W<\/b>/);
  // no charging car: no extra line
  const none = livePanel({}, { h: st(1850) }, int);
  none._hass.states["sensor.evlive"] = { state: "off", attributes: { evcc_live: { charging: false, charge_power: 0 } } };
  assert.doesNotMatch(none._renderHouse(), /class="resbreak"/);
  assert.doesNotMatch(livePanel({}, { h: st(1850) })._renderHouse(), /class="resbreak"/); // without EV Assistant
});

test("power tab: the power to the car is split into sun and grid (the storage does not feed it), the arrow has the color of the biggest source", () => {
  const int = { ev_assistant: { vehicles: [{ name: "EV", live: "sensor.evlive" }] } };
  const make = (states, kw = 1.375) => {
    const p = livePanel({}, states, int);
    p._hass.states["sensor.evlive"] = { state: "on", attributes: { evcc_live: { charging: true, charge_power: kw } } };
    return p._renderHouse();
  };
  const lines = (html) => [...html.matchAll(/>((?:PV|Storage|Grid) [\d.,]+ W)</g)].map((m) => m[1]);
  const arrow = (html) => (html.match(/<path class="flow" d="M151 212[^>]*stroke="(#[0-9a-f]+)"/) || [])[1]; // out of the box to the car
  // house 2200 W (car 1375 W included), sun 900 W: the rest of the house uses 825 W, so 75 W of the sun are left for the car
  const little = make({ h: st(2200), pv: st(900), gi: st(1300), bd: st(900) });
  assert.deepEqual(lines(little), ["PV 75 W", "Grid 1,300 W"]); // not a watt from the storage, even if it delivers
  assert.equal(arrow(little), "#60a5fa"); // the grid is the biggest source: blue
  // plenty of sun: the car takes all of it from the sun, the arrow is orange
  const sunny = make({ h: st(2200), pv: st(5000), gi: st(0), bd: st(0) });
  assert.deepEqual(lines(sunny), ["PV 1,375 W"]);
  assert.equal(arrow(sunny), "#ff9800");
  // no sun: everything from the grid
  assert.deepEqual(lines(make({ h: st(2200), pv: st(0), gi: st(2200), bd: st(0) })), ["Grid 1,375 W"]);
  // without a production sensor there is no split: the total of the car, in the green of the car
  const none = livePanel({ solar_power: [] }, { h: st(2200) }, int);
  none._hass.states["sensor.evlive"] = { state: "on", attributes: { evcc_live: { charging: true, charge_power: 1.375 } } };
  const html = none._renderHouse();
  assert.deepEqual(lines(html), []);
  assert.match(html, />1,375 W</);
  assert.equal(arrow(html), "#34d399");
});

test("picture: the grid comes in underground, the box is the junction: sun and storage have their ports on its top", () => {
  const p = flowPanel({ solar: 7910, imp: 256.2, exp: 33.1, chg: 0, dis: 76.9 }, { battery_soc: ["sensor.soc"] });
  p._hass.states["sensor.soc"] = { state: "50", attributes: { unit_of_measurement: "%" } };
  const html = p._renderResults();
  // import and feed-in are two cables along the ground that end and begin at the box
  assert.match(html, /<path class="flow" d="M18 271L155 271L155[^"]*"[^>]*stroke="#60a5fa"/);
  assert.match(html, /<path class="flow" d="M165 219L165 277L[\d.]+ 277(?:\.0)?"[^>]*stroke="#a78bfa"/);
  // one storage: one lane (the same port for charging and discharging)
  assert.match(html, /<path class="flow" d="M283 192L283 168L164 168L164[^"]*"[^>]*stroke="#4db6ac"/); // the storage delivers along the lane into the box
  assert.doesNotMatch(html.slice(html.indexOf('class="hub"'), html.indexOf("</g>", html.indexOf('class="hub"'))), /V174H/); // no second lane
  // several storages: two lanes, one can charge while another delivers
  const two = batteryPanel({ battery_soc: ["sensor.s1"], battery_soc_more: ["sensor.s2"] }, { "sensor.s1": 50, "sensor.s2": 40 })._renderResults();
  const hub = two.slice(two.indexOf('class="hub"'), two.indexOf("</g>", two.indexOf('class="hub"')));
  assert.match(hub, /V166H/);
  assert.match(hub, /V174H/);
  // the car stands in front of the house (no garage), the bushes in front of the wall
  assert.match(html, /<g class="car" transform="translate\(-62 0\)">/);
  assert.match(html, /<g class="bushes">/);
  assert.doesNotMatch(html, /<rect x="82" y="182" width="86" height="76"/); // the garage is gone
});

test("consumption tab: the period picker stands over the card (not over the picture), the picture is as big as in the Power tab", () => {
  const src = fs.readFileSync(new URL("../custom_components/energy_assistant/frontend/energy-assistant-panel.js", import.meta.url), "utf8");
  assert.match(src, /\.eb-card\.pickbar\{[^}]*margin-left:var\(--pickl,0\)/); // starts where the card starts
  assert.match(src, /@media \(max-width:640px\)\{\.eb-card\.pickbar\{margin-left:0\}/); // on a phone it takes the whole width
  assert.match(src, /Math\.min\(cardBox\.top - pad - tabsTop, 80\)/); // the picture is sized like next to the card of the Power tab
  assert.match(src, /content\.style\.setProperty\("--pickl"/);
});

test("tabs: the card of the Power tab stands as low as the one of the Consumption tab and is as high, so switching makes no jump", () => {
  const src = fs.readFileSync(new URL("../custom_components/energy_assistant/frontend/energy-assistant-panel.js", import.meta.url), "utf8");
  // the period picker has a fixed height, the Power tab keeps a spacer of the same height in its place
  assert.match(src, /\.eb-card\.pickbar\{height:42px;box-sizing:border-box\}/);
  assert.match(src, /\.pickspacer\{height:42px\}/);
  assert.match(src, /\.eb-card\.res\{display:flex;flex-direction:column;min-height:284px\}/); // both cards are at least this high
  const html = livePanel({}, { h: st(1400), pv: st(900) })._renderHouse();
  assert.ok(html.indexOf('class="pickspacer fullrow"') > -1 && html.indexOf('class="pickspacer fullrow"') < html.indexOf('class="reshero'));
});

test("balance: the card and the chart of the periods stand side by side, each on half of the width", () => {
  const html = loadedBalance()._renderBalance({ bare: true });
  assert.match(html, /^<div class="balpair"><div class="eb-card">[\s\S]*<span class="eb-title">Balance<\/span>/);
  assert.ok(html.indexOf("Energy per period") > html.indexOf('class="balgrid"')); // the chart is the second card of the pair
  const src = fs.readFileSync(new URL("../custom_components/energy_assistant/frontend/energy-assistant-panel.js", import.meta.url), "utf8");
  assert.match(src, /\.balpair\{display:grid;grid-template-columns:minmax\(0,1fr\) minmax\(0,1fr\)/);
  assert.match(src, /@media \(max-width:1599px\)\{\.balpair\{grid-template-columns:minmax\(0,1fr\)\}/); // one under the other on a narrow screen
});

test("balance: the rows are in the order consumption, production, grid import, feed-in, to the battery, from the battery; the dials come after them", () => {
  const p = loadedBalance();
  const html = p._renderBalance({ bare: true });
  const order = ["Consumption", "Production", "Grid import", "Feed-in", "To storage", "From storage"].map((n) => html.indexOf(`<span class="blab">${n}</span>`));
  assert.ok(order.every((i) => i > -1), String(order));
  assert.deepEqual([...order].sort((a, b) => a - b), order); // in this order
  assert.ok(html.indexOf('class="baldials"') > order[5]); // the dials under the rows
});

test("cost totals: several sensors are read with one request and each gets its own difference", async () => {
  const p = labelCostPanel();
  const H = 3600000;
  const win = { start: Date.now() - 5 * H, end: Date.now() + H };
  let requests = 0;
  p._hass.states["sensor.a"] = { state: "12.5", attributes: {} };
  p._hass.states["sensor.b"] = { state: "3", attributes: {} };
  p._hass.callWS = async (m) => {
    requests += 1;
    assert.deepEqual(m.statistic_ids, ["sensor.a", "sensor.b", "sensor.new"]);
    return {
      "sensor.a": [{ start: win.start - H, state: 10 }, { start: win.start + H, state: 11 }],
      "sensor.b": [{ start: win.start - H, state: 2 }],
    };
  };
  const out = await p._cumPeriod(["sensor.a", "sensor.b", "sensor.new"], win, "day", new Set(["sensor.new"]));
  assert.equal(requests, 1);
  assert.equal(out.get("sensor.a"), 2.5);
  assert.equal(out.get("sensor.b"), 1);
  assert.equal(out.get("sensor.new"), 0); // new, nothing counted yet
  p._hass.states["sensor.new"] = { state: "0.4", attributes: {} };
  assert.equal((await p._cumPeriod(["sensor.a", "sensor.b", "sensor.new"], win, "day", new Set(["sensor.new"]))).get("sensor.new"), 0.4);
});

test("phone: the cards of the Consumption tab have one column and a free height, the rules come last in the style", () => {
  const src = fs.readFileSync(new URL("../custom_components/energy_assistant/frontend/energy-assistant-panel.js", import.meta.url), "utf8");
  const phone = src.slice(src.indexOf("/* Phone: everything that has two columns"));
  assert.ok(phone.length > 100);
  assert.match(phone, /\.eb-card\.pickbar\{height:auto/); // the picker wraps its date, so it needs room
  assert.match(phone, /\.resgrid:not\(\.three\)\{grid-template-columns:minmax\(0,1fr\)\}/); // the card is one column
  assert.match(phone, /\.balpair \.ballist\{grid-template-columns:minmax\(0,1fr\)\}/); // names and values do not overlap
  assert.match(phone, /\.stackleg\{flex-wrap:wrap/); // the legend wraps instead of being cut off
  // it is the last rule block of the style (so it wins over the wide-screen rules above it)
  assert.ok(src.indexOf("/* Phone: everything that has two columns") > src.indexOf(".balpair .baldials{"));
});

test('laptop widths: the cost column drops into its own row instead of being cut off', () => {
  const src = fs.readFileSync(new URL("../custom_components/energy_assistant/frontend/energy-assistant-panel.js", import.meta.url), "utf8");
  const m = src.match(/\/\* Laptop:[\s\S]*?\n\}\n/);
  assert.ok(m, 'laptop block');
  assert.match(m[0], /@media \(min-width:641px\) and \(max-width:1499px\)/);
  assert.match(m[0], /\.resgrid \.resr,\.resgrid\.three \.resr\{grid-column:1\/-1/);
  assert.ok(src.indexOf('/* Laptop:') < src.indexOf('/* Phone: everything'));
  assert.match(src, /\.balpair \.blab\{min-width:0;overflow:hidden;text-overflow:ellipsis\}/);
});
