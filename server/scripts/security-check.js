const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const { createAppServer } = require('../src/index');

const SRC_DIR = path.join(__dirname, '..', 'src');

function scanSourceFiles() {
  const files = fs.readdirSync(SRC_DIR).filter((f) => f.endsWith('.js'));
  const findings = [];

  for (const file of files) {
    const full = path.join(SRC_DIR, file);
    const text = fs.readFileSync(full, 'utf8');

    if (/\bchild_process\b|\beval\s*\(|\bnew\s+Function\s*\(/.test(text)) {
      findings.push(`${file}: forbidden dynamic execution / child_process reference`);
    }
    if (/require\(['"](mysql|mysql2|pg|sqlite3|better-sqlite3|mongoose)['"]\)/.test(text)) {
      findings.push(`${file}: unexpected SQL/ODM driver`);
    }
  }
  return findings;
}

function verifyServerSecurityConfig() {
  const os = require('os');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-sec-check-'));
  const { server, store } = createAppServer({ dataDir: tmpDir, enableDailyBackup: false });
  try {
    assert.ok(server.requestTimeout > 0 && server.requestTimeout <= 30000, 'requestTimeout must be <= 30s');
    assert.ok(server.headersTimeout > 0 && server.headersTimeout <= 15000, 'headersTimeout must be <= 15s');
    assert.ok(server.keepAliveTimeout > 0 && server.keepAliveTimeout <= 10000, 'keepAliveTimeout must be <= 10s');
    assert.ok(server.maxHeadersCount > 0 && server.maxHeadersCount <= 64, 'maxHeadersCount must be <= 64');
  } finally {
    store.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function main() {
  const staticIssues = scanSourceFiles();
  assert.deepEqual(staticIssues, [], `Static security findings:\n${staticIssues.join('\n')}`);
  verifyServerSecurityConfig();
  console.log('SECURITY_CHECK_OK: zero dangerous primitives, strict socket timeouts & header caps verified.');
}

main();
