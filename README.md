# District Heating Insights

[![HACS Validation](https://github.com/DKAnord/district-heating-insights-card/actions/workflows/validate.yml/badge.svg)](https://github.com/DKAnord/district-heating-insights-card/actions/workflows/validate.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Home Assistant 2027.1+](https://img.shields.io/badge/Home%20Assistant-2027.1%2B-41BDF5.svg)](https://www.home-assistant.io/)

A zero-backend Lovelace card for **Home Assistant 2027.1+** that turns your native **Energy → Heat** dashboard data into homeowner-friendly heating analytics — heat loss (`W/K`), weather-normalized efficiency, year-over-year monthly comparison, annual cost estimate, fixed fees, and supply/return (`ΔT`) diagnostics.

Works with any heat meter wired into Home Assistant's Energy Dashboard: `wmbusmeters` (Kamstrup, Landis+Gyr, Diehl, Itron), `landisgyr_heat_meter`, ESPHome infrared optical readers, utility integrations, or manual statistic IDs.

| Light Theme | Dark Theme |
| :---: | :---: |
| ![District Heating Insights Light Theme](docs/screenshot-light.png) | ![District Heating Insights Dark Theme](docs/screenshot-dark.png) |

## What You Get
- **Automatic Energy Dashboard discovery:** reads `resource: "heat"` meters, variable cost statistics, and annualized `day`/`week`/`month`/`quarter`/`year` fixed fees directly from Home Assistant `2027.1+`.
- **Insights & Trends panel:** plain-language narrative cards covering weather sensitivity (`+{X} kWh/day per °C colder` + implied daily cost), expected-vs-actual latest day check with unusual-spike alerts, year-round summer hot-water baseline, **Daily Rhythm** (`24h` peak vs overnight floor when hourly history exists), **Return Temp & Cooling** (YTD/12-mo average + distance to target/limit), multi-year **`kWh/HDD`** year pills, optional **Building Intensity** (`kWh/m²/yr` & `W/(m²·K)`), and calm adaptive setup suggestions when obvious data (like outdoor temperature history or cost sensors) is missing.
- **Interactive charts & popovers:** piecewise hockey-stick Heat Signature curve, 30-day trend with daily average, outdoor markers, optional expected-usage dots, daily volume (`m³`) tooltips, an adaptive **`24h Rhythm`** tab (auto-hidden for daily-only meters), clamped floating popovers, and tap-to-inspect KPIs opening Home Assistant's native `more-info` dialog.
- **Multi-unit & imperial ready:** auto-detects `kWh`, `MWh`, `GJ`, `MJ`, `therm`, `MMBtu`, `°C` / `°F`, and `m²` / `ft²` from Home Assistant.
- **Local-first outdoor temperature discovery:** defaults to **`local_only`** (zero outbound requests). Optionally switch to **`auto`** or **`location_only`** in the visual editor to fill gaps with Open-Meteo using `~1 km` rounded coordinates.
- **Smart pipe-sensor discovery:** automatically finds supply (`T1`), return (`T2`), temperature drop (`ΔT`), volume/flow, and power sensors from the same meter device or prefix (EN / DA / DE / NL / SV).
- **Native visual editor & 5 languages:** auto-upgrades to Home Assistant's native `<ha-form>` entity pickers in live HA (with a clean accessible fallback editor), localized in **English, Dansk, Deutsch, Nederlands, and Svenska**.

## Prerequisites
1. **Home Assistant `2027.1.0` or newer.**
2. At least one district heating meter configured under **Settings → Dashboards → Energy → Heat** (with optional variable price sensor and fixed costs).
   - *Newly added meters need 1–2 hours for Home Assistant's Recorder long-term history to populate.*

## Installation

### Option 1: HACS (Recommended)
1. Open **HACS** in Home Assistant.
2. Search for **District Heating Insights** (or add `https://github.com/DKAnord/district-heating-insights-card` as a custom **Dashboard** repository).
3. Select **Download**, then reload your browser.

### Option 2: Manual Installation
1. Download `district-heating-insights-card.js` from the latest GitHub Release.
2. Copy it to `/config/www/district-heating-insights-card.js`.
3. Add `/local/district-heating-insights-card.js` as a **JavaScript Module** under **Settings → Dashboards → Resources**.

### Add to a Dashboard
1. Edit your dashboard → **Add card** → search for **District Heating Insights**.
2. Zero entity wiring is needed when your meter is already added under **Energy → Heat**.
3. Open the visual editor only if you want to enable Open-Meteo outdoor fallback, set return-temperature target/limit badges, or override sensors manually.

## Configuration Options

All options are configurable in the visual editor or YAML:

| Option | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `title` | string | localized | Custom card title. |
| `language` | string | `"auto"` | `"auto"`, `"en"`, `"da"`, `"de"`, `"nl"`, `"sv"`. |
| `display_unit` | string | `"auto"` | `"auto"`, `"kWh"`, `"MWh"`, `"GJ"`, `"MJ"`, `"therm"`. |
| `hdd_base_temp` | number | `17` (`°C`) / `63` (`°F`) | Outdoor threshold where space heating starts (commonly `15–18 °C` or `60–65 °F`). |
| `heated_area` | number | unset | Optional heated floor area (`m²` or `ft²`) to show annual building intensity and `W/(m²·K)` in Insights & Trends. |
| `compact` | boolean | `false` | When `true`, collapses the **Insights & Trends** section into an expandable header by default. |
| `outdoor_temp_mode` | string | `"local_only"` | `"local_only"` (offline, no external calls), `"auto"` (local LTS → Open-Meteo fallback/gap-fill → approximate local → live `weather.*`), or `"location_only"` (Open-Meteo via HA location). |
| `outdoor_temp_entity` | string | auto | Optional `sensor.*` with Recorder long-term `mean` history. |
| `location_entity` | string | `zone.home` | Optional `zone.*` or `weather.*` used when Open-Meteo is enabled (moving `person.*` / `device_tracker.*` entities are intentionally ignored). |
| `supply_temp_entity` | string | auto | Optional supply / forward temperature (`T1`). |
| `return_temp_entity` | string | auto | Optional return temperature (`T2`). |
| `cooling_entity` | string | auto | Optional temperature drop (`ΔT`) sensor (computed as `T1 - T2` when omitted). |
| `volume_entity` | string | auto | Optional flow or daily volume sensor. |
| `power_entity` | string | auto | Optional thermal power sensor. |
| `return_temp_target` | number | unset | Optimal return temperature threshold (shows **Optimal** badge when `≤ target`). |
| `return_temp_limit` | number | unset | High return temperature limit (shows **High return** badge when `> limit`). |
| `min_cooling_dt` | number | unset | Minimum desired `ΔT` cooling drop. |
| `statistic_id` | string | unset | Manual energy statistic ID override (from **Developer Tools → Statistics**). |
| `cost_statistic_id` | string | unset | Manual variable cost statistic ID override. |

### Minimal YAML Example
```yaml
type: custom:district-heating-insights-card
outdoor_temp_mode: local_only
return_temp_target: 30
return_temp_limit: 40
```

## Plain-English Glossary
- **Heat loss (`W/K`):** Estimated energy lost by your building per degree of indoor/outdoor temperature difference. Lower values mean better insulation. Needs `≥ 10` cool days, `≥ 4 °C` (`7 °F`) outdoor spread, and `R² ≥ 35%`.
- **Weather-normalized (`kWh/HDD`):** Heating energy per **Heating Degree Day** (`max(0, base_temp - outdoor_temp)`), allowing fair comparisons between colder and milder 30-day periods.
- **Hot-water baseline:** Typical daily heat used during warm days when space heating is off (primarily domestic hot water and pipe losses).
- **Temperature drop (`ΔT`):** Difference between supply (`T1`) and return (`T2`) pipe temperatures. A larger drop means your radiators/floor heating extracted more heat efficiently.
- **12-mo estimate:** Uses the last 12 complete months (or scales partial spans using implied unit cost and clearly labels partial estimates).

## Privacy & Open-Meteo Notice
- **Default (`local_only`):** Zero external network requests are made. Everything stays inside your Home Assistant browser session.
- **Optional Open-Meteo (`auto` or `location_only`):**
  - Sends only coordinates **rounded to 2 decimals (~1 km)**, date range, and timezone with `referrerPolicy: "no-referrer"` and `credentials: "omit"` (never sends your Home Assistant URL or raw coordinates).
  - Never fires inside the card-picker preview.
  - **Attribution:** Weather data by [Open-Meteo.com](https://open-meteo.com/) ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), adapted for daily heating degree days and heat-loss analytics).
  - **License terms:** Open-Meteo's free public API tier is for **non-commercial use**. Commercial deployments should use a paid Open-Meteo plan or self-host Open-Meteo.
  - **Strict CSP:** If you enforce a custom `Content-Security-Policy`, allow `connect-src https://archive-api.open-meteo.com https://api.open-meteo.com` when enabling Open-Meteo.

## Troubleshooting
- **"No heat source configured yet":** Add your heat meter under **Settings → Dashboards → Energy → Heat** and wait 1–2 hours for Recorder history to build.
- **"Collecting cool days (X/10)":** Normal during mild weather or right after setup. The card shows the 30-day trend tab by default until a reliable heat-loss fit is available.
- **No outdoor temperature curve in `local_only` mode:** Select a local outdoor sensor with long-term statistics (`mean`) or switch **Outdoor temperature source** to `Auto` to opt into Open-Meteo.
- **Issues & feature requests:** [GitHub Issues](https://github.com/DKAnord/district-heating-insights-card/issues)

## Development & Tests
```bash
node --check district-heating-insights-card.js
node tests/card.test.mjs
node tests/browser_qa.mjs
```

## License
[MIT](LICENSE)
