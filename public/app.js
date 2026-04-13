/* ────────────────────────────────────────────────────────────────────────
   Live Tracker — app.js
   Modes:      Satellites (Celestrak TLE + SGP4) | Aircraft (OpenSky ADS-B)
   Globe:      CesiumJS with ESRI World Imagery tiles
   ──────────────────────────────────────────────────────────────────────── */

// ── Satellite categories ──────────────────────────────────────────────────
const SAT_CATS = {
  STARLINK: { color: '#00c8ff', label: 'Starlink',       order: 1 },
  ONEWEB:   { color: '#a78bfa', label: 'OneWeb',          order: 2 },
  STATION:  { color: '#ff6b35', label: 'Space Stations',  order: 3 },
  GPS:      { color: '#fbbf24', label: 'GPS / GNSS',      order: 4 },
  WEATHER:  { color: '#34d399', label: 'Weather',         order: 5 },
  MILITARY: { color: '#f87171', label: 'Military',        order: 6 },
  SCIENCE:  { color: '#fb923c', label: 'Science',         order: 7 },
  OTHER:    { color: '#94a3b8', label: 'Other',           order: 8 },
};

function getSatCategory(name) {
  const n = name.toUpperCase();
  if (n.includes('STARLINK'))                                             return 'STARLINK';
  if (n.includes('ONEWEB'))                                               return 'ONEWEB';
  if (n.includes('ISS') || n.includes('ZARYA') || n.includes('TIANHE') ||
      n.includes('ZVEZDA') || n.includes('CSS'))                          return 'STATION';
  if (n.includes('GPS') || n.includes('NAVSTAR') || n.includes('GLONASS') ||
      n.includes('GALILEO') || n.includes('BEIDOU') || n.includes('QZSS')) return 'GPS';
  if (n.includes('NOAA') || n.includes('GOES') || n.includes('METEOSAT') ||
      n.includes('HIMAWARI') || n.includes('METEOR-') || n.includes('METOP')) return 'WEATHER';
  if (n.startsWith('USA ') || n.includes('NROL') || n.includes('OPS '))  return 'MILITARY';
  if (n.includes('HUBBLE') || n.includes('HST') || n.includes('CHANDRA') ||
      n.includes('TERRA')  || n.includes('AQUA') || n.includes('FERMI')) return 'SCIENCE';
  return 'OTHER';
}

// ── Aircraft categories ───────────────────────────────────────────────────
const AIR_CATS = {
  HEAVY:   { color: '#60a5fa', label: 'Heavy / Wide-body', order: 1 },
  MED:     { color: '#818cf8', label: 'Medium Jet',         order: 2 },
  SMALL:   { color: '#34d399', label: 'Small / GA',         order: 3 },
  HELI:    { color: '#fbbf24', label: 'Helicopter',         order: 4 },
  CARGO:   { color: '#fb923c', label: 'Cargo',              order: 5 },
  MIL:     { color: '#f87171', label: 'Military',           order: 6 },
  OTHER:   { color: '#94a3b8', label: 'Other',              order: 7 },
};

// Map OpenSky speed (m/s) + altitude to rough category
function getAirCategory(f) {
  const cs  = (f.callsign || '').toUpperCase();
  const spd = f.speedMs || 0;
  const alt = f.altM    || 0;

  if (cs.match(/^(RCH|MMF|CNV|AMC|AFR\d|BAF|GAF|HEF|RFR)/)) return 'MIL';
  if (cs.match(/^(UPS|FDX|TAY|ABX|ATN|GTI)/))                return 'CARGO';
  if (alt > 7000 && spd > 220)   return 'HEAVY'; // large jets cruise high and fast
  if (alt > 3000 && spd > 120)   return 'MED';
  if (spd < 60 && alt < 3000)    return 'HELI';
  if (spd < 100)                  return 'SMALL';
  return 'OTHER';
}

// ── State ─────────────────────────────────────────────────────────────────
let viewer      = null;
let satPoints   = null;   // Cesium.PointPrimitiveCollection
let airBillboards = null; // Cesium.BillboardCollection
let satrecCache = [];
let displayData = [];     // current rendered objects (sat or air)
let flightData  = [];     // raw parsed flights
let mode        = 'satellites';

let satCatVisible = {};
let airCatVisible = {};
let satCatCount   = {};
let airCatCount   = {};
let searchTerm    = '';
let selectedObj   = null;

Object.keys(SAT_CATS).forEach(k => { satCatVisible[k] = true; });
Object.keys(AIR_CATS).forEach(k => { airCatVisible[k] = true; });

