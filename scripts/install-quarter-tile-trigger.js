const fs = require("fs");
const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, "..", ".env") });
const { getPool } = require("../src/db");

async function main() {
  const sqlPath = path.resolve(__dirname, "install-quarter-tile-trigger.sql");
  const script = fs.readFileSync(sqlPath, "utf8");

  const pool = await getPool();
  for (const statement of script.split(/\r?\nGO(?:\r?\n|$)/i)) {
    const sqlText = statement.trim();
    if (!sqlText) continue;
    await pool.request().query(sqlText);
  }

  console.log("Quarter status tile-refresh trigger and outbox installed.");
  process.exit(0);
}

main().catch((err) => {
  console.error("Failed to install quarter tile-refresh trigger:", err);
  process.exit(1);
});
