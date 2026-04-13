# Satellite Tracker

Real-time 3D Earth tracker showing active satellites and live flights on an interactive globe. Satellite orbital data is sourced from Celestrak and flight positions from the OpenSky Network.

## Features

- 3D interactive globe powered by CesiumJS
- Real-time satellite positions calculated from TLE data
- Live flight tracking via OpenSky Network
- Satellite TLE data cached for 2 hours (Celestrak)
- Flight data refreshed every 90 seconds
- Docker support for easy self-hosting

## Tech Stack

- [Node.js](https://nodejs.org/) + [Express](https://expressjs.com/)
- [CesiumJS](https://cesium.com/platform/cesiumjs/) — 3D globe rendering
- [satellite.js](https://github.com/shashwatak/satellite-js) — TLE orbital propagation
- [Celestrak](https://celestrak.org/) — active satellite TLE data
- [OpenSky Network](https://opensky-network.org/) — live flight state vectors

## Getting Started

### With Docker (recommended)

```bash
docker compose up
```

Open [http://localhost:3000](http://localhost:3000).

### Without Docker

```bash
npm install
npm start
```

## Data Sources

| Source | Data | Refresh |
|---|---|---|
| [Celestrak](https://celestrak.org/) | Active satellite TLEs | Every 2 hours |
| [OpenSky Network](https://opensky-network.org/) | Live flight positions | Every 90 seconds |
