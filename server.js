const express = require('express');
const https   = require('https');
const path    = require('path');

const app  = express();
const PORT = process.env.PORT || 3000;

// ── Satellite TLE cache ───────────────────────────────────────────────────
let tleCache   = null;
let tleFetched = 0;
const TLE_TTL  = 2 * 60 * 60 * 1000; // 2 hours

// ── Flight cache ──────────────────────────────────────────────────────────
let flightCache   = null;
let flightFetched = 0;
const FLIGHT_TTL  = 90 * 1000; // 90 seconds — keeps us well under OpenSky rate limits

// ── Static libs ───────────────────────────────────────────────────────────
app.use('/libs/cesium',     express.static(path.join(__dirname, 'node_modules/cesium/Build/Cesium')));
app.use('/libs/satellite.js', express.static(path.join(__dirname, 'node_modules/satellite.js/dist')));
app.use(express.static(path.join(__dirname, 'public')));

// ── Health ────────────────────────────────────────────────────────────────
app.get('/health', (_req, res) => res.json({ status: 'ok' }));

// ── Satellite TLE endpoint ────────────────────────────────────────────────
app.get('/api/satellites', async (_req, res) => {
  try {
    const now = Date.now();
    if (!tleCache || now - tleFetched > TLE_TTL) {
      console.log('Fetching TLE data from Celestrak...');
      tleCache   = await fetchTLE();
      tleFetched = now;
      console.log(`Loaded ${tleCache.length} satellites`);
    }
    res.json({ satellites: tleCache, lastUpdated: new Date(tleFetched).toISOString(), count: tleCache.length });
  } catch (err) {
    console.error('TLE fetch error:', err.message);
    res.status(500).json({ error: 'Failed to fetch satellite data' });
  }
});

// ── Flight data endpoint (OpenSky Network) ────────────────────────────────
app.get('/api/flights', async (_req, res) => {
  try {
    const now = Date.now();
    if (!flightCache || now - flightFetched > FLIGHT_TTL) {
      console.log('Fetching flight data from OpenSky...');
      flightCache   = await fetchFlights();
      flightFetched = now;
      console.log(`Loaded ${flightCache.length} flights`);
    }
    res.json({ flights: flightCache, lastUpdated: new Date(flightFetched).toISOString(), count: flightCache.length });
  } catch (err) {
    console.error('Flight fetch error:', err.message);
    // Return stale cache rather than error if available
    if (flightCache) {
      res.json({ flights: flightCache, lastUpdated: new Date(flightFetched).toISOString(), count: flightCache.length, stale: true });
    } else {
      res.status(500).json({ error: 'Failed to fetch flight data' });
    }
  }
});

// ── OpenSky fetcher ───────────────────────────────────────────────────────
function fetchFlights() {
  return new Promise((resolve, reject) => {
    const options = {
      hostname: 'opensky-network.org',
      path:     '/api/states/all',
      method:   'GET',
      timeout:  20000,
      headers:  { 'User-Agent': 'SatelliteTracker/1.0 (educational use)' },
    };

    const req = https.request(options, (r) => {
      if (r.statusCode === 429) { reject(new Error('OpenSky rate limit hit')); return; }
      if (r.statusCode !== 200) { reject(new Error(`OpenSky status ${r.statusCode}`)); return; }
      let raw = '';
      r.on('data', c => { raw += c; });
      r.on('end', () => {
        try {
          const json   = JSON.parse(raw);
          const states = json.states || [];
          // Parse state vectors — filter nulls and aircraft on ground
          const flights = states
            .filter(s => s[5] != null && s[6] != null && s[8] === false)
            .map(s => ({
              icao24:   s[0],
              callsign: (s[1] || '').trim() || s[0].toUpperCase(),
              country:  s[2]  || 'Unknown',
              lat:      s[6],
              lng:      s[5],
              altM:     s[7]  != null ? s[7]  : (s[13] || 0),  // baro_alt, fallback geo_alt
              speedMs:  s[9]  || 0,
              heading:  s[10] != null ? s[10] : 0,
              vertMs:   s[11] || 0,                              // vertical rate m/s
              squawk:   s[14] || '',
            }));
          resolve(flights);
        } catch (e) { reject(e); }
      });
    });

    req.on('timeout', () => { req.destroy(); reject(new Error('OpenSky timeout')); });
    req.on('error',   reject);
    req.end();
  });
}

// ── Celestrak TLE fetcher ─────────────────────────────────────────────────
function fetchTLE() {
  return new Promise((resolve, reject) => {
    const options = {
      hostname: 'celestrak.org',
      path:     '/NORAD/elements/gp.php?GROUP=active&FORMAT=tle',
      method:   'GET',
      timeout:  30000,
      headers:  { 'User-Agent': 'SatelliteTracker/1.0 (educational use)' },
    };

    const req = https.request(options, (r) => {
      if (r.statusCode !== 200) { reject(new Error(`Celestrak status ${r.statusCode}`)); return; }
      let raw = '';
      r.on('data', c => { raw += c; });
      r.on('end', () => {
        try { resolve(parseTLE(raw)); } catch (e) { reject(e); }
      });
    });

    req.on('timeout', () => { req.destroy(); reject(new Error('Celestrak timeout')); });
    req.on('error',   reject);
    req.end();
  });
}

function parseTLE(raw) {
  const lines = raw.split('\n').map(l => l.trim()).filter(Boolean);
  const sats  = [];
  for (let i = 0; i + 2 < lines.length; i += 3) {
    const [name, tle1, tle2] = [lines[i], lines[i+1], lines[i+2]];
    if (tle1.startsWith('1 ') && tle2.startsWith('2 '))
      sats.push({ name, tle1, tle2 });
  }
  return sats;
}

// ── Startup prefetch ──────────────────────────────────────────────────────
console.log('Starting satellite + flight tracker...');

fetchTLE()
  .then(s => { tleCache = s; tleFetched = Date.now(); console.log(`Pre-loaded ${s.length} satellites`); })
  .catch(e => console.error('TLE prefetch failed:', e.message));

fetchFlights()
  .then(f => { flightCache = f; flightFetched = Date.now(); console.log(`Pre-loaded ${f.length} flights`); })
  .catch(e => console.error('Flight prefetch failed:', e.message));

app.listen(PORT, () => console.log(`Tracker running at http://localhost:${PORT}`));