// ── DOM ───────────────────────────────────────────────────────────────────
const $ = id => document.getElementById(id);
const loadingEl    = $('loading');
const loadingMsg   = $('loading-msg');
const progressFill = $('progress-fill');
const countVal     = $('count-val');
const sourceVal    = $('source-val');
const clockVal     = $('clock-val');
const tooltip      = $('tooltip');
const satPanel     = $('sat-panel');
const legendItems  = $('legend-items');
const searchInput  = $('search-input');
const searchClear  = $('search-clear');

setInterval(() => { clockVal.textContent = new Date().toUTCString().slice(17, 25); }, 1000);
clockVal.textContent = new Date().toUTCString().slice(17, 25);

function setProgress(pct, msg) {
  progressFill.style.width = pct + '%';
  if (msg) loadingMsg.textContent = msg;
}
function hideLoading() {
  loadingEl.classList.add('hidden');
  setTimeout(() => { loadingEl.style.display = 'none'; }, 700);
}

// ── Plane icon ────────────────────────────────────────────────────────────
// Returns a canvas with a top-pointing airplane silhouette (heading 0 = up)
let _planeCanvas = null;
function getPlaneCanvas() {
  if (_planeCanvas) return _planeCanvas;
  const c = document.createElement('canvas');
  c.width = 28; c.height = 28;
  const ctx = c.getContext('2d');
  ctx.translate(14, 14);

  // Subtle drop shadow
  ctx.shadowColor  = 'rgba(0,0,0,0.85)';
  ctx.shadowBlur   = 3;
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 0;

  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  // Nose
  ctx.moveTo(0, -12);
  // Right fuselage → right wing
  ctx.lineTo(1.8, -3);
  ctx.lineTo(12, 3);
  ctx.lineTo(12, 5);
  // Right wing trailing edge → right tail
  ctx.lineTo(2, 1.5);
  ctx.lineTo(3.5, 10);
  ctx.lineTo(7, 12);
  ctx.lineTo(7, 13);
  // Tail centre
  ctx.lineTo(0.8, 11);
  ctx.lineTo(0, 11.5);
  ctx.lineTo(-0.8, 11);
  // Left tail
  ctx.lineTo(-7, 13);
  ctx.lineTo(-7, 12);
  ctx.lineTo(-3.5, 10);
  ctx.lineTo(-2, 1.5);
  // Left wing → left fuselage
  ctx.lineTo(-12, 5);
  ctx.lineTo(-12, 3);
  ctx.lineTo(-1.8, -3);
  ctx.closePath();
  ctx.fill();

  _planeCanvas = c;
  return c;
}

// ── Globe init ────────────────────────────────────────────────────────────
function initGlobe() {
  viewer = new Cesium.Viewer('cesiumContainer', {
    baseLayer:                     false,
    terrainProvider:               new Cesium.EllipsoidTerrainProvider(),
    animation:                     false,
    baseLayerPicker:               false,
    fullscreenButton:              false,
    geocoder:                      false,
    homeButton:                    false,
    infoBox:                       false,
    sceneModePicker:               false,
    selectionIndicator:            false,
    timeline:                      false,
    navigationHelpButton:          false,
    navigationInstructionsInitiallyVisible: false,
  });

  viewer.cesiumWidget.creditContainer.style.display = 'none';

  // ESRI World Imagery — satellite photos, zoom 0-19
  viewer.imageryLayers.add(
    new Cesium.ImageryLayer(
      new Cesium.UrlTemplateImageryProvider({
        url:          'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
        credit:       'Esri, Maxar, Earthstar Geographics',
        maximumLevel: 19,
      })
    )
  );

  viewer.scene.backgroundColor = new Cesium.Color(0.01, 0.03, 0.08, 1.0);
  viewer.scene.skyAtmosphere.show = true;

  viewer.scene.camera.setView({
    destination: Cesium.Cartesian3.fromDegrees(0, 25, 25000000),
  });

  // ── Primitive collections ────────────────────────────────────────────
  satPoints = new Cesium.PointPrimitiveCollection({
    blendOption: Cesium.BlendOption.TRANSLUCENT,
  });
  viewer.scene.primitives.add(satPoints);

  airBillboards = new Cesium.BillboardCollection();
  viewer.scene.primitives.add(airBillboards);
  airBillboards.show = false; // hidden until aircraft mode

  // ── Picking ──────────────────────────────────────────────────────────
  const handler = new Cesium.ScreenSpaceEventHandler(viewer.canvas);

  handler.setInputAction(({ endPosition }) => {
    const p = viewer.scene.pick(endPosition);
    if (Cesium.defined(p) && Cesium.defined(p.id) && p.id.label) {
      tooltip.textContent  = p.id.label;
      tooltip.style.display = 'block';
      tooltip.style.left   = (endPosition.x + 14) + 'px';
      tooltip.style.top    = (endPosition.y - 10) + 'px';
    } else {
      tooltip.style.display = 'none';
    }
  }, Cesium.ScreenSpaceEventType.MOUSE_MOVE);

  handler.setInputAction(({ position }) => {
    const p = viewer.scene.pick(position);
    if (Cesium.defined(p) && Cesium.defined(p.id) && p.id.label) {
      openPanel(p.id);
    } else {
      closePanel();
    }
  }, Cesium.ScreenSpaceEventType.LEFT_CLICK);
}

