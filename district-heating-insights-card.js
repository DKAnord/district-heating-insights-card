/* District Heating Insights Card
 * Zero-backend Home Assistant 2027.1+ Lovelace card that auto-discovers `resource: "heat"`
 * sources and `fixed_costs` from `energy/get_prefs`, reads Recorder Long-Term Statistics,
 * and renders Energy Signature (W/K), weather-normalized efficiency (kWh/HDD), YoY monthly
 * consumption, annual forecast, and supply/return/ΔT hydronic diagnostics.
 * Privacy-first: defaults to `local_only` (opt-in Open-Meteo with CC BY 4.0 attribution).
 */
(() => {
  const CARD_TAG = "district-heating-insights-card";
  const EDITOR_TAG = "district-heating-insights-card-editor";
  const VERSION = "0.4.0";
  const DOCS_URL = "https://github.com/DKAnord/district-heating-insights-card";
  const CACHE_TTL_MS = 5 * 60 * 1000;
  const OPEN_METEO_CACHE_TTL_MS = 6 * 3600 * 1000;
  const OPEN_METEO_FAIL_TTL_MS = 30 * 60 * 1000;
  const OPEN_METEO_MAX_CACHE_ENTRIES = 6;
  const OPEN_METEO_MAX_ROWS = 1200;
  const OPEN_METEO_TIMEOUT_MS = 7000;
  const OPEN_METEO_PREFIX = "dhi_om_v2:";
  const OPEN_METEO_CACHE = new Map();
  const OPEN_METEO_FAIL_CACHE = new Map();
  const OPEN_METEO_INFLIGHT = new Map();
  const WS_BACKOFF_BASE_MS = 30 * 1000;
  const WS_BACKOFF_MAX_MS = 5 * 60 * 1000;
  const DEFAULT_HDD_BASE = 17;
  const DEFAULT_CONFIG = Object.freeze({
    language: "auto",
    display_unit: "auto",
    outdoor_temp_mode: "local_only",
  });
  const PERIOD_FACTOR = Object.freeze({
    day: 365,
    week: 52,
    month: 12,
    quarter: 4,
    year: 1,
  });
  // Display conversion factors relative to kWh
  const UNIT_FACTOR = Object.freeze({
    Wh: 1000,
    kWh: 1,
    MWh: 0.001,
    MJ: 3.6,
    GJ: 0.0036,
    therm: 0.034121416,
    MMBtu: 0.003412142,
  });
  const ENERGY_TO_KWH = Object.freeze({
    Wh: 0.001,
    kWh: 1,
    MWh: 1000,
    MJ: 1 / 3.6,
    GJ: 1000 / 3.6,
    therm: 29.307107,
    MMBtu: 293.07107,
  });
  const DISPLAY_UNITS = ["kWh", "MWh", "GJ", "MJ", "therm"];
  const SUPPORTED_LANGS = ["en", "da", "de", "nl", "sv"];
  const OUTDOOR_MODES = ["local_only", "auto", "location_only"];
  const ALLOWED_EDITOR_KEYS = new Set([
    "title", "language", "display_unit", "hdd_base_temp",
    "outdoor_temp_mode", "location_entity", "outdoor_temp_entity",
    "supply_temp_entity", "return_temp_entity", "cooling_entity",
    "volume_entity", "power_entity", "return_temp_target",
    "return_temp_limit", "min_cooling_dt", "heated_area", "compact",
    "statistic_id", "cost_statistic_id",
  ]);
  const WEATHER_PLATFORMS = new Set([
    "netatmo", "ecowitt", "ambient_station", "weatherflow",
    "openweathermap", "met", "dmi", "smhi", "dwd_weather",
    "knmi", "pirateweather", "accuweather", "tomorrowio",
    "buienradar", "fmi", "imgw_pib", "environment_canada",
    "open_meteo", "meteomatics", "yr",
  ]);
  // Exclude indoor rooms (EN/DA/DE/NL/SV/NO/FI/PL/FR), hardware, base stations, derived weather metrics, and pipe/meter sensors.
  const HARD_EXCLUDE_RE = /\b(indoor|inside|interior|inde|indetemp\w*|indetemperatur|innen|binnen|inomhus|room|living|stue|alrum|bedroom|sovev\w*|kitchen|kokken|bath|bad|office|kontor|hall|gang|basement|kaelder|cellar|nursery|kids|bornev\w*|dining|spisestue|toilet|wc|wardrobe|closet|pantry|fridge|freezer|koleskab|oven|sauna|pool|spa|hot tub|aquarium|soil|jord|greenhouse|drivhus|bryggers|entre|wohnzimmer|schlafzimmer|kinderzimmer|keller|badezimmer|kuche|buro|flur|esszimmer|dachgeschoss|wohnung|woonkamer|slaapkamer|keuken|badkamer|zolder|kelder|hal|vardagsrum|sovrum|kok|badrum|kallare|olohuone|makuuhuone|keittio|salon|chambre|cuisine|main module|basestation|base station|indoor module|console|gateway|wh31|hub|dew ?point|dugpunkt|taupunkt|dauwpunt|daggpunkt|feels like|apparent|wind ?chill|heat index|wet ?bulb|min temp\w*|max temp\w*|high temp\w*|low temp\w*|forecast high|forecast low|grill|bbq|smoker|water tank|buffer tank|heat exchanger|supply air|return air|intake air|exhaust air|processor|cpu|core \d+|package id|acpitz|soc|gpu|nvme|disk|ssd|hdd|battery|batteri|charger|ladestander|evse|wallbox|inverter|internal|intern|board|pcb|chip|pixel\w*|iphone|ipad|galaxy|phone|telefon|tablet|router|nas|server|proxmox|pve|rpi|raspberry|ups|psu|amplifier|printer|ai temp|device temp|system monitor|return temp\w*|forward temp\w*|supply temp\w*|flow temp\w*|inlet|outlet|frem|retur|vorlauf\w*|rucklauf\w*|aanvoer\w*|framled\w*|water temp\w*|vandtemp\w*|hot water|dhw|varmtvand|pipe|ror|radiator|floor heat|gulvvarme|thermostat|trv|compressor|evaporator|condenser|exhaust|afkast|indblaes\w*|max ambient|min ambient|max water|min water|meter temp|kamstrup|multical|landis|wmbus)\b/;
  const STRONG_OUTDOOR_RE = /\b(outdoor\w*|outside\w*|exterior\w*|exterieure?|udetemp\w*|udendors\w*|utendors\w*|udenfor|ude temp\w*|udesensor\w*|udefoler\w*|aussen\w*|ausen\w*|buiten\w*|ute temp\w*|utetemp\w*|utegivare\w*|utomhus\w*|ulkolampotila\w*|zewnetrzn\w*|temp zewn|esterna|weather station)\b/;
  const OUTDOOR_PLACE_RE = /\b(garden\w*|garten\w*|have\w*|tuin\w*|tradgard\w*|terrace\w*|terrasse\w*|patio|balcony|balkon\w*|altan\w*|porch|veranda|driveway|indkorsel|facade|nordvaeg|north wall|nordside|uteplats|roof|tag|yard|courtyard|gaardsplads|front door|backyard|baghave|forhave)\b/;
  const APPROX_CUE_RE = /\b(car|bil|auto|kfz|voertuig|fahrzeug|pkw|wagen|ev|bev|phev|vehicle|tesla|mg|mg4|mg zs|vw|volkswagen|id3|id4|skoda|enyaq|audi|bmw|mercedes|volvo|polestar|hyundai|kia|ioniq|nissan|leaf|renault|peugeot|ford|toyota|byd|xpeng|quickey|smartcar|saic|ovms|garage|shed|skur|schuppen|gartenhaus|schuur|tuinhuis|friggebod|udestue|conservatory|sunroom|wintergarten|orangeri|serre|attic|loft|crawlspace|krybekaelder|carport)\b/;
  const APPROX_PLACE_RE = /\b(udestue|conservatory|sunroom|wintergarten|orangeri|serre|garage|shed|skur|schuppen|gartenhaus|schuur|tuinhuis|friggebod|carport|attic|loft|crawlspace|krybekaelder)\b/;
  const GENERIC_STEM_TOKENS = new Set([
    "heat", "district", "energy", "meter", "varme", "fjernvarme",
    "warmte", "fernwarme", "fjarrvarme", "main", "home", "total",
    "boiler", "sensor", "heating", "thermal", "house", "huis", "haus",
    "huset", "vand", "wasser", "vatten", "forbrug", "verbrauch",
    "verbruik", "maler", "matare", "zahler", "keller",
  ]);
  const HOME_WORDS_RE = /\b(home|hjem|zuhause|thuis|hem|dom)\b/;

  const I18N = {
    en: {
      title: "District Heating Insights",
      subtitle_native: "HA Energy Heat · local-first analytics",
      subtitle_manual: "Manual statistic mode",
      refresh: "Refresh",
      loading: "Loading heat statistics…",
      retry: "Retry",
      no_heat_title: "No heat source configured yet",
      no_heat_body: "Add a district heating meter under Settings → Dashboards → Energy → Heat, or enter a manual statistic ID in the card editor. Newly added meters need 1–2 hours for long-term history to appear.",
      legacy_ha_title: "Home Assistant 2027.1+ required for auto-discovery",
      legacy_ha_body: "Your Home Assistant instance does not expose native Heat energy sources yet. You can still use this card by entering a statistic ID from Developer Tools → Statistics in the card editor.",
      open_energy_cfg: "Energy settings",
      open_heat_tab: "HA Heat tab",
      kpi_30d: "Last 30 days",
      kpi_forecast: "12-mo estimate",
      kpi_signature: "Heat loss",
      kpi_hdd: "Weather-norm.",
      kpi_fixed: "Fixed fees",
      kpi_cooling: "Temp. drop (ΔT)",
      kpi_return_only: "Return temp",
      tip_heat_loss: "Estimated building heat loss in watts per degree of outdoor difference (W/K). Lower is better insulated.",
      tip_hdd: "Energy used per heating degree day (HDD). Adjusts for colder or milder weather.",
      tip_dt: "Temperature drop between supply and return pipes (ΔT). Larger drop means better heat extraction.",
      tab_signature: "Heat Signature",
      tab_daily: "30-Day Trend",
      chart_monthly: "Monthly usage",
      chart_yoy: "Prev. year",
      chart_sig_title: "Heat Signature (daily vs. outdoor)",
      chart_daily_title: "Last 30 complete days",
      sig_no_temp: "Add an outdoor temperature sensor (or enable Open-Meteo in the editor) to compute heat loss.",
      sig_few_cold: "Collecting cool days ({n}/10) to fit a reliable heat-loss curve.",
      sig_narrow_temp: "Need at least {span}° outdoor temperature spread for a reliable heat-loss fit.",
      sig_low_r2: "Daily usage varies too much with outdoor temp (R² {r2}% < 35%) for a reliable fit.",
      dhw_baseload: "Hot-water baseline",
      days_lbl: "days",
      mo_lbl: "mo",
      est_from: "Est. from",
      incl_fixed: "incl. fixed",
      fixed_only: "fixed fees only",
      var_only: "variable",
      no_cost: "no cost sensor",
      partial_cost: "partial cost",
      stale_lbl: "Latest day {d} ({age}d old)",
      per_year: "/yr",
      per_month: "/mo",
      status_optimal: "Optimal",
      status_normal: "Normal",
      status_high_return: "High return",
      supply_lbl: "Supply",
      return_lbl: "Return",
      flow_vol_lbl: "Volume",
      power_lbl: "Power",
      latest_data: "Latest complete day",
      no_daily: "No complete daily heat data yet (new meters populate after 1–2 h).",
      no_monthly: "No monthly heat data found yet.",
      no_temp: "Select a local outdoor temperature sensor or opt into Open-Meteo in the card editor.",
      no_temp_offline: "No local outdoor long-term history found (offline mode). Pick a sensor or switch mode in the editor.",
      err_load: "Could not load heat statistics",
      vs_prior: "vs prior 30d",
      need_more_hdd: "Need ≥25 HDD in recent 30d",
      need_prior_hdd: "Need ≥15 prior days to compare",
      legend_cur: "Current 12 mo",
      legend_prev: "Previous 12 mo",
      legend_fit: "Trend line",
      legend_warm: "Warm / hot-water",
      legend_temp: "Outdoor",
      outdoor_lbl: "Outdoor",
      home_lbl: "Home",
      fixed_lbl: "Fixed",
      unknown_err: "Unexpected error",
      src_auto: "auto",
      src_approx: "approx.",
      src_backfill: "filled",
      src_no_history: "live only",
      src_explicit_empty: "selected sensor has no history",
      hydronic_auto: "auto-found",
      fixed_skipped: "{n} fee unavailable",
      sources_lbl: "Sources",
      tip_default: "Hover or tap a bar or point for details.",
      attr_prefix: "Weather data by",
      attr_adapted: "adapted",
      ed_title: "Card title",
      ed_lang: "Language",
      ed_unit: "Display unit",
      ed_auto: "Auto",
      ed_hdd: "Heating base temperature",
      ed_outdoor_mode: "Outdoor temperature source",
      ed_mode_local: "Local sensors only (offline, default)",
      ed_mode_auto: "Auto (local first, then Open-Meteo online)",
      ed_mode_location: "Open-Meteo via HA location (online)",
      ed_location: "Location entity (zone or weather)",
      ed_outdoor: "Outdoor temperature sensor",
      ed_supply: "Supply temperature sensor (T1)",
      ed_return: "Return temperature sensor (T2)",
      ed_cooling: "Temperature drop / ΔT sensor",
      ed_volume: "Volume or flow sensor",
      ed_power: "Heat power sensor",
      ed_rt_target: "Optimal return temp target",
      ed_rt_limit: "High return temp limit",
      ed_min_dt: "Minimum ΔT target",
      ed_stat_override: "Manual energy statistic ID",
      ed_cost_override: "Manual cost statistic ID",
      ed_sec_basic: "General & Weather",
      ed_sec_hydronic: "Pipe Sensors & Thresholds (optional)",
      ed_sec_override: "Advanced Manual IDs (optional)",
      ed_help_hdd: "Outdoor threshold where space heating starts (commonly 15–18 °C or 60–65 °F).",
      ed_help_mode: "Local-only never sends data externally. Open-Meteo modes send rounded coordinates (~1 km) with no referrer.",
      ed_help_location: "Used only when Open-Meteo is enabled (zone.* or weather.* — never moving trackers).",
      ed_help_stat: "Find IDs under Developer Tools → Statistics. Only needed to override Energy Dashboard auto-discovery.",
      ed_help_thresholds: "Set return temp target/limit (e.g. 30 / 40 °C or 86 / 104 °F) to show status badges.",
      ed_privacy_note: "Open-Meteo free tier is non-commercial (CC BY 4.0) and receives only ~1 km rounded coordinates when opted in.",
      ed_auto_placeholder: "Auto",
      ed_err_thresholds: "Optimal return target should be ≤ high return limit.",
      ed_unit_tablist: "Display unit",
      ed_chart_tablist: "Secondary chart view",
      tab_hourly: "24h Rhythm",
      chart_hourly_title: "Average 24h rhythm",
      daily_avg_lbl: "Avg",
      exp_lbl: "exp.",
      legend_exp: "Expected",
      legend_peak: "Peak hour",
      ins_title: "Insights & Trends",
      ins_sub_weather: "weather-correlated",
      ins_anom_title: "Unusual consumption spike",
      ins_anom_body_sig: "{date}: {actual} vs ~{expected} expected for the weather (+{pct}%). Check radiator valves, drafts, or hot water draw.",
      ins_anom_body_wd: "{date}: {actual} vs ~{expected} typical for this weekday (+{pct}%). Check settings or hot water draw.",
      ins_sens_title: "+{val} {unit}/day per {deg} colder (R² {r2}%)",
      ins_sens_body: "Over {n} days, 1{deg} colder adds ~{val} {unit}/day",
      ins_sens_cost: " (~{cost}/day)",
      ins_latest_cmp: "Latest day ({date}, {temp}): {actual} vs ~{expected} expected ({diff}).",
      ins_dhw_summer: "Hot-water + idle baseline: ~{mo}/mo (~{day}/day in warm weather).",
      ins_dhw_extrap: "Estimated hot-water + idle baseline: ~{mo}/mo (~{day}/day).",
      ins_rhythm_title: "Daily rhythm",
      ins_rhythm_body: "Peak hour is {peakHour} at {peakVal} {unit}/h, while the overnight floor is ~{minVal} {unit}/h ({minHour}).",
      ins_ret_title: "Return temp & cooling",
      ins_ret_ytd: "YTD average",
      ins_ret_12m: "12-mo average",
      ins_ret_live: "Current reading",
      ins_ret_to_target: "{d} above optimal target ({t})",
      ins_ret_at_target: "{d} below optimal target ({t})",
      ins_ret_to_limit: "{d} below limit ({l})",
      ins_ret_over_limit: "{d} above limit ({l})",
      ins_ret_flow: "{s} → {r} = {dt} cooling.",
      ins_ret_tip: "Tip: add return temp target/limit in the card editor for bonus/fee badges.",
      ins_hdd_title: "Efficiency per degree day ({unit}/HDD)",
      ins_hdd_yoy: "{curYear} is at {curVal} vs {prevVal} in {prevYear}:",
      ins_hdd_single: "{curYear} stands at {curVal} ({days} days).",
      ins_area_title: "Building intensity",
      ins_area_body: "Projected {val} {unit}/{areaUnit}/yr",
      ins_area_wk: " · heat loss {w} W/(m²·K)",
      band_low_energy: "Low energy",
      band_good: "Good",
      band_average: "Average",
      band_high: "High",
      ins_tip_title: "Suggested next step",
      ins_tip_outdoor_ready: "No local outdoor history found in local-only mode. Switch Outdoor temperature source to Auto in the card editor (uses ~1 km rounded weather for {loc}) — or select a local sensor — to unlock W/K heat loss, expected-vs-actual checks, and multi-year HDD trends.",
      ins_tip_outdoor_noloc: "No local outdoor temperature history found. Add a local outdoor sensor with long-term statistics, or set your Home location in HA and switch Outdoor temperature source to Auto in the card editor.",
      ins_tip_outdoor_auto: "Could not load outdoor temperature history yet. Pick a local sensor or zone.*/weather.* entity in the card editor to unlock heat loss (W/K) and degree-day trends.",
      ins_tip_cost: "Link a variable cost sensor or fixed fee under Settings → Dashboards → Energy → Heat to unlock annual cost forecasts and cost-per-degree estimates.",
      ed_heated_area: "Heated floor area (optional)",
      ed_help_area: "Enables annual intensity ({unit}/{areaUnit}/yr) and W/(m²·K) in Insights & Trends.",
      ed_compact: "Insights section layout",
      ed_compact_std: "Expanded (default)",
      ed_compact_col: "Collapsed (compact)",
      more_info_hint: "Open details",
    },
    da: {
      title: "Fjernvarme-indsigter",
      subtitle_native: "HA Energi Varme · lokal analyse",
      subtitle_manual: "Manuel statistik-tilstand",
      refresh: "Opdater",
      loading: "Henter varmestatistik…",
      retry: "Prøv igen",
      no_heat_title: "Ingen varmekilde opsat endnu",
      no_heat_body: "Tilføj en fjernvarmemåler under Indstillinger → Dashboards → Energi → Varme, eller angiv et manuelt statistik-ID i editoren. Nye målere tager 1–2 timer om at få historik.",
      legacy_ha_title: "Home Assistant 2027.1+ kræves til auto-opdagelse",
      legacy_ha_body: "Din Home Assistant har ikke den nye Varme-energikilde endnu. Du kan stadig bruge kortet ved at angive et statistik-ID fra Udviklerværktøjer → Statistik i editoren.",
      open_energy_cfg: "Energi-indstillinger",
      open_heat_tab: "HA Varme-fane",
      kpi_30d: "Seneste 30 døgn",
      kpi_forecast: "12 mdr. estimat",
      kpi_signature: "Varmetab",
      kpi_hdd: "Vejrkorrigeret",
      kpi_fixed: "Faste bidrag",
      kpi_cooling: "Afkøling (ΔT)",
      kpi_return_only: "Returtemp.",
      tip_heat_loss: "Estimeret varmetab i watt pr. grad udeforskel (W/K). Lavere tal betyder bedre isolering.",
      tip_hdd: "Forbrug pr. graddøgn (HDD). Justerer for koldere eller mildere vejr.",
      tip_dt: "Temperaturfald mellem fremløb og retur (ΔT). Højere afkøling giver bedre udnyttelse.",
      tab_signature: "Varmesignatur",
      tab_daily: "30 døgn",
      chart_monthly: "Månedsforbrug",
      chart_yoy: "Forrige år",
      chart_sig_title: "Varmesignatur (døgn mod udetemp)",
      chart_daily_title: "Seneste 30 komplette døgn",
      sig_no_temp: "Vælg en udetemperatursensor (eller slå Open-Meteo til i editoren) for at beregne varmetab.",
      sig_few_cold: "Indsamler kolde døgn ({n}/10) til en sikker varmetabskurve.",
      sig_narrow_temp: "Kræver mindst {span}° spænd i udetemperatur for et sikkert estimat.",
      sig_low_r2: "Døgnforbruget svinger for meget (R² {r2}% < 35%) til en sikker kurve.",
      dhw_baseload: "Varmtvandsbasis",
      days_lbl: "døgn",
      mo_lbl: "md",
      est_from: "Estimat fra",
      incl_fixed: "inkl. fast",
      fixed_only: "kun faste bidrag",
      var_only: "variabel",
      no_cost: "ingen prissensor",
      partial_cost: "delvis pris",
      stale_lbl: "Seneste døgn {d} ({age}d gammel)",
      per_year: "/år",
      per_month: "/md",
      status_optimal: "Optimal",
      status_normal: "Normal",
      status_high_return: "Høj retur",
      supply_lbl: "Frem",
      return_lbl: "Retur",
      flow_vol_lbl: "Volumen",
      power_lbl: "Effekt",
      latest_data: "Seneste komplette døgn",
      no_daily: "Ingen komplette døgn-varmedata endnu (nye målere vises efter 1–2 t.).",
      no_monthly: "Ingen månedlige varmedata fundet endnu.",
      no_temp: "Vælg en lokal udetemperatursensor eller slå Open-Meteo til i editoren.",
      no_temp_offline: "Ingen lokal udetemp-historik fundet (offline-tilstand). Vælg sensor eller skift tilstand.",
      err_load: "Kunne ikke hente varmestatistik",
      vs_prior: "ift. forrige 30d",
      need_more_hdd: "Kræver ≥25 HDD i seneste 30d",
      need_prior_hdd: "Kræver ≥15 forrige døgn til sammenligning",
      legend_cur: "Seneste 12 mdr",
      legend_prev: "Forrige 12 mdr",
      legend_fit: "Trendlinje",
      legend_warm: "Sommer / varmtvand",
      legend_temp: "Ude",
      outdoor_lbl: "Udetemp",
      home_lbl: "Hjem",
      fixed_lbl: "Fast",
      unknown_err: "Uventet fejl",
      src_auto: "automatisk",
      src_approx: "ca.",
      src_backfill: "udfyldt",
      src_no_history: "kun live",
      src_explicit_empty: "valgt sensor har ingen historik",
      hydronic_auto: "automatisk fundet",
      fixed_skipped: "{n} bidrag utilgængeligt",
      sources_lbl: "Kilder",
      tip_default: "Peg eller tryk på en søjle eller et punkt for detaljer.",
      attr_prefix: "Vejrdata fra",
      attr_adapted: "tilpasset",
      ed_title: "Korttitel",
      ed_lang: "Sprog",
      ed_unit: "Visningsenhed",
      ed_auto: "Auto",
      ed_hdd: "Basistemperatur (HDD)",
      ed_outdoor_mode: "Udetemperatur-kilde",
      ed_mode_local: "Kun lokale sensorer (offline, standard)",
      ed_mode_auto: "Auto (lokal først, derefter Open-Meteo online)",
      ed_mode_location: "Open-Meteo via HA-lokation (online)",
      ed_location: "Lokationsentitet (zone eller weather)",
      ed_outdoor: "Udetemperatursensor",
      ed_supply: "Fremløbstemperatur (T1)",
      ed_return: "Returtemperatur (T2)",
      ed_cooling: "Afkøling / ΔT-sensor",
      ed_volume: "Volumen- eller flowsensor",
      ed_power: "Varmeeffekt-sensor",
      ed_rt_target: "Optimal returgrænse",
      ed_rt_limit: "Høj returgrænse",
      ed_min_dt: "Min. ΔT mål",
      ed_stat_override: "Manuelt energi-statistik-ID",
      ed_cost_override: "Manuelt pris-statistik-ID",
      ed_sec_basic: "Generelt & vejr",
      ed_sec_hydronic: "Rørsensorer & grænser (valgfri)",
      ed_sec_override: "Avancerede manuelle ID'er (valgfri)",
      ed_help_hdd: "Udetemperatur hvor opvarmning typisk starter (ofte 15–18 °C).",
      ed_help_mode: "Lokal sender aldrig data ud. Open-Meteo sender afrundede koordinater (~1 km) uden referrer.",
      ed_help_location: "Bruges kun når Open-Meteo er aktiveret (zone.* eller weather.*).",
      ed_help_stat: "Find ID'er under Udviklerværktøjer → Statistik.",
      ed_help_thresholds: "Angiv returgrænser (fx 30 / 40 °C) for at vise statusmærker.",
      ed_privacy_note: "Open-Meteo gratis API er ikke-kommerciel (CC BY 4.0) og modtager kun ~1 km koordinater ved tilvalg.",
      ed_auto_placeholder: "Auto",
      ed_err_thresholds: "Optimal returgrænse bør være ≤ høj returgrænse.",
      ed_unit_tablist: "Visningsenhed",
      ed_chart_tablist: "Sekundær diagramvisning",
      tab_hourly: "24t Døgnrytme",
      chart_hourly_title: "Gennemsnitlig døgnrytme (24t)",
      daily_avg_lbl: "Snit",
      exp_lbl: "forv.",
      legend_exp: "Forventet",
      legend_peak: "Spidstime",
      ins_title: "Indsigter & Udvikling",
      ins_sub_weather: "vejrkorreleret",
      ins_anom_title: "Usædvanligt højt forbrug",
      ins_anom_body_sig: "{date}: {actual} mod ~{expected} forventet for vejret (+{pct}%). Tjek termostater, træk eller varmtvandsforbrug.",
      ins_anom_body_wd: "{date}: {actual} mod ~{expected} typisk for denne ugedag (+{pct}%). Tjek indstillinger eller varmt vand.",
      ins_sens_title: "+{val} {unit}/dag pr. {deg} koldere (R² {r2}%)",
      ins_sens_body: "Over {n} dage koster 1{deg} koldere udetemp ~{val} {unit}/dag",
      ins_sens_cost: " (~{cost}/dag)",
      ins_latest_cmp: "Seneste døgn ({date}, {temp}): {actual} mod ~{expected} forventet ({diff}).",
      ins_dhw_summer: "Grundlast til varmt brugsvand + tomgang: ~{mo}/md (~{day}/dag om sommeren).",
      ins_dhw_extrap: "Estimeret grundlast til varmt vand + tomgang: ~{mo}/md (~{day}/dag).",
      ins_rhythm_title: "Døgnrytme",
      ins_rhythm_body: "Højeste spidstime er kl. {peakHour} med {peakVal} {unit}/t, mens bundniveauet ligger på ~{minVal} {unit}/t ({minHour}).",
      ins_ret_title: "Returtemperatur & Afkøling",
      ins_ret_ytd: "Aktuelt årssnit",
      ins_ret_12m: "12-mdr. snit",
      ins_ret_live: "Aktuel måling",
      ins_ret_to_target: "{d} fra optimal grænse under {t}",
      ins_ret_at_target: "{d} under optimal grænse ({t})",
      ins_ret_to_limit: "{d} under gebyrgrænse ({l})",
      ins_ret_over_limit: "{d} over gebyrgrænse ({l})",
      ins_ret_flow: "{s} → {r} = afkøling {dt}.",
      ins_ret_tip: "Tip: angiv returgrænser i kort-editoren for bonus-/gebyrmærker.",
      ins_hdd_title: "Effektivitet pr. graddag ({unit}/HDD)",
      ins_hdd_yoy: "{curYear} ligger på {curVal} mod {prevVal} i {prevYear}:",
      ins_hdd_single: "{curYear} ligger på {curVal} ({days} dage).",
      ins_area_title: "Bygningsintensitet",
      ins_area_body: "Prognose {val} {unit}/{areaUnit}/år",
      ins_area_wk: " · varmetab {w} W/(m²·K)",
      band_low_energy: "Lavenergi",
      band_good: "God",
      band_average: "Gennemsnit",
      band_high: "Høj",
      ins_tip_title: "Foreslået næste trin",
      ins_tip_outdoor_ready: "Ingen lokal udetemp-historik fundet i offline-tilstand. Skift Udetemperatur-kilde til Auto i kort-editoren (bruger ~1 km afrundet vejr for {loc}) — eller vælg en lokal sensor — for at låse varmetab (W/K), forventet-mod-faktisk og flerårig HDD op.",
      ins_tip_outdoor_noloc: "Ingen lokal udetemp-historik fundet. Tilføj en lokal udesensor med langtidshistorik, eller opsæt Hjem-lokation i HA og vælg Auto i editoren.",
      ins_tip_outdoor_auto: "Kunne ikke hente udetemp-historik endnu. Vælg en lokal sensor eller zone.*/weather.* i kort-editoren for varmetab (W/K) og graddage.",
      ins_tip_cost: "Tilknyt en prissensor eller fast bidrag under Indstillinger → Dashboards → Energi → Varme for årsprognose og kr./grad-estimat.",
      ed_heated_area: "Opvarmet areal (valgfri)",
      ed_help_area: "Aktiverer årsintensitet ({unit}/{areaUnit}/år) og W/(m²·K) under Indsigter.",
      ed_compact: "Indsigter-visning",
      ed_compact_std: "Udvidet (standard)",
      ed_compact_col: "Sammenklappet (kompakt)",
      more_info_hint: "Åbn detaljer",
    },
    de: {
      title: "Fernwärme-Einblicke",
      subtitle_native: "HA Energie Wärme · lokale Analyse",
      subtitle_manual: "Manueller Statistikmodus",
      refresh: "Aktualisieren",
      loading: "Lade Wärmestatistiken…",
      retry: "Erneut versuchen",
      no_heat_title: "Noch keine Wärmequelle eingerichtet",
      no_heat_body: "Bitte unter Einstellungen → Dashboards → Energie → Wärme einen Zähler hinzufügen oder eine Statistik-ID im Editor angeben. Neue Zähler benötigen 1–2 Stunden für Verlaufsdaten.",
      legacy_ha_title: "Home Assistant 2027.1+ für Auto-Erkennung nötig",
      legacy_ha_body: "Diese Home-Assistant-Version bietet noch keine native Wärmequelle. Eine Statistik-ID aus Entwicklerwerkzeuge → Statistik kann manuell im Editor eingetragen werden.",
      open_energy_cfg: "Energie-Einstellungen",
      open_heat_tab: "HA Wärme-Tab",
      kpi_30d: "Letzte 30 Tage",
      kpi_forecast: "12-Mon.-Schätzung",
      kpi_signature: "Wärmeverlust",
      kpi_hdd: "Witterungsber.",
      kpi_fixed: "Grundgebühren",
      kpi_cooling: "Spreizung (ΔT)",
      kpi_return_only: "Rücklauftemp.",
      tip_heat_loss: "Geschätzter Wärmeverlust in Watt pro Grad Temperaturdifferenz (W/K). Niedriger ist besser gedämmt.",
      tip_hdd: "Energieverbrauch pro Heizgradtag (HDD). Gleicht kalte und milde Phasen aus.",
      tip_dt: "Temperaturabfall zwischen Vor- und Rücklauf (ΔT). Größer bedeutet bessere Wärmeausnutzung.",
      tab_signature: "Wärmesignatur",
      tab_daily: "30 Tage",
      chart_monthly: "Monatsverbrauch",
      chart_yoy: "Vorjahr",
      chart_sig_title: "Wärmesignatur (Tag vs. Außen)",
      chart_daily_title: "Letzte 30 vollständige Tage",
      sig_no_temp: "Außentemperatursensor wählen (oder Open-Meteo im Editor aktivieren), um Wärmeverlust zu berechnen.",
      sig_few_cold: "Sammle kalte Tage ({n}/10) für eine verlässliche Kurve.",
      sig_narrow_temp: "Mindestens {span}° Temperaturspanne für eine verlässliche Auswertung nötig.",
      sig_low_r2: "Tagesverbrauch streut zu stark (R² {r2}% < 35%) für eine verlässliche Kurve.",
      dhw_baseload: "Warmwasser-Basis",
      days_lbl: "Tage",
      mo_lbl: "Mon.",
      est_from: "Schätzung aus",
      incl_fixed: "inkl. fix",
      fixed_only: "nur Grundgebühren",
      var_only: "variabel",
      no_cost: "kein Kostensensor",
      partial_cost: "Teilkosten",
      stale_lbl: "Letzter Tag {d} ({age}T alt)",
      per_year: "/Jahr",
      per_month: "/Mon.",
      status_optimal: "Optimal",
      status_normal: "Normal",
      status_high_return: "Rücklauf hoch",
      supply_lbl: "Vorlauf",
      return_lbl: "Rücklauf",
      flow_vol_lbl: "Volumen",
      power_lbl: "Leistung",
      latest_data: "Letzter vollständiger Tag",
      no_daily: "Noch keine vollständigen Tagesdaten (neue Zähler brauchen 1–2 Std.).",
      no_monthly: "Noch keine monatlichen Wärmedaten gefunden.",
      no_temp: "Lokalen Außensensor wählen oder Open-Meteo im Editor aktivieren.",
      no_temp_offline: "Keine lokale Außen-Historie verfügbar (Offline-Modus). Sensor wählen oder Modus ändern.",
      err_load: "Wärmestatistik konnte nicht geladen werden",
      vs_prior: "ggü. Vor-30T",
      need_more_hdd: "≥25 HDD in letzten 30T nötig",
      need_prior_hdd: "≥15 Vortage für Vergleich nötig",
      legend_cur: "Aktuelle 12 Mon.",
      legend_prev: "Vorherige 12 Mon.",
      legend_fit: "Trendlinie",
      legend_warm: "Warm / Warmwasser",
      legend_temp: "Außen",
      outdoor_lbl: "Außen",
      home_lbl: "Zuhause",
      fixed_lbl: "Fix",
      unknown_err: "Unerwarteter Fehler",
      src_auto: "automatisch",
      src_approx: "ca.",
      src_backfill: "ergänzt",
      src_no_history: "nur live",
      src_explicit_empty: "gewählter Sensor ohne Verlauf",
      hydronic_auto: "automatisch erkannt",
      fixed_skipped: "{n} Gebühr nicht verfügbar",
      sources_lbl: "Quellen",
      tip_default: "Balken oder Punkt für Details antippen.",
      attr_prefix: "Wetterdaten von",
      attr_adapted: "angepasst",
      ed_title: "Kartentitel",
      ed_lang: "Sprache",
      ed_unit: "Anzeigeeinheit",
      ed_auto: "Auto",
      ed_hdd: "Heizgrenztemperatur",
      ed_outdoor_mode: "Außentemperatur-Quelle",
      ed_mode_local: "Nur lokale Sensoren (offline, Standard)",
      ed_mode_auto: "Auto (lokal zuerst, dann Open-Meteo online)",
      ed_mode_location: "Open-Meteo über HA-Standort (online)",
      ed_location: "Standort-Entität (zone oder weather)",
      ed_outdoor: "Außentemperatursensor",
      ed_supply: "Vorlauftemperatur (T1)",
      ed_return: "Rücklauftemperatur (T2)",
      ed_cooling: "Spreizung / ΔT-Sensor",
      ed_volume: "Volumen- oder Durchflusssensor",
      ed_power: "Heizleistungssensor",
      ed_rt_target: "Optimaler Rücklauf-Zielwert",
      ed_rt_limit: "Hoher Rücklauf-Grenzwert",
      ed_min_dt: "Min. ΔT Zielwert",
      ed_stat_override: "Manuelle Energie-Statistik-ID",
      ed_cost_override: "Manuelle Kosten-Statistik-ID",
      ed_sec_basic: "Allgemein & Wetter",
      ed_sec_hydronic: "Rohrsensoren & Grenzwerte (optional)",
      ed_sec_override: "Erweiterte manuelle IDs (optional)",
      ed_help_hdd: "Außentemperatur ab der geheizt wird (üblich 15–18 °C).",
      ed_help_mode: "Lokal sendet keine Daten nach außen. Open-Meteo erhält gerundete Koordinaten (~1 km) ohne Referrer.",
      ed_help_location: "Nur bei aktiviertem Open-Meteo genutzt (zone.* oder weather.*).",
      ed_help_stat: "IDs stehen unter Entwicklerwerkzeuge → Statistik.",
      ed_help_thresholds: "Rücklauf-Grenzwerte (z. B. 30 / 40 °C) für Status-Badges angeben.",
      ed_privacy_note: "Open-Meteo Gratis-API ist nicht-kommerziell (CC BY 4.0) und erhält nur ~1 km Koordinaten bei Aktivierung.",
      ed_auto_placeholder: "Auto",
      ed_err_thresholds: "Zielwert sollte ≤ Grenzwert sein.",
      ed_unit_tablist: "Anzeigeeinheit",
      ed_chart_tablist: "Zweite Diagrammansicht",
      tab_hourly: "24h Rhythmus",
      chart_hourly_title: "Durchschnittlicher 24h-Rhythmus",
      daily_avg_lbl: "Ø",
      exp_lbl: "erw.",
      legend_exp: "Erwartet",
      legend_peak: "Spitzenstunde",
      ins_title: "Einblicke & Entwicklung",
      ins_sub_weather: "wetterkorreliert",
      ins_anom_title: "Ungewöhnliche Verbrauchsspitze",
      ins_anom_body_sig: "{date}: {actual} statt ~{expected} wetterbereinigt erwartet (+{pct}%). Ventile, Zugluft oder Warmwasser prüfen.",
      ins_anom_body_wd: "{date}: {actual} statt ~{expected} üblich für diesen Wochentag (+{pct}%). Einstellungen oder Warmwasser prüfen.",
      ins_sens_title: "+{val} {unit}/Tag je {deg} kälter (R² {r2}%)",
      ins_sens_body: "Über {n} Tage kostet 1{deg} kälter ~{val} {unit}/Tag",
      ins_sens_cost: " (~{cost}/Tag)",
      ins_latest_cmp: "Letzter Tag ({date}, {temp}): {actual} vs. ~{expected} erwartet ({diff}).",
      ins_dhw_summer: "Warmwasser- + Leerlaufbasis: ~{mo}/Mon. (~{day}/Tag im Sommer).",
      ins_dhw_extrap: "Geschätzte Warmwasser- + Leerlaufbasis: ~{mo}/Mon. (~{day}/Tag).",
      ins_rhythm_title: "Tagesrhythmus",
      ins_rhythm_body: "Spitzenstunde ist {peakHour} mit {peakVal} {unit}/h, das Nachtniveau liegt bei ~{minVal} {unit}/h ({minHour}).",
      ins_ret_title: "Rücklauf & Spreizung",
      ins_ret_ytd: "Jahresmittel",
      ins_ret_12m: "12-Mon.-Ø",
      ins_ret_live: "Aktueller Messwert",
      ins_ret_to_target: "{d} über Zielwert ({t})",
      ins_ret_at_target: "{d} unter Zielwert ({t})",
      ins_ret_to_limit: "{d} unter Grenzwert ({l})",
      ins_ret_over_limit: "{d} über Grenzwert ({l})",
      ins_ret_flow: "{s} → {r} = {dt} Spreizung.",
      ins_ret_tip: "Tipp: Rücklauf-Ziel/Grenzwert im Editor ergänzen für Status-Badges.",
      ins_hdd_title: "Effizienz pro Heizgradtag ({unit}/HDD)",
      ins_hdd_yoy: "{curYear} liegt bei {curVal} gegenüber {prevVal} in {prevYear}:",
      ins_hdd_single: "{curYear} liegt bei {curVal} ({days} Tage).",
      ins_area_title: "Gebäudekennwert",
      ins_area_body: "Prognose {val} {unit}/{areaUnit}/Jahr",
      ins_area_wk: " · Wärmeverlust {w} W/(m²·K)",
      band_low_energy: "Niedrigenergie",
      band_good: "Gut",
      band_average: "Durchschnitt",
      band_high: "Hoch",
      ins_tip_title: "Empfohlener nächster Schritt",
      ins_tip_outdoor_ready: "Kein lokaler Außenverlauf im Offline-Modus gefunden. Außentemperatur-Quelle im Editor auf Auto stellen (~1 km Wetter für {loc}) — oder lokalen Sensor wählen — für W/K, Soll-Ist und Mehrjahres-HDD.",
      ins_tip_outdoor_noloc: "Kein lokaler Außenverlauf gefunden. Lokalen Außensensor mit Langzeitstatistik anlegen oder HA-Standort setzen und Auto im Editor aktivieren.",
      ins_tip_outdoor_auto: "Noch kein Außenverlauf verfügbar. Lokalen Sensor oder zone.*/weather.* im Editor auswählen.",
      ins_tip_cost: "Kostensensor oder Grundgebühr unter Einstellungen → Dashboards → Energie → Wärme verknüpfen für Kostenprognosen.",
      ed_heated_area: "Beheizte Fläche (optional)",
      ed_help_area: "Aktiviert {unit}/{areaUnit}/Jahr und W/(m²·K) unter Einblicke.",
      ed_compact: "Einblicke-Ansicht",
      ed_compact_std: "Erweitert (Standard)",
      ed_compact_col: "Eingeklappt (kompakt)",
      more_info_hint: "Details öffnen",
    },
    nl: {
      title: "Stadsverwarming Inzichten",
      subtitle_native: "HA Energie Warmte · lokale analyse",
      subtitle_manual: "Handmatige statistiekmodus",
      refresh: "Vernieuwen",
      loading: "Warmtestatistieken laden…",
      retry: "Opnieuw proberen",
      no_heat_title: "Nog geen warmtebron ingesteld",
      no_heat_body: "Voeg een warmtemeter toe bij Instellingen → Dashboards → Energie → Warmte, of vul een statistiek-ID in de editor in. Nieuwe meters tonen na 1–2 uur historie.",
      legacy_ha_title: "Home Assistant 2027.1+ nodig voor auto-detectie",
      legacy_ha_body: "Deze Home Assistant-versie heeft nog geen ingebouwde warmtebron. Vul eventueel een statistiek-ID uit Ontwikkelhulpmiddelen → Statistieken in via de editor.",
      open_energy_cfg: "Energie-instellingen",
      open_heat_tab: "HA Warmte-tab",
      kpi_30d: "Laatste 30 dagen",
      kpi_forecast: "12-mnd schatting",
      kpi_signature: "Warmteverlies",
      kpi_hdd: "Weergecorrigeerd",
      kpi_fixed: "Vaste kosten",
      kpi_cooling: "Afkoeling (ΔT)",
      kpi_return_only: "Retourtemp.",
      tip_heat_loss: "Geschat warmteverlies in watt per graad verschil (W/K). Lager is beter geïsoleerd.",
      tip_hdd: "Verbruik per graaddag (HDD). Corrigeert voor kouder of zachter weer.",
      tip_dt: "Temperatuurverschil tussen aanvoer en retour (ΔT). Groter betekent betere warmte-afgifte.",
      tab_signature: "Warmtesignatuur",
      tab_daily: "30 dagen",
      chart_monthly: "Maandverbruik",
      chart_yoy: "Vorig jaar",
      chart_sig_title: "Warmtesignatuur (dag vs. buiten)",
      chart_daily_title: "Laatste 30 volledige dagen",
      sig_no_temp: "Kies een buitentemperatuursensor (of zet Open-Meteo aan in de editor) voor warmteverlies.",
      sig_few_cold: "Verzamelt koude dagen ({n}/10) voor een betrouwbare curve.",
      sig_narrow_temp: "Minimaal {span}° temperatuurverschil nodig voor een betrouwbare lijn.",
      sig_low_r2: "Dagverbruik wisselt te sterk (R² {r2}% < 35%) voor een betrouwbare curve.",
      dhw_baseload: "Tapwater-basis",
      days_lbl: "dagen",
      mo_lbl: "mnd",
      est_from: "Schatting uit",
      incl_fixed: "incl. vast",
      fixed_only: "alleen vaste kosten",
      var_only: "variabel",
      no_cost: "geen kostensensor",
      partial_cost: "deelkosten",
      stale_lbl: "Laatste dag {d} ({age}d oud)",
      per_year: "/jr",
      per_month: "/mnd",
      status_optimal: "Optimaal",
      status_normal: "Normaal",
      status_high_return: "Hoge retour",
      supply_lbl: "Aanvoer",
      return_lbl: "Retour",
      flow_vol_lbl: "Volume",
      power_lbl: "Vermogen",
      latest_data: "Laatste volledige dag",
      no_daily: "Nog geen volledige dagdata (nieuwe meters tonen na 1–2 u).",
      no_monthly: "Nog geen maandelijkse warmtedata gevonden.",
      no_temp: "Kies een lokale buitensensor of schakel Open-Meteo in via de editor.",
      no_temp_offline: "Geen lokale buitenhistorie beschikbaar (offline modus). Kies een sensor of wijzig de modus.",
      err_load: "Kon warmtestatistieken niet laden",
      vs_prior: "t.o.v. vorige 30d",
      need_more_hdd: "≥25 HDD in laatste 30d nodig",
      need_prior_hdd: "≥15 eerdere dagen nodig",
      legend_cur: "Laatste 12 mnd",
      legend_prev: "Vorige 12 mnd",
      legend_fit: "Trendlijn",
      legend_warm: "Warm / tapwater",
      legend_temp: "Buiten",
      outdoor_lbl: "Buiten",
      home_lbl: "Thuis",
      fixed_lbl: "Vast",
      unknown_err: "Onverwachte fout",
      src_auto: "automatisch",
      src_approx: "ong.",
      src_backfill: "aangevuld",
      src_no_history: "alleen live",
      src_explicit_empty: "gekozen sensor zonder historie",
      hydronic_auto: "automatisch gevonden",
      fixed_skipped: "{n} kost niet beschikbaar",
      sources_lbl: "Bronnen",
      tip_default: "Beweeg of tik op een balk of punt voor details.",
      attr_prefix: "Weergegevens door",
      attr_adapted: "aangepast",
      ed_title: "Kaarttitel",
      ed_lang: "Taal",
      ed_unit: "Weergave-eenheid",
      ed_auto: "Auto",
      ed_hdd: "Graaddag-basistemperatuur",
      ed_outdoor_mode: "Buitentemperatuur-bron",
      ed_mode_local: "Alleen lokale sensoren (offline, standaard)",
      ed_mode_auto: "Auto (eerst lokaal, daarna Open-Meteo online)",
      ed_mode_location: "Open-Meteo via HA-locatie (online)",
      ed_location: "Locatie-entiteit (zone of weather)",
      ed_outdoor: "Buitentemperatuursensor",
      ed_supply: "Aanvoertemperatuur (T1)",
      ed_return: "Retourtemperatuur (T2)",
      ed_cooling: "Afkoeling / ΔT-sensor",
      ed_volume: "Volume- of debietsensor",
      ed_power: "Vermogenssensor",
      ed_rt_target: "Optimale retourgrens",
      ed_rt_limit: "Hoge retourgrens",
      ed_min_dt: "Min. ΔT doel",
      ed_stat_override: "Handmatige energie-statistiek-ID",
      ed_cost_override: "Handmatige kosten-statistiek-ID",
      ed_sec_basic: "Algemeen & weer",
      ed_sec_hydronic: "Leidingsensoren & drempels (optioneel)",
      ed_sec_override: "Geavanceerde handmatige ID's (optioneel)",
      ed_help_hdd: "Buitentemperatuur waarbij verwarming start (meestal 15–18 °C).",
      ed_help_mode: "Lokaal verstuurt niets. Open-Meteo ontvangt afgeronde coördinaten (~1 km) zonder referrer.",
      ed_help_location: "Alleen gebruikt als Open-Meteo aan staat (zone.* of weather.*).",
      ed_help_stat: "Vind ID's onder Ontwikkelhulpmiddelen → Statistieken.",
      ed_help_thresholds: "Stel retourdrempels in (bijv. 30 / 40 °C) voor statusbadges.",
      ed_privacy_note: "Open-Meteo gratis API is niet-commercieel (CC BY 4.0) en ontvangt alleen ~1 km coördinaten na keuze.",
      ed_auto_placeholder: "Auto",
      ed_err_thresholds: "Optimale retourgrens hoort ≤ hoge grens te zijn.",
      ed_unit_tablist: "Weergave-eenheid",
      ed_chart_tablist: "Tweede grafiekweergave",
      tab_hourly: "24u Ritme",
      chart_hourly_title: "Gemiddeld 24u-ritme",
      daily_avg_lbl: "Gem.",
      exp_lbl: "verw.",
      legend_exp: "Verwacht",
      legend_peak: "Piekuur",
      ins_title: "Inzichten & Trends",
      ins_sub_weather: "weergecorreleerd",
      ins_anom_title: "Ongewone verbruikspiek",
      ins_anom_body_sig: "{date}: {actual} tegen ~{expected} verwacht bij dit weer (+{pct}%). Controleer kranen, tocht of warm water.",
      ins_anom_body_wd: "{date}: {actual} tegen ~{expected} gebruikelijk voor deze weekdag (+{pct}%). Controleer instellingen of warm water.",
      ins_sens_title: "+{val} {unit}/dag per {deg} kouder (R² {r2}%)",
      ins_sens_body: "Over {n} dagen kost 1{deg} kouder ~{val} {unit}/dag",
      ins_sens_cost: " (~{cost}/dag)",
      ins_latest_cmp: "Laatste dag ({date}, {temp}): {actual} vs. ~{expected} verwacht ({diff}).",
      ins_dhw_summer: "Basis voor warm water + verlies: ~{mo}/mnd (~{day}/dag in warm weer).",
      ins_dhw_extrap: "Geschatte warmwater-basis: ~{mo}/mnd (~{day}/dag).",
      ins_rhythm_title: "Dagritme",
      ins_rhythm_body: "Piekuur is {peakHour} met {peakVal} {unit}/u; het nachtniveau ligt op ~{minVal} {unit}/u ({minHour}).",
      ins_ret_title: "Retourtemp. & Afkoeling",
      ins_ret_ytd: "Jaargemiddelde",
      ins_ret_12m: "12-mnd gem.",
      ins_ret_live: "Huidige meting",
      ins_ret_to_target: "{d} boven optimaal doel ({t})",
      ins_ret_at_target: "{d} onder optimaal doel ({t})",
      ins_ret_to_limit: "{d} onder limiet ({l})",
      ins_ret_over_limit: "{d} boven limiet ({l})",
      ins_ret_flow: "{s} → {r} = {dt} afkoeling.",
      ins_ret_tip: "Tip: voeg retourdoel/-limiet toe in de editor voor statusbadges.",
      ins_hdd_title: "Efficiëntie per graaddag ({unit}/HDD)",
      ins_hdd_yoy: "{curYear} staat op {curVal} tegen {prevVal} in {prevYear}:",
      ins_hdd_single: "{curYear} staat op {curVal} ({days} dagen).",
      ins_area_title: "Gebouwintensiteit",
      ins_area_body: "Prognose {val} {unit}/{areaUnit}/jr",
      ins_area_wk: " · warmteverlies {w} W/(m²·K)",
      band_low_energy: "Laag energie",
      band_good: "Goed",
      band_average: "Gemiddeld",
      band_high: "Hoog",
      ins_tip_title: "Voorgestelde volgende stap",
      ins_tip_outdoor_ready: "Geen lokale buitenhistorie gevonden in offline modus. Zet Buitentemperatuur-bron op Auto in de editor (~1 km weer voor {loc}) — of kies een lokale sensor — voor W/K, verwacht-vs-werkelijk en meerjarige HDD.",
      ins_tip_outdoor_noloc: "Geen lokale buitenhistorie gevonden. Voeg een lokale buitensensor met langetermijnstatistieken toe of stel de HA-locatie in en kies Auto.",
      ins_tip_outdoor_auto: "Nog geen buitenhistorie geladen. Kies een lokale sensor of zone.*/weather.* in de editor.",
      ins_tip_cost: "Koppel een kostensensor of vaste kosten onder Instellingen → Dashboards → Energie → Warmte voor kostenprognoses.",
      ed_heated_area: "Verwarmd oppervlak (optioneel)",
      ed_help_area: "Toont {unit}/{areaUnit}/jr en W/(m²·K) bij Inzichten.",
      ed_compact: "Weergave inzichten",
      ed_compact_std: "Uitgeklapt (standaard)",
      ed_compact_col: "Ingeklapt (compact)",
      more_info_hint: "Details openen",
    },
    sv: {
      title: "Fjärrvärme-insikter",
      subtitle_native: "HA Energi Värme · lokal analys",
      subtitle_manual: "Manuellt statistikläge",
      refresh: "Uppdatera",
      loading: "Hämtar värmestatistik…",
      retry: "Försök igen",
      no_heat_title: "Ingen värmekälla konfigurerad",
      no_heat_body: "Lägg till en fjärrvärmemätare under Inställningar → Dashboards → Energi → Värme, eller ange ett statistik-ID i editorn. Nya mätare tar 1–2 timmar för historik.",
      legacy_ha_title: "Home Assistant 2027.1+ krävs för auto-upptäckt",
      legacy_ha_body: "Din Home Assistant har inte stöd för inbyggda värmekällor ännu. Du kan fortfarande ange ett statistik-ID från Utvecklarverktyg → Statistik i editorn.",
      open_energy_cfg: "Energiinställningar",
      open_heat_tab: "HA Värme-flik",
      kpi_30d: "Senaste 30 dagar",
      kpi_forecast: "12-mån uppskattning",
      kpi_signature: "Värmeförlust",
      kpi_hdd: "Väderkorrigerad",
      kpi_fixed: "Fasta avgifter",
      kpi_cooling: "Avkylning (ΔT)",
      kpi_return_only: "Returtemp.",
      tip_heat_loss: "Uppskattad värmeförlust i watt per grad temperaturskillnad (W/K). Lägre betyder bättre isolering.",
      tip_hdd: "Förbrukning per graddag (HDD). Justerar för kallare eller mildare väder.",
      tip_dt: "Temperaturfall mellan framledning och retur (ΔT). Större fall ger bättre effektivitet.",
      tab_signature: "Värmesignatur",
      tab_daily: "30 dagar",
      chart_monthly: "Månadsförbrukning",
      chart_yoy: "Föregående år",
      chart_sig_title: "Värmesignatur (dag vs. ute)",
      chart_daily_title: "Senaste 30 kompletta dagar",
      sig_no_temp: "Välj en utetemperatursensor (eller slå på Open-Meteo i editorn) för att beräkna värmeförlust.",
      sig_few_cold: "Samlar kalla dagar ({n}/10) för en säker kurva.",
      sig_narrow_temp: "Behöver minst {span}° temperaturspann för en säker kurva.",
      sig_low_r2: "Dagsförbrukningen varierar för mycket (R² {r2}% < 35%) för en säker kurva.",
      dhw_baseload: "Tappvarmvatten-bas",
      days_lbl: "dagar",
      mo_lbl: "mån",
      est_from: "Uppskattning av",
      incl_fixed: "inkl. fast",
      fixed_only: "endast fasta avgifter",
      var_only: "rörlig",
      no_cost: "ingen kostnadssensor",
      partial_cost: "delvis kostnad",
      stale_lbl: "Senaste dag {d} ({age}d gammal)",
      per_year: "/år",
      per_month: "/mån",
      status_optimal: "Optimal",
      status_normal: "Normal",
      status_high_return: "Hög retur",
      supply_lbl: "Fram",
      return_lbl: "Retur",
      flow_vol_lbl: "Volym",
      power_lbl: "Effekt",
      latest_data: "Senaste kompletta dag",
      no_daily: "Inga kompletta dagliga värmedata ännu (nya mätare visas efter 1–2 t).",
      no_monthly: "Inga månatliga värmedata hittades ännu.",
      no_temp: "Välj en lokal utetemperatursensor eller aktivera Open-Meteo i editorn.",
      no_temp_offline: "Ingen lokal utehistorik hittades (offline-läge). Välj sensor eller ändra läge.",
      err_load: "Kunde inte hämta värmestatistik",
      vs_prior: "jfr föreg. 30d",
      need_more_hdd: "Kräver ≥25 HDD senaste 30d",
      need_prior_hdd: "Kräver ≥15 tidigare dagar",
      legend_cur: "Senaste 12 mån",
      legend_prev: "Föreg. 12 mån",
      legend_fit: "Trendlinje",
      legend_warm: "Sommar / varmvatten",
      legend_temp: "Ute",
      outdoor_lbl: "Ute",
      home_lbl: "Hem",
      fixed_lbl: "Fast",
      unknown_err: "Oväntat fel",
      src_auto: "automatiskt",
      src_approx: "ca",
      src_backfill: "ifylld",
      src_no_history: "endast live",
      src_explicit_empty: "vald sensor saknar historik",
      hydronic_auto: "automatiskt hittad",
      fixed_skipped: "{n} avgift otillgänglig",
      sources_lbl: "Källor",
      tip_default: "Hovra eller tryck på en stapel eller punkt för detaljer.",
      attr_prefix: "Väderdata från",
      attr_adapted: "anpassad",
      ed_title: "Korttitel",
      ed_lang: "Språk",
      ed_unit: "Visningsenhet",
      ed_auto: "Auto",
      ed_hdd: "Bastemperatur (HDD)",
      ed_outdoor_mode: "Utetemperaturläge",
      ed_mode_local: "Endast lokala sensorer (offline, standard)",
      ed_mode_auto: "Auto (lokal först, sedan Open-Meteo online)",
      ed_mode_location: "Open-Meteo via HA-plats (online)",
      ed_location: "Platsentitet (zone eller weather)",
      ed_outdoor: "Utetemperatursensor",
      ed_supply: "Framledningstemperatur (T1)",
      ed_return: "Returtemperatur (T2)",
      ed_cooling: "Avkylning / ΔT-sensor",
      ed_volume: "Volym- eller flödessensor",
      ed_power: "Värmeeffektsensor",
      ed_rt_target: "Optimalt returmål",
      ed_rt_limit: "Övre returgräns",
      ed_min_dt: "Min. ΔT mål",
      ed_stat_override: "Manuellt energi-statistik-ID",
      ed_cost_override: "Manuellt kostnads-statistik-ID",
      ed_sec_basic: "Allmänt & väder",
      ed_sec_hydronic: "Rörsensorer & gränser (valfri)",
      ed_sec_override: "Avancerade manuella ID:n (valfri)",
      ed_help_hdd: "Utetemperatur där uppvärmning startar (vanligtvis 15–18 °C).",
      ed_help_mode: "Lokal skickar aldrig data externt. Open-Meteo får avrundade koordinater (~1 km) utan referrer.",
      ed_help_location: "Används bara när Open-Meteo är aktiverat (zone.* eller weather.*).",
      ed_help_stat: "Hitta ID:n under Utvecklarverktyg → Statistik.",
      ed_help_thresholds: "Ange returgränser (t.ex. 30 / 40 °C) för statusmärken.",
      ed_privacy_note: "Open-Meteo gratis-API är icke-kommersiellt (CC BY 4.0) och får endast ~1 km koordinater vid val.",
      ed_auto_placeholder: "Auto",
      ed_err_thresholds: "Returmålet bör vara ≤ övre gränsen.",
      ed_unit_tablist: "Visningsenhet",
      ed_chart_tablist: "Sekundär diagramvy",
      tab_hourly: "24t Dygnsrytm",
      chart_hourly_title: "Genomsnittlig dygnsrytm (24t)",
      daily_avg_lbl: "Snitt",
      exp_lbl: "förv.",
      legend_exp: "Förväntat",
      legend_peak: "Topptimme",
      ins_title: "Insikter & Trender",
      ins_sub_weather: "väderkorrelerad",
      ins_anom_title: "Ovanligt hög förbrukning",
      ins_anom_body_sig: "{date}: {actual} mot ~{expected} förväntat för vädret (+{pct}%). Kontrollera termostater, drag eller varmvatten.",
      ins_anom_body_wd: "{date}: {actual} mot ~{expected} typiskt för veckodagen (+{pct}%). Kontrollera inställningar eller varmvatten.",
      ins_sens_title: "+{val} {unit}/dag per {deg} kallare (R² {r2}%)",
      ins_sens_body: "Under {n} dagar lägger 1{deg} kallare till ~{val} {unit}/dag",
      ins_sens_cost: " (~{cost}/dag)",
      ins_latest_cmp: "Senaste dygn ({date}, {temp}): {actual} mot ~{expected} förväntat ({diff}).",
      ins_dhw_summer: "Baslast varmvatten + tomgång: ~{mo}/mån (~{day}/dag på sommaren).",
      ins_dhw_extrap: "Uppskattad varmvattenbas: ~{mo}/mån (~{day}/dag).",
      ins_rhythm_title: "Dygnsrytm",
      ins_rhythm_body: "Topptimme är kl. {peakHour} med {peakVal} {unit}/t, medan nattnivån ligger runt ~{minVal} {unit}/t ({minHour}).",
      ins_ret_title: "Returtemp. & Avkylning",
      ins_ret_ytd: "Årssnitt",
      ins_ret_12m: "12-mån snitt",
      ins_ret_live: "Aktuellt värde",
      ins_ret_to_target: "{d} över optimalt mål ({t})",
      ins_ret_at_target: "{d} under optimalt mål ({t})",
      ins_ret_to_limit: "{d} under gräns ({l})",
      ins_ret_over_limit: "{d} över gräns ({l})",
      ins_ret_flow: "{s} → {r} = {dt} avkylning.",
      ins_ret_tip: "Tips: ange returmål/gräns i editorn för statusmärken.",
      ins_hdd_title: "Effektivitet per graddag ({unit}/HDD)",
      ins_hdd_yoy: "{curYear} ligger på {curVal} mot {prevVal} under {prevYear}:",
      ins_hdd_single: "{curYear} ligger på {curVal} ({days} dagar).",
      ins_area_title: "Byggnadsintensitet",
      ins_area_body: "Prognos {val} {unit}/{areaUnit}/år",
      ins_area_wk: " · värmeförlust {w} W/(m²·K)",
      band_low_energy: "Lågenergi",
      band_good: "Bra",
      band_average: "Medel",
      band_high: "Hög",
      ins_tip_title: "Föreslaget nästa steg",
      ins_tip_outdoor_ready: "Ingen lokal utehistorik hittades i offline-läge. Byt Utetemperaturläge till Auto i editorn (~1 km väder för {loc}) — eller välj en lokal sensor — för W/K, förväntat-mot-faktiskt och flerårig HDD.",
      ins_tip_outdoor_noloc: "Ingen lokal utehistorik hittades. Lägg till en lokal utegivare med långtidshistorik eller ange hemplats i HA och välj Auto.",
      ins_tip_outdoor_auto: "Ingen utehistorik hämtad ännu. Välj en lokal sensor eller zone.*/weather.* i editorn.",
      ins_tip_cost: "Koppla en kostnadssensor eller fast avgift under Inställningar → Dashboards → Energi → Värme för kostnadsprognoser.",
      ed_heated_area: "Uppvärmd yta (valfri)",
      ed_help_area: "Visar {unit}/{areaUnit}/år och W/(m²·K) under Insikter.",
      ed_compact: "Insikter-layout",
      ed_compact_std: "Utfälld (standard)",
      ed_compact_col: "Ihopfälld (kompakt)",
      more_info_hint: "Öppna detaljer",
    },
  };

  // --- Security & Generic Helpers ---
  const hasOwn = (obj, key) =>
    obj !== null && obj !== undefined && typeof obj === "object"
      ? Object.prototype.hasOwnProperty.call(obj, key)
      : false;

  const esc = (v) =>
    String(v ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");

  const isSafePath = (p) =>
    typeof p === "string" && /^\/(?![/\\])[^\r\n\u0000-\u001f\u007f\u2028\u2029]*$/.test(p);

  const cssEsc = (v) => {
    const s = String(v ?? "");
    if (typeof CSS !== "undefined" && typeof CSS.escape === "function") return CSS.escape(s);
    return s.replace(/["\\]/g, "\\$&");
  };

  const navigate = (path) => {
    if (!isSafePath(path) || typeof history === "undefined" || typeof location === "undefined") return;
    if (location.pathname === path) return;
    try {
      history.pushState(null, "", path);
      if (typeof window !== "undefined" && typeof CustomEvent === "function") {
        window.dispatchEvent(new CustomEvent("location-changed", { detail: { replace: false } }));
      }
    } catch (_) {
      // Sandboxed iframe / preview
    }
  };

  const fin = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const parseNum = (v) => {
    if (typeof v === "number") return Number.isFinite(v) ? v : null;
    if (typeof v === "string" && v.trim() !== "") {
      const n = Number(v);
      return Number.isFinite(n) ? n : null;
    }
    return null;
  };

  const normText = (v) =>
    String(v ?? "")
      .replace(/Δ/g, " delta ")
      .toLowerCase()
      .replace(/ø/g, "o")
      .replace(/æ/g, "ae")
      .replace(/å/g, "a")
      .replace(/ä/g, "a")
      .replace(/ö/g, "o")
      .replace(/ü/g, "u")
      .replace(/ß/g, "ss")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, " ")
      .trim();

  const toCelsius = (val, unit, isDelta = false) => {
    const n = fin(val);
    if (n === null) return null;
    const u = String(unit || "").trim().toUpperCase();
    if (u === "°F" || u === "F") return isDelta ? n / 1.8 : (n - 32) / 1.8;
    if (u === "K") return isDelta ? n : n - 273.15;
    return n;
  };

  const fromCelsius = (valC, unit, isDelta = false) => {
    const n = fin(valC);
    if (n === null) return null;
    const u = String(unit || "").trim().toUpperCase();
    if (u === "°F" || u === "F") return isDelta ? n * 1.8 : n * 1.8 + 32;
    if (u === "K") return isDelta ? n : n + 273.15;
    return n;
  };

  const roundCoord = (v) => {
    const n = fin(v);
    if (n === null) return null;
    return Math.round(n * 100) / 100;
  };

  const friendlyLabel = (eid, stateObj, fallback) => {
    const raw = stateObj?.attributes?.friendly_name || fallback || eid || "";
    return String(raw).trim();
  };

  const parseYmdUtc = (ymd) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || ""));
    if (!m) return NaN;
    return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  };

  const fmtYmdUtc = (ms) => new Date(ms).toISOString().slice(0, 10);

  const fmtTpl = (str, vars) =>
    String(str || "").replace(/\{(\w+)\}/g, (_, k) => (hasOwn(vars, k) ? String(vars[k]) : ""));

  const detectTempUnit = (hass) =>
    hass?.config?.unit_system?.temperature === "°F" ? "°F" : "°C";

  const detectAreaUnit = (hass) =>
    hass?.config?.unit_system?.length === "mi" || detectTempUnit(hass) === "°F" ? "ft²" : "m²";

  const openMoreInfo = (host, entityId) => {
    if (!entityId || typeof host?.dispatchEvent !== "function" || typeof CustomEvent !== "function") return;
    host.dispatchEvent(new CustomEvent("hass-more-info", {
      bubbles: true,
      composed: true,
      detail: { entityId },
    }));
  };

  // --- Adaptive Outdoor Temperature Classification ---
  const classifyOutdoorCandidate = (sid, stateObj, entityReg, meta) => {
    const unit = stateObj?.attributes?.unit_of_measurement || meta?.unit_of_measurement || "";
    const dc = stateObj?.attributes?.device_class || "";
    const unitClass = meta?.unit_class || "";
    const isTemp = unitClass === "temperature"
      || ["°C", "°F", "K"].includes(unit)
      || dc === "temperature";
    if (!isTemp || dc === "temperature_delta") {
      return { sid, tier: "exclude", score: -Infinity };
    }
    const text = normText(`${sid || ""} ${stateObj?.attributes?.friendly_name || ""} ${meta?.name || ""}`);
    if (HARD_EXCLUDE_RE.test(text)) {
      return { sid, tier: "exclude", score: -Infinity };
    }

    const hasStrong = STRONG_OUTDOOR_RE.test(text);
    const hasPlace = OUTDOOR_PLACE_RE.test(text);
    // Reject boiler/heat-pump probes unless explicitly outdoor-tagged
    if (/\b(boiler|kedel|heat pump|varmepumpe)\b/.test(text) && !hasStrong && !hasPlace) {
      return { sid, tier: "exclude", score: -Infinity };
    }

    let score = 0;
    if (hasStrong) score += 40;
    if (hasPlace) score += 25;
    // Apply weather-platform bonus only when an outdoor or placement cue is already present
    if ((hasStrong || hasPlace) && entityReg?.platform && WEATHER_PLATFORMS.has(entityReg.platform)) {
      score += 20;
    }

    const isApproxCue = APPROX_CUE_RE.test(text);
    if (isApproxCue && (score >= 15 || APPROX_PLACE_RE.test(text))) {
      return { sid, tier: "approximate", score: Math.max(10, score) };
    }
    if (score >= 25) {
      return { sid, tier: "dedicated", score };
    }
    return { sid, tier: "exclude", score: 0 };
  };

  // --- Location & Live Weather Resolver (zone.* and weather.* only; never moving trackers) ---
  const sortWeatherIds = (ids, states, locNameNorm) =>
    [...ids].sort((a, b) => {
      const na = normText(`${a} ${states[a]?.attributes?.friendly_name || ""}`);
      const nb = normText(`${b} ${states[b]?.attributes?.friendly_name || ""}`);
      const sa = (HOME_WORDS_RE.test(na) ? 2 : 0) + (locNameNorm && na.includes(locNameNorm) ? 1 : 0);
      const sb = (HOME_WORDS_RE.test(nb) ? 2 : 0) + (locNameNorm && nb.includes(locNameNorm) ? 1 : 0);
      return sb - sa || a.localeCompare(b);
    });

  const resolveLocationAndWeather = (cfg, hass) => {
    const states = hass?.states || {};
    const hCfg = hass?.config || {};
    const homeFallback = hCfg.location_name || "";

    const extractCoords = (eid) => {
      if (!eid || !(eid.startsWith("zone.") || eid.startsWith("weather.")) || !hasOwn(states, eid)) return null;
      const attrs = states[eid]?.attributes || {};
      const lat = fin(attrs.latitude);
      const lon = fin(attrs.longitude);
      if (lat === null || lon === null) return null;
      if (Math.abs(lat) > 90 || Math.abs(lon) > 180 || (lat === 0 && lon === 0)) return null;
      return {
        lat: roundCoord(lat),
        lon: roundCoord(lon),
        label: friendlyLabel(eid, states[eid], homeFallback),
        sourceEid: eid,
      };
    };

    const getFallbackHomeCoords = (labelOverride) => {
      const zHome = extractCoords("zone.home");
      if (zHome) return { ...zHome, label: labelOverride || zHome.label || homeFallback };
      const cLat = fin(hCfg.latitude);
      const cLon = fin(hCfg.longitude);
      if (cLat !== null && cLon !== null && Math.abs(cLat) <= 90 && Math.abs(cLon) <= 180 && (cLat !== 0 || cLon !== 0)) {
        return {
          lat: roundCoord(cLat),
          lon: roundCoord(cLon),
          label: labelOverride || homeFallback,
          sourceEid: "hass.config",
        };
      }
      return null;
    };

    const locEid = cfg?.location_entity ? String(cfg.location_entity).trim() : "";
    const outEid = cfg?.outdoor_temp_entity ? String(cfg.outdoor_temp_entity).trim() : "";
    const locNameNorm = normText(homeFallback);
    const weatherIds = sortWeatherIds(
      Object.keys(states).filter((id) => id.startsWith("weather.")),
      states,
      locNameNorm
    );

    let location = null;
    if (locEid && (locEid.startsWith("zone.") || locEid.startsWith("weather."))) {
      location = extractCoords(locEid);
      if (!location && locEid.startsWith("weather.") && hasOwn(states, locEid)) {
        location = getFallbackHomeCoords(friendlyLabel(locEid, states[locEid], homeFallback));
      }
    }
    if (!location && outEid && (outEid.startsWith("zone.") || outEid.startsWith("weather."))) {
      location = extractCoords(outEid);
      if (!location && outEid.startsWith("weather.") && hasOwn(states, outEid)) {
        location = getFallbackHomeCoords(friendlyLabel(outEid, states[outEid], homeFallback));
      }
    }
    if (!location) location = getFallbackHomeCoords(null);
    if (!location) {
      for (const wid of weatherIds) {
        const c = extractCoords(wid);
        if (c) { location = c; break; }
      }
    }

    const toWeatherInfo = (eid) => {
      if (!eid || !eid.startsWith("weather.") || !hasOwn(states, eid)) return null;
      const st = states[eid];
      const attrs = st?.attributes || {};
      const rawT = parseNum(attrs.temperature);
      if (rawT === null) return null;
      const tUnit = attrs.temperature_unit || hCfg?.unit_system?.temperature || "°C";
      return {
        eid,
        label: friendlyLabel(eid, st, homeFallback),
        tempC: toCelsius(rawT, tUnit, false),
      };
    };

    let liveWeather = null;
    if (outEid && outEid.startsWith("weather.")) liveWeather = toWeatherInfo(outEid);
    if (!liveWeather && locEid && locEid.startsWith("weather.")) liveWeather = toWeatherInfo(locEid);
    if (!liveWeather) {
      for (const wid of weatherIds) {
        const info = toWeatherInfo(wid);
        if (info) { liveWeather = info; break; }
      }
    }

    return { location, liveWeather };
  };

  // --- Open-Meteo Hardened Client (opt-in, no-referrer, negative backoff, dedup, bounded cache) ---
  const validateCachePayload = (parsed, now) => {
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const ts = fin(parsed.ts);
    if (ts === null || ts > now || now - ts >= OPEN_METEO_CACHE_TTL_MS) return null;
    if (!Array.isArray(parsed.entries) || parsed.entries.length > OPEN_METEO_MAX_ROWS) return null;
    const map = new Map();
    for (const item of parsed.entries) {
      if (!Array.isArray(item) || item.length !== 2) continue;
      const [d, v] = item;
      if (typeof d !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
      if (typeof v !== "number" || !Number.isFinite(v) || v < -90 || v > 65) continue;
      map.set(d, v);
    }
    return map.size > 0 ? { ts, entries: [...map.entries()], map } : null;
  };

  const pruneSessionCache = () => {
    try {
      if (typeof sessionStorage === "undefined") return;
      const now = Date.now();
      const kept = [];
      const toRemove = [];
      for (let i = 0; i < sessionStorage.length; i += 1) {
        const k = sessionStorage.key(i);
        if (!k || !k.startsWith(OPEN_METEO_PREFIX)) continue;
        try {
          const parsed = JSON.parse(sessionStorage.getItem(k) || "null");
          const valid = validateCachePayload(parsed, now);
          if (!valid) toRemove.push(k);
          else kept.push({ k, ts: valid.ts });
        } catch (_) {
          toRemove.push(k);
        }
      }
      toRemove.forEach((k) => sessionStorage.removeItem(k));
      if (kept.length > OPEN_METEO_MAX_CACHE_ENTRIES) {
        kept.sort((a, b) => a.ts - b.ts);
        kept.slice(0, kept.length - OPEN_METEO_MAX_CACHE_ENTRIES).forEach((e) => sessionStorage.removeItem(e.k));
      }
    } catch (_) {
      // sessionStorage unavailable
    }
  };

  const pruneMemoryCache = () => {
    const now = Date.now();
    for (const [k, v] of OPEN_METEO_CACHE.entries()) {
      if (!v || now - v.ts >= OPEN_METEO_CACHE_TTL_MS) OPEN_METEO_CACHE.delete(k);
    }
    if (OPEN_METEO_CACHE.size > OPEN_METEO_MAX_CACHE_ENTRIES) {
      const oldest = [...OPEN_METEO_CACHE.entries()].sort((a, b) => a[1].ts - b[1].ts);
      oldest.slice(0, oldest.length - OPEN_METEO_MAX_CACHE_ENTRIES).forEach(([k]) => OPEN_METEO_CACHE.delete(k));
    }
  };

  const readOpenMeteoCache = (cacheKey) => {
    const now = Date.now();
    const mem = OPEN_METEO_CACHE.get(cacheKey);
    if (mem) {
      const valid = validateCachePayload(mem, now);
      if (valid) return valid.map;
      OPEN_METEO_CACHE.delete(cacheKey);
    }
    try {
      if (typeof sessionStorage !== "undefined") {
        const raw = sessionStorage.getItem(cacheKey);
        if (raw) {
          const parsed = JSON.parse(raw);
          const valid = validateCachePayload(parsed, now);
          if (valid) {
            OPEN_METEO_CACHE.set(cacheKey, { ts: valid.ts, entries: valid.entries });
            pruneMemoryCache();
            return valid.map;
          }
          sessionStorage.removeItem(cacheKey);
        }
      }
    } catch (_) {
      // sessionStorage unavailable
    }
    return null;
  };

  const writeOpenMeteoCache = (cacheKey, map) => {
    if (!map || map.size === 0) return;
    const entries = [...map.entries()].slice(0, OPEN_METEO_MAX_ROWS);
    const payload = { ts: Date.now(), entries };
    OPEN_METEO_CACHE.set(cacheKey, payload);
    pruneMemoryCache();
    try {
      if (typeof sessionStorage !== "undefined") {
        sessionStorage.setItem(cacheKey, JSON.stringify(payload));
        pruneSessionCache();
      }
    } catch (_) {
      // QuotaExceeded or unavailable
    }
  };

  const isNegativeCached = (cacheKey) => {
    const until = OPEN_METEO_FAIL_CACHE.get(cacheKey);
    if (!until) return false;
    if (Date.now() < until) return true;
    OPEN_METEO_FAIL_CACHE.delete(cacheKey);
    return false;
  };

  const recordNegativeCache = (cacheKey, retryAfterHeader) => {
    let waitMs = OPEN_METEO_FAIL_TTL_MS;
    const ra = parseNum(retryAfterHeader);
    if (ra !== null && ra > 0) {
      waitMs = Math.min(24 * 3600 * 1000, Math.max(60 * 1000, ra * 1000));
    }
    OPEN_METEO_FAIL_CACHE.set(cacheKey, Date.now() + waitMs);
  };

  const parseOpenMeteoDaily = (json, map, startDate, endDate) => {
    const times = json?.daily?.time;
    const vals = json?.daily?.temperature_2m_mean;
    if (!Array.isArray(times) || !Array.isArray(vals)) return 0;
    const limit = Math.min(OPEN_METEO_MAX_ROWS, times.length, vals.length);
    let added = 0;
    for (let i = 0; i < limit; i += 1) {
      const d = times[i];
      const v = vals[i];
      if (typeof d !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
      if (typeof v !== "number" || !Number.isFinite(v) || v < -90 || v > 65) continue;
      if (startDate && d < startDate) continue;
      if (endDate && d > endDate) continue;
      if (!map.has(d)) {
        map.set(d, v);
        added += 1;
      }
    }
    return added;
  };

  const fetchOpenMeteoDaily = async (lat, lon, startDate, endDate, tz, signal) => {
    if (typeof fetch !== "function") return null;
    const latNum = fin(lat);
    const lonNum = fin(lon);
    if (latNum === null || lonNum === null || Math.abs(latNum) > 90 || Math.abs(lonNum) > 180) return null;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(startDate || "")) || !/^\d{4}-\d{2}-\d{2}$/.test(String(endDate || ""))) {
      return null;
    }
    if (startDate > endDate) return null;

    const lat2 = roundCoord(latNum);
    const lon2 = roundCoord(lonNum);
    const tzStr = String(tz || "auto");
    const tzParam = encodeURIComponent(tzStr);
    const cacheKey = `${OPEN_METEO_PREFIX}${lat2},${lon2}:${startDate}:${endDate}:${tzStr}`;
    const cached = readOpenMeteoCache(cacheKey);
    if (cached) return cached;
    if (isNegativeCached(cacheKey)) return null;

    const runFetch = async () => {
      const reqOpts = {
        signal,
        referrerPolicy: "no-referrer",
        credentials: "omit",
        mode: "cors",
      };
      const map = new Map();
      let retryAfter = null;
      try {
        const archiveUrl = `https://archive-api.open-meteo.com/v1/archive?latitude=${lat2}&longitude=${lon2}&start_date=${encodeURIComponent(startDate)}&end_date=${encodeURIComponent(endDate)}&daily=temperature_2m_mean&timezone=${tzParam}`;
        const archRes = await fetch(archiveUrl, reqOpts);
        if (archRes && archRes.ok) {
          const archJson = await archRes.json();
          parseOpenMeteoDaily(archJson, map, startDate, endDate);
        } else if (archRes && archRes.status === 429) {
          retryAfter = archRes.headers?.get?.("Retry-After") ?? null;
        }
      } catch (_) {
        // Archive unavailable; still check forecast tail if recent
      }

      // Isolate forecast-tail fetch so a forecast error/timeout never discards valid archive data
      const endMs = parseYmdUtc(endDate);
      const startMs = parseYmdUtc(startDate);
      const nowD = new Date();
      const todayMs = Date.UTC(nowD.getUTCFullYear(), nowD.getUTCMonth(), nowD.getUTCDate());
      let needForecast = false;
      if (Number.isFinite(endMs) && Number.isFinite(startMs) && todayMs - endMs <= 10 * 86400000) {
        for (let d = 0; d < 7; d += 1) {
          const cur = endMs - d * 86400000;
          if (cur < startMs) break;
          if (!map.has(fmtYmdUtc(cur))) {
            needForecast = true;
            break;
          }
        }
      }
      if (needForecast && !(signal && signal.aborted)) {
        try {
          const fcUrl = `https://api.open-meteo.com/v1/forecast?latitude=${lat2}&longitude=${lon2}&past_days=10&forecast_days=1&daily=temperature_2m_mean&timezone=${tzParam}`;
          const fcRes = await fetch(fcUrl, reqOpts);
          if (fcRes && fcRes.ok) {
            const fcJson = await fcRes.json();
            parseOpenMeteoDaily(fcJson, map, startDate, endDate);
          } else if (fcRes && fcRes.status === 429 && !retryAfter) {
            retryAfter = fcRes.headers?.get?.("Retry-After") ?? null;
          }
        } catch (_) {
          // Keep whatever archive data we already have
        }
      }

      if (map.size === 0) {
        if (!(signal && signal.aborted)) recordNegativeCache(cacheKey, retryAfter);
        return null;
      }
      writeOpenMeteoCache(cacheKey, map);
      return map;
    };

    const existing = OPEN_METEO_INFLIGHT.get(cacheKey);
    if (existing) return existing;
    const p = runFetch().finally(() => { OPEN_METEO_INFLIGHT.delete(cacheKey); });
    OPEN_METEO_INFLIGHT.set(cacheKey, p);
    return p;
  };

  const applyDailyTempMap = (dailyRows, primaryMap, backfillMap) => {
    let primaryDays = 0;
    let backfillDays = 0;
    let totalHeatDays = 0;
    let coveredDays = 0;
    const rows = (dailyRows || []).map((r) => {
      const hasHeat = fin(r.kwh) !== null && r.kwh > 0;
      if (hasHeat) totalHeatDays += 1;
      const pVal = primaryMap && primaryMap.has(r.key) ? fin(primaryMap.get(r.key)) : null;
      const bVal = pVal === null && backfillMap && backfillMap.has(r.key) ? fin(backfillMap.get(r.key)) : null;
      const temp = pVal !== null ? pVal : bVal;
      if (hasHeat && pVal !== null) primaryDays += 1;
      else if (hasHeat && bVal !== null) backfillDays += 1;
      if (hasHeat && temp !== null) coveredDays += 1;
      return { ...r, temp };
    });
    return { rows, primaryDays, backfillDays, totalHeatDays, coveredDays };
  };

  // --- Per-Source Hydronic Auto-Discovery (never mixes meter A with meter B) ---
  const HYDRONIC_EXCLUDE_RE = /\b(penalty|bonus|target|limit|status|min|max|avg|average|peak|rated|monthly|yearly|annual|cost|price|tariff|energy)\b/;
  const VOLUME_UNITS = new Set(["m³", "m3", "L", "l", "m³/h", "m3/h", "L/h", "l/h", "L/min", "l/min", "m³/s", "m3/s", "L/s", "l/s", "gal", "gal/min", "GPM", "ft³", "ft3"]);
  const POWER_UNITS = new Set(["kW", "W", "MW", "BTU/h", "btu/h"]);

  const buildSourcePool = (src, states, entities) => {
    const st = states || {};
    const er = entities || {};
    const sid = src?.stat_energy_from ? String(src.stat_energy_from).trim() : "";
    if (!sid) return [];
    const anchorDevices = new Set();
    const stems = new Set();
    const stateIds = Object.keys(st);

    if (hasOwn(er, sid) && er[sid]?.device_id) {
      anchorDevices.add(er[sid].device_id);
    }
    const addStemsFromName = (rawName) => {
      const base1 = rawName.replace(/_(heat_energy|total_energy|energy|overview|consumption|forbrug|energie|verbruik)(_.*)?$/, "");
      const base2 = rawName.replace(/_(total_energy|energy|overview|consumption|forbrug|energie|verbruik)(_.*)?$/, "");
      if (base2 && base2 !== base1 && !GENERIC_STEM_TOKENS.has(base2)) stems.add(base2);
      if (base1 && !GENERIC_STEM_TOKENS.has(base1)) stems.add(base1);
    };
    if (sid.startsWith("sensor.")) {
      addStemsFromName(sid.slice(7));
    } else if (sid.includes(":")) {
      const domain = sid.split(":")[0];
      for (const eid of stateIds) {
        if (st[eid]?.attributes?.energy_statistic_id === sid) {
          if (hasOwn(er, eid) && er[eid]?.device_id) anchorDevices.add(er[eid].device_id);
          if (eid.startsWith("sensor.")) addStemsFromName(eid.slice(7));
        }
      }
      if (anchorDevices.size === 0 && domain) {
        const domDevs = new Set();
        for (const [, rec] of Object.entries(er)) {
          if (rec?.platform === domain && rec?.device_id) domDevs.add(rec.device_id);
        }
        if (domDevs.size === 1) {
          for (const d of domDevs) anchorDevices.add(d);
        }
      }
    }

    const poolSet = new Set();
    if (anchorDevices.size > 0) {
      for (const [eid, rec] of Object.entries(er)) {
        if (eid.startsWith("sensor.") && rec?.device_id && anchorDevices.has(rec.device_id) && hasOwn(st, eid)) {
          poolSet.add(eid);
        }
      }
    }
    if (poolSet.size === 0 && stems.size > 0) {
      for (const stem of stems) {
        const prefix = `sensor.${stem}_`;
        for (const eid of stateIds) {
          if (eid.startsWith(prefix)) poolSet.add(eid);
        }
      }
    }
    if (poolSet.size === 0 && src?.name) {
      const tokens = normText(src.name)
        .split(" ")
        .filter((tok) => tok.length >= 4 && !GENERIC_STEM_TOKENS.has(tok));
      for (const tok of tokens) {
        const tokRe = new RegExp(`(^| )${tok}( |$)`);
        for (const eid of stateIds) {
          if (eid.startsWith("sensor.") && tokRe.test(normText(eid.slice(7)))) {
            poolSet.add(eid);
          }
        }
      }
    }
    return [...poolSet].sort();
  };

  const discoverHydronicEntities = (cfg, sources, states, entities) => {
    const st = states || {};
    const srcList = Array.isArray(sources) ? sources : [];

    const explicitSupply = cfg?.supply_temp_entity ? String(cfg.supply_temp_entity).trim() : "";
    const explicitReturn = cfg?.return_temp_entity ? String(cfg.return_temp_entity).trim() : "";
    const explicitCooling = cfg?.cooling_entity ? String(cfg.cooling_entity).trim() : "";
    const explicitVolume = cfg?.volume_entity ? String(cfg.volume_entity).trim() : "";
    const explicitPower = cfg?.power_entity ? String(cfg.power_entity).trim() : "";

    const pickFromPool = (pool, matcher, extraScore) => {
      let best = null;
      let bestScore = -Infinity;
      for (const eid of pool) {
        if (!hasOwn(st, eid)) continue;
        const sObj = st[eid];
        const attrs = sObj?.attributes || {};
        const dc = attrs.device_class || "";
        const unit = attrs.unit_of_measurement || "";
        const txt = normText(`${eid} ${attrs.friendly_name || ""}`);
        if (!matcher(dc, unit, txt, attrs)) continue;
        let sc = parseNum(sObj?.state) !== null ? 10 : 0;
        if (extraScore) sc += extraScore(dc, unit, txt, attrs);
        if (sc > bestScore) {
          bestScore = sc;
          best = eid;
        }
      }
      return best;
    };

    const matchSupply = (dc, unit, txt) =>
      dc !== "temperature_delta"
      && (dc === "temperature" || ["°C", "°F", "K"].includes(unit))
      && /\b(forward\w*|supply\w*|flow temp\w*|t1|inlet\w*|vorlauf\w*|fremlob\w*|aanvoer\w*|framled\w*)\b/.test(txt)
      && !/\b(return\w*|retur\w*|t2|outdoor\w*|ambient|delta t|dt|cooling|afkoling|afkoeling)\b/.test(txt)
      && !HYDRONIC_EXCLUDE_RE.test(txt);

    const matchReturn = (dc, unit, txt) =>
      dc !== "temperature_delta"
      && (dc === "temperature" || ["°C", "°F", "K"].includes(unit))
      && /\b(return\w*|retur\w*|t2|outlet\w*|rucklauf\w*|retour\w*)\b/.test(txt)
      && !/\b(supply\w*|forward\w*|t1|delta t|dt|cooling|afkoling|afkoeling)\b/.test(txt)
      && !HYDRONIC_EXCLUDE_RE.test(txt);

    const matchCooling = (dc, unit, txt) =>
      (dc === "temperature_delta" || dc === "temperature" || ["°C", "K", "°F"].includes(unit))
      && /\b(cooling\w*|afkoling\w*|afkoeling\w*|delta t|dt|spreizung\w*|avkylning\w*|temp diff\w*|temperature difference|temperaturdifferenz|diff temp\w*)\b/.test(txt)
      && !HYDRONIC_EXCLUDE_RE.test(txt);

    const matchVolume = (_dc, unit, txt) =>
      VOLUME_UNITS.has(unit)
      && /\b(volume\w*|volumen\w*|flow\w*|durchfluss\w*|debiet\w*|flode\w*)\b/.test(txt)
      && !HYDRONIC_EXCLUDE_RE.test(txt);

    const matchPower = (dc, unit, txt) =>
      (dc === "power" || POWER_UNITS.has(unit))
      && /\b(power\w*|effekt\w*|leistung\w*|heizleistung\w*|vermogen\w*|rate)\b/.test(txt)
      && !HYDRONIC_EXCLUDE_RE.test(txt);

    let chosenPool = [];
    for (const src of srcList) {
      const p = buildSourcePool(src, st, entities);
      if (!chosenPool.length && p.length) chosenPool = p;
      const hasAny = p.some((eid) => {
        const sObj = st[eid];
        const a = sObj?.attributes || {};
        const txt = normText(`${eid} ${a.friendly_name || ""}`);
        return matchSupply(a.device_class || "", a.unit_of_measurement || "", txt)
          || matchReturn(a.device_class || "", a.unit_of_measurement || "", txt)
          || matchCooling(a.device_class || "", a.unit_of_measurement || "", txt);
      });
      if (hasAny) { chosenPool = p; break; }
    }

    const autoFields = [];
    const supplyEid = explicitSupply || pickFromPool(chosenPool, matchSupply);
    if (!explicitSupply && supplyEid) autoFields.push("supply");

    const returnEid = explicitReturn || pickFromPool(chosenPool, matchReturn);
    if (!explicitReturn && returnEid) autoFields.push("return");

    const coolingEid = explicitCooling || pickFromPool(chosenPool, matchCooling, (dc) => (dc === "temperature_delta" ? 5 : 0));
    if (!explicitCooling && coolingEid) autoFields.push("cooling");

    const volumeEid = explicitVolume || pickFromPool(chosenPool, matchVolume, (_dc, unit, txt, attrs) => {
      let sc = 0;
      if (/\/(h|min|s)$/i.test(unit) || unit === "GPM") sc += 6;
      if (/\b(latest day|daily|idag|today)\b/.test(txt)) sc += 4;
      if (attrs.state_class === "total_increasing") sc -= 3;
      return sc;
    });
    if (!explicitVolume && volumeEid) autoFields.push("volume");

    let rateCandidate = null;
    for (const src of srcList) {
      if (src?.stat_rate && hasOwn(st, src.stat_rate)) {
        rateCandidate = src.stat_rate;
        break;
      }
    }
    const powerEid = explicitPower || rateCandidate || pickFromPool(chosenPool, matchPower);
    if (!explicitPower && powerEid) autoFields.push("power");

    return {
      supplyEid: supplyEid || null,
      returnEid: returnEid || null,
      coolingEid: coolingEid || null,
      volumeEid: volumeEid || null,
      powerEid: powerEid || null,
      autoDiscovered: autoFields.length > 0,
      autoFields,
    };
  };

  // --- Timestamp, Locale & Unit Helpers ---
  const toMs = (val) => {
    if (typeof val === "number" && Number.isFinite(val)) {
      // Guard epoch-seconds values (before ~year 2286 in seconds is < 1e11)
      return val > 0 && val < 1e11 ? val * 1000 : val;
    }
    if (typeof val === "string") {
      const trimmed = val.trim();
      if (trimmed !== "" && /^-?\d+(\.\d+)?$/.test(trimmed)) {
        const num = Number(trimmed);
        if (Number.isFinite(num)) return num > 0 && num < 1e11 ? num * 1000 : num;
      }
      const parsed = Date.parse(val);
      if (Number.isFinite(parsed)) return parsed;
    }
    return NaN;
  };

  const fmtDateKey = (ms, tz, mode) => {
    try {
      const d = new Date(ms);
      const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: tz || "UTC",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).formatToParts(d);
      const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
      return mode === "month" ? `${map.year}-${map.month}` : `${map.year}-${map.month}-${map.day}`;
    } catch (_) {
      const iso = new Date(ms).toISOString();
      return mode === "month" ? iso.slice(0, 7) : iso.slice(0, 10);
    }
  };

  const browserTz = () => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    } catch (_) {
      return "UTC";
    }
  };

  const resolveLang = (cfgLang, hassLang) => {
    if (cfgLang && cfgLang !== "auto" && hasOwn(I18N, cfgLang)) return cfgLang;
    const base = String(hassLang || "en").toLowerCase().slice(0, 2);
    return hasOwn(I18N, base) ? base : "en";
  };

  const localeFor = (lang, hassLocale) => {
    if (typeof hassLocale === "string" && /^[a-z]{2}(-[A-Z]{2})?$/i.test(hassLocale)) return hassLocale;
    const map = { da: "da-DK", de: "de-DE", nl: "nl-NL", sv: "sv-SE", en: "en-GB" };
    return hasOwn(map, lang) ? map[lang] : "en-GB";
  };

  const fmtNum = (n, dec, lang, hassLocale) => {
    if (n === null || n === undefined || !Number.isFinite(n)) return "–";
    const loc = localeFor(lang, hassLocale);
    try {
      return n.toLocaleString(loc, {
        minimumFractionDigits: dec,
        maximumFractionDigits: dec,
      });
    } catch (_) {
      return n.toFixed(dec);
    }
  };

  const fmtAxisNum = (n, unit, lang, hassLocale) => {
    if (n === null || n === undefined || !Number.isFinite(n)) return "";
    if (Math.abs(n) >= 10000) {
      try {
        return new Intl.NumberFormat(localeFor(lang, hassLocale), {
          notation: "compact",
          maximumFractionDigits: 1,
        }).format(n);
      } catch (_) {
        return `${(n / 1000).toFixed(1)}k`;
      }
    }
    return fmtNum(n, energyDecimals(unit, n), lang, hassLocale);
  };

  const fmtCurrency = (n, currency, lang, hassLocale) => {
    if (n === null || n === undefined || !Number.isFinite(n)) return "–";
    const dec = Math.abs(n) >= 100 ? 0 : 2;
    const cur = typeof currency === "string" && currency.trim() ? currency.trim().toUpperCase() : "";
    if (!cur) return fmtNum(n, dec, lang, hassLocale);
    try {
      return new Intl.NumberFormat(localeFor(lang, hassLocale), {
        style: "currency",
        currency: cur,
        minimumFractionDigits: dec,
        maximumFractionDigits: dec,
      }).format(n);
    } catch (_) {
      return `${fmtNum(n, dec, lang, hassLocale)} ${cur}`;
    }
  };

  const fmtMonthShort = (ym, lang, hassLocale, includeYear) => {
    const m = /^(\d{4})-(\d{2})$/.exec(String(ym || ""));
    if (!m) return String(ym || "");
    const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, 15));
    try {
      const mon = new Intl.DateTimeFormat(localeFor(lang, hassLocale), {
        month: "short",
        timeZone: "UTC",
      }).format(d).replace(/\.$/, "");
      return includeYear ? `${mon} '${m[1].slice(2)}` : mon;
    } catch (_) {
      return includeYear ? `${m[2]}/${m[1].slice(2)}` : m[2];
    }
  };

  const convertEnergy = (kwh, unit) => {
    const val = fin(kwh);
    if (val === null) return null;
    const factor = hasOwn(UNIT_FACTOR, unit) ? UNIT_FACTOR[unit] : 1;
    return val * factor;
  };

  const energyDecimals = (unit, val) => {
    if (unit === "MWh" || unit === "GJ" || unit === "MMBtu") return Math.abs(val || 0) >= 10 ? 1 : 2;
    if (unit === "therm" || unit === "MJ") return Math.abs(val || 0) >= 100 ? 0 : 1;
    return Math.abs(val || 0) >= 100 ? 0 : 1;
  };

  const resolveUnit = (prefUnit, sources, states, sumMetaMap) => {
    if (prefUnit && prefUnit !== "auto" && hasOwn(UNIT_FACTOR, prefUnit)) return prefUnit;
    for (const s of sources || []) {
      const sid = s?.stat_energy_from;
      const uState = sid && hasOwn(states, sid) ? states[sid]?.attributes?.unit_of_measurement : null;
      const uMeta = sid && sumMetaMap instanceof Map ? sumMetaMap.get(sid)?.unit_of_measurement : null;
      const u = uState || uMeta;
      if (u && hasOwn(UNIT_FACTOR, u)) return u;
    }
    return "kWh";
  };

  // --- Pure Analytics Helpers ---
  const annualizeFixedCosts = (fixedCosts, states) => {
    let annual = 0;
    let count = 0;
    let skippedCount = 0;
    for (const fc of Array.isArray(fixedCosts) ? fixedCosts : []) {
      if (!fc || fc.resource !== "heat") continue;
      if (!hasOwn(PERIOD_FACTOR, fc.period)) continue;
      const factor = PERIOD_FACTOR[fc.period];
      let amount = fin(fc.number_amount);
      if (amount === null && fc.entity_amount) {
        amount = hasOwn(states, fc.entity_amount) ? parseNum(states[fc.entity_amount]?.state) : null;
      }
      if (amount === null || amount < 0) {
        skippedCount += 1;
        continue;
      }
      annual += amount * factor;
      count += 1;
    }
    return { annual, monthly: annual / 12, count, skippedCount };
  };

  const trimTrailingZeroDays = (rows, tz) => {
    const out = Array.isArray(rows) ? [...rows] : [];
    const todayKey = tz ? fmtDateKey(Date.now(), tz, "day") : null;
    while (out.length > 0) {
      const last = out[out.length - 1];
      if (todayKey && last.key >= todayKey) {
        out.pop();
        continue;
      }
      if (!(fin(last.kwh) > 0)) {
        out.pop();
        continue;
      }
      break;
    }
    return out;
  };

  const mergeStatSeries = (statsMap, energyIds, costIds, tempId, tz, mode) => {
    const buckets = new Map();
    const touch = (key, ms) => {
      let row = buckets.get(key);
      if (!row) {
        row = { key, startMs: ms, kwh: 0, hasEnergy: false, cost: 0, hasCost: false, tempSum: 0, tempCount: 0 };
        buckets.set(key, row);
      }
      return row;
    };

    const getPts = (sid) =>
      statsMap && hasOwn(statsMap, sid) && Array.isArray(statsMap[sid]) ? statsMap[sid] : [];

    for (const sid of new Set(energyIds || [])) {
      for (const pt of getPts(sid)) {
        if (!pt || typeof pt !== "object") continue;
        const ms = toMs(pt.start);
        const chg = fin(pt.change);
        if (!Number.isFinite(ms) || chg === null) continue;
        const row = touch(fmtDateKey(ms, tz, mode), ms);
        row.kwh += chg;
        row.hasEnergy = true;
      }
    }
    for (const sid of new Set(costIds || [])) {
      for (const pt of getPts(sid)) {
        if (!pt || typeof pt !== "object") continue;
        const ms = toMs(pt.start);
        const chg = fin(pt.change);
        if (!Number.isFinite(ms) || chg === null) continue;
        const row = touch(fmtDateKey(ms, tz, mode), ms);
        row.cost += chg;
        row.hasCost = true;
      }
    }
    if (tempId) {
      for (const pt of getPts(tempId)) {
        if (!pt || typeof pt !== "object") continue;
        const ms = toMs(pt.start);
        const mean = fin(pt.mean);
        if (!Number.isFinite(ms) || mean === null) continue;
        const row = touch(fmtDateKey(ms, tz, mode), ms);
        row.tempSum += mean;
        row.tempCount += 1;
      }
    }

    return [...buckets.values()]
      .sort((a, b) => a.key.localeCompare(b.key))
      .map((r) => ({
        key: r.key,
        startMs: r.startMs,
        kwh: r.hasEnergy ? Math.max(0, r.kwh) : null,
        cost: r.hasCost ? r.cost : null,
        temp: r.tempCount > 0 ? r.tempSum / r.tempCount : null,
      }));
  };

  const attachDailyVolume = (dailyRows, statsMap, volumeSumEid, tz) => {
    const rows = Array.isArray(dailyRows) ? dailyRows : [];
    if (!volumeSumEid || !statsMap || !hasOwn(statsMap, volumeSumEid) || !Array.isArray(statsMap[volumeSumEid])) {
      return rows;
    }
    const volMap = new Map();
    for (const pt of statsMap[volumeSumEid]) {
      if (!pt || typeof pt !== "object") continue;
      const ms = toMs(pt.start);
      const chg = fin(pt.change);
      if (!Number.isFinite(ms) || chg === null || chg < 0) continue;
      const k = fmtDateKey(ms, tz, "day");
      volMap.set(k, (volMap.get(k) || 0) + chg);
    }
    return rows.map((r) => ({ ...r, vol: volMap.has(r.key) ? volMap.get(r.key) : null }));
  };

  const computeEnergySignature = (dailyRows, hddBase = DEFAULT_HDD_BASE, allDailyRows = null) => {
    const base = Number.isFinite(hddBase) ? hddBase : DEFAULT_HDD_BASE;
    const valid = (dailyRows || []).filter(
      (r) => fin(r.kwh) !== null && r.kwh > 0 && fin(r.temp) !== null
    );
    const heating = valid.filter((r) => r.temp < base);
    const warm = valid.filter((r) => r.temp >= base);
    const allValid = Array.isArray(allDailyRows) && allDailyRows.length
      ? allDailyRows.filter((r) => fin(r.kwh) !== null && r.kwh > 0 && fin(r.temp) !== null)
      : valid;
    const allWarm = allValid.filter((r) => r.temp >= base);

    let slope = null;
    let intercept = null;
    let r2 = null;
    let heatLossWPerK = null;
    let kwhPerDegC = null;
    let tempSpan = 0;

    if (heating.length >= 2) {
      const temps = heating.map((p) => p.temp);
      tempSpan = Math.max(...temps) - Math.min(...temps);
      const n = heating.length;
      const mx = temps.reduce((s, x) => s + x, 0) / n;
      const my = heating.reduce((s, p) => s + p.kwh, 0) / n;
      let sxx = 0;
      let sxy = 0;
      let syy = 0;
      for (const p of heating) {
        const dx = p.temp - mx;
        const dy = p.kwh - my;
        sxx += dx * dx;
        sxy += dx * dy;
        syy += dy * dy;
      }
      if (sxx > 1e-9) {
        slope = sxy / sxx;
        intercept = my - slope * mx;
        if (syy > 1e-9) {
          const sse = heating.reduce((s, p) => {
            const err = p.kwh - (intercept + slope * p.temp);
            return s + err * err;
          }, 0);
          r2 = Math.max(0, Math.min(1, 1 - sse / syy));
        }
        if (slope < 0) {
          kwhPerDegC = -slope;
          heatLossWPerK = (kwhPerDegC * 1000) / 24;
        }
      }
    }

    const medianOf = (arr) => {
      const sorted = arr.slice().sort((a, b) => a - b);
      const mid = Math.floor(sorted.length / 2);
      return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
    };

    let dhwBaseloadKwhDay = null;
    let dhwSource = null;
    if (allWarm.length >= 3) {
      dhwBaseloadKwhDay = medianOf(allWarm.map((p) => p.kwh));
      dhwSource = "summer";
    } else if (warm.length >= 3) {
      dhwBaseloadKwhDay = medianOf(warm.map((p) => p.kwh));
      dhwSource = "summer";
    } else if (slope !== null && intercept !== null && slope < 0 && tempSpan >= 4 && heating.length >= 10) {
      dhwBaseloadKwhDay = Math.max(0, intercept + slope * base);
      dhwSource = "extrapolated";
    }

    let reason = "ok";
    if (valid.length < 3) reason = "no_temp";
    else if (heating.length < 10) reason = "too_few_cold_days";
    else if (tempSpan < 4) reason = "narrow_temp_range";
    else if (r2 === null || r2 < 0.35 || heatLossWPerK === null || heatLossWPerK <= 0) reason = "low_r2";

    const reliable = reason === "ok";
    const predictKwh = (tempC) => {
      const tVal = fin(tempC);
      if (!reliable || tVal === null || slope === null || intercept === null) return null;
      const lin = intercept + slope * tVal;
      if (dhwBaseloadKwhDay !== null) return Math.max(dhwBaseloadKwhDay, lin);
      return Math.max(0, intercept + slope * Math.min(tVal, base));
    };

    let fitLine = null;
    let kneeTempC = null;
    let fitPolyline = null;
    if (reliable && slope !== null && intercept !== null) {
      const hTemps = heating.map((p) => p.temp);
      const x1 = Math.min(...hTemps);
      const x2 = Math.min(base, Math.max(...hTemps));
      fitLine = [
        { x: x1, y: Math.max(0, intercept + slope * x1) },
        { x: x2, y: Math.max(0, intercept + slope * x2) },
      ];
      const allMaxX = Math.max(...valid.map((p) => p.temp));
      if (dhwBaseloadKwhDay !== null && slope < 0) {
        const rawKnee = (dhwBaseloadKwhDay - intercept) / slope;
        kneeTempC = Math.max(x1, Math.min(allMaxX, rawKnee));
        fitPolyline = [
          { x: x1, y: Math.max(dhwBaseloadKwhDay, intercept + slope * x1) },
          { x: kneeTempC, y: dhwBaseloadKwhDay },
        ];
        if (allMaxX > kneeTempC + 0.1) {
          fitPolyline.push({ x: allMaxX, y: dhwBaseloadKwhDay });
        }
      } else {
        fitPolyline = fitLine.slice();
      }
    }

    let latestDayCheck = null;
    if (reliable && valid.length > 0) {
      const last = valid[valid.length - 1];
      const expectedKwh = predictKwh(last.temp);
      if (expectedKwh !== null && expectedKwh > 0) {
        const diffKwh = last.kwh - expectedKwh;
        latestDayCheck = {
          key: last.key,
          temp: last.temp,
          actualKwh: last.kwh,
          expectedKwh,
          diffKwh,
          diffPct: (diffKwh / expectedKwh) * 100,
        };
      }
    }

    return {
      reliable,
      reason,
      tempSpan,
      heatingDays: heating.length,
      warmDays: warm.length,
      totalDays: valid.length,
      slope,
      intercept,
      r2,
      kwhPerDegC,
      heatLossWPerK,
      dhwBaseloadKwhDay,
      dhwSource,
      kneeTempC,
      fitLine,
      fitPolyline,
      predictKwh,
      latestDayCheck,
      points: valid.map((p) => ({ key: p.key, temp: p.temp, kwh: p.kwh, isHeating: p.temp < base })),
    };
  };

  const detectAbnormalDay = (dailyRows, sig) => {
    const empty = { abnormal: false, method: "none", date: null, actualKwh: null, expectedKwh: null, excessKwh: null, pctOver: null };
    const positive = (dailyRows || []).filter((r) => fin(r.kwh) !== null && r.kwh > 0);
    if (positive.length < 5) return empty;
    const latest = positive[positive.length - 1];
    const prior = positive.slice(0, -1);

    // Weather-adjusted residual check
    if (sig?.reliable && typeof sig.predictKwh === "function" && fin(latest.temp) !== null) {
      const priorTemp = prior.filter((r) => fin(r.temp) !== null);
      if (priorTemp.length >= 14) {
        const expected = sig.predictKwh(latest.temp);
        if (expected !== null && expected > 0) {
          let sumSq = 0;
          let count = 0;
          for (const r of priorTemp) {
            const p = sig.predictKwh(r.temp);
            if (p !== null) {
              const err = r.kwh - p;
              sumSq += err * err;
              count += 1;
            }
          }
          if (count >= 14) {
            const sigma = Math.sqrt(sumSq / count);
            const excess = latest.kwh - expected;
            const threshold = Math.max(expected * 1.5, expected + 2 * sigma);
            const abnormal = latest.kwh > threshold && excess >= 5;
            return {
              abnormal,
              method: "signature",
              date: latest.key,
              actualKwh: latest.kwh,
              expectedKwh: expected,
              excessKwh: excess,
              pctOver: (excess / expected) * 100,
            };
          }
        }
      }
    }

    // Same-weekday 8-week fallback when outdoor temp is unavailable
    const latestMs = parseYmdUtc(latest.key);
    if (!Number.isFinite(latestMs)) return empty;
    const latestDow = new Date(latestMs).getUTCDay();
    const peers = prior.filter((r) => {
      const ms = parseYmdUtc(r.key);
      if (!Number.isFinite(ms)) return false;
      const ageDays = Math.round((latestMs - ms) / 86400000);
      return ageDays > 0 && ageDays <= 56 && new Date(ms).getUTCDay() === latestDow;
    });
    if (peers.length < 4) return empty;
    const mean = peers.reduce((s, r) => s + r.kwh, 0) / peers.length;
    if (mean <= 0) return empty;
    const variance = peers.reduce((s, r) => s + (r.kwh - mean) ** 2, 0) / peers.length;
    const sigma = Math.sqrt(variance);
    const excess = latest.kwh - mean;
    const threshold = Math.max(mean * 1.5, mean + 2 * sigma);
    const abnormal = latest.kwh > threshold && excess >= 5;
    return {
      abnormal,
      method: "weekday",
      date: latest.key,
      actualKwh: latest.kwh,
      expectedKwh: mean,
      excessKwh: excess,
      pctOver: (excess / mean) * 100,
    };
  };

  const computeHourlyProfile = (hourlyStatsMap, energyIds, returnTempId, tz) => {
    const empty = { available: false, daysUsed: 0, hoursWithData: 0, hours: [], peakHour: null, peakKwh: null, minHour: null, minKwh: null, peakHours: [], hasReturnTemp: false };
    if (!hourlyStatsMap || typeof hourlyStatsMap !== "object") return empty;
    const zone = tz || "UTC";
    const todayKey = fmtDateKey(Date.now(), zone, "day");
    let dtf;
    try {
      dtf = new Intl.DateTimeFormat("en-CA", {
        timeZone: zone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        hourCycle: "h23",
      });
    } catch (_) {
      dtf = new Intl.DateTimeFormat("en-CA", {
        timeZone: "UTC",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        hourCycle: "h23",
      });
    }
    const splitLocal = (ms) => {
      const parts = dtf.formatToParts(new Date(ms));
      const m = Object.fromEntries(parts.map((p) => [p.type, p.value]));
      const hRaw = Number(m.hour);
      const hour = hRaw === 24 ? 0 : (Number.isFinite(hRaw) && hRaw >= 0 && hRaw <= 23 ? hRaw : NaN);
      return { day: `${m.year}-${m.month}-${m.day}`, hour };
    };

    // Merge energy per (day, hour) across deduplicated energyIds
    const cellEnergy = new Map();
    const daysSet = new Set();
    for (const sid of new Set(energyIds || [])) {
      const pts = hasOwn(hourlyStatsMap, sid) && Array.isArray(hourlyStatsMap[sid]) ? hourlyStatsMap[sid] : [];
      for (const pt of pts) {
        if (!pt || typeof pt !== "object") continue;
        const ms = toMs(pt.start);
        const chg = fin(pt.change);
        if (!Number.isFinite(ms) || chg === null || chg < 0) continue;
        const { day, hour } = splitLocal(ms);
        if (!Number.isFinite(hour) || day >= todayKey) continue;
        const ck = `${day}|${hour}`;
        const prev = cellEnergy.get(ck);
        cellEnergy.set(ck, { day, hour, kwh: (prev?.kwh || 0) + chg });
        daysSet.add(day);
      }
    }

    const hourSums = Array.from({ length: 24 }, () => ({ sum: 0, n: 0, retSum: 0, retN: 0 }));
    for (const cell of cellEnergy.values()) {
      hourSums[cell.hour].sum += cell.kwh;
      hourSums[cell.hour].n += 1;
    }

    if (returnTempId && hasOwn(hourlyStatsMap, returnTempId) && Array.isArray(hourlyStatsMap[returnTempId])) {
      for (const pt of hourlyStatsMap[returnTempId]) {
        if (!pt || typeof pt !== "object") continue;
        const ms = toMs(pt.start);
        const mean = fin(pt.mean);
        if (!Number.isFinite(ms) || mean === null) continue;
        const { day, hour } = splitLocal(ms);
        if (!Number.isFinite(hour) || day >= todayKey) continue;
        hourSums[hour].retSum += mean;
        hourSums[hour].retN += 1;
      }
    }

    const hours = hourSums.map((h, hour) => ({
      hour,
      kwh: h.n > 0 ? h.sum / h.n : null,
      returnTempC: h.retN > 0 ? h.retSum / h.retN : null,
      samples: h.n,
    }));
    const populated = hours.filter((h) => h.kwh !== null);
    const hoursWithData = populated.length;
    const daysUsed = daysSet.size;
    if (!populated.length) return empty;

    let peak = populated[0];
    let min = populated[0];
    for (const h of populated) {
      if (h.kwh > peak.kwh) peak = h;
      if (h.kwh < min.kwh) min = h;
    }
    const peakHours = populated
      .filter((h) => peak.kwh > 0 && h.kwh >= peak.kwh * 0.9)
      .sort((a, b) => b.kwh - a.kwh)
      .slice(0, 4)
      .map((h) => h.hour);
    const hasReturnTemp = hours.filter((h) => h.returnTempC !== null).length >= 6;
    const available = daysUsed >= 3
      && hoursWithData >= 12
      && peak.kwh > 0
      && (min.kwh <= 0 || peak.kwh > min.kwh * 1.08);

    return {
      available,
      daysUsed,
      hoursWithData,
      hours,
      peakHour: peak.hour,
      peakKwh: peak.kwh,
      minHour: min.hour,
      minKwh: min.kwh,
      peakHours,
      hasReturnTemp,
    };
  };

  const computeMultiYearHdd = (allDailyRows, hddBase = DEFAULT_HDD_BASE) => {
    const base = Number.isFinite(hddBase) ? hddBase : DEFAULT_HDD_BASE;
    const byYear = new Map();
    for (const r of allDailyRows || []) {
      if (fin(r.kwh) === null || r.kwh <= 0 || fin(r.temp) === null) continue;
      const year = String(r.key || "").slice(0, 4);
      if (!/^\d{4}$/.test(year)) continue;
      const cur = byYear.get(year) || { year, days: 0, kwh: 0, hdd: 0 };
      cur.days += 1;
      cur.kwh += r.kwh;
      cur.hdd += Math.max(0, base - r.temp);
      byYear.set(year, cur);
    }
    return [...byYear.values()]
      .filter((y) => y.days >= 20 && y.hdd >= 100)
      .sort((a, b) => a.year.localeCompare(b.year))
      .slice(-4)
      .map((y) => ({
        year: y.year,
        days: y.days,
        kwh: y.kwh,
        hdd: y.hdd,
        kwhPerHdd: y.kwh / y.hdd,
      }));
  };

  const computeImpliedUnitPrice = (dailyRows, monthlyRows) => {
    const dPool = (dailyRows || []).slice(-90).filter((r) => fin(r.kwh) !== null && r.kwh > 0 && fin(r.cost) !== null);
    if (dPool.length >= 5) {
      const sumKwh = dPool.reduce((s, r) => s + r.kwh, 0);
      const sumCost = dPool.reduce((s, r) => s + r.cost, 0);
      if (sumKwh > 0 && sumCost > 0) return sumCost / sumKwh;
    }
    const mPool = (monthlyRows || []).slice(-12).filter((r) => fin(r.kwh) !== null && r.kwh > 0 && fin(r.cost) !== null);
    if (mPool.length >= 1) {
      const sumKwh = mPool.reduce((s, r) => s + r.kwh, 0);
      const sumCost = mPool.reduce((s, r) => s + r.cost, 0);
      if (sumKwh > 0 && sumCost > 0) return sumCost / sumKwh;
    }
    return null;
  };

  const computeHydronicHistory = (monthlyStatsMap, supplyEid, returnEid, tz) => {
    const empty = { supplyAvgC: null, returnAvgC: null, dtAvgC: null, monthsUsed: 0, periodLabel: "none" };
    if (!monthlyStatsMap || typeof monthlyStatsMap !== "object") return empty;
    const zone = tz || "UTC";
    const curYear = fmtDateKey(Date.now(), zone, "month").slice(0, 4);
    const readSeries = (sid) => {
      if (!sid || !hasOwn(monthlyStatsMap, sid) || !Array.isArray(monthlyStatsMap[sid])) return [];
      const out = [];
      for (const pt of monthlyStatsMap[sid]) {
        if (!pt || typeof pt !== "object") continue;
        const ms = toMs(pt.start);
        const mean = fin(pt.mean);
        if (!Number.isFinite(ms) || mean === null) continue;
        out.push({ ym: fmtDateKey(ms, zone, "month"), mean });
      }
      return out.sort((a, b) => a.ym.localeCompare(b.ym));
    };
    const supPts = readSeries(supplyEid);
    const retPts = readSeries(returnEid);
    if (!supPts.length && !retPts.length) return empty;

    const avgOf = (arr) => (arr.length ? arr.reduce((s, p) => s + p.mean, 0) / arr.length : null);
    const supYtd = supPts.filter((p) => p.ym.startsWith(curYear));
    const retYtd = retPts.filter((p) => p.ym.startsWith(curYear));
    const useYtd = retYtd.length > 0 || supYtd.length > 0;
    const supSel = useYtd ? supYtd : supPts.slice(-12);
    const retSel = useYtd ? retYtd : retPts.slice(-12);
    const supplyAvgC = avgOf(supSel);
    const returnAvgC = avgOf(retSel);
    const dtAvgC = supplyAvgC !== null && returnAvgC !== null ? supplyAvgC - returnAvgC : null;
    const monthsUsed = Math.max(supSel.length, retSel.length);
    return {
      supplyAvgC,
      returnAvgC,
      dtAvgC,
      monthsUsed,
      periodLabel: useYtd ? "ytd" : "12m",
    };
  };

  const computeBuildingIntensity = (forecastKwh, sig, heatedArea, areaUnit = "m²") => {
    const area = parseNum(heatedArea);
    if (area === null || area <= 0) return null;
    const areaM2 = areaUnit === "ft²" ? area * 0.092903 : area;
    const kwhPerM2Yr = fin(forecastKwh) !== null && forecastKwh > 0 ? forecastKwh / areaM2 : null;
    const kwhPerAreaYr = fin(forecastKwh) !== null && forecastKwh > 0 ? forecastKwh / area : null;
    const wPerM2K = sig?.reliable && fin(sig.heatLossWPerK) !== null && sig.heatLossWPerK > 0
      ? sig.heatLossWPerK / areaM2
      : null;
    let band = null;
    if (kwhPerM2Yr !== null) {
      if (kwhPerM2Yr < 50) band = "low_energy";
      else if (kwhPerM2Yr < 90) band = "good";
      else if (kwhPerM2Yr < 140) band = "average";
      else band = "high";
    }
    return { area, areaUnit, areaM2, kwhPerM2Yr, kwhPerAreaYr, wPerM2K, band };
  };

  const computeWeatherNorm = (dailyRows, hddBase = DEFAULT_HDD_BASE) => {
    const base = Number.isFinite(hddBase) ? hddBase : DEFAULT_HDD_BASE;
    const valid = (dailyRows || []).filter(
      (r) => fin(r.kwh) !== null && r.kwh > 0 && fin(r.temp) !== null
    );
    if (!valid.length) {
      return {
        hasTemp: false,
        recent: { days: 0, kwh: 0, hdd: 0, kwhPerHdd: null },
        prior: { days: 0, kwh: 0, hdd: 0, kwhPerHdd: null },
        deltaPct: null,
      };
    }
    const lastMs = parseYmdUtc(valid[valid.length - 1].key);
    const recentSlice = [];
    const priorSlice = [];
    for (const r of valid) {
      const ms = parseYmdUtc(r.key);
      if (!Number.isFinite(ms) || !Number.isFinite(lastMs)) continue;
      const diffDays = Math.round((lastMs - ms) / 86400000);
      if (diffDays >= 0 && diffDays < 30) recentSlice.push(r);
      else if (diffDays >= 30 && diffDays < 60) priorSlice.push(r);
    }

    const windowStats = (slice) => {
      let kwh = 0;
      let hdd = 0;
      for (const r of slice) {
        kwh += r.kwh;
        hdd += Math.max(0, base - r.temp);
      }
      return { days: slice.length, kwh, hdd, kwhPerHdd: hdd >= 25 ? kwh / hdd : null };
    };
    const recent = windowStats(recentSlice);
    const prior = windowStats(priorSlice);
    let deltaPct = null;
    if (recent.kwhPerHdd !== null && prior.days >= 15 && prior.kwhPerHdd !== null && prior.kwhPerHdd > 0) {
      deltaPct = ((recent.kwhPerHdd - prior.kwhPerHdd) / prior.kwhPerHdd) * 100;
    }
    return { hasTemp: true, recent, prior, deltaPct };
  };

  const computeForecast = (monthlyRows, annualFixedCost = 0, tz = "UTC") => {
    const fixed = fin(annualFixedCost) !== null && annualFixedCost > 0 ? annualFixedCost : 0;
    const ordered = (monthlyRows || []).filter((r) => fin(r.kwh) !== null);
    // Strip leading zero months before meter activation, but keep legitimate 0-kWh summer months inside the span
    let firstPositive = ordered.findIndex((r) => r.kwh > 0);
    if (firstPositive === -1) {
      return {
        monthsUsed: 0,
        costMonthsUsed: 0,
        energyKwh: null,
        variableCost: null,
        fixedCost: fixed,
        totalCost: fixed > 0 ? fixed : null,
        fixedOnly: fixed > 0,
      };
    }
    const active = ordered.slice(firstPositive);
    const nowYm = fmtDateKey(Date.now(), tz || "UTC", "month");
    const complete = active.filter((r) => r.key < nowYm);
    const poolBase = complete.length > 0 ? complete : (active.length === 1 ? active : []);
    if (!poolBase.length) {
      return {
        monthsUsed: 0,
        costMonthsUsed: 0,
        energyKwh: null,
        variableCost: null,
        fixedCost: fixed,
        totalCost: fixed > 0 ? fixed : null,
        fixedOnly: fixed > 0,
      };
    }
    const pool = poolBase.length >= 12 ? poolBase.slice(-12) : poolBase;
    const monthsUsed = pool.length;
    const scale = monthsUsed >= 12 ? 1 : 12 / monthsUsed;
    const sumKwh = pool.reduce((s, r) => s + Math.max(0, r.kwh), 0);
    const projectedKwh = sumKwh * scale;

    const costRows = pool.filter((r) => fin(r.cost) !== null);
    const costMonthsUsed = costRows.length;
    let variableCost = null;
    if (costMonthsUsed > 0) {
      if (costMonthsUsed === monthsUsed && monthsUsed >= 12) {
        variableCost = costRows.reduce((s, r) => s + r.cost, 0);
      } else {
        const sumCost = costRows.reduce((s, r) => s + r.cost, 0);
        const sumCostKwh = costRows.reduce((s, r) => s + Math.max(0, r.kwh), 0);
        if (sumCostKwh > 0) {
          variableCost = (sumCost / sumCostKwh) * projectedKwh;
        } else {
          variableCost = sumCost * (12 / costMonthsUsed);
        }
      }
    }
    const fixedOnly = variableCost === null && fixed > 0;
    const totalCost = variableCost !== null ? variableCost + fixed : (fixed > 0 ? fixed : null);
    return {
      monthsUsed,
      costMonthsUsed,
      energyKwh: projectedKwh,
      variableCost,
      fixedCost: fixed,
      totalCost,
      fixedOnly,
    };
  };

  const evaluateCooling = (cfg, states, sources, entities, tempUnit = "°C") => {
    const disc = discoverHydronicEntities(cfg, sources, states, entities);
    const readVal = (eid) => (eid && hasOwn(states, eid) ? parseNum(states[eid]?.state) : null);
    const readUnit = (eid) => (eid && hasOwn(states, eid) ? states[eid]?.attributes?.unit_of_measurement || "" : "");
    const readTempC = (eid, isDelta = false) => {
      const v = readVal(eid);
      return v === null ? null : toCelsius(v, readUnit(eid) || "°C", isDelta);
    };
    const supply = readTempC(disc.supplyEid, false);
    const ret = readTempC(disc.returnEid, false);
    let dt = readTempC(disc.coolingEid, true);
    if (dt === null && supply !== null && ret !== null) {
      dt = supply - ret;
    }
    const volume = readVal(disc.volumeEid);
    const volumeUnit = readUnit(disc.volumeEid) || "m³";
    const power = readVal(disc.powerEid);
    const powerUnit = readUnit(disc.powerEid) || "kW";

    // Config thresholds are entered in the HA display unit (°C or °F)
    const rawRtTarget = parseNum(cfg.return_temp_target);
    const rawRtLimit = parseNum(cfg.return_temp_limit);
    const rawMinDt = parseNum(cfg.min_cooling_dt);
    const rtTarget = rawRtTarget !== null ? toCelsius(rawRtTarget, tempUnit, false) : null;
    const rtLimit = rawRtLimit !== null ? toCelsius(rawRtLimit, tempUnit, false) : null;
    const minDt = rawMinDt !== null ? toCelsius(rawMinDt, tempUnit, true) : null;

    const severity = { optimal: 1, normal: 2, high_return: 3 };
    let status = null;
    const pickWorst = (next) => {
      if (!next) return;
      if (!status || severity[next] > severity[status]) status = next;
    };
    if (ret !== null && (rtLimit !== null || rtTarget !== null)) {
      if (rtLimit !== null && ret > rtLimit) pickWorst("high_return");
      else if (rtTarget !== null && ret <= rtTarget) pickWorst("optimal");
      else pickWorst("normal");
    }
    if (dt !== null && minDt !== null) {
      pickWorst(dt >= minDt ? "optimal" : "high_return");
    }

    return {
      hasAny: supply !== null || ret !== null || dt !== null || volume !== null || power !== null,
      supply,
      ret,
      dt,
      volume,
      volumeUnit,
      power,
      powerUnit,
      status,
      autoDiscovered: disc.autoDiscovered,
      autoFields: disc.autoFields,
      supplyEid: disc.supplyEid,
      returnEid: disc.returnEid,
      coolingEid: disc.coolingEid,
      volumeEid: disc.volumeEid,
      powerEid: disc.powerEid,
      eids: [disc.supplyEid, disc.returnEid, disc.coolingEid, disc.volumeEid, disc.powerEid].filter(Boolean),
    };
  };

  // --- SVG Chart Renderers (compact readable viewBoxes, dynamic margins, valid ARIA, per-panel tips) ---
  const renderMonthlySvg = (monthlyRows, unit, currency, lang, hassLocale, t) => {
    const withData = (monthlyRows || []).filter((r) => fin(r.kwh) !== null);
    if (!withData.length) return `<div class="empty-chart">${esc(t.no_monthly)}</div>`;
    const byKey = new Map(withData.map((r) => [r.key, r]));
    const curRows = withData.slice(-12);
    const prevKeyOf = (ym) => {
      const [y, m] = ym.split("-").map(Number);
      return `${y - 1}-${String(m).padStart(2, "0")}`;
    };
    const vals = [];
    curRows.forEach((r) => {
      vals.push(convertEnergy(r.kwh, unit) || 0);
      const pv = byKey.get(prevKeyOf(r.key));
      if (pv) vals.push(convertEnergy(pv.kwh, unit) || 0);
    });
    const maxV = Math.max(0.001, ...vals);
    const tickLabels = [0, 0.5, 1].map((frac) => fmtAxisNum(maxV * frac, unit, lang, hassLocale));
    const maxTickChars = Math.max(...tickLabels.map((s) => s.length));
    const W = 460;
    const H = 200;
    const pL = Math.max(40, Math.min(72, maxTickChars * 7.2 + 12));
    const pR = 10;
    const pT = 16;
    const pB = 34;
    const plotW = W - pL - pR;
    const plotH = H - pT - pB;
    const slotW = plotW / Math.max(1, curRows.length);
    const hasPrev = curRows.some((r) => byKey.has(prevKeyOf(r.key)));
    const groupW = Math.min(26, Math.max(10, slotW * 0.72));
    const barW = hasPrev ? (groupW - 2) / 2 : Math.min(20, groupW);

    const grid = [0, 0.5, 1].map((frac, idx) => {
      const y = pT + plotH * (1 - frac);
      return `<line x1="${pL}" y1="${y.toFixed(1)}" x2="${W - pR}" y2="${y.toFixed(1)}" class="grid-ln" />`
        + `<text x="${pL - 6}" y="${(y + 4).toFixed(1)}" text-anchor="end" class="ax-lbl">${esc(tickLabels[idx])}</text>`;
    }).join("");

    const bars = curRows.map((r, i) => {
      const v = convertEnergy(r.kwh, unit) || 0;
      const pvRow = byKey.get(prevKeyOf(r.key));
      const pv = pvRow ? (convertEnergy(pvRow.kwh, unit) || 0) : null;
      const slotX = pL + slotW * i;
      const cx = slotX + slotW / 2;
      const h = v > 0 ? Math.max(2, (v / maxV) * plotH) : 0;
      const y = pT + plotH - h;
      const dec = energyDecimals(unit, v);
      const tipParts = [`${r.key}: ${fmtNum(v, dec, lang, hassLocale)} ${unit}`];
      if (fin(r.cost) !== null) tipParts.push(fmtCurrency(r.cost, currency, lang, hassLocale));
      if (pv !== null) tipParts.push(`${t.chart_yoy}: ${fmtNum(pv, dec, lang, hassLocale)} ${unit}`);
      const tipText = tipParts.join(" · ");
      const showLbl = curRows.length <= 8 || i === 0 || i === curRows.length - 1 || (i % 2 === 0 && i < curRows.length - 2);
      const lbl = showLbl ? fmtMonthShort(r.key, lang, hassLocale, i === 0 || r.key.endsWith("-01")) : "";
      const curX = hasPrev ? cx + 1 : cx - barW / 2;
      const prevH = pv !== null && pv > 0 ? Math.max(2, (pv / maxV) * plotH) : 0;
      const prevRect = pv !== null && prevH > 0
        ? `<rect x="${(cx - 1 - barW).toFixed(1)}" y="${(pT + plotH - prevH).toFixed(1)}" width="${barW.toFixed(1)}" height="${prevH.toFixed(1)}" rx="2" class="bar-prev" />`
        : "";
      const curRect = h > 0
        ? `<rect x="${curX.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="2" class="bar-cur" />`
        : "";
      return `<g class="hit" role="button" tabindex="${i === curRows.length - 1 ? "0" : "-1"}" aria-label="${esc(tipText)}" data-panel="monthly" data-tip="${esc(tipText)}">`
        + `<rect x="${slotX.toFixed(1)}" y="${pT}" width="${slotW.toFixed(1)}" height="${plotH}" class="hit-bg" />`
        + prevRect + curRect
        + (lbl ? `<text x="${cx.toFixed(1)}" y="${H - 12}" text-anchor="middle" class="ax-lbl">${esc(lbl)}</text>` : "")
        + `</g>`;
    }).join("");

    return `<svg viewBox="0 0 ${W} ${H}" class="svg" role="group" aria-label="${esc(t.chart_monthly)}">${grid}${bars}</svg>`
      + `<div class="legend"><span class="leg-item"><span class="sw sw-cur"></span>${esc(t.legend_cur)} (${esc(unit)})</span>`
      + (hasPrev ? `<span class="leg-item"><span class="sw sw-prev"></span>${esc(t.legend_prev)}</span>` : "")
      + `</div>`
      + `<div class="p-tip" id="tip-monthly" role="status">${esc(t.tip_default)}</div>`;
  };

  const renderSignatureSvg = (sig, unit, tempUnit, lang, hassLocale, t) => {
    const dispT = (c) => fromCelsius(c, tempUnit, false);
    const reasonMsg = () => {
      if (!sig || sig.reason === "no_temp") return t.sig_no_temp;
      if (sig.reason === "too_few_cold_days") return fmtTpl(t.sig_few_cold, { n: sig.heatingDays });
      if (sig.reason === "narrow_temp_range") {
        const span = Math.round(fromCelsius(4, tempUnit, true));
        return fmtTpl(t.sig_narrow_temp, { span });
      }
      if (sig.reason === "low_r2") {
        const r2Pct = sig.r2 !== null ? fmtNum(sig.r2 * 100, 0, lang, hassLocale) : "0";
        return fmtTpl(t.sig_low_r2, { r2: r2Pct });
      }
      return "";
    };
    if (!sig || sig.totalDays < 3) {
      return `<div class="empty-chart">${esc(t.sig_no_temp)}</div>`
        + `<div class="p-tip" id="tip-right" role="status">${esc(t.tip_default)}</div>`;
    }

    const temps = sig.points.map((p) => dispT(p.temp));
    const ys = sig.points.map((p) => convertEnergy(p.kwh, unit) || 0);
    const minX = Math.floor(Math.min(...temps) - 1);
    const maxX = Math.ceil(Math.max(...temps) + 1);
    const maxY = Math.max(0.001, ...ys) * 1.08;
    const tickLabels = [0, 0.5, 1].map((frac) => fmtAxisNum(maxY * frac, unit, lang, hassLocale));
    const maxTickChars = Math.max(...tickLabels.map((s) => s.length));
    const W = 440;
    const H = 200;
    const pL = Math.max(40, Math.min(72, maxTickChars * 7.2 + 12));
    const pR = 22;
    const pT = 16;
    const pB = 34;
    const plotW = W - pL - pR;
    const plotH = H - pT - pB;
    const sx = (x) => pL + ((x - minX) / Math.max(1, maxX - minX)) * plotW;
    const sy = (y) => pT + plotH - (y / maxY) * plotH;

    const grid = [0, 0.5, 1].map((frac, idx) => {
      const y = pT + plotH * (1 - frac);
      return `<line x1="${pL}" y1="${y.toFixed(1)}" x2="${W - pR}" y2="${y.toFixed(1)}" class="grid-ln" />`
        + `<text x="${pL - 6}" y="${(y + 4).toFixed(1)}" text-anchor="end" class="ax-lbl">${esc(tickLabels[idx])}</text>`;
    }).join("");

    const midX = Math.round((minX + maxX) / 2);
    const rawTicks = [minX, midX, maxX].map((v) => (Object.is(v, -0) ? 0 : v));
    const uniqueTicks = [...new Set(rawTicks)];
    const xTicks = uniqueTicks.map((xv) =>
      `<text x="${sx(xv).toFixed(1)}" y="${H - 12}" text-anchor="middle" class="ax-lbl">${xv}${esc(tempUnit)}</text>`
    ).join("");

    const dots = sig.points.map((p, i) => {
      const v = convertEnergy(p.kwh, unit) || 0;
      const dtDisp = dispT(p.temp);
      const tipText = `${p.key}: ${fmtNum(v, energyDecimals(unit, v), lang, hassLocale)} ${unit} @ ${fmtNum(dtDisp, 1, lang, hassLocale)} ${tempUnit}`;
      const cx = sx(dtDisp).toFixed(1);
      const cy = sy(v).toFixed(1);
      return `<g class="hit" role="button" tabindex="${i === 0 ? "0" : "-1"}" aria-label="${esc(tipText)}" data-panel="right" data-tip="${esc(tipText)}">`
        + `<circle cx="${cx}" cy="${cy}" r="10" class="hit-bg" />`
        + `<circle cx="${cx}" cy="${cy}" r="${p.isHeating ? "4" : "3.8"}" class="${p.isHeating ? "dot-heat" : "dot-warm"}" />`
        + `</g>`;
    }).join("");

    const polyPts = Array.isArray(sig.fitPolyline) && sig.fitPolyline.length >= 2
      ? sig.fitPolyline.map((pt) => `${sx(dispT(pt.x)).toFixed(1)},${sy(convertEnergy(pt.y, unit)).toFixed(1)}`).join(" ")
      : "";
    const line = polyPts
      ? `<polyline points="${polyPts}" fill="none" class="fit-ln-halo" />`
        + `<polyline points="${polyPts}" fill="none" class="fit-ln" />`
      : (sig.fitLine
        ? `<line x1="${sx(dispT(sig.fitLine[0].x)).toFixed(1)}" y1="${sy(convertEnergy(sig.fitLine[0].y, unit)).toFixed(1)}" x2="${sx(dispT(sig.fitLine[1].x)).toFixed(1)}" y2="${sy(convertEnergy(sig.fitLine[1].y, unit)).toFixed(1)}" class="fit-ln-halo" />`
          + `<line x1="${sx(dispT(sig.fitLine[0].x)).toFixed(1)}" y1="${sy(convertEnergy(sig.fitLine[0].y, unit)).toFixed(1)}" x2="${sx(dispT(sig.fitLine[1].x)).toFixed(1)}" y2="${sy(convertEnergy(sig.fitLine[1].y, unit)).toFixed(1)}" class="fit-ln" />`
        : "");

    const hasWarm = sig.points.some((p) => !p.isHeating);
    const dhwDisp = sig.dhwBaseloadKwhDay !== null ? convertEnergy(sig.dhwBaseloadKwhDay, unit) : null;
    const dhwNote = dhwDisp !== null
      ? `${t.dhw_baseload}: ${fmtNum(dhwDisp, energyDecimals(unit, dhwDisp), lang, hassLocale)} ${unit}/d`
      : "";
    const statusParts = [];
    if (sig.reliable) statusParts.push(`R² ${fmtNum(sig.r2 * 100, 0, lang, hassLocale)}% · ${sig.heatingDays} ${t.days_lbl}`);
    else statusParts.push(reasonMsg());
    if (dhwNote) statusParts.push(dhwNote);

    return `<svg viewBox="0 0 ${W} ${H}" class="svg" role="group" aria-label="${esc(t.chart_sig_title)}">${grid}${xTicks}${line}${dots}</svg>`
      + `<div class="legend">`
      + `<span class="leg-item"><span class="sw sw-cur"></span>${esc(unit)}/d</span>`
      + (hasWarm ? `<span class="leg-item"><span class="sw sw-warm"></span>${esc(t.legend_warm)}</span>` : "")
      + (sig.fitLine ? `<span class="leg-item"><span class="sw sw-fit"></span>${esc(t.legend_fit)}</span>` : "")
      + `<span class="leg-note">${esc(statusParts.join(" · "))}</span></div>`
      + `<div class="p-tip" id="tip-right" role="status">${esc(t.tip_default)}</div>`;
  };

  const renderDailySvg = (dailyRows, unit, tempUnit, currency, lang, hassLocale, t, sig = null, volUnit = "m³") => {
    const slice = (dailyRows || []).slice(-30);
    if (!slice.length) {
      return `<div class="empty-chart">${esc(t.no_daily)}</div>`
        + `<div class="p-tip" id="tip-right" role="status">${esc(t.tip_default)}</div>`;
    }
    const dispT = (c) => fromCelsius(c, tempUnit, false);
    const ys = slice.map((r) => convertEnergy(r.kwh || 0, unit) || 0);
    const canPredict = Boolean(sig?.reliable && typeof sig.predictKwh === "function");
    const expVals = canPredict
      ? slice.map((r) => (fin(r.temp) !== null ? convertEnergy(sig.predictKwh(r.temp), unit) : null))
      : slice.map(() => null);
    const maxY = Math.max(0.001, ...ys, ...expVals.filter((v) => fin(v) !== null));
    const avgY = ys.reduce((s, v) => s + v, 0) / ys.length;
    const tempPts = slice.filter((r) => fin(r.temp) !== null).map((r) => dispT(r.temp));
    const hasTemp = tempPts.length >= 2;
    const hasExp = expVals.some((v) => fin(v) !== null);
    const minT = hasTemp ? Math.floor(Math.min(...tempPts) - 2) : 0;
    const maxT = hasTemp ? Math.ceil(Math.max(...tempPts) + 2) : 10;
    const tickLabels = [0, 0.5, 1].map((frac) => fmtAxisNum(maxY * frac, unit, lang, hassLocale));
    const maxTickChars = Math.max(...tickLabels.map((s) => s.length));
    const W = 440;
    const H = 200;
    const pL = Math.max(40, Math.min(72, maxTickChars * 7.2 + 12));
    const pR = hasTemp ? 44 : 12;
    const pT = 16;
    const pB = 34;
    const plotW = W - pL - pR;
    const plotH = H - pT - pB;

    const slotW = plotW / Math.max(1, slice.length);
    const barW = Math.max(3, Math.min(11, slotW * 0.66));
    const syTemp = (tv) => pT + plotH - ((tv - minT) / Math.max(1, maxT - minT)) * plotH;
    const syVal = (val) => pT + plotH - (val / maxY) * plotH;

    const grid = [0, 0.5, 1].map((frac, idx) => {
      const y = pT + plotH * (1 - frac);
      return `<line x1="${pL}" y1="${y.toFixed(1)}" x2="${W - pR}" y2="${y.toFixed(1)}" class="grid-ln" />`
        + `<text x="${pL - 6}" y="${(y + 4).toFixed(1)}" text-anchor="end" class="ax-lbl">${esc(tickLabels[idx])}</text>`;
    }).join("");

    const freezeVal = tempUnit === "°F" ? 32 : 0;
    const freezeLine = hasTemp && minT < freezeVal && maxT > freezeVal
      ? `<line x1="${pL}" y1="${syTemp(freezeVal).toFixed(1)}" x2="${W - pR}" y2="${syTemp(freezeVal).toFixed(1)}" class="freeze-ln" />`
      : "";

    const rightAx = hasTemp
      ? `<text x="${W - pR + 5}" y="${pT + 4}" class="ax-lbl-t">${maxT}${esc(tempUnit)}</text>`
        + `<text x="${W - pR + 5}" y="${pT + plotH + 4}" class="ax-lbl-t">${minT}${esc(tempUnit)}</text>`
      : "";

    const bars = slice.map((r, i) => {
      const v = convertEnergy(r.kwh || 0, unit) || 0;
      const expV = expVals[i];
      const slotX = pL + slotW * i;
      const cx = slotX + slotW / 2;
      const h = v > 0 ? Math.max(2, (v / maxY) * plotH) : 0;
      const tipParts = [`${r.key}: ${fmtNum(v, energyDecimals(unit, v), lang, hassLocale)} ${unit}`];
      if (fin(r.vol) !== null) tipParts.push(`${fmtNum(r.vol, 2, lang, hassLocale)} ${volUnit || "m³"}`);
      if (fin(r.cost) !== null) tipParts.push(fmtCurrency(r.cost, currency, lang, hassLocale));
      if (fin(r.temp) !== null) tipParts.push(`${fmtNum(dispT(r.temp), 1, lang, hassLocale)} ${tempUnit}`);
      if (fin(expV) !== null && expV > 0) {
        const diffPct = ((v - expV) / expV) * 100;
        const sign = diffPct > 0 ? "+" : "";
        tipParts.push(`${t.exp_lbl} ~${fmtNum(expV, energyDecimals(unit, expV), lang, hassLocale)} ${unit} (${sign}${fmtNum(diffPct, 0, lang, hassLocale)}%)`);
      }
      const tipText = tipParts.join(" · ");
      const showLbl = i === 0 || i === slice.length - 1 || i === Math.floor(slice.length / 2);
      const rect = h > 0
        ? `<rect x="${(cx - barW / 2).toFixed(1)}" y="${(pT + plotH - h).toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="2" class="bar-cur" />`
        : "";
      return `<g class="hit" role="button" tabindex="${i === slice.length - 1 ? "0" : "-1"}" aria-label="${esc(tipText)}" data-panel="right" data-tip="${esc(tipText)}">`
        + `<rect x="${slotX.toFixed(1)}" y="${pT}" width="${slotW.toFixed(1)}" height="${plotH}" class="hit-bg" />`
        + rect
        + (showLbl ? `<text x="${cx.toFixed(1)}" y="${H - 12}" text-anchor="middle" class="ax-lbl">${esc(r.key.slice(5))}</text>` : "")
        + `</g>`;
    }).join("");

    // Expected-usage markers (subtle dots when weather signature is reliable)
    const expDots = hasExp
      ? expVals.map((ev, i) => {
        if (fin(ev) === null) return "";
        const cx = (pL + slotW * i + slotW / 2).toFixed(1);
        const cy = syVal(ev).toFixed(1);
        return `<circle cx="${cx}" cy="${cy}" r="2.1" class="dot-exp" pointer-events="none" />`;
      }).join("")
      : "";

    // Break SVG path across null temperature days so missing outages are not bridged
    let tempD = "";
    const tempDots = [];
    if (hasTemp) {
      let penDown = false;
      slice.forEach((r, i) => {
        if (fin(r.temp) === null) { penDown = false; return; }
        const px = (pL + slotW * i + slotW / 2).toFixed(1);
        const py = syTemp(dispT(r.temp)).toFixed(1);
        tempD += `${penDown ? "L" : "M"}${px},${py} `;
        tempDots.push(`<circle cx="${px}" cy="${py}" r="2.4" class="temp-dot" pointer-events="none" />`);
        penDown = true;
      });
    }
    const tempPath = tempD
      ? `<path d="${tempD.trim()}" fill="none" class="temp-ln-halo" pointer-events="none" />`
        + `<path d="${tempD.trim()}" fill="none" class="temp-ln" pointer-events="none" />`
        + tempDots.join("")
      : "";

    const avgLabel = `${t.daily_avg_lbl} ${fmtNum(avgY, energyDecimals(unit, avgY), lang, hassLocale)} ${unit}/d`;
    return `<svg viewBox="0 0 ${W} ${H}" class="svg" role="group" aria-label="${esc(t.chart_daily_title)}">${grid}${freezeLine}${rightAx}${bars}${expDots}${tempPath}</svg>`
      + `<div class="legend"><span class="leg-item"><span class="sw sw-cur"></span>${esc(avgLabel)}</span>`
      + (hasTemp ? `<span class="leg-item"><span class="sw sw-temp"></span>${esc(t.legend_temp)} (${esc(tempUnit)})</span>` : "")
      + (hasExp ? `<span class="leg-item"><span class="sw sw-exp"></span>${esc(t.legend_exp)}</span>` : "")
      + `</div>`
      + `<div class="p-tip" id="tip-right" role="status">${esc(t.tip_default)}</div>`;
  };

  const renderHourlySvg = (hourly, unit, tempUnit, lang, hassLocale, t) => {
    if (!hourly || !hourly.available) {
      return `<div class="empty-chart">${esc(t.no_daily)}</div>`
        + `<div class="p-tip" id="tip-right" role="status">${esc(t.tip_default)}</div>`;
    }
    const dispT = (c) => fromCelsius(c, tempUnit, false);
    const hrs = hourly.hours || [];
    const ys = hrs.map((h) => (fin(h.kwh) !== null ? (convertEnergy(h.kwh, unit) || 0) : 0));
    const maxY = Math.max(0.001, ...ys);
    const retPts = hrs.filter((h) => fin(h.returnTempC) !== null).map((h) => dispT(h.returnTempC));
    const hasRet = hourly.hasReturnTemp && retPts.length >= 6;
    const minT = hasRet ? Math.floor(Math.min(...retPts) - 1) : 0;
    const maxT = hasRet ? Math.ceil(Math.max(...retPts) + 1) : 10;
    const peakSet = new Set(hourly.peakHours || []);
    const tickLabels = [0, 0.5, 1].map((frac) => fmtAxisNum(maxY * frac, unit, lang, hassLocale));
    const maxTickChars = Math.max(...tickLabels.map((s) => s.length));
    const W = 440;
    const H = 200;
    const pL = Math.max(40, Math.min(72, maxTickChars * 7.2 + 12));
    const pR = hasRet ? 44 : 12;
    const pT = 16;
    const pB = 34;
    const plotW = W - pL - pR;
    const plotH = H - pT - pB;
    const slotW = plotW / 24;
    const barW = Math.max(5, Math.min(12, slotW * 0.68));
    const syTemp = (tv) => pT + plotH - ((tv - minT) / Math.max(1, maxT - minT)) * plotH;

    const grid = [0, 0.5, 1].map((frac, idx) => {
      const y = pT + plotH * (1 - frac);
      return `<line x1="${pL}" y1="${y.toFixed(1)}" x2="${W - pR}" y2="${y.toFixed(1)}" class="grid-ln" />`
        + `<text x="${pL - 6}" y="${(y + 4).toFixed(1)}" text-anchor="end" class="ax-lbl">${esc(tickLabels[idx])}</text>`;
    }).join("");

    const rightAx = hasRet
      ? `<text x="${W - pR + 5}" y="${pT + 4}" class="ax-lbl-t">${maxT}${esc(tempUnit)}</text>`
        + `<text x="${W - pR + 5}" y="${pT + plotH + 4}" class="ax-lbl-t">${minT}${esc(tempUnit)}</text>`
      : "";

    const bars = hrs.map((h, i) => {
      const v = fin(h.kwh) !== null ? (convertEnergy(h.kwh, unit) || 0) : 0;
      const slotX = pL + slotW * i;
      const cx = slotX + slotW / 2;
      const bh = v > 0 ? Math.max(2, (v / maxY) * plotH) : 0;
      const hh = `${String(h.hour).padStart(2, "0")}:00`;
      const tipParts = [`${hh}: ${fmtNum(v, energyDecimals(unit, v) === 0 ? 1 : energyDecimals(unit, v), lang, hassLocale)} ${unit}/h`];
      if (fin(h.returnTempC) !== null) tipParts.push(`${t.return_lbl} ${fmtNum(dispT(h.returnTempC), 1, lang, hassLocale)} ${tempUnit}`);
      const tipText = tipParts.join(" · ");
      const isPeak = peakSet.has(h.hour);
      const showLbl = h.hour === 0 || h.hour === 6 || h.hour === 12 || h.hour === 18 || h.hour === 23;
      const rect = bh > 0
        ? `<rect x="${(cx - barW / 2).toFixed(1)}" y="${(pT + plotH - bh).toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" rx="2" class="${isPeak ? "bar-peak" : "bar-cur"}" />`
        : "";
      return `<g class="hit" role="button" tabindex="${i === (hourly.peakHour ?? 0) ? "0" : "-1"}" aria-label="${esc(tipText)}" data-panel="right" data-tip="${esc(tipText)}">`
        + `<rect x="${slotX.toFixed(1)}" y="${pT}" width="${slotW.toFixed(1)}" height="${plotH}" class="hit-bg" />`
        + rect
        + (showLbl ? `<text x="${cx.toFixed(1)}" y="${H - 12}" text-anchor="middle" class="ax-lbl">${String(h.hour).padStart(2, "0")}</text>` : "")
        + `</g>`;
    }).join("");

    let retD = "";
    const retDots = [];
    if (hasRet) {
      let penDown = false;
      hrs.forEach((h, i) => {
        if (fin(h.returnTempC) === null) { penDown = false; return; }
        const px = (pL + slotW * i + slotW / 2).toFixed(1);
        const py = syTemp(dispT(h.returnTempC)).toFixed(1);
        retD += `${penDown ? "L" : "M"}${px},${py} `;
        retDots.push(`<circle cx="${px}" cy="${py}" r="2.2" class="temp-dot" pointer-events="none" />`);
        penDown = true;
      });
    }
    const retPath = retD
      ? `<path d="${retD.trim()}" fill="none" class="temp-ln-halo" pointer-events="none" />`
        + `<path d="${retD.trim()}" fill="none" class="temp-ln" pointer-events="none" />`
        + retDots.join("")
      : "";

    return `<svg viewBox="0 0 ${W} ${H}" class="svg" role="group" aria-label="${esc(t.chart_hourly_title)}">${grid}${rightAx}${bars}${retPath}</svg>`
      + `<div class="legend"><span class="leg-item"><span class="sw sw-cur"></span>${esc(unit)}/h</span>`
      + `<span class="leg-item"><span class="sw sw-peak"></span>${esc(t.legend_peak)}</span>`
      + (hasRet ? `<span class="leg-item"><span class="sw sw-temp"></span>${esc(t.return_lbl)} (${esc(tempUnit)})</span>` : "")
      + `<span class="leg-note">${hourly.daysUsed} ${esc(t.days_lbl)}</span></div>`
      + `<div class="p-tip" id="tip-right" role="status">${esc(t.tip_default)}</div>`;
  };

  // --- Shared Card Stylesheet (mounted once; HA theme vars + accessible contrast) ---
  const CARD_CSS = `
    :host {
      display: block;
      --dhi-bg: var(--ha-card-background, var(--card-background-color, #ffffff));
      --dhi-surface: var(--secondary-background-color, color-mix(in srgb, var(--primary-text-color, #0f172a) 6%, transparent));
      --dhi-border: var(--ha-card-border-color, var(--divider-color, #cbd5e1));
      --dhi-fg: var(--primary-text-color, #0f172a);
      --dhi-muted: var(--secondary-text-color, #475569);
      --dhi-accent: #c2410c;
      --dhi-accent-fg: #ffffff;
      --dhi-prev: #64748b;
      --dhi-temp: #1d4ed8;
      --dhi-ok-bg: #dcfce7;
      --dhi-ok-fg: #166534;
      --dhi-warn-bg: #fef3c7;
      --dhi-warn-fg: #92400e;
      --dhi-bad-bg: #fee2e2;
      --dhi-bad-fg: #991b1b;
      --dhi-grid: color-mix(in srgb, var(--primary-text-color, #0f172a) 13%, transparent);
    }
    :host([dark]) {
      --dhi-bg: var(--ha-card-background, var(--card-background-color, #1c1e22));
      --dhi-surface: var(--secondary-background-color, color-mix(in srgb, var(--primary-text-color, #f1f5f9) 8%, transparent));
      --dhi-border: var(--ha-card-border-color, var(--divider-color, #3f4654));
      --dhi-fg: var(--primary-text-color, #f1f5f9);
      --dhi-muted: var(--secondary-text-color, #cbd5e1);
      --dhi-accent: #fb923c;
      --dhi-accent-fg: #0f172a;
      --dhi-prev: #94a3b8;
      --dhi-temp: #60a5fa;
      --dhi-ok-bg: #14532d;
      --dhi-ok-fg: #bbf7d0;
      --dhi-warn-bg: #451a03;
      --dhi-warn-fg: #fde68a;
      --dhi-bad-bg: #7f1d1d;
      --dhi-bad-fg: #fecaca;
      --dhi-grid: color-mix(in srgb, var(--primary-text-color, #f1f5f9) 16%, transparent);
    }
    * { box-sizing: border-box; }
    ha-card {
      display: block;
      background: var(--dhi-bg);
      color: var(--dhi-fg);
      border-radius: var(--ha-card-border-radius, 14px);
      font-family: var(--ha-font-family-body, var(--primary-font-family, system-ui, -apple-system, sans-serif));
      overflow: hidden;
    }
    .wrap {
      position: relative;
      padding: 16px;
      container-type: inline-size;
    }
    .head {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 10px;
      margin-bottom: 14px;
    }
    .h-title { font-size: 18px; font-weight: 700; line-height: 1.25; color: var(--dhi-fg); }
    .h-sub {
      font-size: 12px;
      color: var(--dhi-muted);
      margin-top: 3px;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
    }
    .src-pill {
      display: inline-flex;
      align-items: center;
      font-size: 11px;
      font-weight: 600;
      padding: 2px 8px;
      border-radius: 999px;
      background: var(--dhi-surface);
      border: 1px solid var(--dhi-border);
      color: var(--dhi-fg);
      overflow-wrap: anywhere;
      max-width: 100%;
    }
    .controls { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; max-width: 100%; }
    .seg {
      display: inline-flex;
      flex-wrap: wrap;
      background: var(--dhi-surface);
      border: 1px solid var(--dhi-border);
      border-radius: 10px;
      padding: 2px;
      gap: 2px;
      max-width: 100%;
    }
    .seg-btn {
      border: 0;
      background: transparent;
      color: var(--dhi-fg);
      font-size: 12px;
      font-weight: 600;
      padding: 6px 10px;
      min-height: 40px;
      min-width: 44px;
      border-radius: 8px;
      cursor: pointer;
    }
    .seg-btn.active { background: var(--dhi-accent); color: var(--dhi-accent-fg); }
    .btn {
      border: 1px solid var(--dhi-border);
      background: var(--dhi-surface);
      color: var(--dhi-fg);
      font-size: 12px;
      font-weight: 600;
      padding: 7px 14px;
      min-height: 40px;
      border-radius: 10px;
      cursor: pointer;
    }
    .btn:disabled, .btn[aria-disabled="true"] { opacity: 0.6; cursor: wait; }
    .btn.primary {
      background: var(--dhi-accent);
      border-color: var(--dhi-accent);
      color: var(--dhi-accent-fg);
    }
    .btn:focus-visible, .seg-btn:focus-visible, .hit:focus-visible, .kpi-btn:focus-visible, .ins-sum:focus-visible, a:focus-visible {
      outline: 2px solid var(--dhi-accent);
      outline-offset: 2px;
    }
    .kpis {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
      gap: 10px;
      margin-bottom: 14px;
    }
    .kpi {
      background: var(--dhi-surface);
      border: 1px solid var(--dhi-border);
      border-radius: 12px;
      padding: 10px 12px;
      min-width: 0;
      text-align: left;
      font: inherit;
      color: inherit;
    }
    .kpi-btn {
      cursor: pointer;
      display: flex;
      flex-direction: column;
      justify-content: flex-start;
      width: 100%;
    }
    .kpi-btn:hover {
      border-color: var(--dhi-accent);
    }
    .k-lbl {
      font-size: 11.5px;
      font-weight: 600;
      color: var(--dhi-muted);
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 4px;
    }
    .info-dot {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 15px;
      height: 15px;
      border-radius: 999px;
      border: 1px solid var(--dhi-muted);
      font-size: 10px;
      line-height: 1;
      cursor: help;
      flex-shrink: 0;
    }
    .k-val {
      font-size: 18px;
      font-weight: 800;
      color: var(--dhi-fg);
      margin-top: 4px;
      font-variant-numeric: tabular-nums;
      overflow-wrap: anywhere;
    }
    .k-sub { font-size: 11.5px; color: var(--dhi-muted); margin-top: 3px; line-height: 1.35; overflow-wrap: anywhere; }
    .badge {
      font-size: 10.5px;
      font-weight: 700;
      padding: 2px 7px;
      border-radius: 999px;
      white-space: nowrap;
    }
    .badge.optimal { background: var(--dhi-ok-bg); color: var(--dhi-ok-fg); }
    .badge.normal { background: var(--dhi-warn-bg); color: var(--dhi-warn-fg); }
    .badge.high_return { background: var(--dhi-bad-bg); color: var(--dhi-bad-fg); }
    .stale-tag { color: var(--dhi-warn-fg); background: var(--dhi-warn-bg); padding: 1px 6px; border-radius: 6px; font-weight: 600; display: inline-block; margin-top: 3px; }
    .charts {
      display: grid;
      grid-template-columns: 1fr;
      gap: 12px;
    }
    @container (min-width: 960px) {
      .charts { grid-template-columns: 1fr 1fr; }
    }
    @container (max-width: 380px) {
      .wrap { padding: 12px; }
      .seg-btn { padding: 6px 8px; }
      .kpis { gap: 8px; }
      .kpi { padding: 8px 10px; }
      .k-val { font-size: 16px; }
    }
    .panel {
      background: var(--dhi-surface);
      border: 1px solid var(--dhi-border);
      border-radius: 12px;
      padding: 12px;
      min-width: 0;
    }
    .p-head {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      margin-bottom: 6px;
    }
    .p-title { font-size: 13px; font-weight: 700; color: var(--dhi-fg); }
    .svg { width: 100%; height: auto; display: block; }
    .grid-ln { stroke: var(--dhi-grid); stroke-width: 1; }
    .freeze-ln { stroke: var(--dhi-temp); stroke-width: 1; stroke-dasharray: 3 3; opacity: 0.7; }
    .ax-lbl { fill: var(--dhi-muted); font-size: 11.5px; }
    .ax-lbl-t { fill: var(--dhi-temp); font-size: 11.5px; font-weight: 600; }
    .bar-cur { fill: var(--dhi-accent); }
    .bar-peak { fill: var(--dhi-accent); stroke: var(--dhi-fg); stroke-width: 1.2; }
    .bar-prev { fill: var(--dhi-prev); }
    .dot-heat { fill: var(--dhi-accent); }
    .dot-warm { fill: none; stroke: var(--dhi-prev); stroke-width: 2; }
    .dot-exp { fill: var(--dhi-ok-fg); stroke: var(--dhi-bg); stroke-width: 1; }
    .fit-ln-halo { stroke: var(--dhi-bg); stroke-width: 4.5; }
    .fit-ln { stroke: var(--dhi-fg); stroke-width: 2; stroke-dasharray: 5 4; }
    .temp-ln-halo { stroke: var(--dhi-bg); stroke-width: 4.5; stroke-linejoin: round; stroke-linecap: round; }
    .temp-ln { stroke: var(--dhi-temp); stroke-width: 2.2; stroke-linejoin: round; stroke-linecap: round; }
    .temp-dot { fill: var(--dhi-temp); stroke: var(--dhi-bg); stroke-width: 1.4; }
    .hit { cursor: pointer; }
    .hit-bg { fill: transparent; }
    .hit.is-active .bar-cur, .hit.is-active .bar-peak, .hit.is-active .dot-heat { stroke: var(--dhi-fg); stroke-width: 1.5; }
    .legend {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 10px;
      margin-top: 6px;
      font-size: 11.5px;
      color: var(--dhi-muted);
    }
    .leg-item { display: inline-flex; align-items: center; gap: 5px; }
    .sw { width: 10px; height: 10px; border-radius: 3px; display: inline-block; flex-shrink: 0; }
    .sw-cur { background: var(--dhi-accent); }
    .sw-peak { background: var(--dhi-accent); border: 1.5px solid var(--dhi-fg); }
    .sw-prev { background: var(--dhi-prev); }
    .sw-warm { border: 2px solid var(--dhi-prev); border-radius: 999px; background: transparent; }
    .sw-exp { background: var(--dhi-ok-fg); border-radius: 999px; width: 8px; height: 8px; }
    .sw-fit { border-top: 2px dashed var(--dhi-fg); height: 0; border-radius: 0; }
    .sw-temp { background: var(--dhi-temp); height: 3px; }
    .leg-note { color: var(--dhi-muted); }
    .p-tip {
      margin-top: 6px;
      font-size: 12px;
      color: var(--dhi-muted);
      min-height: 18px;
      overflow-wrap: anywhere;
    }
    .float-tip {
      position: absolute;
      z-index: 20;
      pointer-events: none;
      max-width: min(320px, calc(100% - 16px));
      background: #0f172a;
      color: #f8fafc;
      border: 1px solid var(--dhi-border);
      border-radius: 8px;
      padding: 6px 10px;
      font-size: 12px;
      font-weight: 600;
      line-height: 1.35;
      box-shadow: 0 6px 18px rgba(0, 0, 0, 0.3);
      overflow-wrap: anywhere;
    }
    .float-tip[hidden] { display: none; }
    .ins-section, .ins-details {
      margin-top: 12px;
      background: var(--dhi-surface);
      border: 1px solid var(--dhi-border);
      border-radius: 12px;
      padding: 12px;
    }
    .ins-details { padding: 4px 12px; }
    .ins-details[open] { padding: 4px 12px 12px; }
    .ins-sum {
      cursor: pointer;
      min-height: 44px;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-size: 13.5px;
      font-weight: 700;
      color: var(--dhi-fg);
      list-style: none;
    }
    .ins-sum::-webkit-details-marker { display: none; }
    .ins-sum::after { content: "▾"; font-size: 13px; color: var(--dhi-muted); margin-left: 6px; }
    .ins-details[open] .ins-sum::after { content: "▴"; }
    .ins-head {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin-bottom: 10px;
    }
    .ins-title { font-size: 13.5px; font-weight: 700; color: var(--dhi-fg); }
    .ins-anom {
      background: var(--dhi-warn-bg);
      color: var(--dhi-warn-fg);
      border: 1px solid var(--dhi-warn-fg);
      border-radius: 10px;
      padding: 9px 12px;
      margin-bottom: 10px;
      font-size: 12.5px;
      line-height: 1.4;
    }
    .ins-anom strong { display: block; margin-bottom: 2px; }
    .ins-grid {
      display: grid;
      grid-template-columns: 1fr;
      gap: 10px;
    }
    @container (min-width: 780px) {
      .ins-grid { grid-template-columns: 1fr 1fr; }
      .ins-card:last-child:nth-child(odd) { grid-column: 1 / -1; }
    }
    .ins-card {
      background: var(--dhi-bg);
      border: 1px solid var(--dhi-border);
      border-radius: 10px;
      padding: 10px 12px;
      min-width: 0;
    }
    .ins-card-t {
      font-size: 12.5px;
      font-weight: 700;
      color: var(--dhi-fg);
      margin-bottom: 4px;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
    }
    .ins-card-b {
      font-size: 12px;
      color: var(--dhi-muted);
      line-height: 1.45;
      overflow-wrap: anywhere;
    }
    .ins-card-b p { margin: 0 0 4px; }
    .ins-card-b p:last-child { margin-bottom: 0; }
    .ins-tip-card {
      margin-top: 10px;
      background: var(--dhi-bg);
      border: 1px dashed var(--dhi-border);
      border-radius: 10px;
      padding: 9px 12px;
      font-size: 12px;
      line-height: 1.45;
      color: var(--dhi-muted);
    }
    .ins-tip-card strong { color: var(--dhi-fg); display: block; margin-bottom: 2px; }
    .yr-pills {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      margin-top: 6px;
    }
    .yr-pill {
      display: inline-flex;
      align-items: center;
      font-size: 11.5px;
      font-weight: 700;
      font-variant-numeric: tabular-nums;
      padding: 3px 9px;
      border-radius: 999px;
      background: var(--dhi-surface);
      border: 1px solid var(--dhi-border);
      color: var(--dhi-fg);
    }
    .yr-pill.is-cur {
      background: var(--dhi-warn-bg);
      border-color: var(--dhi-warn-fg);
      color: var(--dhi-warn-fg);
    }
    .band-badge {
      font-size: 10.5px;
      font-weight: 700;
      padding: 2px 7px;
      border-radius: 999px;
      white-space: nowrap;
    }
    .band-badge.low_energy, .band-badge.good { background: var(--dhi-ok-bg); color: var(--dhi-ok-fg); }
    .band-badge.average { background: var(--dhi-warn-bg); color: var(--dhi-warn-fg); }
    .band-badge.high { background: var(--dhi-bad-bg); color: var(--dhi-bad-fg); }
    .foot {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      margin-top: 12px;
      padding-top: 10px;
      border-top: 1px solid var(--dhi-border);
    }
    .meta { font-size: 11.5px; color: var(--dhi-muted); overflow-wrap: anywhere; line-height: 1.4; }
    .meta a { color: var(--dhi-accent); text-decoration: underline; }
    .btn-row { display: flex; flex-wrap: wrap; gap: 8px; justify-content: center; }
    .state-box {
      padding: 20px;
      text-align: center;
      background: var(--dhi-surface);
      border: 1px solid var(--dhi-border);
      border-radius: 12px;
      color: var(--dhi-fg);
      min-height: 160px;
      display: flex;
      flex-direction: column;
      justify-content: center;
      align-items: center;
      gap: 8px;
    }
    .state-box p { margin: 0; max-width: 560px; font-size: 13px; line-height: 1.45; color: var(--dhi-muted); }
    .state-box.err { color: var(--dhi-bad-fg); background: var(--dhi-bad-bg); }
    .state-box.err p { color: var(--dhi-bad-fg); }
    .st-title { font-size: 15px; font-weight: 700; }
    .empty-chart {
      padding: 40px 12px;
      text-align: center;
      color: var(--dhi-muted);
      font-size: 12.5px;
      line-height: 1.4;
    }
    @media (prefers-reduced-motion: reduce) {
      *, *::before, *::after { transition: none !important; animation: none !important; }
    }
  `;

  // --- Main Card Element ---
  class DistrictHeatingInsightsCard extends HTMLElement {
    constructor() {
      super();
      this.attachShadow({ mode: "open" });
      this._config = { ...DEFAULT_CONFIG };
      this._hass = null;
      this._data = null;
      this._loading = false;
      this._error = "";
      this._fetchSeq = 0;
      this._lastFetchKey = "";
      this._lastFetchAt = 0;
      this._lastAttemptAt = 0;
      this._backoffMs = 0;
      this._unitOverride = null;
      this._rightTab = null;
      this._isDark = false;
      this._lastRenderSig = "";
      this._abortCtrl = null;
      this._fetchTimer = null;
      this._resolvedHydronicIds = [];
      this._resolvedFixedIds = [];
      this._resolvedWeatherId = null;
      this._mounted = false;
      this._activeTips = { monthly: "", right: "" };
      this._rootEl = null;
    }

    static getStubConfig() {
      return { ...DEFAULT_CONFIG };
    }

    static getConfigElement() {
      return document.createElement(EDITOR_TAG);
    }

    getCardSize() {
      return 10;
    }

    getGridOptions() {
      return { columns: "full", rows: "auto", min_columns: 6 };
    }

    _ensureShell() {
      if (this._mounted || !this.shadowRoot) return;
      this._mounted = true;
      this.shadowRoot.innerHTML = `<style>${CARD_CSS}</style><ha-card><div class="wrap" id="dhiRoot"></div></ha-card>`;
      this._rootEl = this.shadowRoot.getElementById?.("dhiRoot") || null;
    }

    setConfig(config) {
      const clean = config && typeof config === "object" && !Array.isArray(config) ? config : {};
      const prevKey = this._fetchKey();
      this._config = { ...DEFAULT_CONFIG, ...clean };
      this._unitOverride = null;
      this._lastRenderSig = "";
      const nextKey = this._fetchKey();
      const keyChanged = prevKey !== nextKey;
      if (keyChanged) {
        this._backoffMs = 0;
        this._lastFetchKey = "";
        this._lastFetchAt = 0;
      }
      if (this._hass && this.isConnected !== false && keyChanged) {
        this._maybeFetch(true);
        return;
      }
      this._render();
    }

    connectedCallback() {
      this._ensureShell();
      if (this._hass) this._maybeFetch(false);
      this._render();
    }

    _cancelPendingFetch() {
      if (this._fetchTimer) {
        if (typeof clearTimeout === "function") clearTimeout(this._fetchTimer);
        this._fetchTimer = null;
      }
      if (this._abortCtrl) {
        this._abortCtrl.abort();
        this._abortCtrl = null;
      }
    }

    disconnectedCallback() {
      this._fetchSeq += 1;
      this._cancelPendingFetch();
      this._loading = false;
    }

    _isPickerPreview() {
      try {
        return typeof this.closest === "function" && Boolean(this.closest("hui-card-preview"));
      } catch (_) {
        return false;
      }
    }

    set hass(hass) {
      this._hass = hass;
      const dark = Boolean(hass?.themes?.darkMode);
      this._isDark = dark;
      if (typeof this.toggleAttribute === "function") this.toggleAttribute("dark", dark);
      else if (dark) this.setAttribute("dark", "");
      else this.removeAttribute("dark");

      let startedFetch = false;
      if (this.isConnected !== false) {
        startedFetch = this._checkAndStartFetch(false);
      }
      if (startedFetch) return;

      const cfg = this._config || {};
      const watchIds = [...new Set([
        cfg.supply_temp_entity,
        cfg.return_temp_entity,
        cfg.cooling_entity,
        cfg.volume_entity,
        cfg.power_entity,
        cfg.outdoor_temp_entity,
        cfg.location_entity,
        ...this._resolvedHydronicIds,
        ...this._resolvedFixedIds,
      ].filter(Boolean))];
      const watch = watchIds.map((e) => {
        const st = hass?.states && hasOwn(hass.states, e) ? hass.states[e] : null;
        return `${st?.state ?? ""}:${st?.attributes?.unit_of_measurement ?? ""}`;
      }).join("|");
      const weatherTemp = this._resolvedWeatherId && hass?.states && hasOwn(hass.states, this._resolvedWeatherId)
        ? String(hass.states[this._resolvedWeatherId]?.attributes?.temperature ?? "")
        : "";
      const sig = [
        dark,
        hass?.language || "",
        hass?.locale?.language || "",
        hass?.config?.currency || "",
        hass?.config?.unit_system?.temperature || "",
        hass?.config?.time_zone || "",
        watch,
        weatherTemp,
        this._loading,
        this._error,
        this._lastFetchAt,
        this._unitOverride || "",
        this._rightTab || "",
      ].join("|");
      if (sig !== this._lastRenderSig) {
        this._lastRenderSig = sig;
        this._render();
      }
    }

    _fetchKey() {
      const c = this._config || {};
      return JSON.stringify([
        String(c.statistic_id || "").trim(),
        String(c.cost_statistic_id || "").trim(),
        String(c.outdoor_temp_entity || "").trim(),
        OUTDOOR_MODES.includes(c.outdoor_temp_mode) ? c.outdoor_temp_mode : "local_only",
        String(c.location_entity || "").trim(),
        String(c.supply_temp_entity || "").trim(),
        String(c.return_temp_entity || "").trim(),
        String(c.volume_entity || "").trim(),
      ]);
    }

    _checkAndStartFetch(force) {
      if (!this._hass || typeof this._hass.callWS !== "function") return false;
      const key = this._fetchKey();
      const now = Date.now();
      if (!force) {
        if (this._loading && this._lastFetchKey === key) return false;
        if (this._lastFetchKey === key && this._lastFetchAt > 0 && now - this._lastFetchAt < CACHE_TTL_MS) return false;
        if (this._backoffMs > 0 && this._lastFetchKey === key && now - this._lastAttemptAt < this._backoffMs) return false;
      }
      this._maybeFetch(force);
      return true;
    }

    async _maybeFetch(force) {
      if (!this._hass || typeof this._hass.callWS !== "function") return;
      const key = this._fetchKey();
      const now = Date.now();
      if (!force) {
        if (this._loading && this._lastFetchKey === key) return;
        if (this._lastFetchKey === key && this._lastFetchAt > 0 && now - this._lastFetchAt < CACHE_TTL_MS) return;
        if (this._backoffMs > 0 && this._lastFetchKey === key && now - this._lastAttemptAt < this._backoffMs) return;
      } else {
        this._backoffMs = 0;
      }

      this._cancelPendingFetch();
      const seq = ++this._fetchSeq;
      this._lastFetchKey = key;
      this._lastAttemptAt = now;
      this._loading = true;
      this._error = "";
      this._render();

      const tz = this._hass?.config?.time_zone || browserTz();
      const buildTempMapFromStats = (statsMap, sid) => {
        const map = new Map();
        const sums = new Map();
        const pts = statsMap && hasOwn(statsMap, sid) && Array.isArray(statsMap[sid]) ? statsMap[sid] : [];
        for (const pt of pts) {
          if (!pt || typeof pt !== "object") continue;
          const ms = toMs(pt.start);
          const mean = fin(pt.mean);
          if (!Number.isFinite(ms) || mean === null) continue;
          const k = fmtDateKey(ms, tz, "day");
          const cur = sums.get(k) || { sum: 0, n: 0 };
          cur.sum += mean;
          cur.n += 1;
          sums.set(k, cur);
        }
        for (const [k, v] of sums.entries()) map.set(k, v.sum / v.n);
        return map;
      };

      const pickBestLocalTemp = (candidateIds, statsMap, heatKeys, minRequired) => {
        let best = null;
        for (const sid of candidateIds || []) {
          const map = buildTempMapFromStats(statsMap, sid);
          if (!map.size) continue;
          let overlap = 0;
          for (const k of heatKeys) {
            if (map.has(k)) overlap += 1;
          }
          if (overlap >= minRequired && (!best || overlap > best.overlap)) {
            best = { sid, map, overlap };
          }
        }
        return best;
      };

      try {
        const cfg = this._config || {};
        const mode = OUTDOOR_MODES.includes(cfg.outdoor_temp_mode) ? cfg.outdoor_temp_mode : "local_only";
        const isPreview = this._isPickerPreview();
        const allowExternal = !isPreview && mode !== "local_only";
        const rawOutEid = cfg.outdoor_temp_entity ? String(cfg.outdoor_temp_entity).trim() : "";
        const explicitSensorEid = mode !== "location_only" && rawOutEid && !/^(zone|weather|person|device_tracker)\./.test(rawOutEid)
          ? rawOutEid
          : "";
        const manualStatId = cfg.statistic_id ? String(cfg.statistic_id).trim() : "";
        const manualCostId = cfg.cost_statistic_id ? String(cfg.cost_statistic_id).trim() : "";
        const { location, liveWeather } = resolveLocationAndWeather(cfg, this._hass);
        this._resolvedWeatherId = liveWeather?.eid || null;

        let prefs = null;
        let info = { cost_sensors: {} };
        let meanMetaList = [];
        let sumMetaList = [];
        const needMeanMeta = mode !== "location_only" && !explicitSensorEid;
        const [pRes, iRes, meanRes, sumRes] = await Promise.all([
          this._hass.callWS({ type: "energy/get_prefs" }).catch(() => null),
          this._hass.callWS({ type: "energy/info" }).catch(() => null),
          needMeanMeta
            ? this._hass.callWS({ type: "recorder/list_statistic_ids", statistic_type: "mean" }).catch(() => [])
            : Promise.resolve([]),
          this._hass.callWS({ type: "recorder/list_statistic_ids", statistic_type: "sum" }).catch(() => []),
        ]);
        if (!this.isConnected || seq !== this._fetchSeq) return;

        if (pRes && typeof pRes === "object") prefs = pRes;
        if (iRes && typeof iRes === "object") info = iRes;
        if (Array.isArray(meanRes)) meanMetaList = meanRes;
        if (Array.isArray(sumRes)) sumMetaList = sumRes;

        const sumMetaMap = new Map();
        for (const m of sumMetaList) {
          if (m && typeof m.statistic_id === "string") sumMetaMap.set(m.statistic_id, m);
        }

        const nativeHeatSupported = Boolean(prefs && Array.isArray(prefs.sources));
        const fixedCosts = Array.isArray(prefs?.fixed_costs) && !manualStatId
          ? prefs.fixed_costs.filter((fc) => fc && fc.resource === "heat")
          : [];
        this._resolvedFixedIds = fixedCosts.map((fc) => fc.entity_amount).filter(Boolean);

        let heatSources = [];
        if (manualStatId) {
          heatSources = [{
            resource: "heat",
            type: "meter",
            stat_energy_from: manualStatId,
            stat_cost: manualCostId || null,
            name: cfg.title || manualStatId,
          }];
        } else if (nativeHeatSupported) {
          heatSources = prefs.sources.filter(
            (s) => s && (s.resource === "heat" || s.type === "heat") && typeof s.stat_energy_from === "string" && s.stat_energy_from.trim() !== ""
          );
        }

        if (!heatSources.length) {
          this._data = {
            sources: [],
            fixedCosts,
            monthly: [],
            daily: [],
            sumMetaMap,
            nativeHeatSupported,
            explicitNoHistory: false,
            outdoorInfo: { kind: "none", eid: null, label: "", liveTemp: liveWeather?.tempC ?? null, daysCovered: 0, totalHeatDays: 0 },
            hourly: computeHourlyProfile(null, [], null, tz),
            hydronicHistory: computeHydronicHistory(null, null, null, tz),
            volumeSumUnit: "",
            locationReady: Boolean(location),
            locationLabel: location?.label || "",
            fetchedAt: now,
          };
          this._lastFetchAt = now;
          this._backoffMs = 0;
          return;
        }

        const states = this._hass.states || {};
        const entities = this._hass.entities || {};
        const hydronic = discoverHydronicEntities(cfg, heatSources, states, entities);
        this._resolvedHydronicIds = [
          hydronic.supplyEid, hydronic.returnEid, hydronic.coolingEid, hydronic.volumeEid, hydronic.powerEid,
        ].filter(Boolean);

        // Find optional cumulative volume statistic (m³, m3, L, ft³, gal — never flow rates)
        const isCumulativeVolUnit = (u) => {
          const s = String(u || "").trim();
          return Boolean(s) && VOLUME_UNITS.has(s) && !/\/(h|min|s)$/i.test(s) && s !== "GPM";
        };
        let volumeSumEid = null;
        let volumeSumUnit = "";
        const volCandidates = [];
        if (hydronic.volumeEid) volCandidates.push(hydronic.volumeEid);
        for (const src of heatSources) {
          const pool = buildSourcePool(src, states, entities);
          for (const eid of pool) {
            const attrs = states[eid]?.attributes || {};
            const txt = normText(`${eid} ${attrs.friendly_name || ""}`);
            if (/\b(volume\w*|volumen\w*|debiet\w*)\b/.test(txt) && !HYDRONIC_EXCLUDE_RE.test(txt)) {
              volCandidates.push(eid);
            }
          }
        }
        for (const cand of new Set(volCandidates)) {
          if (!sumMetaMap.has(cand)) continue;
          const u = sumMetaMap.get(cand)?.unit_of_measurement || states[cand]?.attributes?.unit_of_measurement || "";
          if (isCumulativeVolUnit(u)) {
            volumeSumEid = cand;
            volumeSumUnit = u;
            break;
          }
        }

        const dedicatedCandidates = [];
        const approxCandidates = [];
        if (!explicitSensorEid && mode !== "location_only") {
          for (const meta of meanMetaList) {
            const sid = meta?.statistic_id;
            if (typeof sid !== "string" || !sid) continue;
            const cls = classifyOutdoorCandidate(sid, hasOwn(states, sid) ? states[sid] : null, hasOwn(entities, sid) ? entities[sid] : null, meta);
            if (cls.tier === "dedicated") dedicatedCandidates.push(cls);
            else if (cls.tier === "approximate") approxCandidates.push(cls);
          }
          dedicatedCandidates.sort((a, b) => b.score - a.score || a.sid.localeCompare(b.sid));
          approxCandidates.sort((a, b) => b.score - a.score || a.sid.localeCompare(b.sid));
        }

        const dedicatedIds = dedicatedCandidates.slice(0, 3).map((c) => c.sid);
        const approxIds = approxCandidates.slice(0, 3).map((c) => c.sid);
        let dailyTempIds = [];
        let fetchedApproxInRound2 = false;
        if (explicitSensorEid) {
          dailyTempIds = [explicitSensorEid];
        } else if (mode !== "location_only") {
          if (dedicatedIds.length > 0) dailyTempIds = dedicatedIds;
          else if (mode === "local_only" && approxIds.length > 0) {
            dailyTempIds = approxIds;
            fetchedApproxInRound2 = true;
          }
        }

        const energyIds = [...new Set(heatSources.map((s) => s.stat_energy_from.trim()).filter(Boolean))];
        const costMap = info?.cost_sensors && typeof info.cost_sensors === "object" ? info.cost_sensors : {};
        const costIds = [...new Set(
          heatSources
            .map((s) => s.stat_cost || (hasOwn(costMap, s.stat_energy_from) && typeof costMap[s.stat_energy_from] === "string" ? costMap[s.stat_energy_from] : null))
            .filter(Boolean)
        )];
        const mStatIds = [...new Set([...energyIds, ...costIds, hydronic.supplyEid, hydronic.returnEid].filter(Boolean))];
        const dStatIds = [...new Set([...energyIds, ...costIds, ...dailyTempIds, ...(volumeSumEid ? [volumeSumEid] : [])])];
        const hStatIds = [...new Set([...energyIds, ...(hydronic.returnEid ? [hydronic.returnEid] : [])])];

        const monthStart = new Date(now - 760 * 86400000).toISOString();
        const dayStart = new Date(now - 1095 * 86400000).toISOString();
        const hourStart = new Date(now - 35 * 86400000).toISOString();

        const [mStats, dStats, hStats] = await Promise.all([
          this._hass.callWS({
            type: "recorder/statistics_during_period",
            start_time: monthStart,
            statistic_ids: mStatIds,
            period: "month",
            types: ["change", "mean"],
            units: { energy: "kWh", temperature: "°C" },
          }),
          this._hass.callWS({
            type: "recorder/statistics_during_period",
            start_time: dayStart,
            statistic_ids: dStatIds,
            period: "day",
            types: ["change", "mean"],
            units: { energy: "kWh", temperature: "°C" },
          }),
          this._hass.callWS({
            type: "recorder/statistics_during_period",
            start_time: hourStart,
            statistic_ids: hStatIds,
            period: "hour",
            types: ["change", "mean"],
            units: { energy: "kWh", temperature: "°C" },
          }).catch(() => ({})),
        ]);
        if (!this.isConnected || seq !== this._fetchSeq) return;

        const monthly = mergeStatSeries(mStats, energyIds, costIds, null, tz, "month");
        const rawDaily = mergeStatSeries(dStats, energyIds, costIds, null, tz, "day");
        let daily = attachDailyVolume(trimTrailingZeroDays(rawDaily, tz), dStats, volumeSumEid, tz);
        const hourly = computeHourlyProfile(hStats, energyIds, hydronic.returnEid, tz);
        const hydronicHistory = computeHydronicHistory(mStats, hydronic.supplyEid, hydronic.returnEid, tz);
        const heatRows = daily.filter((r) => fin(r.kwh) !== null && r.kwh > 0);
        const heatKeys = heatRows.map((r) => r.key);
        const totalHeatDays = heatKeys.length;
        const firstHeatDay = totalHeatDays > 0 ? heatKeys[0] : null;
        const lastHeatDay = totalHeatDays > 0 ? heatKeys[totalHeatDays - 1] : null;
        const minRequired = totalHeatDays > 0 ? Math.min(10, Math.max(3, Math.ceil(totalHeatDays * 0.4))) : 3;

        const runOpenMeteo = async () => {
          if (!allowExternal || !location || !firstHeatDay || !lastHeatDay) return null;
          if (!this.isConnected || seq !== this._fetchSeq) return null;
          const ctrl = typeof AbortController === "function" ? new AbortController() : null;
          this._abortCtrl = ctrl;
          if (ctrl && typeof setTimeout === "function") {
            this._fetchTimer = setTimeout(() => ctrl.abort(), OPEN_METEO_TIMEOUT_MS);
          }
          try {
            return await fetchOpenMeteoDaily(
              location.lat,
              location.lon,
              firstHeatDay,
              lastHeatDay,
              tz,
              ctrl ? ctrl.signal : undefined
            );
          } finally {
            if (this._fetchTimer) {
              if (typeof clearTimeout === "function") clearTimeout(this._fetchTimer);
              this._fetchTimer = null;
            }
            if (ctrl && !ctrl.signal?.aborted) ctrl.abort();
            if (this._abortCtrl === ctrl) this._abortCtrl = null;
          }
        };

        const resolveLocalWithOptionalBackfill = async (primaryMap, lbl, fullKind, eid = null) => {
          let stitched = applyDailyTempMap(daily, primaryMap, null);
          let kind = fullKind;
          if (mode === "auto" && allowExternal && totalHeatDays > 0 && stitched.coveredDays < totalHeatDays * 0.85 && location) {
            const omMap = await runOpenMeteo();
            if (!this.isConnected || seq !== this._fetchSeq) return null;
            if (omMap && omMap.size > 0) {
              const bf = applyDailyTempMap(daily, primaryMap, omMap);
              if (bf.backfillDays > 0) {
                stitched = bf;
                kind = "local_backfill";
              }
            }
          }
          return {
            rows: stitched.rows,
            info: { kind, eid, label: lbl, liveTemp: liveWeather?.tempC ?? null, daysCovered: stitched.coveredDays, totalHeatDays },
          };
        };

        let outdoorInfo = {
          kind: "none",
          eid: null,
          label: "",
          liveTemp: liveWeather?.tempC ?? null,
          daysCovered: 0,
          totalHeatDays,
        };
        let explicitNoHistory = false;

        // Tier 1: Explicit sensor.* outdoor_temp_entity (skipped when mode === "location_only")
        if (explicitSensorEid) {
          const primaryMap = buildTempMapFromStats(dStats, explicitSensorEid);
          const lbl = friendlyLabel(explicitSensorEid, hasOwn(states, explicitSensorEid) ? states[explicitSensorEid] : null, explicitSensorEid);
          const test = applyDailyTempMap(daily, primaryMap, null);
          if (test.coveredDays > 0) {
            const res = await resolveLocalWithOptionalBackfill(primaryMap, lbl, "explicit", explicitSensorEid);
            if (!res) return;
            daily = res.rows;
            outdoorInfo = res.info;
          } else {
            explicitNoHistory = true;
          }
        }

        // Tier 2: Auto-discovered dedicated outdoor sensor LTS
        if (outdoorInfo.kind === "none" && mode !== "location_only" && dedicatedIds.length > 0) {
          const best = pickBestLocalTemp(dedicatedIds, dStats, heatKeys, minRequired);
          if (best) {
            const lbl = friendlyLabel(best.sid, hasOwn(states, best.sid) ? states[best.sid] : null, best.sid);
            const res = await resolveLocalWithOptionalBackfill(best.map, lbl, "local_lts", best.sid);
            if (!res) return;
            daily = res.rows;
            outdoorInfo = res.info;
          }
        }

        // Tier 3: Location × Open-Meteo (opt-in only: auto or location_only)
        if (outdoorInfo.kind === "none" && allowExternal && location && totalHeatDays > 0) {
          const omMap = await runOpenMeteo();
          if (!this.isConnected || seq !== this._fetchSeq) return;
          if (omMap && omMap.size > 0) {
            const stitched = applyDailyTempMap(daily, omMap, null);
            if (stitched.coveredDays >= 3) {
              daily = stitched.rows;
              outdoorInfo = {
                kind: "open_meteo",
                eid: null,
                label: location.label || "",
                liveTemp: liveWeather?.tempC ?? null,
                daysCovered: stitched.coveredDays,
                totalHeatDays,
              };
            }
          }
        }

        // Tier 4: Approximate local sensor fallback (vehicle exterior, outbuilding, etc.)
        if (outdoorInfo.kind === "none" && mode !== "location_only" && approxIds.length > 0) {
          let approxStats = dStats;
          if (!fetchedApproxInRound2) {
            approxStats = await this._hass.callWS({
              type: "recorder/statistics_during_period",
              start_time: dayStart,
              statistic_ids: approxIds,
              period: "day",
              types: ["mean"],
              units: { temperature: "°C" },
            }).catch(() => ({}));
            if (!this.isConnected || seq !== this._fetchSeq) return;
          }
          const best = pickBestLocalTemp(approxIds, approxStats, heatKeys, minRequired);
          if (best) {
            const stitched = applyDailyTempMap(daily, best.map, null);
            daily = stitched.rows;
            outdoorInfo = {
              kind: "local_approx",
              eid: best.sid,
              label: friendlyLabel(best.sid, hasOwn(states, best.sid) ? states[best.sid] : null, best.sid),
              liveTemp: liveWeather?.tempC ?? null,
              daysCovered: stitched.coveredDays,
              totalHeatDays,
            };
          }
        }

        // Tier 5: Live weather.* fallback (no LTS history)
        if (outdoorInfo.kind === "none" && liveWeather) {
          outdoorInfo = {
            kind: "weather_live",
            eid: liveWeather.eid || null,
            label: liveWeather.label,
            liveTemp: liveWeather.tempC,
            daysCovered: 0,
            totalHeatDays,
          };
        }

        this._data = {
          sources: heatSources,
          costIds,
          fixedCosts,
          monthly,
          daily,
          sumMetaMap,
          nativeHeatSupported,
          explicitNoHistory,
          outdoorInfo,
          hourly,
          hydronicHistory,
          volumeSumUnit,
          locationReady: Boolean(location),
          locationLabel: location?.label || "",
          fetchedAt: now,
        };
        this._lastFetchAt = now;
        this._backoffMs = 0;
      } catch (err) {
        if (!this.isConnected || seq !== this._fetchSeq) return;
        this._error = String(err?.message || err || "").slice(0, 200);
        this._backoffMs = this._backoffMs > 0
          ? Math.min(WS_BACKOFF_MAX_MS, this._backoffMs * 2)
          : WS_BACKOFF_BASE_MS;
      } finally {
        if (this.isConnected && seq === this._fetchSeq) {
          this._loading = false;
          this._lastRenderSig = "";
          this._render();
        }
      }
    }

    _formatOutdoorPill(outdoorInfo, tempUnit, lang, hassLocale, t) {
      if (!outdoorInfo || outdoorInfo.kind === "none") return "";
      const liveVal = fin(outdoorInfo.liveTemp) !== null ? fromCelsius(outdoorInfo.liveTemp, tempUnit, false) : null;
      const liveTxt = liveVal !== null ? ` · ${fmtNum(liveVal, 1, lang, hassLocale)}${tempUnit}` : "";
      const locLabel = outdoorInfo.label || t.home_lbl;
      if (outdoorInfo.kind === "open_meteo") return `${t.outdoor_lbl}: Open-Meteo (${locLabel})${liveTxt}`;
      if (outdoorInfo.kind === "local_backfill") return `${t.outdoor_lbl}: ${locLabel} (+ Open-Meteo ${t.src_backfill})`;
      if (outdoorInfo.kind === "local_lts") return `${t.outdoor_lbl}: ${locLabel} (${t.src_auto})`;
      if (outdoorInfo.kind === "explicit") return `${t.outdoor_lbl}: ${locLabel}`;
      if (outdoorInfo.kind === "local_approx") return `${t.outdoor_lbl}: ${locLabel} (${t.src_approx})`;
      if (outdoorInfo.kind === "weather_live") return `${t.outdoor_lbl}: ${locLabel}${liveTxt} (${t.src_no_history})`;
      return "";
    }

    _render() {
      if (!this.shadowRoot) return;
      this._ensureShell();
      const root = this._rootEl || this.shadowRoot;

      const activeEl = this.shadowRoot.activeElement;
      let focusSel = null;
      if (activeEl) {
        if (activeEl.id) focusSel = `#${cssEsc(activeEl.id)}`;
        else if (activeEl.dataset?.unit) focusSel = `[data-unit="${cssEsc(activeEl.dataset.unit)}"]`;
        else if (activeEl.dataset?.rtab) focusSel = `[data-rtab="${cssEsc(activeEl.dataset.rtab)}"]`;
        else if (activeEl.dataset?.moreInfo) focusSel = `[data-more-info="${cssEsc(activeEl.dataset.moreInfo)}"]`;
      }

      const cfg = this._config || {};
      const hassLocale = this._hass?.locale?.language || this._hass?.language;
      const lang = resolveLang(cfg.language, this._hass?.language);
      const t = hasOwn(I18N, lang) ? I18N[lang] : I18N.en;
      const tempUnit = detectTempUnit(this._hass);
      const areaUnit = detectAreaUnit(this._hass);
      const currency = typeof this._hass?.config?.currency === "string" ? this._hass.config.currency : "";
      const tz = this._hass?.config?.time_zone || browserTz();
      const states = this._hass?.states || {};
      const entities = this._hass?.entities || {};
      const rawHdd = parseNum(cfg.hdd_base_temp);
      const hddBaseC = rawHdd !== null
        ? toCelsius(rawHdd, tempUnit, false)
        : DEFAULT_HDD_BASE;
      const data = this._data;
      const sources = data?.sources || [];
      const unit = this._unitOverride || resolveUnit(cfg.display_unit, sources, states, data?.sumMetaMap);
      const fixed = annualizeFixedCosts(data?.fixedCosts || [], states);
      const cooling = evaluateCooling(cfg, states, sources, entities, tempUnit);
      this._resolvedHydronicIds = cooling.eids || [];

      const daily = data?.daily || [];
      const daily120 = daily.slice(-120);
      const monthly = data?.monthly || [];
      const sig = computeEnergySignature(daily120, hddBaseC, daily);
      const weatherNorm = computeWeatherNorm(daily120, hddBaseC);
      const forecast = computeForecast(monthly, fixed.annual, tz);
      const anomaly = detectAbnormalDay(daily120, sig);
      const hourly = data?.hourly || { available: false };
      const hydronicHist = data?.hydronicHistory || { supplyAvgC: null, returnAvgC: null, dtAvgC: null, monthsUsed: 0, periodLabel: "none" };
      const multiYearHdd = computeMultiYearHdd(daily, hddBaseC);
      const impliedUnitPrice = computeImpliedUnitPrice(daily120, monthly);
      const buildingInt = computeBuildingIntensity(forecast.energyKwh, sig, cfg.heated_area, areaUnit);

      const d30 = daily.slice(-30);
      const d30Kwh = d30.length ? d30.reduce((s, r) => s + (r.kwh || 0), 0) : null;
      const d30CostRows = d30.filter((r) => fin(r.cost) !== null);
      const d30VarCost = d30CostRows.length ? d30CostRows.reduce((s, r) => s + r.cost, 0) : null;
      const d30Fixed = fixed.annual > 0 && d30.length ? (fixed.annual * d30.length) / 365 : 0;
      const latestDay = daily.length ? daily[daily.length - 1] : null;
      const todayMs = parseYmdUtc(fmtDateKey(Date.now(), tz, "day"));
      const latestAge = latestDay ? Math.round((todayMs - parseYmdUtc(latestDay.key)) / 86400000) : null;

      // Default right tab to friendly 30-day trend unless Heat Signature is reliable
      let rightTab = this._rightTab || (sig.reliable ? "signature" : "daily");
      if (rightTab === "hourly" && !hourly.available) {
        rightTab = sig.reliable ? "signature" : "daily";
      }
      const title = cfg.title || t.title;
      const nativeHeat = data ? data.nativeHeatSupported !== false : true;
      const subtitleTxt = cfg.statistic_id ? t.subtitle_manual : t.subtitle_native;
      const srcNames = sources.map((s) => s.name || s.stat_energy_from).join(", ");
      const outdoorPill = this._formatOutdoorPill(data?.outdoorInfo, tempUnit, lang, hassLocale, t);
      const explicitHint = data?.explicitNoHistory ? ` (${t.src_explicit_empty})` : "";
      const mode = OUTDOOR_MODES.includes(cfg.outdoor_temp_mode) ? cfg.outdoor_temp_mode : "local_only";
      const tLocal = {
        ...t,
        sig_no_temp: mode === "local_only" ? t.no_temp_offline : t.sig_no_temp,
      };
      const usedOpenMeteo = data?.outdoorInfo?.kind === "open_meteo" || data?.outdoorInfo?.kind === "local_backfill";

      let bodyHtml = "";
      if (this._loading && !data) {
        bodyHtml = `<div class="state-box">${esc(t.loading)}</div>`;
      } else if (this._error) {
        bodyHtml = `
          <div class="state-box err">
            <div class="st-title">${esc(t.err_load)}</div>
            <p>${esc(this._error || t.unknown_err)}</p>
            <div class="btn-row">
              <button type="button" class="btn primary" id="retryBtn">${esc(t.retry)}</button>
            </div>
          </div>`;
      } else if (!sources.length && !nativeHeat) {
        bodyHtml = `
          <div class="state-box">
            <div class="st-title">${esc(t.legacy_ha_title)}</div>
            <p>${esc(t.legacy_ha_body)}</p>
            <div class="btn-row">
              <button type="button" class="btn primary" data-nav="/developer-tools/statistics">Developer Tools → Statistics</button>
            </div>
          </div>`;
      } else if (!sources.length) {
        bodyHtml = `
          <div class="state-box">
            <div class="st-title">${esc(t.no_heat_title)}</div>
            <p>${esc(t.no_heat_body)}</p>
            <div class="btn-row">
              <button type="button" class="btn primary" data-nav="/config/energy">${esc(t.open_energy_cfg)}</button>
            </div>
          </div>`;
      } else {
        const d30Disp = d30Kwh !== null ? convertEnergy(d30Kwh, unit) : null;
        const fcDisp = forecast.energyKwh !== null ? convertEnergy(forecast.energyKwh, unit) : null;

        let d30CostTxt = `${d30.length} ${t.days_lbl}`;
        if (d30VarCost !== null) {
          const partialNote = d30CostRows.length < d30.length ? ` · ${t.partial_cost}` : "";
          d30CostTxt = `${fmtCurrency(d30VarCost + d30Fixed, currency, lang, hassLocale)} (${d30Fixed > 0 ? t.incl_fixed : t.var_only}${partialNote})`;
        } else if (d30Fixed > 0) {
          d30CostTxt = `${fmtCurrency(d30Fixed, currency, lang, hassLocale)} (${t.fixed_only})`;
        } else {
          d30CostTxt = `${d30.length} ${t.days_lbl} · ${t.no_cost}`;
        }

        let fcCostTxt = "";
        if (forecast.monthsUsed === 0) {
          fcCostTxt = t.no_monthly;
        } else if (forecast.fixedOnly) {
          fcCostTxt = `${fmtCurrency(forecast.fixedCost, currency, lang, hassLocale)} ${t.per_year} (${t.fixed_only})`;
        } else if (forecast.totalCost !== null) {
          const spanNote = forecast.monthsUsed < 12 ? ` · ${t.est_from} ${forecast.monthsUsed}/12 ${t.mo_lbl}` : "";
          const cNote = forecast.costMonthsUsed > 0 && forecast.costMonthsUsed < forecast.monthsUsed
            ? ` · ${t.partial_cost}`
            : "";
          fcCostTxt = `${fmtCurrency(forecast.totalCost, currency, lang, hassLocale)} ${t.per_year}${spanNote}${cNote}`;
        } else {
          fcCostTxt = `${t.est_from} ${forecast.monthsUsed}/12 ${t.mo_lbl} · ${t.no_cost}`;
        }

        const hddFactor = tempUnit === "°F" ? 1 / 1.8 : 1;
        const hddRaw = weatherNorm.recent.kwhPerHdd;
        const hddConv = hddRaw !== null ? convertEnergy(hddRaw, unit) * hddFactor : null;
        const hddTxt = hddConv !== null
          ? `${fmtNum(hddConv, energyDecimals(unit, hddConv), lang, hassLocale)} ${unit}/HDD`
          : "–";
        let hddSub = "";
        if (!weatherNorm.hasTemp) hddSub = mode === "local_only" ? t.no_temp_offline : t.no_temp;
        else if (weatherNorm.deltaPct !== null) hddSub = `${weatherNorm.deltaPct > 0 ? "+" : ""}${fmtNum(weatherNorm.deltaPct, 1, lang, hassLocale)}% ${t.vs_prior}`;
        else if (weatherNorm.recent.kwhPerHdd !== null) hddSub = t.need_prior_hdd;
        else hddSub = t.need_more_hdd;

        const sigSub = sig.reliable
          ? `R² ${fmtNum(sig.r2 * 100, 0, lang, hassLocale)}% · ${sig.heatingDays} ${t.days_lbl}`
          : (sig.reason === "no_temp"
            ? (mode === "local_only" ? t.no_temp_offline : t.sig_no_temp)
            : (sig.reason === "too_few_cold_days"
              ? fmtTpl(t.sig_few_cold, { n: sig.heatingDays })
              : (sig.reason === "narrow_temp_range"
                ? fmtTpl(t.sig_narrow_temp, { span: Math.round(fromCelsius(4, tempUnit, true)) })
                : fmtTpl(t.sig_low_r2, { r2: sig.r2 !== null ? fmtNum(sig.r2 * 100, 0, lang, hassLocale) : "0" }))));

        const coolBadge = cooling.status
          ? `<span class="badge ${esc(cooling.status)}">${esc(t[`status_${cooling.status}`])}</span>`
          : "";
        const coolParts = [];
        if (cooling.supply !== null) coolParts.push(`${t.supply_lbl} ${fmtNum(fromCelsius(cooling.supply, tempUnit, false), 1, lang, hassLocale)}${tempUnit}`);
        if (cooling.ret !== null) coolParts.push(`${t.return_lbl} ${fmtNum(fromCelsius(cooling.ret, tempUnit, false), 1, lang, hassLocale)}${tempUnit}`);
        if (cooling.volume !== null) coolParts.push(`${t.flow_vol_lbl} ${fmtNum(cooling.volume, 1, lang, hassLocale)} ${cooling.volumeUnit}`);
        if (cooling.power !== null) coolParts.push(`${t.power_lbl} ${fmtNum(cooling.power, 2, lang, hassLocale)} ${cooling.powerUnit}`);
        const coolLbl = cooling.dt !== null ? t.kpi_cooling : t.kpi_return_only;
        const coolVal = cooling.dt !== null
          ? `${fmtNum(fromCelsius(cooling.dt, tempUnit, true), 1, lang, hassLocale)} ${tempUnit}`
          : (cooling.ret !== null ? `${fmtNum(fromCelsius(cooling.ret, tempUnit, false), 1, lang, hassLocale)} ${tempUnit}` : "–");

        const staleHtml = latestDay && latestAge !== null && latestAge > 7
          ? `<div class="stale-tag">${esc(fmtTpl(t.stale_lbl, { d: latestDay.key, age: latestAge }))}</div>`
          : "";

        const attrHtml = usedOpenMeteo
          ? ` · ${esc(t.attr_prefix)} <a href="https://open-meteo.com/" target="_blank" rel="noopener noreferrer">Open-Meteo.com</a> (<a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener noreferrer">CC BY 4.0</a>, ${esc(t.attr_adapted)})`
          : "";

        const autoIdsNote = cooling.autoDiscovered
          ? ` · ${esc(t.hydronic_auto)}: ${esc(cooling.autoFields.join(", "))}`
          : "";

        // Entity-backed KPIs become semantic <button class="kpi kpi-btn" data-more-info="...">
        const validEid = (eid) => (eid && hasOwn(states, eid) ? eid : null);
        const energyMoreInfo = sources.map((s) => validEid(s.stat_energy_from) || validEid(s.entity_energy_from)).find(Boolean) || null;
        const outdoorMoreInfo = validEid(data?.outdoorInfo?.eid) || validEid(this._resolvedWeatherId) || null;
        const fixedMoreInfo = (data?.fixedCosts || []).map((fc) => validEid(fc?.entity_amount)).find(Boolean) || null;
        const coolingMoreInfo = [cooling.returnEid, cooling.coolingEid, cooling.supplyEid, cooling.volumeEid, cooling.powerEid].map(validEid).find(Boolean) || null;
        const kpiWrap = (eid, inner) => (eid
          ? `<button type="button" class="kpi kpi-btn" data-more-info="${esc(eid)}" title="${esc(t.more_info_hint)}">${inner}</button>`
          : `<div class="kpi">${inner}</div>`);

        // Build Insights & Trends narrative cards
        const insCards = [];
        const degLbl = tempUnit;
        const degSlopeFactor = tempUnit === "°F" ? 1 / 1.8 : 1;

        if (sig.reliable) {
          const sensUnitVal = convertEnergy(sig.kwhPerDegC, unit) * degSlopeFactor;
          const sensDec = sensUnitVal >= 10 ? 1 : (sensUnitVal >= 1 ? 1 : 2);
          const sensStr = fmtNum(sensUnitVal, sensDec, lang, hassLocale);
          const r2Str = fmtNum(sig.r2 * 100, 0, lang, hassLocale);
          const r2Long = fmtNum(sig.r2 * 100, 1, lang, hassLocale);
          const sensCost = impliedUnitPrice !== null
            ? fmtTpl(t.ins_sens_cost, { cost: fmtCurrency(sig.kwhPerDegC * degSlopeFactor * impliedUnitPrice, currency, lang, hassLocale) })
            : "";
          const lines = [];
          lines.push(`<p>${esc(fmtTpl(t.ins_sens_body, { n: sig.heatingDays, deg: degLbl, val: sensStr, unit }) + sensCost)} (R² ${esc(r2Long)}%).</p>`);
          if (sig.latestDayCheck) {
            const lc = sig.latestDayCheck;
            const actD = convertEnergy(lc.actualKwh, unit);
            const expD = convertEnergy(lc.expectedKwh, unit);
            const diffSign = lc.diffPct > 0 ? "+" : "";
            lines.push(`<p>${esc(fmtTpl(t.ins_latest_cmp, {
              date: lc.key,
              temp: `${fmtNum(fromCelsius(lc.temp, tempUnit, false), 1, lang, hassLocale)} ${tempUnit}`,
              actual: `${fmtNum(actD, energyDecimals(unit, actD), lang, hassLocale)} ${unit}`,
              expected: `${fmtNum(expD, energyDecimals(unit, expD), lang, hassLocale)} ${unit}`,
              diff: `${diffSign}${fmtNum(lc.diffPct, 0, lang, hassLocale)}%`,
            }))}</p>`);
          }
          if (sig.dhwBaseloadKwhDay !== null) {
            const dayD = convertEnergy(sig.dhwBaseloadKwhDay, unit);
            const moD = dayD * 30.4;
            const dhwTpl = sig.dhwSource === "summer" ? t.ins_dhw_summer : t.ins_dhw_extrap;
            lines.push(`<p>${esc(fmtTpl(dhwTpl, {
              mo: `${fmtNum(moD, energyDecimals(unit, moD), lang, hassLocale)} ${unit}`,
              day: `${fmtNum(dayD, energyDecimals(unit, dayD), lang, hassLocale)} ${unit}`,
            }))}</p>`);
          }
          insCards.push(`<div class="ins-card"><div class="ins-card-t">🌡️ ${esc(fmtTpl(t.ins_sens_title, { val: sensStr, unit, deg: degLbl, r2: r2Str }))}</div><div class="ins-card-b">${lines.join("")}</div></div>`);
        }

        if (hourly.available) {
          const pkD = convertEnergy(hourly.peakKwh, unit);
          const mnD = convertEnergy(hourly.minKwh, unit);
          const pkDec = pkD >= 10 ? 1 : 2;
          insCards.push(`<div class="ins-card"><div class="ins-card-t">🚿 ${esc(t.ins_rhythm_title)} (${hourly.daysUsed} ${esc(t.days_lbl)})</div><div class="ins-card-b"><p>${esc(fmtTpl(t.ins_rhythm_body, {
            peakHour: `${String(hourly.peakHour).padStart(2, "0")}:00`,
            peakVal: fmtNum(pkD, pkDec, lang, hassLocale),
            unit,
            minVal: fmtNum(mnD, pkDec, lang, hassLocale),
            minHour: `${String(hourly.minHour).padStart(2, "0")}:00`,
          }))}</p></div></div>`);
        }

        const hasHydronicNarrative = cooling.hasAny || hydronicHist.returnAvgC !== null || hydronicHist.supplyAvgC !== null;
        if (hasHydronicNarrative) {
          const useHistRet = hydronicHist.returnAvgC !== null;
          const useHistSup = hydronicHist.supplyAvgC !== null;
          const retC = useHistRet ? hydronicHist.returnAvgC : cooling.ret;
          const supC = useHistSup ? hydronicHist.supplyAvgC : cooling.supply;
          const dtC = supC !== null && retC !== null ? supC - retC : (hydronicHist.dtAvgC !== null ? hydronicHist.dtAvgC : cooling.dt);
          const srcLbl = hydronicHist.periodLabel === "ytd" && (useHistRet || useHistSup)
            ? t.ins_ret_ytd
            : (hydronicHist.periodLabel === "12m" && (useHistRet || useHistSup) ? t.ins_ret_12m : t.ins_ret_live);
          const rLines = [];
          if (retC !== null) {
            const retDisp = fromCelsius(retC, tempUnit, false);
            const parts = [`${srcLbl}: ${fmtNum(retDisp, 1, lang, hassLocale)} ${tempUnit}`];
            const rawRtT = parseNum(cfg.return_temp_target);
            const rawRtL = parseNum(cfg.return_temp_limit);
            const rtTargetC = rawRtT !== null ? toCelsius(rawRtT, tempUnit, false) : null;
            const rtLimitC = rawRtL !== null ? toCelsius(rawRtL, tempUnit, false) : null;
            if (rtTargetC !== null) {
              const diffT = Math.abs(fromCelsius(retC - rtTargetC, tempUnit, true));
              parts.push(fmtTpl(retC > rtTargetC ? t.ins_ret_to_target : t.ins_ret_at_target, {
                d: `${fmtNum(diffT, 1, lang, hassLocale)} ${tempUnit}`,
                t: `${fmtNum(rawRtT, 1, lang, hassLocale)} ${tempUnit}`,
              }));
            }
            if (rtLimitC !== null) {
              const diffL = Math.abs(fromCelsius(rtLimitC - retC, tempUnit, true));
              parts.push(fmtTpl(retC > rtLimitC ? t.ins_ret_over_limit : t.ins_ret_to_limit, {
                d: `${fmtNum(diffL, 1, lang, hassLocale)} ${tempUnit}`,
                l: `${fmtNum(rawRtL, 1, lang, hassLocale)} ${tempUnit}`,
              }));
            }
            rLines.push(`<p>${esc(parts.join(" · "))}.</p>`);
            if (rtTargetC === null && rtLimitC === null) {
              rLines.push(`<p>${esc(t.ins_ret_tip)}</p>`);
            }
          }
          if (supC !== null && retC !== null && dtC !== null) {
            rLines.push(`<p>${esc(fmtTpl(t.ins_ret_flow, {
              s: `${fmtNum(fromCelsius(supC, tempUnit, false), 1, lang, hassLocale)} ${tempUnit}`,
              r: `${fmtNum(fromCelsius(retC, tempUnit, false), 1, lang, hassLocale)} ${tempUnit}`,
              dt: `${fmtNum(fromCelsius(dtC, tempUnit, true), 1, lang, hassLocale)} ${tempUnit}`,
            }))}</p>`);
          }
          if (rLines.length) {
            insCards.push(`<div class="ins-card"><div class="ins-card-t">⚡ ${esc(t.ins_ret_title)}</div><div class="ins-card-b">${rLines.join("")}</div></div>`);
          }
        }

        if (multiYearHdd.length >= 1) {
          const curY = multiYearHdd[multiYearHdd.length - 1];
          const prevY = multiYearHdd.length >= 2 ? multiYearHdd[multiYearHdd.length - 2] : null;
          const convHdd = (raw) => convertEnergy(raw, unit) * hddFactor;
          const fmtHdd = (raw) => {
            const v = convHdd(raw);
            return fmtNum(v, energyDecimals(unit, v) === 0 ? 1 : 2, lang, hassLocale);
          };
          const pills = multiYearHdd.map((y, idx) =>
            `<span class="yr-pill${idx === multiYearHdd.length - 1 ? " is-cur" : ""}">${esc(y.year)}: ${esc(fmtHdd(y.kwhPerHdd))}</span>`
          ).join("");
          const lead = prevY
            ? fmtTpl(t.ins_hdd_yoy, { curYear: curY.year, curVal: fmtHdd(curY.kwhPerHdd), prevVal: fmtHdd(prevY.kwhPerHdd), prevYear: prevY.year })
            : fmtTpl(t.ins_hdd_single, { curYear: curY.year, curVal: fmtHdd(curY.kwhPerHdd), days: curY.days });
          insCards.push(`<div class="ins-card"><div class="ins-card-t">📈 ${esc(fmtTpl(t.ins_hdd_title, { unit }))}</div><div class="ins-card-b"><p>${esc(lead)}</p><div class="yr-pills">${pills}</div></div></div>`);
        }

        if (buildingInt && (buildingInt.kwhPerAreaYr !== null || buildingInt.wPerM2K !== null)) {
          const bandBadge = buildingInt.band
            ? `<span class="band-badge ${esc(buildingInt.band)}">${esc(t[`band_${buildingInt.band}`])}</span>`
            : "";
          let bTxt = "";
          if (buildingInt.kwhPerAreaYr !== null) {
            const aVal = convertEnergy(buildingInt.kwhPerAreaYr, unit);
            bTxt = fmtTpl(t.ins_area_body, { val: fmtNum(aVal, aVal >= 10 ? 0 : 2, lang, hassLocale), unit, areaUnit: buildingInt.areaUnit });
          }
          if (buildingInt.wPerM2K !== null) {
            bTxt += fmtTpl(t.ins_area_wk, { w: fmtNum(buildingInt.wPerM2K, 2, lang, hassLocale) });
          }
          insCards.push(`<div class="ins-card"><div class="ins-card-t">🏠 ${esc(t.ins_area_title)}${bandBadge}</div><div class="ins-card-b"><p>${esc(bTxt)}</p></div></div>`);
        }

        // Max 1 calm adaptive suggestion card when obvious data is missing
        let tipCardHtml = "";
        const missingOutdoorHistory = !data?.outdoorInfo || data.outdoorInfo.kind === "none" || data.outdoorInfo.kind === "weather_live";
        const hasAnyCost = d30VarCost !== null || forecast.variableCost !== null || fixed.count > 0;
        if (missingOutdoorHistory) {
          let tipMsg = t.ins_tip_outdoor_auto;
          if (mode === "local_only" && data?.locationReady) {
            tipMsg = fmtTpl(t.ins_tip_outdoor_ready, { loc: data.locationLabel || t.home_lbl });
          } else if (mode === "local_only") {
            tipMsg = t.ins_tip_outdoor_noloc;
          }
          tipCardHtml = `<div class="ins-tip-card"><strong>💡 ${esc(t.ins_tip_title)}</strong>${esc(tipMsg)}</div>`;
        } else if (!hasAnyCost) {
          tipCardHtml = `<div class="ins-tip-card"><strong>💡 ${esc(t.ins_tip_title)}</strong>${esc(t.ins_tip_cost)}</div>`;
        }

        let anomalyHtml = "";
        if (anomaly.abnormal) {
          const actD = convertEnergy(anomaly.actualKwh, unit);
          const expD = convertEnergy(anomaly.expectedKwh, unit);
          const anomTpl = anomaly.method === "signature" ? t.ins_anom_body_sig : t.ins_anom_body_wd;
          anomalyHtml = `<div class="ins-anom" role="alert"><strong>⚠️ ${esc(t.ins_anom_title)}</strong>${esc(fmtTpl(anomTpl, {
            date: anomaly.date,
            actual: `${fmtNum(actD, energyDecimals(unit, actD), lang, hassLocale)} ${unit}`,
            expected: `${fmtNum(expD, energyDecimals(unit, expD), lang, hassLocale)} ${unit}`,
            pct: fmtNum(anomaly.pctOver, 0, lang, hassLocale),
          }))}</div>`;
        }

        let insightsHtml = "";
        if (anomalyHtml || insCards.length || tipCardHtml) {
          const insPill = data?.outdoorInfo?.label && !missingOutdoorHistory
            ? `<span class="src-pill">${esc(data.outdoorInfo.label)} · ${esc(t.ins_sub_weather)}</span>`
            : "";
          const insBody = `${anomalyHtml}${insCards.length ? `<div class="ins-grid">${insCards.join("")}</div>` : ""}${tipCardHtml}`;
          if (cfg.compact === true) {
            insightsHtml = `<details class="ins-details" data-section="insights"><summary class="ins-sum"><span>🧠 ${esc(t.ins_title)}</span>${insPill}</summary>${insBody}</details>`;
          } else {
            insightsHtml = `<section class="ins-section" data-section="insights"><div class="ins-head"><div class="ins-title">🧠 ${esc(t.ins_title)}</div>${insPill}</div>${insBody}</section>`;
          }
        }

        const rightTitle = rightTab === "signature"
          ? t.chart_sig_title
          : (rightTab === "hourly" ? t.chart_hourly_title : t.chart_daily_title);
        const rightSvg = rightTab === "signature"
          ? renderSignatureSvg(sig, unit, tempUnit, lang, hassLocale, tLocal)
          : (rightTab === "hourly"
            ? renderHourlySvg(hourly, unit, tempUnit, lang, hassLocale, tLocal)
            : renderDailySvg(daily, unit, tempUnit, currency, lang, hassLocale, tLocal, sig, data?.volumeSumUnit || "m³"));

        bodyHtml = `
          <div class="kpis">
            ${kpiWrap(energyMoreInfo, `
              <div class="k-lbl"><span>${esc(t.kpi_30d)}</span></div>
              <div class="k-val">${d30Disp !== null ? `${esc(fmtNum(d30Disp, energyDecimals(unit, d30Disp), lang, hassLocale))} ${esc(unit)}` : "–"}</div>
              <div class="k-sub">${esc(d30CostTxt)}${staleHtml}</div>
            `)}
            ${kpiWrap(energyMoreInfo, `
              <div class="k-lbl"><span>${esc(t.kpi_forecast)}</span></div>
              <div class="k-val">${fcDisp !== null ? `${esc(fmtNum(fcDisp, energyDecimals(unit, fcDisp), lang, hassLocale))} ${esc(unit)}` : "–"}</div>
              <div class="k-sub">${esc(fcCostTxt)}</div>
            `)}
            ${kpiWrap(outdoorMoreInfo, `
              <div class="k-lbl"><span>${esc(t.kpi_signature)}</span><span class="info-dot" title="${esc(t.tip_heat_loss)}" aria-label="${esc(t.tip_heat_loss)}">?</span></div>
              <div class="k-val">${sig.reliable ? `${esc(fmtNum(sig.heatLossWPerK, 0, lang, hassLocale))} W/K` : "–"}</div>
              <div class="k-sub">${esc(sigSub)}</div>
            `)}
            ${kpiWrap(outdoorMoreInfo, `
              <div class="k-lbl"><span>${esc(t.kpi_hdd)}</span><span class="info-dot" title="${esc(t.tip_hdd)}" aria-label="${esc(t.tip_hdd)}">?</span></div>
              <div class="k-val">${esc(hddTxt)}</div>
              <div class="k-sub">${esc(hddSub)}</div>
            `)}
            ${(fixed.count > 0 || fixed.skippedCount > 0) ? kpiWrap(fixedMoreInfo, `
              <div class="k-lbl"><span>${esc(t.kpi_fixed)}</span></div>
              <div class="k-val">${fixed.count > 0 ? `${esc(fmtCurrency(fixed.monthly, currency, lang, hassLocale))}${esc(t.per_month)}` : "–"}</div>
              <div class="k-sub">${fixed.count > 0 ? `${esc(fmtCurrency(fixed.annual, currency, lang, hassLocale))}${esc(t.per_year)}` : ""}${fixed.skippedCount > 0 ? `${fixed.count > 0 ? " · " : ""}${esc(fmtTpl(t.fixed_skipped, { n: fixed.skippedCount }))}` : ""}</div>
            `) : ""}
            ${cooling.hasAny ? kpiWrap(coolingMoreInfo, `
              <div class="k-lbl"><span>${esc(coolLbl)}</span>${coolBadge}<span class="info-dot" title="${esc(t.tip_dt)}" aria-label="${esc(t.tip_dt)}">?</span></div>
              <div class="k-val">${esc(coolVal)}</div>
              <div class="k-sub">${esc(coolParts.join(" · "))}</div>
            `) : ""}
          </div>

          <div class="charts">
            <div class="panel">
              <div class="p-head">
                <div class="p-title">${esc(t.chart_monthly)} (${esc(unit)})</div>
              </div>
              ${renderMonthlySvg(monthly, unit, currency, lang, hassLocale, tLocal)}
            </div>
            <div class="panel">
              <div class="p-head">
                <div class="p-title" id="dhi-right-title">${esc(rightTitle)}</div>
                <div class="seg" role="tablist" aria-label="${esc(t.ed_chart_tablist)}">
                  <button type="button" id="tab-daily" class="seg-btn${rightTab === "daily" ? " active" : ""}" role="tab" aria-selected="${rightTab === "daily" ? "true" : "false"}" aria-controls="panel-right" tabindex="${rightTab === "daily" ? "0" : "-1"}" data-rtab="daily">${esc(t.tab_daily)}</button>
                  <button type="button" id="tab-signature" class="seg-btn${rightTab === "signature" ? " active" : ""}" role="tab" aria-selected="${rightTab === "signature" ? "true" : "false"}" aria-controls="panel-right" tabindex="${rightTab === "signature" ? "0" : "-1"}" data-rtab="signature">${esc(t.tab_signature)}</button>
                  ${hourly.available ? `<button type="button" id="tab-hourly" class="seg-btn${rightTab === "hourly" ? " active" : ""}" role="tab" aria-selected="${rightTab === "hourly" ? "true" : "false"}" aria-controls="panel-right" tabindex="${rightTab === "hourly" ? "0" : "-1"}" data-rtab="hourly">${esc(t.tab_hourly)}</button>` : ""}
                </div>
              </div>
              <div id="panel-right" role="tabpanel" aria-labelledby="tab-${rightTab}">
                ${rightSvg}
              </div>
            </div>
          </div>

          ${insightsHtml}

          <div class="foot">
            <div class="meta">${esc(t.sources_lbl)}: ${esc(srcNames)}${autoIdsNote}${latestDay ? ` · ${esc(t.latest_data)}: ${esc(latestDay.key)}` : ""}${attrHtml}</div>
            <div class="btn-row">
              ${nativeHeat ? `<button type="button" class="btn" data-nav="/energy/heat">${esc(t.open_heat_tab)}</button>` : ""}
              <button type="button" class="btn" data-nav="/config/energy">${esc(t.open_energy_cfg)}</button>
            </div>
          </div>`;
      }

      const unitButtons = ["kWh", "MWh", "GJ"].includes(unit) || !DISPLAY_UNITS.includes(unit)
        ? ["kWh", "MWh", "GJ"]
        : ["kWh", "MWh", "GJ", unit];

      root.innerHTML = `
        <div class="head">
          <div>
            <div class="h-title">${esc(title)}</div>
            <div class="h-sub">
              <span>${esc(subtitleTxt)}</span>
              ${outdoorPill ? `<span class="src-pill">${esc(outdoorPill + explicitHint)}</span>` : (explicitHint ? `<span class="src-pill">${esc(explicitHint.trim())}</span>` : "")}
            </div>
          </div>
          <div class="controls">
            <div class="seg" role="group" aria-label="${esc(t.ed_unit_tablist)}">
              ${unitButtons.map((u) => `<button type="button" class="seg-btn${unit === u ? " active" : ""}" aria-pressed="${unit === u ? "true" : "false"}" data-unit="${u}">${u}</button>`).join("")}
            </div>
            <button type="button" class="btn" id="refreshBtn" ${this._loading ? 'aria-disabled="true" aria-busy="true"' : 'aria-busy="false"'}>${esc(t.refresh)}</button>
          </div>
        </div>
        ${bodyHtml}
        <div class="float-tip" id="dhiFloatTip" role="tooltip" hidden></div>
      `;

      // Wire events
      root.querySelectorAll("[data-more-info]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const eid = btn.dataset.moreInfo;
          if (eid) openMoreInfo(this, eid);
        });
      });

      root.querySelectorAll("[data-unit]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const u = btn.dataset.unit;
          this._unitOverride = u;
          this._lastRenderSig = "";
          this._render();
          this.shadowRoot?.querySelector?.(`[data-unit="${cssEsc(u)}"]`)?.focus?.();
        });
      });

      const tabBtns = [...root.querySelectorAll("[data-rtab]")];
      tabBtns.forEach((btn, idx) => {
        btn.addEventListener("click", () => {
          const tab = btn.dataset.rtab;
          if (this._rightTab !== tab) this._activeTips.right = "";
          this._rightTab = tab;
          this._lastRenderSig = "";
          this._render();
          this.shadowRoot?.querySelector?.(`[data-rtab="${cssEsc(tab)}"]`)?.focus?.();
        });
        btn.addEventListener("keydown", (ev) => {
          if (ev.key !== "ArrowLeft" && ev.key !== "ArrowRight") return;
          ev.preventDefault();
          const nextIdx = (idx + (ev.key === "ArrowRight" ? 1 : -1) + tabBtns.length) % tabBtns.length;
          const nextTab = tabBtns[nextIdx].dataset.rtab;
          if (this._rightTab !== nextTab) this._activeTips.right = "";
          this._rightTab = nextTab;
          this._lastRenderSig = "";
          this._render();
          this.shadowRoot?.querySelector?.(`[data-rtab="${cssEsc(nextTab)}"]`)?.focus?.();
        });
      });

      root.querySelectorAll("[data-nav]").forEach((btn) => {
        btn.addEventListener("click", () => navigate(btn.dataset.nav));
      });
      const refreshBtn = this.shadowRoot.getElementById?.("refreshBtn");
      if (refreshBtn) {
        refreshBtn.addEventListener("click", () => {
          if (!this._loading) this._maybeFetch(true);
        });
      }
      const retryBtn = this.shadowRoot.getElementById?.("retryBtn");
      if (retryBtn) {
        retryBtn.addEventListener("click", () => this._maybeFetch(true));
      }

      // Per-panel SVG tooltips, clamped floating popover & roving tabindex arrow navigation
      const tipMonthly = this.shadowRoot.getElementById?.("tip-monthly");
      const tipRight = this.shadowRoot.getElementById?.("tip-right");
      const floatTip = this.shadowRoot.getElementById?.("dhiFloatTip");
      if (this._activeTips.monthly && tipMonthly) tipMonthly.textContent = this._activeTips.monthly;
      if (this._activeTips.right && tipRight) tipRight.textContent = this._activeTips.right;

      const hideFloatTip = () => {
        if (floatTip) floatTip.hidden = true;
      };
      const showFloatTip = (el, txt) => {
        if (!floatTip || !txt || !root.getBoundingClientRect || !el.getBoundingClientRect) return;
        const wrapRect = root.getBoundingClientRect();
        const elRect = el.getBoundingClientRect();
        if (!wrapRect.width || !elRect.width) return;
        floatTip.textContent = txt;
        floatTip.hidden = false;
        const tipW = floatTip.offsetWidth || 180;
        const tipH = floatTip.offsetHeight || 34;
        const cx = elRect.left - wrapRect.left + elRect.width / 2;
        const maxLeft = Math.max(8, wrapRect.width - tipW - 8);
        const left = Math.max(8, Math.min(maxLeft, cx - tipW / 2));
        const aboveTop = elRect.top - wrapRect.top - tipH - 8;
        const belowTop = elRect.bottom - wrapRect.top + 8;
        const top = aboveTop >= 8 ? aboveTop : Math.min(Math.max(8, wrapRect.height - tipH - 8), belowTop);
        if (floatTip.style) {
          floatTip.style.left = `${Math.round(left)}px`;
          floatTip.style.top = `${Math.round(top)}px`;
        }
      };

      root.querySelectorAll(".panel").forEach((panelEl) => {
        panelEl.addEventListener("mouseleave", hideFloatTip);
      });

      ["monthly", "right"].forEach((panel) => {
        const tipEl = panel === "monthly" ? tipMonthly : tipRight;
        const hits = [...root.querySelectorAll(`[data-panel="${panel}"][data-tip]`)];
        hits.forEach((el, idx) => {
          const show = () => {
            const txt = el.dataset.tip || "";
            this._activeTips[panel] = txt;
            if (tipEl) tipEl.textContent = txt;
            hits.forEach((h) => { h.classList?.remove?.("is-active"); h.setAttribute?.("tabindex", "-1"); });
            el.classList?.add?.("is-active");
            el.setAttribute?.("tabindex", "0");
            showFloatTip(el, txt);
          };
          el.addEventListener("mouseenter", show);
          el.addEventListener("focus", show);
          el.addEventListener("click", show);
          el.addEventListener("keydown", (ev) => {
            if (ev.key === "Escape") {
              hideFloatTip();
              return;
            }
            if (ev.key === "ArrowLeft" || ev.key === "ArrowRight") {
              ev.preventDefault();
              const next = hits[(idx + (ev.key === "ArrowRight" ? 1 : -1) + hits.length) % hits.length];
              next?.focus?.();
            }
          });
        });
      });

      if (focusSel) {
        this.shadowRoot.querySelector?.(focusSel)?.focus?.();
      }
    }
  }

  DistrictHeatingInsightsCard.helpers = {
    VERSION,
    DEFAULT_CONFIG,
    hasOwn,
    esc,
    isSafePath,
    toMs,
    fmtDateKey,
    resolveLang,
    convertEnergy,
    annualizeFixedCosts,
    trimTrailingZeroDays,
    mergeStatSeries,
    computeEnergySignature,
    computeWeatherNorm,
    computeForecast,
    evaluateCooling,
    detectAreaUnit,
    detectAbnormalDay,
    computeHourlyProfile,
    computeMultiYearHdd,
    computeImpliedUnitPrice,
    computeHydronicHistory,
    computeBuildingIntensity,
    attachDailyVolume,
    normText,
    toCelsius,
    fromCelsius,
    roundCoord,
    friendlyLabel,
    classifyOutdoorCandidate,
    resolveLocationAndWeather,
    fetchOpenMeteoDaily,
    applyDailyTempMap,
    discoverHydronicEntities,
    clearOpenMeteoCache: () => {
      OPEN_METEO_CACHE.clear();
      OPEN_METEO_FAIL_CACHE.clear();
      OPEN_METEO_INFLIGHT.clear();
      try {
        if (typeof sessionStorage !== "undefined") {
          const keys = [];
          for (let i = 0; i < sessionStorage.length; i += 1) {
            const k = sessionStorage.key(i);
            if (k && k.startsWith(OPEN_METEO_PREFIX)) keys.push(k);
          }
          keys.forEach((k) => sessionStorage.removeItem(k));
        }
      } catch (_) {}
    },
  };

  // --- Dual-Mode Visual Config Editor (auto-upgrades to native <ha-form> in HA, clean HTML fallback otherwise) ---
  class DistrictHeatingInsightsCardEditor extends HTMLElement {
    constructor() {
      super();
      this.attachShadow({ mode: "open" });
      this._config = { ...DEFAULT_CONFIG };
      this._hass = null;
      this._form = null;
      this._schema = null;
      this._schemaKey = "";
      this._builtKey = "";
      this._waitHa = false;
      this._lastDatalistSig = "";
    }

    connectedCallback() {
      if (typeof customElements !== "undefined" && !customElements.get("ha-form")) {
        try {
          if (typeof window !== "undefined" && typeof window.loadCardHelpers === "function") {
            Promise.resolve(window.loadCardHelpers()).catch(() => {});
          }
        } catch (_) {}
        if (!this._waitHa && typeof customElements.whenDefined === "function") {
          this._waitHa = true;
          customElements.whenDefined("ha-form").then(() => {
            if (this.isConnected) this._render();
          });
        }
      }
      this._render();
    }

    setConfig(config) {
      const clean = config && typeof config === "object" && !Array.isArray(config) ? config : {};
      this._config = { ...DEFAULT_CONFIG, ...clean };
      this._render();
    }

    set hass(hass) {
      const first = !this._hass;
      this._hass = hass;
      const lang = resolveLang(this._config.language, hass?.language);
      const tempUnit = detectTempUnit(hass);
      const areaUnit = detectAreaUnit(hass);
      const uiKey = `${lang}|${tempUnit}|${areaUnit}`;
      if (this._form) {
        this._form.hass = hass;
        if (uiKey !== this._schemaKey) this._render();
      } else if (first || this._builtKey !== uiKey) {
        this._render();
      } else {
        this._syncDatalists();
      }
    }

    _emitConfig(next) {
      this._config = next;
      if (typeof this.dispatchEvent === "function" && typeof CustomEvent === "function") {
        this.dispatchEvent(new CustomEvent("config-changed", {
          bubbles: true,
          composed: true,
          detail: { config: next },
        }));
      }
    }

    _emit(key, rawVal, isNum = false, isBool = false) {
      if (!ALLOWED_EDITOR_KEYS.has(key)) return;
      const next = { ...this._config };
      if (isBool) {
        const b = rawVal === true || rawVal === "true";
        if (b) next[key] = true;
        else next[key] = false;
        this._emitConfig(next);
        return;
      }
      const str = String(rawVal ?? "").trim();
      if (str === "") {
        delete next[key];
      } else if (isNum) {
        const n = Number(str);
        if (Number.isFinite(n)) next[key] = n;
        else delete next[key];
      } else {
        next[key] = str;
      }
      this._emitConfig(next);
    }

    _buildHaFormSchema(t, tempUnit, areaUnit = "m²") {
      const defaultHdd = tempUnit === "°F" ? 63 : DEFAULT_HDD_BASE;
      const hddMin = tempUnit === "°F" ? 40 : 5;
      const hddMax = tempUnit === "°F" ? 80 : 30;
      const rtMin = tempUnit === "°F" ? 50 : 10;
      const rtMax = tempUnit === "°F" ? 200 : 95;
      return [
        {
          type: "grid",
          schema: [
            { name: "title", selector: { text: {} } },
            {
              name: "language",
              default: "auto",
              selector: {
                select: {
                  mode: "dropdown",
                  options: [
                    { value: "auto", label: t.ed_auto },
                    { value: "en", label: "English" },
                    { value: "da", label: "Dansk" },
                    { value: "de", label: "Deutsch" },
                    { value: "nl", label: "Nederlands" },
                    { value: "sv", label: "Svenska" },
                  ],
                },
              },
            },
          ],
        },
        {
          type: "grid",
          schema: [
            {
              name: "display_unit",
              default: "auto",
              selector: {
                select: {
                  mode: "dropdown",
                  options: [
                    { value: "auto", label: t.ed_auto },
                    ...DISPLAY_UNITS.map((u) => ({ value: u, label: u })),
                  ],
                },
              },
            },
            {
              name: "hdd_base_temp",
              default: defaultHdd,
              selector: { number: { min: hddMin, max: hddMax, step: 0.5, mode: "box", unit_of_measurement: tempUnit } },
            },
          ],
        },
        {
          type: "grid",
          schema: [
            {
              name: "heated_area",
              selector: { number: { min: 10, max: 50000, step: 1, mode: "box", unit_of_measurement: areaUnit } },
            },
            {
              name: "compact",
              default: false,
              selector: { boolean: {} },
            },
          ],
        },
        {
          name: "outdoor_temp_mode",
          default: "local_only",
          selector: {
            select: {
              mode: "dropdown",
              options: [
                { value: "local_only", label: t.ed_mode_local },
                { value: "auto", label: t.ed_mode_auto },
                { value: "location_only", label: t.ed_mode_location },
              ],
            },
          },
        },
        {
          type: "grid",
          schema: [
            { name: "outdoor_temp_entity", selector: { entity: { filter: [{ domain: "sensor", device_class: "temperature" }] } } },
            { name: "location_entity", selector: { entity: { filter: [{ domain: "zone" }, { domain: "weather" }] } } },
          ],
        },
        {
          type: "expandable",
          title: t.ed_sec_hydronic,
          schema: [
            {
              type: "grid",
              schema: [
                { name: "supply_temp_entity", selector: { entity: { filter: [{ domain: "sensor", device_class: "temperature" }] } } },
                { name: "return_temp_entity", selector: { entity: { filter: [{ domain: "sensor", device_class: "temperature" }] } } },
              ],
            },
            {
              type: "grid",
              schema: [
                { name: "cooling_entity", selector: { entity: { filter: [{ domain: "sensor" }] } } },
                { name: "volume_entity", selector: { entity: { filter: [{ domain: "sensor" }] } } },
              ],
            },
            { name: "power_entity", selector: { entity: { filter: [{ domain: "sensor", device_class: "power" }] } } },
            {
              type: "grid",
              schema: [
                { name: "return_temp_target", selector: { number: { min: rtMin, max: rtMax, step: 0.5, mode: "box", unit_of_measurement: tempUnit } } },
                { name: "return_temp_limit", selector: { number: { min: rtMin, max: rtMax, step: 0.5, mode: "box", unit_of_measurement: tempUnit } } },
                { name: "min_cooling_dt", selector: { number: { min: 1, max: 90, step: 0.5, mode: "box", unit_of_measurement: tempUnit } } },
              ],
            },
          ],
        },
        {
          type: "expandable",
          title: t.ed_sec_override,
          schema: [
            {
              type: "grid",
              schema: [
                { name: "statistic_id", selector: { text: {} } },
                { name: "cost_statistic_id", selector: { text: {} } },
              ],
            },
          ],
        },
      ];
    }

    _render() {
      if (!this.shadowRoot) return;
      const lang = resolveLang(this._config.language, this._hass?.language);
      const t = hasOwn(I18N, lang) ? I18N[lang] : I18N.en;
      const tempUnit = detectTempUnit(this._hass);
      const areaUnit = detectAreaUnit(this._hass);
      const hasHaForm = typeof customElements !== "undefined" && Boolean(customElements.get("ha-form"));

      if (hasHaForm) {
        const sk = `${lang}|${tempUnit}|${areaUnit}`;
        const schemaChanged = !this._schema || this._schemaKey !== sk;
        if (schemaChanged) {
          this._schemaKey = sk;
          this._schema = this._buildHaFormSchema(t, tempUnit, areaUnit);
        }
        const created = !this._form;
        if (created) {
          this.shadowRoot.innerHTML = `
            <style>
              :host { display: block; color-scheme: light dark; font-family: var(--ha-font-family-body, system-ui, sans-serif); }
              .note { margin-top: 10px; font-size: 12px; color: var(--secondary-text-color, #475569); line-height: 1.4; }
              .warn { margin-top: 8px; font-size: 12px; color: #991b1b; background: #fee2e2; padding: 6px 10px; border-radius: 8px; }
            </style>
            <div id="dhiFormHost"></div>
            <div class="warn" id="dhiWarn" hidden></div>
            <div class="note" id="dhiPrivacy"></div>
          `;
          const f = document.createElement("ha-form");
          f.addEventListener("value-changed", (ev) => {
            const val = ev?.detail?.value;
            if (!val || typeof val !== "object") return;
            const next = { ...this._config };
            for (const k of ALLOWED_EDITOR_KEYS) {
              if (!hasOwn(val, k) || val[k] === "" || val[k] === null || val[k] === undefined) delete next[k];
              else next[k] = val[k];
            }
            this._emitConfig(next);
            this._updateThresholdWarning();
          });
          this._form = f;
          this.shadowRoot.getElementById?.("dhiFormHost")?.appendChild?.(f);
        }
        if (created || schemaChanged) {
          this._form.computeLabel = (s) => {
            const labels = {
              title: t.ed_title,
              language: t.ed_lang,
              display_unit: t.ed_unit,
              hdd_base_temp: `${t.ed_hdd} (${tempUnit})`,
              heated_area: `${t.ed_heated_area} (${areaUnit})`,
              compact: t.ed_compact,
              outdoor_temp_mode: t.ed_outdoor_mode,
              location_entity: t.ed_location,
              outdoor_temp_entity: t.ed_outdoor,
              supply_temp_entity: t.ed_supply,
              return_temp_entity: t.ed_return,
              cooling_entity: t.ed_cooling,
              volume_entity: t.ed_volume,
              power_entity: t.ed_power,
              return_temp_target: `${t.ed_rt_target} (${tempUnit})`,
              return_temp_limit: `${t.ed_rt_limit} (${tempUnit})`,
              min_cooling_dt: `${t.ed_min_dt} (${tempUnit})`,
              statistic_id: t.ed_stat_override,
              cost_statistic_id: t.ed_cost_override,
            };
            return hasOwn(labels, s.name) ? labels[s.name] : s.name;
          };
          this._form.computeHelper = (s) => {
            const helpers = {
              hdd_base_temp: t.ed_help_hdd,
              heated_area: fmtTpl(t.ed_help_area, { unit: "kWh", areaUnit }),
              outdoor_temp_mode: t.ed_help_mode,
              location_entity: t.ed_help_location,
              statistic_id: t.ed_help_stat,
              return_temp_target: t.ed_help_thresholds,
            };
            return hasOwn(helpers, s.name) ? helpers[s.name] : "";
          };
        }
        this._builtKey = "";
        if (this._form.schema !== this._schema) this._form.schema = this._schema;
        this._form.data = { ...this._config };
        if (this._hass) this._form.hass = this._hass;
        const priv = this.shadowRoot.getElementById?.("dhiPrivacy");
        if (priv) priv.textContent = t.ed_privacy_note;
        this._updateThresholdWarning();
        return;
      }

      // Upgraded standalone HTML fallback editor (for probes, tests, and before ha-form loads)
      this._form = null;
      this._schema = null;
      const uiKey = `${lang}|${tempUnit}|${areaUnit}`;
      if (this._builtKey !== uiKey) {
        const activeId = this.shadowRoot.activeElement?.id || null;
        this._builtKey = uiKey;
        this._lastDatalistSig = "";
        const hddPlaceholder = tempUnit === "°F" ? "63" : String(DEFAULT_HDD_BASE);
        this.shadowRoot.innerHTML = `
          <style>
            :host {
              display: block;
              color-scheme: light dark;
              font-family: var(--ha-font-family-body, system-ui, -apple-system, sans-serif);
              color: var(--primary-text-color, #0f172a);
            }
            * { box-sizing: border-box; }
            .sec { border: 1px solid var(--divider-color, #64748b); border-radius: 10px; padding: 10px 12px; margin-bottom: 10px; }
            summary { font-weight: 700; font-size: 13px; cursor: pointer; padding: 6px 0; min-height: 44px; display: flex; align-items: center; }
            .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 10px; margin-top: 8px; }
            label { display: flex; flex-direction: column; gap: 4px; font-size: 12px; font-weight: 600; }
            .help { font-size: 11px; font-weight: 400; color: var(--secondary-text-color, #475569); line-height: 1.35; }
            input, select {
              font: inherit;
              font-size: 13px;
              padding: 8px 10px;
              min-height: 44px;
              width: 100%;
              border-radius: 8px;
              border: 1px solid var(--divider-color, #64748b);
              background: var(--card-background-color, #ffffff);
              color: var(--primary-text-color, #0f172a);
            }
            input:focus-visible, select:focus-visible, summary:focus-visible {
              outline: 2px solid #c2410c;
              outline-offset: 2px;
            }
            .warn { margin-top: 6px; font-size: 12px; color: #991b1b; background: #fee2e2; padding: 6px 10px; border-radius: 8px; }
            .note { font-size: 11.5px; color: var(--secondary-text-color, #475569); line-height: 1.4; }
          </style>
          <datalist id="dhiOutdoor"></datalist>
          <datalist id="dhiLocations"></datalist>
          <datalist id="dhiTemp"></datalist>
          <datalist id="dhiVol"></datalist>
          <datalist id="dhiPower"></datalist>
          <details class="sec" open>
            <summary>${esc(t.ed_sec_basic)}</summary>
            <div class="grid">
              <label for="ed-title">${esc(t.ed_title)}
                <input id="ed-title" data-key="title" type="text" placeholder="${esc(t.title)}" />
              </label>
              <label for="ed-language">${esc(t.ed_lang)}
                <select id="ed-language" data-key="language">
                  <option value="auto">${esc(t.ed_auto)}</option>
                  <option value="en">English</option>
                  <option value="da">Dansk</option>
                  <option value="de">Deutsch</option>
                  <option value="nl">Nederlands</option>
                  <option value="sv">Svenska</option>
                </select>
              </label>
              <label for="ed-display-unit">${esc(t.ed_unit)}
                <select id="ed-display-unit" data-key="display_unit">
                  <option value="auto">${esc(t.ed_auto)}</option>
                  ${DISPLAY_UNITS.map((u) => `<option value="${u}">${u}</option>`).join("")}
                </select>
              </label>
              <label for="ed-hdd-base">${esc(t.ed_hdd)} (${esc(tempUnit)})
                <input id="ed-hdd-base" data-key="hdd_base_temp" data-num="1" type="number" step="0.5" min="${tempUnit === "°F" ? "40" : "5"}" max="${tempUnit === "°F" ? "80" : "30"}" placeholder="${esc(hddPlaceholder)}" />
                <span class="help">${esc(t.ed_help_hdd)}</span>
              </label>
              <label for="ed-heated-area">${esc(t.ed_heated_area)} (${esc(areaUnit)})
                <input id="ed-heated-area" data-key="heated_area" data-num="1" type="number" step="1" min="10" max="50000" placeholder="${areaUnit === "ft²" ? "1500" : "140"}" />
                <span class="help">${esc(fmtTpl(t.ed_help_area, { unit: "kWh", areaUnit }))}</span>
              </label>
              <label for="ed-compact">${esc(t.ed_compact)}
                <select id="ed-compact" data-key="compact" data-bool="1">
                  <option value="false">${esc(t.ed_compact_std)}</option>
                  <option value="true">${esc(t.ed_compact_col)}</option>
                </select>
              </label>
              <label for="ed-outdoor-mode">${esc(t.ed_outdoor_mode)}
                <select id="ed-outdoor-mode" data-key="outdoor_temp_mode">
                  <option value="local_only">${esc(t.ed_mode_local)}</option>
                  <option value="auto">${esc(t.ed_mode_auto)}</option>
                  <option value="location_only">${esc(t.ed_mode_location)}</option>
                </select>
                <span class="help">${esc(t.ed_help_mode)}</span>
              </label>
              <label for="ed-outdoor-entity">${esc(t.ed_outdoor)}
                <input id="ed-outdoor-entity" data-key="outdoor_temp_entity" list="dhiOutdoor" type="text" placeholder="${esc(t.ed_auto_placeholder)}" />
              </label>
              <label for="ed-location-entity">${esc(t.ed_location)}
                <input id="ed-location-entity" data-key="location_entity" list="dhiLocations" type="text" placeholder="${esc(t.ed_auto_placeholder)}" />
                <span class="help">${esc(t.ed_help_location)}</span>
              </label>
            </div>
            <p class="note">${esc(t.ed_privacy_note)}</p>
          </details>
          <details class="sec">
            <summary>${esc(t.ed_sec_hydronic)}</summary>
            <div class="grid">
              <label for="ed-supply-entity">${esc(t.ed_supply)}
                <input id="ed-supply-entity" data-key="supply_temp_entity" list="dhiTemp" type="text" placeholder="${esc(t.ed_auto_placeholder)}" />
              </label>
              <label for="ed-return-entity">${esc(t.ed_return)}
                <input id="ed-return-entity" data-key="return_temp_entity" list="dhiTemp" type="text" placeholder="${esc(t.ed_auto_placeholder)}" />
              </label>
              <label for="ed-cooling-entity">${esc(t.ed_cooling)}
                <input id="ed-cooling-entity" data-key="cooling_entity" list="dhiTemp" type="text" placeholder="${esc(t.ed_auto_placeholder)}" />
              </label>
              <label for="ed-volume-entity">${esc(t.ed_volume)}
                <input id="ed-volume-entity" data-key="volume_entity" list="dhiVol" type="text" placeholder="${esc(t.ed_auto_placeholder)}" />
              </label>
              <label for="ed-power-entity">${esc(t.ed_power)}
                <input id="ed-power-entity" data-key="power_entity" list="dhiPower" type="text" placeholder="${esc(t.ed_auto_placeholder)}" />
              </label>
              <label for="ed-rt-target">${esc(t.ed_rt_target)} (${esc(tempUnit)})
                <input id="ed-rt-target" data-key="return_temp_target" data-num="1" type="number" step="0.5" min="${tempUnit === "°F" ? "50" : "10"}" max="${tempUnit === "°F" ? "200" : "95"}" placeholder="${tempUnit === "°F" ? "86" : "30"}" />
              </label>
              <label for="ed-rt-limit">${esc(t.ed_rt_limit)} (${esc(tempUnit)})
                <input id="ed-rt-limit" data-key="return_temp_limit" data-num="1" type="number" step="0.5" min="${tempUnit === "°F" ? "50" : "10"}" max="${tempUnit === "°F" ? "200" : "95"}" placeholder="${tempUnit === "°F" ? "104" : "40"}" />
              </label>
              <label for="ed-min-dt">${esc(t.ed_min_dt)} (${esc(tempUnit)})
                <input id="ed-min-dt" data-key="min_cooling_dt" data-num="1" type="number" step="0.5" min="1" max="90" placeholder="${tempUnit === "°F" ? "45" : "25"}" />
              </label>
            </div>
            <div class="warn" id="dhiWarn" hidden></div>
            <p class="note">${esc(t.ed_help_thresholds)}</p>
          </details>
          <details class="sec">
            <summary>${esc(t.ed_sec_override)}</summary>
            <div class="grid">
              <label for="ed-stat-id">${esc(t.ed_stat_override)}
                <input id="ed-stat-id" data-key="statistic_id" type="text" placeholder="sensor.heat_meter_energy" />
                <span class="help">${esc(t.ed_help_stat)}</span>
              </label>
              <label for="ed-cost-id">${esc(t.ed_cost_override)}
                <input id="ed-cost-id" data-key="cost_statistic_id" type="text" placeholder="sensor.heat_meter_cost" />
              </label>
            </div>
          </details>
        `;
        this.shadowRoot.querySelectorAll("[data-key]").forEach((el) => {
          el.addEventListener("change", () => {
            this._emit(el.dataset.key, el.value, el.dataset.num === "1", el.dataset.bool === "1");
            this._updateThresholdWarning();
          });
        });
        if (activeId) this.shadowRoot.getElementById?.(activeId)?.focus?.();
      }
      this._syncValues();
      this._syncDatalists();
      this._updateThresholdWarning();
    }

    _updateThresholdWarning() {
      const warn = this.shadowRoot?.getElementById?.("dhiWarn");
      if (!warn) return;
      const rtTarget = parseNum(this._config.return_temp_target);
      const rtLimit = parseNum(this._config.return_temp_limit);
      const lang = resolveLang(this._config.language, this._hass?.language);
      const t = hasOwn(I18N, lang) ? I18N[lang] : I18N.en;
      if (rtTarget !== null && rtLimit !== null && rtTarget > rtLimit) {
        warn.textContent = t.ed_err_thresholds;
        warn.hidden = false;
      } else {
        warn.hidden = true;
      }
    }

    _syncValues() {
      if (!this.shadowRoot) return;
      this.shadowRoot.querySelectorAll("[data-key]").forEach((el) => {
        const k = el.dataset.key;
        const val = hasOwn(this._config, k) ? this._config[k] : undefined;
        let nextStr = "";
        if (el.dataset.bool === "1") {
          nextStr = val === true ? "true" : "false";
        } else {
          let fallback = "";
          if (k === "language" || k === "display_unit") fallback = "auto";
          else if (k === "outdoor_temp_mode") fallback = "local_only";
          nextStr = val === undefined || val === null ? fallback : String(val);
        }
        if (el.value !== nextStr) el.value = nextStr;
      });
    }

    _syncDatalists() {
      const states = this._hass?.states;
      if (!states || !this.shadowRoot) return;
      const keys = Object.keys(states).sort();
      const sig = `${keys.length}|${keys[0] || ""}|${keys[keys.length - 1] || ""}`;
      if (sig === this._lastDatalistSig) return;
      this._lastDatalistSig = sig;

      const fill = (id, list) => {
        const dl = this.shadowRoot.getElementById?.(id);
        if (!dl) return;
        dl.innerHTML = list.slice(0, 400).map((eid) => `<option value="${esc(eid)}"></option>`).join("");
      };
      const temps = [];
      const outdoor = [];
      const locs = [];
      const vols = [];
      const powers = [];
      for (const id of keys) {
        const a = states[id]?.attributes || {};
        const dc = a.device_class || "";
        const u = a.unit_of_measurement || "";
        if (id.startsWith("zone.") || id.startsWith("weather.")) {
          locs.push(id);
          outdoor.push(id);
          continue;
        }
        if (!id.startsWith("sensor.")) continue;
        if (dc === "temperature" || dc === "temperature_delta" || ["°C", "°F", "K"].includes(u)) {
          temps.push(id);
          if (dc !== "temperature_delta") outdoor.push(id);
        }
        if (dc === "water" || dc === "volume" || dc === "volume_flow_rate" || VOLUME_UNITS.has(u)) {
          vols.push(id);
        }
        if (dc === "power" || POWER_UNITS.has(u)) {
          powers.push(id);
        }
      }
      fill("dhiOutdoor", outdoor);
      fill("dhiLocations", locs);
      fill("dhiTemp", temps);
      fill("dhiVol", vols);
      fill("dhiPower", powers);
    }
  }

  // Independent registration guards
  if (typeof customElements !== "undefined") {
    if (!customElements.get(CARD_TAG)) {
      customElements.define(CARD_TAG, DistrictHeatingInsightsCard);
    }
    if (!customElements.get(EDITOR_TAG)) {
      customElements.define(EDITOR_TAG, DistrictHeatingInsightsCardEditor);
    }
  }
  if (typeof window !== "undefined") {
    window.customCards = window.customCards || [];
    if (!window.customCards.some((c) => c?.type === CARD_TAG)) {
      window.customCards.push({
        type: CARD_TAG,
        name: "District Heating Insights",
        description: "HA 2027.1+ heat insights: heat loss (W/K), weather-normalized usage, YoY costs, fixed fees, and ΔT diagnostics. Local-first with optional Open-Meteo.",
        documentationURL: DOCS_URL,
        preview: true,
      });
    }
  }
})();
