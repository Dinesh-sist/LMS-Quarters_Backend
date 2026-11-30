const express = require("express");
const path = require("path");
const fs = require("fs");
const cors = require("cors");
const helmet = require("helmet");
const { allowedOrigins } = require("./config");



const health = require("./routes/health");
const auth = require("./routes/auth");
const quarters = require("./routes/quarters");
const applications = require("./routes/applications");
const admin = require("./routes/admin");
const allotmentCategories = require("./routes/allotmentCategories");
const allotmentHods = require("./routes/allotmentHods");
const employee = require("./routes/employee");
const estateQuarters = require("./routes/estateQuarters");
const map = require("./routes/map");
const quarterSearch = require("./routes/quarterSearch"); // NEW

const dashboard = require("./routes/dashboard");
const employeeClassRoutes = require("./routes/employeeupdation"); 
function createApp() {
  const app = express();

  // Log all incoming requests to the terminal (ignoring OPTIONS/preflight)
  app.use((req, res, next) => {
    const start = Date.now();
    res.on("finish", () => {
      if (req.method !== "OPTIONS") {
        const duration = Date.now() - start;
        // console.log(`[${new Date().toISOString()}] ${req.method} ${req.originalUrl} ${res.statusCode} - ${duration}ms`);
      }
    });
    next();
  });
  app.use(helmet());
  app.use(express.json({ limit: "1mb" }));
  app.use(
    cors({
      origin(origin, cb) {
        if (!origin) return cb(null, true);
        if (allowedOrigins.includes(origin)) return cb(null, true);
        if (/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin)) return cb(null, true);
        return cb(new Error("CORS blocked"));
      },
      credentials: true
    })
  );

  app.get("/", (req, res) => res.json({ name: "lms-quarters-backend" }));
  app.use("/health", health);

  // Serve uploaded attachment files
  const uploadsDir = path.join(__dirname, "..", "uploads");
  if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true });
  app.use("/uploads", express.static(uploadsDir));

  // Serve pre-rendered MapCache PNGs directly, so client PCs do not need
  // MapServer or MapCache installed. Set MAP_TILES_DIR when the cache is not
  // in the repository's sibling tiles/quarters/GM21 folder.
  const mapTilesDir = process.env.MAP_TILES_DIR ||
    path.resolve(__dirname, "..", "..", "tiles", "quarters", "GM21");
  app.get("/map-tiles/:z/:y/:x.png", (req, res, next) => {
    const z = Number(req.params.z);
    const x = Number(req.params.x);
    const y = Number(req.params.y);

    if (![z, x, y].every(Number.isSafeInteger) || z < 0 || z > 21 ||
        x < 0 || y < 0 || x >= 2 ** z || y >= 2 ** z) {
      return res.status(400).end();
    }

    const grouped = (value, width) => String(value).padStart(width, "0");
    const xPath = grouped(x, 9);
    const yPath = grouped(y, 9);
    const tilePath = path.join(
      mapTilesDir,
      grouped(z, 2),
      xPath.slice(0, 3), xPath.slice(3, 6), xPath.slice(6, 9),
      yPath.slice(0, 3), yPath.slice(3, 6), `${yPath.slice(6, 9)}.png`
    );

    res.set("Cache-Control", "public, max-age=3600");
    // The frontend and API commonly run on different local ports, so permit
    // the browser to display these image resources cross-origin.
    res.set("Cross-Origin-Resource-Policy", "cross-origin");
    res.sendFile(tilePath, (err) => {
      if (err && !res.headersSent) {
        if (err.status === 404 || err.code === "ENOENT") return res.status(404).end();
        return next(err);
      }
    });
  });

  app.use("/api/auth", auth);
  app.use("/api/quarters", quarters);
  app.use("/api/applications", applications);
  app.use("/api/admin", admin);
  app.use("/api/allotment-categories", allotmentCategories);
  app.use("/api/allotment-hods", allotmentHods);
  app.use("/api/employee", employee);
  app.use("/api/estate-quarters", estateQuarters);
  app.use("/api/map", map);
  app.use("/api/quarter-search", quarterSearch); // NEW
  app.use("/api/dashboard", dashboard);
  app.use("/api/employeeupdation", employeeClassRoutes);

  app.use((err, req, res, next) => {
    // eslint-disable-next-line no-unused-vars
    const _next = next;
    const status = err?.statusCode && Number.isInteger(err.statusCode) ? err.statusCode : 500;
    return res.status(status).json({ error: "Server error" });
  });

  return app;
}

module.exports = { createApp };