// ── Satellite processing ──────────────────────────────────────────────────
function buildSatrecCache(satellites) {
  const cache = [];
  for (const s of satellites) {
    try {
      const satrec = satellite.twoline2satrec(s.tle1, s.tle2);
      const cat    = getSatCategory(s.name);
      cache.push({ name: s.name.trim(), satrec, category: cat,
                   color: SAT_CATS[cat].color, tle1: s.tle1, tle2: s.tle2 });
    } catch (_) {}
  }
  return cache;
}

function calcSatPositions(cache) {
  const now  = new Date();
  const gmst = satellite.gstime(now);
  const pts  = [];

  for (const sat of cache) {
    if (!satCatVisible[sat.category]) continue;
    if (searchTerm && !sat.name.toLowerCase().includes(searchTerm)) continue;

    try {
      const pv = satellite.propagate(sat.satrec, now);
      if (!pv || !pv.position || pv.position === false) continue;
      const geo   = satellite.eciToGeodetic(pv.position, gmst);
      const lat   = satellite.degreesLat(geo.latitude);
      const lng   = satellite.degreesLong(geo.longitude);
      const altKm = geo.height;
      if (!isFinite(lat) || !isFinite(lng) || !isFinite(altKm)) continue;
      if (altKm < 0 || altKm > 100000) continue;

      let speedKms = null;
      if (pv.velocity) {
        const v = pv.velocity;
        speedKms = Math.sqrt(v.x*v.x + v.y*v.y + v.z*v.z);
      }

      pts.push({
        type: 'sat',
        label: sat.name,
        lat, lng, altKm, speedKms,
        color: sat.color,
        category: sat.category,
        satrec: sat.satrec,
        tle1: sat.tle1, tle2: sat.tle2,
      });
    } catch (_) {}
  }
  return pts;
}

// ── Aircraft processing ───────────────────────────────────────────────────
function calcAirPositions(flights) {
  const pts = [];
  for (const f of flights) {
    if (searchTerm && !f.callsign.toLowerCase().includes(searchTerm) &&
        !f.icao24.toLowerCase().includes(searchTerm)) continue;

    const cat = getAirCategory(f);
    if (!airCatVisible[cat]) continue;

    pts.push({
      type: 'air',
      label: f.callsign || f.icao24,
      lat: f.lat, lng: f.lng,
      altM: f.altM, speedMs: f.speedMs, heading: f.heading,
      vertMs: f.vertMs, country: f.country, squawk: f.squawk,
      icao24: f.icao24, callsign: f.callsign,
      category: cat,
      color: AIR_CATS[cat].color,
    });
  }
  return pts;
}

// ── Render satellite dots ─────────────────────────────────────────────────
function renderSatPoints(data) {
  satPoints.removeAll();
  for (const d of data) {
    satPoints.add({
      position: Cesium.Cartesian3.fromDegrees(d.lng, d.lat, d.altKm * 1000),
      color:    Cesium.Color.fromCssColorString(d.color),
      pixelSize: d.category === 'STATION' ? 9 : 4,
      scaleByDistance: new Cesium.NearFarScalar(5e6, 2.2, 8e7, 0.7),
      id: d,
    });
  }
}

// ── Render aircraft billboards ────────────────────────────────────────────
function renderAirBillboards(data) {
  airBillboards.removeAll();
  const planeImg = getPlaneCanvas();

  for (const d of data) {
    const altM    = d.altM || 0;
    const heading = d.heading || 0;

    airBillboards.add({
      position:   Cesium.Cartesian3.fromDegrees(d.lng, d.lat, altM),
      image:      planeImg,
      color:      Cesium.Color.fromCssColorString(d.color),
      // Rotate so nose points in direction of travel
      // Cesium rotation is CCW in screen-space; heading is CW from north → negate
      rotation:   Cesium.Math.toRadians(-heading),
      alignedAxis: Cesium.Cartesian3.ZERO, // rotate in screen plane
      scale:      0.7,
      scaleByDistance: new Cesium.NearFarScalar(5e5, 1.4, 1e7, 0.5),
      pixelOffset: Cesium.Cartesian2.ZERO,
      eyeOffset:   Cesium.Cartesian3.ZERO,
      id: d,
    });
  }
}

