#!/usr/bin/env node
/**
 * AI News Scanner Daemon
 * - Fetches from high-quality AI/AGI sources
 * - Deduplicates against seen items
 * - Asks Claude to review and propose actions
 * - Sends proactive notifications to Telegram (requires approval before any action)
 */

const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');
const { spawn } = require('child_process');
const { fetchAllSources } = require('./sources.js');

// Paths
const ENV_PATH = '/root/.telegram-env';
const SEEN_PATH = path.join(__dirname, 'seen.json');
const OLLAMA_HOST = 'http://localhost:11434';

// Load env
function loadEnv() {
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

const env = loadEnv();
const TELEGRAM_TOKEN = env.TELEGRAM_BOT_TOKEN || process.env.TELEGRAM_BOT_TOKEN;
const TELEGRAM_CHAT_ID = env.TELEGRAM_CHAT_ID || process.env.TELEGRAM_CHAT_ID;

if (!TELEGRAM_TOKEN || !TELEGRAM_CHAT_ID) {
  console.error('[Scanner] Missing TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID');
  process.exit(1);
}

// Load/save seen items
function loadSeen() {
  try {
    if (fs.existsSync(SEEN_PATH)) {
      return JSON.parse(fs.readFileSync(SEEN_PATH, 'utf-8'));
    }
  } catch (e) {
    console.error('[Scanner] Failed to load seen.json:', e.message);
  }
  return { items: [], lastScan: null };
}

function saveSeen(seen) {
  fs.writeFileSync(SEEN_PATH, JSON.stringify(seen, null, 2));
}

// Send message to Telegram
function sendTelegram(text) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify({
      chat_id: TELEGRAM_CHAT_ID,
      text: text,
      parse_mode: 'Markdown'
    });

    const req = https.request({
      hostname: 'api.telegram.org',
      path: `/bot${TELEGRAM_TOKEN}/sendMessage`,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload)
      }
    }, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        if (res.statusCode === 200) {
          resolve(JSON.parse(data));
        } else {
          // Retry without markdown on failure
          const plainPayload = JSON.stringify({
            chat_id: TELEGRAM_CHAT_ID,
            text: text.replace(/[*_`\[\]]/g, '')
          });
          const retryReq = https.request({
            hostname: 'api.telegram.org',
            path: `/bot${TELEGRAM_TOKEN}/sendMessage`,
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Content-Length': Buffer.byteLength(plainPayload)
            }
          }, (r2) => {
            let d2 = '';
            r2.on('data', c => d2 += c);
            r2.on('end', () => resolve(JSON.parse(d2)));
          });
          retryReq.write(plainPayload);
          retryReq.end();
        }
      });
    });
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

// Call Ollama to review items
function askOllama(prompt) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify({
      model: 'gpt-oss:20b-cloud',  // Fast cloud model for review
      prompt: prompt,
      stream: false,
      options: {
        temperature: 0.7,
        num_predict: 1024
      }
    });

    const url = new URL(OLLAMA_HOST + '/api/generate');
    const proto = url.protocol === 'https:' ? https : http;

    const req = proto.request({
      hostname: url.hostname,
      port: url.port || (url.protocol === 'https:' ? 443 : 80),
      path: url.pathname,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload)
      }
    }, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          const json = JSON.parse(data);
          resolve(json.response || '');
        } catch (e) {
          reject(new Error('Failed to parse Ollama response: ' + e.message));
        }
      });
    });

    req.on('error', reject);
    req.setTimeout(120000, () => {
      req.destroy();
      reject(new Error('Ollama timeout'));
    });

    req.write(payload);
    req.end();
  });
}

// Main scan function
async function runScan() {
  console.log('[Scanner] Starting scan at', new Date().toISOString());

  // Load seen items
  const seen = loadSeen();
  const seenIds = new Set(seen.items);

  // Fetch all sources
  const allItems = await fetchAllSources();

  // Filter out seen items
  const newItems = allItems.filter(item => !seenIds.has(item.id));
  console.log(`[Scanner] Found ${newItems.length} new items (${allItems.length} total)`);

  if (newItems.length === 0) {
    console.log('[Scanner] No new items, done.');
    seen.lastScan = new Date().toISOString();
    saveSeen(seen);
    return;
  }

  // Mark all new items as seen (even if Claude doesn't find them interesting)
  for (const item of newItems) {
    seen.items.push(item.id);
  }
  // Keep only last 1000 items to avoid unbounded growth
  if (seen.items.length > 1000) {
    seen.items = seen.items.slice(-1000);
  }
  seen.lastScan = new Date().toISOString();
  saveSeen(seen);

  // Prepare summary for Claude
  const itemsSummary = newItems.slice(0, 15).map((item, i) =>
    `${i + 1}. [${item.source}] ${item.title}\n   ${item.summary.slice(0, 200)}...\n   URL: ${item.url}`
  ).join('\n\n');

  const reviewPrompt = `You are an AI research scout for Cole. He runs a VPS with Ollama (local LLMs), Telegram bots, and is interested in AGI, autonomous agents, and self-improving systems.

Here are ${newItems.length} new items from AI news sources:

${itemsSummary}

Your task:
1. Review these items for relevance to Cole's interests (AGI, autonomous agents, self-aware systems, local LLM tooling)
2. If you find something genuinely interesting and ACTIONABLE, write a SHORT notification (2-4 sentences max)
3. Include a concrete proposal of what you could do (e.g., "I could pull this model", "I could implement this pattern")
4. IMPORTANT: You need Cole's approval before doing ANYTHING. End with asking for permission.

If nothing is interesting or actionable, respond with exactly: NOTHING_INTERESTING

Format for interesting items:
🔭 **[Source]** Title

[2-3 sentence summary of why it's interesting]

I could: [concrete action]

Want me to try it?`;

  try {
    console.log('[Scanner] Asking Ollama to review...');
    const response = await askOllama(reviewPrompt);

    if (response.includes('NOTHING_INTERESTING')) {
      console.log('[Scanner] Ollama found nothing interesting.');
      return;
    }

    // Save proposal for bot.js to access when user replies
    const proposal = {
      timestamp: new Date().toISOString(),
      proposal: response,
      items: newItems.slice(0, 15).map(i => ({
        source: i.source,
        title: i.title,
        url: i.url
      }))
    };
    const proposalPath = path.join(__dirname, 'pending-proposal.json');
    fs.writeFileSync(proposalPath, JSON.stringify(proposal, null, 2));
    console.log('[Scanner] Saved proposal to pending-proposal.json');

    // Send to Telegram
    console.log('[Scanner] Sending notification to Telegram...');
    await sendTelegram(response);
    console.log('[Scanner] Notification sent!');

  } catch (e) {
    console.error('[Scanner] Ollama review failed:', e.message);
    // Still save seen items so we don't re-process on next run
  }
}

// Run
runScan().then(() => {
  console.log('[Scanner] Done.');
  process.exit(0);
}).catch(e => {
  console.error('[Scanner] Fatal error:', e);
  process.exit(1);
});
