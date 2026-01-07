#!/usr/bin/env node
// Scanner v2 main
const fs = require('fs');
const path = require('path');
const https = require('https');
const crypto = require('crypto');

const { fetchAllSources } = require('./sources.js');
const memory = require('./memory.js');
const { curateItems } = require('./curate.js');

const ENV_PATH = '/root/.telegram-env';

function loadEnvFile() {
  const env = {};
  if (!fs.existsSync(ENV_PATH)) return env;
  const lines = fs.readFileSync(ENV_PATH, 'utf-8').split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const [key, ...rest] = trimmed.split('=');
    env[key.trim()] = rest.join('=').trim();
  }
  return env;
}

const fileEnv = loadEnvFile();
const getConfig = (key, def = '') => fileEnv[key] || process.env[key] || def;

const STATE_DIR = getConfig('SCANNER_V2_STATE_DIR', path.join(__dirname, 'data'));
const DB_PATH = getConfig('SCANNER_V2_DB_PATH', path.join(STATE_DIR, 'memory.db'));
const PENDING_PATH = getConfig('SCANNER_V2_PENDING_PATH', path.join(STATE_DIR, 'pending.json'));

const TELEGRAM_TOKEN = getConfig('SCANNER_TELEGRAM_BOT_TOKEN', getConfig('TELEGRAM_BOT_TOKEN'));
const TELEGRAM_CHAT_ID = getConfig('SCANNER_TELEGRAM_CHAT_ID', getConfig('TELEGRAM_CHAT_ID'));

const MAX_DAILY = Number(getConfig('SCANNER_MAX_DAILY', '2'));
const MIN_SCORE = Number(getConfig('SCANNER_MIN_SCORE', '8'));
const MAX_PREFILTER = Number(getConfig('SCANNER_MAX_PREFILTER', '25'));
const MAX_CURATION = Number(getConfig('SCANNER_MAX_CURATION', '12'));
const MAX_DAYS = Number(getConfig('SCANNER_MAX_DAYS', '30'));

if (!TELEGRAM_TOKEN || !TELEGRAM_CHAT_ID) {
  console.error('[ScannerV2] Missing TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID');
  process.exit(1);
}

function ensureDir(p) {
  fs.mkdirSync(p, { recursive: true });
}