// ── Legend ────────────────────────────────────────────────────────────────
function buildLegend() {
  legendItems.innerHTML = '';
  const cats   = mode === 'satellites' ? SAT_CATS : AIR_CATS;
  const visible = mode === 'satellites' ? satCatVisible : airCatVisible;
  const counts  = mode === 'satellites' ? satCatCount   : airCatCount;

  const sorted = Object.entries(cats).sort((a, b) => a[1].order - b[1].order);
  for (const [key, meta] of sorted) {
    const item = document.createElement('div');
    item.className = 'legend-item' + (visible[key] ? '' : ' disabled');

    const dot = document.createElement('div');
    dot.className = 'legend-dot';
    dot.style.background = meta.color;
    dot.style.color      = meta.color;

    const lbl = document.createElement('span');
    lbl.className   = 'legend-label';
    lbl.textContent = meta.label;

    const cnt = document.createElement('span');
    cnt.className   = 'legend-count';
    cnt.textContent = (counts[key] || 0).toLocaleString();

    item.append(dot, lbl, cnt);
    item.addEventListener('click', () => {
      visible[key] = !visible[key];
      item.classList.toggle('disabled', !visible[key]);
      refreshGlobe();
    });
    legendItems.appendChild(item);
  }
}

// ── Full refresh ──────────────────────────────────────────────────────────
function refreshGlobe() {
  if (mode === 'satellites') {
    displayData = calcSatPositions(satrecCache);
    renderSatPoints(displayData);
    satPoints.show    = true;
    airBillboards.show = false;
    countVal.textContent = displayData.length.toLocaleString() + ' objects';
  } else {
    displayData = calcAirPositions(flightData);
    renderAirBillboards(displayData);
    satPoints.show    = false;
    airBillboards.show = true;
    countVal.textContent = displayData.length.toLocaleString() + ' aircraft';
  }

  if (selectedObj) {
    const updated = displayData.find(d => d.label === selectedObj.label);
    if (updated) openPanel(updated); else closePanel();
  }
}

// ── Recalc category counts ────────────────────────────────────────────────
function recountSats() {
  Object.keys(SAT_CATS).forEach(k => { satCatCount[k] = 0; });
  for (const s of satrecCache) satCatCount[s.category]++;
}

function recountAir() {
  Object.keys(AIR_CATS).forEach(k => { airCatCount[k] = 0; });
  for (const f of flightData) airCatCount[getAirCategory(f)]++;
}

// ── Detail panel ──────────────────────────────────────────────────────────
function openPanel(d) {
  selectedObj = d;

  if (d.type === 'sat') {
    const cat = SAT_CATS[d.category];
    $('panel-badge').textContent      = cat.label;
    $('panel-badge').style.color      = cat.color;
    $('panel-badge').style.borderColor = cat.color;
    $('panel-name').textContent       = d.name;

    let period = '—';
    try { period = (1 / (d.satrec.no * 60 / (2 * Math.PI))).toFixed(1) + ' min'; } catch (_) {}
    const inc = d.satrec ? (d.satrec.inclo * 180 / Math.PI).toFixed(2) + '°' : '—';

    showRows([
      ['Altitude',    d.altKm   ? d.altKm.toFixed(0) + ' km' : '—'],
      ['Latitude',    d.lat.toFixed(4) + '°'],
      ['Longitude',   d.lng.toFixed(4) + '°'],
      ['Speed',       d.speedKms ? d.speedKms.toFixed(2) + ' km/s' : '—'],
      ['Inclination', inc],
      ['Orb. Period', period],
      ['Category',    cat.label],
    ]);

  } else {
    const cat = AIR_CATS[d.category];
    $('panel-badge').textContent      = cat.label;
    $('panel-badge').style.color      = cat.color;
    $('panel-badge').style.borderColor = cat.color;
    $('panel-name').textContent       = d.callsign || d.icao24;

    const altFt   = d.altM   != null ? Math.round(d.altM * 3.28084).toLocaleString() + ' ft' : '—';
    const spdKts  = d.speedMs != null ? Math.round(d.speedMs * 1.94384) + ' kts' : '—';
    const vertFpm = d.vertMs  != null ? (d.vertMs * 196.85).toFixed(0) + ' fpm' : '—';
    const climb   = d.vertMs  > 0.5  ? '↑ Climbing' :
                    d.vertMs  < -0.5 ? '↓ Descending' : '→ Level';

    showRows([
      ['Flight',    d.callsign || '—'],
      ['ICAO24',    d.icao24 || '—'],
      ['Altitude',  altFt],
      ['Speed',     spdKts],
      ['Heading',   d.heading != null ? Math.round(d.heading) + '°' : '—'],
      ['Vert. Rate', vertFpm + ' · ' + climb],
      ['Country',   d.country || '—'],
      ['Squawk',    d.squawk  || '—'],
      ['Category',  cat.label],
    ]);
  }

  satPanel.classList.add('visible');
}

