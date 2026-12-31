const path = require("path");
const fs = require("fs");
const { spawnSync } = require("child_process");
const sql = require("mssql");

require("dotenv").config({ path: path.resolve(__dirname, "..", ".env") });

const MAPCACHE_XML = process.env.MAPCACHE_XML || "C:\\ms4w\\apps\\mapcache\\mapcache.xml";
const MAPCACHE_SEED =
  process.env.MAPCACHE_SEED ||
  "C:\\ms4w\\tools\\mapcache\\mapcache_seed.exe";
const TILESET = process.env.MAPCACHE_TILESET || "quarters";
const GRID = process.env.MAPCACHE_GRID || "GM21";
const MIN_ZOOM = Number(process.env.MAPCACHE_MIN_ZOOM || 10);
const MAX_ZOOM = Number(process.env.MAPCACHE_MAX_ZOOM || 20);
const MARGIN_METERS = Number(process.env.MAPCACHE_MARGIN_METERS || 5);
const POLL_INTERVAL_MS = Number(process.env.TILE_REFRESH_POLL_INTERVAL_MS || 1000);
const BATCH_SIZE = Number(process.env.TILE_REFRESH_BATCH_SIZE || 20);

const dbConfig = {
  server: process.env.DB_SERVER || "localhost",
  port: Number(process.env.DB_PORT || 1433),
  database: process.env.DB_DATABASE,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  options: {
    encrypt: String(process.env.DB_ENCRYPT).toLowerCase() === "true",
    trustServerCertificate: String(process.env.DB_TRUST_SERVER_CERT).toLowerCase() === "true",
  },
};

function toMeters(lon, lat) {
  const radius = 20037508.342789244;
  const x = (lon * radius) / 180;
  const y =
    (Math.log(Math.tan(((90 + lat) * Math.PI) / 360)) /
      (Math.PI / 180)) *
    (radius / 180);
  return [x, y];
}

function getMs4wEnvironment() {
  const result = spawnSync(
    process.env.ComSpec || "cmd.exe",
    ["/d", "/s", "/c", "cd /d C:\\ms4w && call setenv.bat >nul && set"],
    { encoding: "utf8", windowsHide: true }
  );

  if (result.status !== 0) {
    throw new Error((result.stderr || result.stdout || "Unable to load MS4W environment").trim());
  }

  const env = { ...process.env };
  for (const line of `${result.stdout || ""}`.split(/\r?\n/)) {
    const separator = line.indexOf("=");
    if (separator > 0) {
      env[line.slice(0, separator)] = line.slice(separator + 1);
    }
  }
  return env;
}

async function claimPending(pool) {
  const result = await pool.request().query(`
    SELECT TOP (${BATCH_SIZE})
      Id, MinX, MinY, MaxX, MaxY, AttemptCount
    FROM dbo.LMS_TileRefreshOutbox
    WHERE ProcessedAtUtc IS NULL
    ORDER BY ChangedAtUtc, Id
  `);
  return result.recordset || [];
}

function reseedBuilding(row) {
  const [x1, y1] = toMeters(row.MinX, row.MinY);
  const [x2, y2] = toMeters(row.MaxX, row.MaxY);
  const extent = [
    x1 - MARGIN_METERS,
    y1 - MARGIN_METERS,
    x2 + MARGIN_METERS,
    y2 + MARGIN_METERS,
  ]
    .map((value) => value.toFixed(2))
    .join(",");

  const tempDir = "C:\\ms4w\\tmp";
  fs.mkdirSync(tempDir, { recursive: true });
  const tempBat = path.join(tempDir, `lms-quarter-refresh-${row.Id}.bat`);
  fs.writeFileSync(
    tempBat,
    [
      "@echo off",
      "cd /d C:\\ms4w",
      "call setenv.bat",
      `"${MAPCACHE_SEED}" -c "${MAPCACHE_XML}" -t ${TILESET} -g ${GRID} -z ${MIN_ZOOM},${MAX_ZOOM} -e ${extent} -n 2 -f`,
      "exit /b %ERRORLEVEL%",
      "",
    ].join("\r\n")
  );

  const result = spawnSync(
    process.env.ComSpec || "cmd.exe",
    ["/d", "/c", tempBat],
    { encoding: "utf8", windowsHide: true }
  );
  try {
    fs.unlinkSync(tempBat);
  } catch {}
  const output = `${result.stdout || ""}\n${result.stderr || ""}`.trim();
  const success =
    result.status === 0 &&
    (/seeded/i.test(output) || /done/i.test(output) || output.length === 0);

  return {
    success,
    error: success ? null : (output || `mapcache_seed exited with status ${result.status}`).slice(0, 3900),
  };
}

async function markProcessed(pool, id) {
  await pool
    .request()
    .input("Id", sql.BigInt, id)
    .query(`
      UPDATE dbo.LMS_TileRefreshOutbox
      SET ProcessedAtUtc = SYSUTCDATETIME(),
          LastError = NULL
      WHERE Id = @Id
    `);
}

async function markFailed(pool, id, attemptCount, error) {
  await pool
    .request()
    .input("Id", sql.BigInt, id)
    .input("AttemptCount", sql.Int, attemptCount + 1)
    .input("Error", sql.NVarChar(4000), error)
    .query(`
      UPDATE dbo.LMS_TileRefreshOutbox
      SET AttemptCount = @AttemptCount,
          LastError = @Error
      WHERE Id = @Id
    `);
}

async function processOnce(pool) {
  const rows = await claimPending(pool);
  for (const row of rows) {
    const result = reseedBuilding(row);
    if (result.success) {
      await markProcessed(pool, row.Id);
    } else {
      await markFailed(pool, row.Id, row.AttemptCount, result.error);
      console.error(`[tile-refresh] Outbox ${row.Id} failed: ${result.error}`);
    }
  }
}

async function startQuarterTileRefreshWorker() {
  if (String(process.env.TILE_REFRESH_ENABLED).toLowerCase() === "false") {
    console.log("[tile-refresh] Disabled by TILE_REFRESH_ENABLED=false");
    return null;
  }

  const pool = await sql.connect(dbConfig);
  let timer = null;
  let running = false;

  async function poll() {
    if (running) return;
    running = true;
    try {
      await processOnce(pool);
    } catch (err) {
      console.error(`[tile-refresh] Worker error: ${err.message}`);
    } finally {
      running = false;
    }
  }

  await poll();
  timer = setInterval(poll, POLL_INTERVAL_MS);
  console.log(`[tile-refresh] Worker started; polling every ${POLL_INTERVAL_MS} ms`);

  return {
    stop() {
      if (timer) clearInterval(timer);
      if (pool && pool.close) pool.close();
    },
  };
}

module.exports = { startQuarterTileRefreshWorker };
