const fs = require('fs');
const path = require('path');

const BACKUP_DATA_FILES = [
  'users.json',
  'credit_ledger.json',
  'session_history.json',
  'tickets.json',
  'diagnostics_reports.json',
];

/**
 * Creates at most one daily snapshot folder under `<dataDir>/backups/YYYY-MM-DD/`
 * containing non-secret JSON stores and retains the newest `maxDays` folders.
 */
function runDailyBackup(dataDir, { maxDays = 7 } = {}) {
  if (!dataDir) return null;
  try {
    const backupsRoot = path.join(dataDir, 'backups');
    const dateKey = new Date().toISOString().slice(0, 10);
    const todayDir = path.join(backupsRoot, dateKey);

    if (!fs.existsSync(todayDir)) {
      fs.mkdirSync(todayDir, { recursive: true });
      for (const file of BACKUP_DATA_FILES) {
        const src = path.join(dataDir, file);
        if (fs.existsSync(src)) {
          fs.copyFileSync(src, path.join(todayDir, file));
        }
      }
    }

    if (fs.existsSync(backupsRoot)) {
      const entries = fs
        .readdirSync(backupsRoot, { withFileTypes: true })
        .filter((d) => d.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(d.name))
        .map((d) => d.name)
        .sort()
        .reverse();

      for (const oldDir of entries.slice(maxDays)) {
        fs.rmSync(path.join(backupsRoot, oldDir), { recursive: true, force: true });
      }
    }

    return todayDir;
  } catch {
    return null;
  }
}

module.exports = { runDailyBackup };