function showRows(rows) {
  const el = $('panel-rows');
  el.innerHTML = '';
  for (const [label, value] of rows) {
    const row = document.createElement('div');
    row.className = 'panel-row';
    row.innerHTML = `<span class="panel-row-label">${label}</span><span class="panel-row-value">${value}</span>`;
    el.appendChild(row);
  }
}

function closePanel() {
  satPanel.classList.remove('visible');
  selectedObj = null;
}
$('panel-close').addEventListener('click', closePanel);

// ── Mode toggle ───────────────────────────────────────────────────────────
window.setMode = function(newMode) {
  if (newMode === mode) return;
  mode = newMode;

  $('btn-satellites').classList.toggle('active', mode === 'satellites');
  $('btn-aircraft').classList.toggle('active', mode === 'aircraft');
  document.body.className = 'mode-' + mode;

  searchInput.value = '';
  searchTerm = '';
  searchClear.style.display = 'none';
  closePanel();

  sourceVal.textContent = mode === 'satellites' ? 'Celestrak' : 'OpenSky';
  buildLegend();
  refreshGlobe();
};

// ── Search ────────────────────────────────────────────────────────────────
searchInput.addEventListener('input', () => {
  searchTerm = searchInput.value.trim().toLowerCase();
  searchClear.style.display = searchTerm ? 'block' : 'none';
  refreshGlobe();
});
searchClear.addEventListener('click', () => {
  searchInput.value = '';
  searchTerm = '';
  searchClear.style.display = 'none';
  refreshGlobe();
});
searchClear.style.display = 'none';

// ── Update loops ──────────────────────────────────────────────────────────
function startSatLoop() {
  setInterval(() => { if (mode === 'satellites') refreshGlobe(); }, 10000);
}

async function startAirLoop() {
  async function update() {
    try {
      const resp = await fetch('/api/flights');
      if (!resp.ok) throw new Error(resp.status);
      const data  = await resp.json();
      flightData  = data.flights || [];
      recountAir();
      if (mode === 'aircraft') { buildLegend(); refreshGlobe(); }
    } catch (e) {
      console.warn('Flight update error:', e.message);
    }
  }
  setInterval(update, 90000); // match server cache
}

// ── Bootstrap ─────────────────────────────────────────────────────────────
async function init() {
  setProgress(10, 'Initialising globe...');
  initGlobe();

  // Fetch satellites + flights in parallel
  setProgress(25, 'Fetching satellites and flights...');
  const [satResp, airResp] = await Promise.allSettled([
    fetch('/api/satellites'),
    fetch('/api/flights'),
  ]);

  // ── Satellites ───────────────────────────────────────────────────────
  setProgress(55, 'Parsing satellite data...');
  if (satResp.status === 'fulfilled' && satResp.value.ok) {
    const d = await satResp.value.json();
    setProgress(70, `Building orbits for ${d.satellites.length.toLocaleString()} satellites...`);
    satrecCache = buildSatrecCache(d.satellites);
    recountSats();
  } else {
    console.error('Satellite fetch failed');
  }

  // ── Flights ──────────────────────────────────────────────────────────
  if (airResp.status === 'fulfilled' && airResp.value.ok) {
    const d  = await airResp.value.json();
    flightData = d.flights || [];
    recountAir();
  } else {
    console.warn('Flight fetch failed — aircraft mode may be delayed');
  }

  setProgress(90, 'Rendering...');
  sourceVal.textContent = 'Celestrak';
  buildLegend();
  refreshGlobe();

  setProgress(100, 'Ready!');
  setTimeout(hideLoading, 400);
  startSatLoop();
  startAirLoop();
}

init();
