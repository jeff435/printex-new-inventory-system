'use strict';
// Runs every migrations/*.sql file in name order on each start. The files are
// written to be safe to run again (IF NOT EXISTS and duplicate guards).
const fs = require('fs');
const path = require('path');
const settings = require('./config');
const db = require('./db');

const DIR = path.join(settings.ROOT, 'migrations');

async function applySqlMigrations() {
  if (!fs.existsSync(DIR)) return 0;
  const files = fs.readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    const sql = fs.readFileSync(path.join(DIR, file), 'utf8');
    if (!sql.trim()) continue;
    // Without parameters the whole file is sent at once; each file runs on its
    // own, so an enum value added by one can be used by the next.
    try {
      await db.pool().query(sql);
    } catch (e) {
      e.message = `${file}: ${e.message}`;
      throw e;
    }
  }
  return files.length;
}

module.exports = { applySqlMigrations };
