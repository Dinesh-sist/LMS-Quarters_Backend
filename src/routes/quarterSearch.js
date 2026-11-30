const express = require("express");
const { getPool, sql } = require("../db");
const { requireAuth } = require("../middleware/auth");

const router = express.Router();

// Gives the location of the building(s) that match the search.
// GET /api/quarter-search/location?category=D TYPE&area=MV&quarterNumber=5&status=Vacant
// category, area, quarterNumber and status are all optional, but give at least category or area.
// quarterNumber needs an area. Read only. Used by the map search.
router.get("/location", requireAuth, async (req, res) => {
  const category = String(req.query.category || "").trim();
  const area = String(req.query.area || "").trim();
  const quarterNumber = String(req.query.quarterNumber || "").trim();
  const status = String(req.query.status || "").trim();

  if (!category && !area) {
    return res.status(400).json({ error: "category or area is required" });
  }
  if (quarterNumber && !area) {
    return res.status(400).json({ error: "area is required with quarterNumber" });
  }

  try {
    const pool = await getPool();
    const request = pool.request();

    // Only the parts that were given are added to the query
    let where = "Shape IS NOT NULL";
    if (category) {
      where += " AND CAST(CATEGORY AS NVARCHAR(64)) = @Category";
      request.input("Category", sql.NVarChar(64), category);
    }
    if (area) {
      where += " AND CAST(AREA_TYPE AS NVARCHAR(64)) = @Area";
      request.input("Area", sql.NVarChar(64), area);
    }
    if (quarterNumber) {
      where += " AND CAST([QUARTER NUMBER] AS NVARCHAR(64)) = @QNo";
      request.input("QNo", sql.NVarChar(64), quarterNumber);
    }
    if (status) {
      // Capital letters and extra spaces are ignored
      where += " AND UPPER(LTRIM(RTRIM(CAST(STATUS1 AS NVARCHAR(64))))) = UPPER(@Status)";
      request.input("Status", sql.NVarChar(64), status);
    }

    const result = await request.query(`
      SELECT
        MIN(Shape.STEnvelope().STPointN(1).STX) AS minLon,
        MIN(Shape.STEnvelope().STPointN(1).STY) AS minLat,
        MAX(Shape.STEnvelope().STPointN(3).STX) AS maxLon,
        MAX(Shape.STEnvelope().STPointN(3).STY) AS maxLat
      FROM dbo.[Estate_Quarters]
      WHERE ${where}
      GROUP BY CONVERT(VARBINARY(MAX), Shape)
    `);

    if (result.recordset.length === 0) {
      return res.status(404).json({ error: "Quarter not found" });
    }

    // One item per building
    const buildings = result.recordset
      .filter((r) => r.minLon !== null && r.minLat !== null)
      .map((r) => ({
        minLon: r.minLon,
        minLat: r.minLat,
        maxLon: r.maxLon === null ? r.minLon : r.maxLon,
        maxLat: r.maxLat === null ? r.minLat : r.maxLat,
      }));

    if (buildings.length === 0) {
      return res.status(404).json({ error: "Quarter not found" });
    }
    return res.json({ buildings });
  } catch (err) {
    console.error("Error fetching quarter location:", err);
    return res.status(500).json({ error: "Internal server error" });
  }
});

// Returns quarter records under a clicked map coordinate.
// GET /api/quarter-search/feature-info?lat=20.27&lon=86.66
router.get("/feature-info", requireAuth, async (req, res) => {
  const lat = Number(req.query.lat);
  const lon = Number(req.query.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
    return res.status(400).json({ error: "Valid lat and lon are required" });
  }

  try {
    const pool = await getPool();
    const result = await pool
      .request()
      .input("Lat", sql.Float, lat)
      .input("Lon", sql.Float, lon)
      .query(`
        SELECT TOP (200)
          CAST(OBJECTID AS NVARCHAR(64)) AS OBJECT_ID,
          CAST([QUARTER NUMBER] AS NVARCHAR(64)) AS QUARTER_NO,
          CAST(CATEGORY AS NVARCHAR(64)) AS QUARTER_TYPE,
          CAST(AREA_TYPE AS NVARCHAR(64)) AS AREA_TYPE,
          CAST(STATUS1 AS NVARCHAR(64)) AS STATUS1
        FROM dbo.[Estate_Quarters]
        WHERE Shape IS NOT NULL
          AND Shape.STIntersects(geometry::Point(@Lon, @Lat, 4326)) = 1
        ORDER BY CATEGORY, AREA_TYPE, [QUARTER NUMBER]
      `);

    return res.json({ features: result.recordset });
  } catch (err) {
    console.error("Error fetching clicked quarter details:", err);
    return res.status(500).json({ error: "Internal server error" });
  }
});

// Gives one label per building: its centre and its Quarter Type (the CATEGORY column).
// GET /api/quarter-search/labels
// Read only. The map loads this once, when the page opens.
router.get("/labels", requireAuth, async (req, res) => {
  try {
    const pool = await getPool();
    const result = await pool.request().query(`
      SELECT
        MIN(Shape.STEnvelope().STPointN(1).STX) AS minLon,
        MIN(Shape.STEnvelope().STPointN(1).STY) AS minLat,
        MAX(Shape.STEnvelope().STPointN(3).STX) AS maxLon,
        MAX(Shape.STEnvelope().STPointN(3).STY) AS maxLat,
        MAX(NULLIF(LTRIM(RTRIM(CAST(CATEGORY AS NVARCHAR(64)))), '')) AS Category
      FROM dbo.[Estate_Quarters]
      WHERE Shape IS NOT NULL
      GROUP BY CONVERT(VARBINARY(MAX), Shape)
    `);

    // Buildings with no Quarter Type get no label
    const labels = result.recordset
      .filter((r) => r.minLon !== null && r.minLat !== null && r.Category)
      .map((r) => {
        const maxLon = r.maxLon === null ? r.minLon : r.maxLon;
        const maxLat = r.maxLat === null ? r.minLat : r.maxLat;
        return {
          lat: (r.minLat + maxLat) / 2,
          lon: (r.minLon + maxLon) / 2,
          text: r.Category,
        };
      });

    return res.json({ labels });
  } catch (err) {
    console.error("Error fetching building labels:", err);
    return res.status(500).json({ error: "Internal server error" });
  }
});

module.exports = router;
