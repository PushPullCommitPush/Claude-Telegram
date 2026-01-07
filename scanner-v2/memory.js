// Scanner v2 memory layer using sqlite3 CLI (no npm deps)
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

function sqlValue(value) {
  if (value === null || value === undefined) return 'NULL';
  const str = String(value);
  return `'${str.replace(/'/g, "''")}'`;
}

function ensureDir(filePath) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
}

function runSql(dbPath, sql) {
  return new Promise((resolve, reject) => {
    const proc = spawn('sqlite3', [dbPath], { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';

    proc.stdout.on('data', (d) => (stdout += d.toString()));
    proc.stderr.on('data', (d) => (stderr += d.toString()));

    proc.on('error', (err) => reject(err));
    proc.on('close', (code) => {
      if (code !== 0) {
        return reject(new Error(stderr.trim() || 'sqlite3 failed'));
      }
      resolve(stdout);
    });

    proc.stdin.write(sql);
    proc.stdin.end();
  });
}

async function querySql(dbPath, query) {
  const sql = `.mode json\n.headers on\n${query};\n`;
  const out = await runSql(dbPath, sql);
  const trimmed = out.trim();
  if (!trimmed) return [];
  try {
    return JSON.parse(trimmed);
  } catch {
    return [];
  }
}

async function initDb(dbPath) {
  ensureDir(dbPath);
  const sql = `
PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS seen (
  item_hash TEXT PRIMARY KEY,
  source TEXT,
  title TEXT,
  url TEXT,
  summary TEXT,
  date TEXT,
  first_seen TEXT,
  last_seen TEXT
);
CREATE TABLE IF NOT EXISTS proposals (
  id TEXT PRIMARY KEY,
  item_hash TEXT,
  source TEXT,
  title TEXT,
  url TEXT,
  score REAL,
  summary TEXT,
  action TEXT,
  sent_at TEXT,
  status TEXT
);
CREATE TABLE IF NOT EXISTS responses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  proposal_id TEXT,
  response TEXT,
  reason TEXT,
  ts TEXT
);
CREATE TABLE IF NOT EXISTS interests (
  keyword TEXT PRIMARY KEY,
  weight REAL,
  updated_at TEXT
);
CREATE TABLE IF NOT EXISTS context (
  key TEXT PRIMARY KEY,
  value TEXT,
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_seen_last_seen ON seen(last_seen);
CREATE INDEX IF NOT EXISTS idx_proposals_sent_at ON proposals(sent_at);
CREATE INDEX IF NOT EXISTS idx_responses_ts ON responses(ts);
`;
  await runSql(dbPath, sql);
}

async function getSeenHashes(dbPath, hashes) {
  if (!hashes.length) return new Set();
  const seen = new Set();
  const chunkSize = 200;
  for (let i = 0; i < hashes.length; i += chunkSize) {
    const chunk = hashes.slice(i, i + chunkSize).map(sqlValue).join(',');
    const rows = await querySql(dbPath, `SELECT item_hash FROM seen WHERE item_hash IN (${chunk})`);
    rows.forEach((r) => seen.add(r.item_hash));
  }
  return seen;
}

async function recordSeen(dbPath, items) {
  if (!items.length) return;
  const now = new Date().toISOString();
  const chunkSize = 50;
  for (let i = 0; i < items.length; i += chunkSize) {
    const chunk = items.slice(i, i + chunkSize);
    const statements = chunk
      .map((item) => {
        return `INSERT INTO seen (item_hash, source, title, url, summary, date, first_seen, last_seen)
VALUES (${sqlValue(item.hash)}, ${sqlValue(item.source)}, ${sqlValue(item.title)}, ${sqlValue(item.url)}, ${sqlValue(item.summary)}, ${sqlValue(item.date)}, ${sqlValue(now)}, ${sqlValue(now)})
ON CONFLICT(item_hash) DO UPDATE SET last_seen=excluded.last_seen;`;
      })
      .join('\n');
    const sql = `BEGIN;\n${statements}\nCOMMIT;\n`;
    await runSql(dbPath, sql);
  }
}

async function saveProposal(dbPath, proposal) {
  const sql = `
INSERT INTO proposals (id, item_hash, source, title, url, score, summary, action, sent_at, status)
VALUES (${sqlValue(proposal.id)}, ${sqlValue(proposal.item_hash)}, ${sqlValue(proposal.source)}, ${sqlValue(proposal.title)}, ${sqlValue(proposal.url)}, ${sqlValue(proposal.score)}, ${sqlValue(proposal.summary)}, ${sqlValue(proposal.action)}, ${sqlValue(proposal.sent_at)}, ${sqlValue(proposal.status)})
ON CONFLICT(id) DO UPDATE SET
  score=excluded.score,
  summary=excluded.summary,
  action=excluded.action,
  sent_at=excluded.sent_at,
  status=excluded.status;
`;
  await runSql(dbPath, sql);
}

async function updateProposalStatus(dbPath, id, status) {
  const sql = `UPDATE proposals SET status=${sqlValue(status)} WHERE id=${sqlValue(id)};`;
  await runSql(dbPath, sql);
}

async function addResponse(dbPath, proposalId, response, reason) {
  const now = new Date().toISOString();
  const sql = `INSERT INTO responses (proposal_id, response, reason, ts)
VALUES (${sqlValue(proposalId)}, ${sqlValue(response)}, ${sqlValue(reason || '')}, ${sqlValue(now)});`;
  await runSql(dbPath, sql);
}

async function countSentToday(dbPath) {
  const rows = await querySql(
    dbPath,
    `SELECT COUNT(*) AS count FROM proposals WHERE date(sent_at) = date('now','localtime') AND status = 'sent'`
  );
  return rows[0] ? Number(rows[0].count || 0) : 0;
}

async function getLatestPending(dbPath) {
  const rows = await querySql(
    dbPath,
    `SELECT * FROM proposals WHERE status = 'sent' ORDER BY sent_at DESC LIMIT 1`
  );
  return rows[0] || null;
}

async function getRecentResponses(dbPath, response, limit = 5) {
  const rows = await querySql(
    dbPath,
    `SELECT p.title, p.url, p.source, r.response, r.reason, r.ts
FROM responses r
JOIN proposals p ON p.id = r.proposal_id
WHERE r.response = ${sqlValue(response)}
ORDER BY r.ts DESC
LIMIT ${Number(limit)};`
  );
  return rows;
}

async function getContext(dbPath) {
  const rows = await querySql(dbPath, 'SELECT key, value FROM context');
  const out = {};
  rows.forEach((r) => {
    out[r.key] = r.value;
  });
  return out;
}

async function upsertContext(dbPath, key, value) {
  const now = new Date().toISOString();
  const sql = `INSERT INTO context (key, value, updated_at)
VALUES (${sqlValue(key)}, ${sqlValue(value)}, ${sqlValue(now)})
ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at;`;
  await runSql(dbPath, sql);
}

async function getInterests(dbPath) {
  const rows = await querySql(dbPath, 'SELECT keyword, weight FROM interests ORDER BY weight DESC');
  return rows.map((r) => ({ keyword: r.keyword, weight: Number(r.weight || 0) }));
}

async function upsertInterest(dbPath, keyword, weight) {
  const now = new Date().toISOString();
  const sql = `INSERT INTO interests (keyword, weight, updated_at)
VALUES (${sqlValue(keyword)}, ${Number(weight || 0)}, ${sqlValue(now)})
ON CONFLICT(keyword) DO UPDATE SET weight=excluded.weight, updated_at=excluded.updated_at;`;
  await runSql(dbPath, sql);
}

module.exports = {
  initDb,
  getSeenHashes,
  recordSeen,
  saveProposal,
  updateProposalStatus,
  addResponse,
  countSentToday,
  getLatestPending,
  getRecentResponses,
  getContext,
  upsertContext,
  getInterests,
  upsertInterest,
};