function sendTelegram(text) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify({
      chat_id: TELEGRAM_CHAT_ID,
      text,
      parse_mode: 'Markdown',
    });

    const req = https.request(
      {
        hostname: 'api.telegram.org',
        path: `/bot${TELEGRAM_TOKEN}/sendMessage`,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
        },
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () => {
          if (res.statusCode === 200) {
            resolve(JSON.parse(data));
          } else {
            // Retry without Markdown
            const plainPayload = JSON.stringify({
              chat_id: TELEGRAM_CHAT_ID,
              text: text.replace(/[*_`\[\]]/g, ''),
            });
            const retryReq = https.request(
              {
                hostname: 'api.telegram.org',
                path: `/bot${TELEGRAM_TOKEN}/sendMessage`,
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  'Content-Length': Buffer.byteLength(plainPayload),
                },
              },
              (r2) => {
                let d2 = '';
                r2.on('data', (c) => (d2 += c));
                r2.on('end', () => resolve(JSON.parse(d2)));
              }
            );
            retryReq.write(plainPayload);
            retryReq.end();
          }
        });
      }
    );
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

function hashItem(item) {
  const base = [item.source, item.id, item.title, item.url].join('|');
  return crypto.createHash('sha1').update(base).digest('hex');
}

function daysAgo(dateStr) {
  if (!dateStr) return null;
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return null;
  const diff = Date.now() - d.getTime();
  return Math.floor(diff / (1000 * 60 * 60 * 24));
}

function prefilter(items) {
  const keywords = [
    'agent',
    'autonomous',
    'llm',
    'model',
    'reasoning',
    'self-improving',
    'self improvement',
    'multi-agent',
    'tool',
    'ollama',
    'mcp',
    'claude',
    'gpt',
  ];

  return items.filter((item) => {
    const text = `${item.title} ${item.summary}`.toLowerCase();
    const hasKeyword = keywords.some((k) => text.includes(k));
    const age = daysAgo(item.date);
    const recent = age === null ? true : age <= MAX_DAYS;
    const strongSignal = (item.points || 0) >= 100 || (item.likes || 0) >= 50;
    return (hasKeyword && recent) || strongSignal;
  });
}

function sortCandidates(items) {
  return items.slice().sort((a, b) => {
    const ap = (a.points || 0) + (a.likes || 0) + (a.downloads || 0) / 100;
    const bp = (b.points || 0) + (b.likes || 0) + (b.downloads || 0) / 100;
    const ad = daysAgo(a.date) ?? 9999;
    const bd = daysAgo(b.date) ?? 9999;
    if (ad !== bd) return ad - bd;
    return bp - ap;
  });
}

function formatProposal({ proposalId, item, summary, action, score }) {
  return [
    `ID: ${proposalId}`,
    `Source: ${item.source}`,
    `Title: ${item.title}`,
    '',
    `Why: ${summary}`,
    `Relevance: ${score}/10`,
    '',
    `I could: ${action}`,
    '',
    'Reply "yes" to approve or "no" to skip.',
  ].join('\n');
}

function writePending(pending) {
  ensureDir(path.dirname(PENDING_PATH));
  fs.writeFileSync(PENDING_PATH, JSON.stringify(pending, null, 2));
}

async function ensureDefaultContext() {
  const context = await memory.getContext(DB_PATH);
  if (Object.keys(context).length > 0) return context;

  const defaults = {
    vps: 'Ubuntu 24.04, 16GB RAM, AMD EPYC',
    running: 'Ollama (local models), Telegram bots, coordination MCP',
    interests: 'AGI, autonomous agents, self-improving systems, local LLMs',
  };

  for (const [k, v] of Object.entries(defaults)) {
    await memory.upsertContext(DB_PATH, k, v);
  }
  return defaults;
}

async function runScan() {
  console.log('[ScannerV2] Starting scan', new Date().toISOString());

  await memory.initDb(DB_PATH);
  const context = await ensureDefaultContext();
  const interests = await memory.getInterests(DB_PATH);
  const accepted = await memory.getRecentResponses(DB_PATH, 'yes', 3);
  const rejected = await memory.getRecentResponses(DB_PATH, 'no', 3);

  const allItems = await fetchAllSources();
  const withHashes = allItems.map((item) => ({ ...item, hash: hashItem(item) }));
  const seen = await memory.getSeenHashes(DB_PATH, withHashes.map((i) => i.hash));
  const newItems = withHashes.filter((i) => !seen.has(i.hash));

  console.log(`[ScannerV2] New items: ${newItems.length}`);
  await memory.recordSeen(DB_PATH, newItems);

  if (newItems.length === 0) {
    console.log('[ScannerV2] Nothing new.');
    return;
  }

  const prefiltered = prefilter(newItems);
  const candidates = sortCandidates(prefiltered).slice(0, MAX_PREFILTER);
  if (!candidates.length) {
    console.log('[ScannerV2] No candidates after prefilter.');
    return;
  }

  const curatable = candidates.slice(0, MAX_CURATION).map((item, idx) => ({
    ...item,
    id: String(idx + 1),
  }));

  const picks = await curateItems({
    items: curatable,
    context,
    interests,
    accepted,
    rejected,
  });

  if (!picks.length) {
    console.log('[ScannerV2] Claude returned no picks.');
    return;
  }

  const pickMap = new Map(curatable.map((i) => [i.id, i]));
  const normalized = picks
    .map((p) => {
      const item = pickMap.get(String(p.id));
      if (!item) return null;
      const score = Number(p.score || 0);
      const actionable = String(p.actionable).toLowerCase() === 'true' || p.actionable === true;
      return {
        item,
        score,
        actionable,
        summary: String(p.summary || '').trim(),
        action: String(p.action || '').trim(),
        reason: String(p.reason || '').trim(),
      };
    })
    .filter(Boolean)
    .filter((p) => p.score >= MIN_SCORE && p.actionable && p.action);

  if (!normalized.length) {
    console.log('[ScannerV2] No items passed quality gate.');
    return;
  }

  const sentToday = await memory.countSentToday(DB_PATH);
  const remaining = Math.max(0, MAX_DAILY - sentToday);
  if (remaining <= 0) {
    console.log('[ScannerV2] Daily cap reached.');
    return;
  }

  const toSend = normalized.slice(0, remaining);
  for (const pick of toSend) {
    const item = pick.item;
    const proposalId = `${item.hash.slice(0, 8)}-${Date.now().toString(36)}`;
    const proposalText = formatProposal({
      proposalId,
      item,
      summary: pick.summary,
      action: pick.action,
      score: pick.score,
    });

    await sendTelegram(proposalText);

    await memory.saveProposal(DB_PATH, {
      id: proposalId,
      item_hash: item.hash,
      source: item.source,
      title: item.title,
      url: item.url,
      score: pick.score,
      summary: pick.summary,
      action: pick.action,
      sent_at: new Date().toISOString(),
      status: 'sent',
    });

    writePending({
      timestamp: new Date().toISOString(),
      id: proposalId,
      proposal: proposalText,
      action: pick.action,
      items: [{ title: item.title, url: item.url, source: item.source }],
    });

    console.log('[ScannerV2] Sent proposal', proposalId);
  }
}

runScan()
  .then(() => {
    console.log('[ScannerV2] Done.');
    process.exit(0);
  })
  .catch((err) => {
    console.error('[ScannerV2] Fatal:', err.message || err);
    process.exit(1);
  });
