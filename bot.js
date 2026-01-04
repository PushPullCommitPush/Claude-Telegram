#!/usr/bin/env node
/**
 * Telegram Claude Bot
 * - Natural chat: Claude CLI via /root/claude-memory/wrapper.py (per-chat sessions)
 * - Slash commands: preserved (status/proposals/approve/reject/roundtable/ollama/codex/ping/clear/help)
 * - Command execution: runs up to 3 ```bash``` / [RUN] blocks from Claude replies
 * - Telegram resilience: chunking (<4000), Markdown fallback, 429 retry_after, 409 conflict handling,
 *   persist update offset after each update.
 */

const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');
const { spawn } = require('child_process');

const ENV_PATH = '/root/.telegram-env';
const STATE_PATH = path.join(__dirname, 'state.json');
const PROMPT_PATH = path.join(__dirname, 'system-prompt.md');

function loadEnvFile() {
  const env = {};
  if (!fs.existsSync(ENV_PATH)) return env;
  const lines = fs.readFileSync(ENV_PATH, 'utf-8').split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const [key, ...valueParts] = trimmed.split('=');
    env[key.trim()] = valueParts.join('=').trim();
  }
  return env;
}

let fileEnv = loadEnvFile();
const getConfig = (key, def = '') => (fileEnv[key] || process.env[key] || def);

const TELEGRAM_TOKEN = () => getConfig('TELEGRAM_BOT_TOKEN');
const TELEGRAM_CHAT_ID = () => getConfig('TELEGRAM_CHAT_ID');
const OLLAMA_HOST = () => getConfig('OLLAMA_HOST', 'http://localhost:11434');
const PING_COOLDOWN = () => parseInt(getConfig('PING_COOLDOWN_MS', '60000'), 10);
const MAX_RETRIES = () => parseInt(getConfig('MAX_RETRIES', '3'), 10);
const RETRY_DELAY = () => parseInt(getConfig('RETRY_DELAY_MS', '1000'), 10);

// Claude wrapper tunables
const CLAUDE_WRAPPER_PATH = () => getConfig('CLAUDE_WRAPPER_PATH', '/root/claude-memory/wrapper.py');
const CLAUDE_SESSION_MAX_TOKENS = () => parseInt(getConfig('CLAUDE_SESSION_MAX_TOKENS', '12000'), 10);
const CLAUDE_SESSION_TIMEOUT_MS = () => parseInt(getConfig('CLAUDE_SESSION_TIMEOUT_MS', '180000'), 10);
const CLAUDE_SESSION_SYSTEM = () => getConfig('CLAUDE_SESSION_SYSTEM', '');

const PRIME_AGENTS = {
  architect: { session: 'architect-prime', model: 'deepseek-v3.1:671b-cloud' },
  coder: { session: 'coder-prime', model: 'qwen3-coder:480b-cloud' },
  security: { session: 'security-prime', model: 'kimi-k2-thinking:cloud' },
  tester: { session: 'tester-prime', model: 'gemma3:27b-cloud' },
  reviewer: { session: 'reviewer-prime', model: 'gpt-oss:120b-cloud' },
  docs: { session: 'docs-prime', model: 'glm-4.7:cloud' },
};

const defaultState = {
  lastUpdateId: 0,
  // legacy (kept for compatibility with /clear and any older state.json)
  conversationHistory: [],
  // NEW: per-chat sessions for wrapper
  sessionsByChat: {},

  roundtables: [],
  lastPingTime: 0,
  pollFailureStreak: 0,
  metrics: {
    messagesProcessed: 0,
    claudeCalls: 0,
    ollamaCalls: 0,
    codexCalls: 0,
    bashExecs: 0,
    errors: 0,
    pings: 0,
  },
};

let state = { ...defaultState };

function loadState() {
  try {
    if (!fs.existsSync(STATE_PATH)) return;
    const loaded = JSON.parse(fs.readFileSync(STATE_PATH, 'utf-8'));
    state = { ...defaultState, ...loaded };
    // ensure nested defaults
    state.metrics = { ...defaultState.metrics, ...(loaded.metrics || {}) };
    state.sessionsByChat = loaded.sessionsByChat || {};
  } catch (err) {
    console.error('[State] Load failed:', err.message);
  }
}

function saveState() {
  try {
    fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
  } catch (err) {
    console.error('[State] Save failed:', err.message);
  }
}

function loadSystemPrompt() {
  try {
    return fs.readFileSync(PROMPT_PATH, 'utf-8');
  } catch {
    return 'You are Claude, an AI assistant.';
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function httpRequest(url, options = {}, body = null, retries = null) {
  retries = retries ?? MAX_RETRIES();
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      return await new Promise((resolve, reject) => {
        const urlObj = new URL(url);
        const lib = urlObj.protocol === 'https:' ? https : http;
        const req = lib.request(
          url,
          {
            method: options.method || 'GET',
            headers: options.headers || {},
            timeout: options.timeoutMs || 60000,
          },
          (res) => {
            let data = '';
            res.on('data', (chunk) => (data += chunk));
            res.on('end', () => {
              const contentType = String(res.headers['content-type'] || '');
              const isJson = contentType.includes('application/json');
              let parsed = data;
              if (isJson) {
                try {
                  parsed = JSON.parse(data);
                } catch {
                  // keep raw
                }
              } else {
                try {
                  parsed = JSON.parse(data);
                } catch {
                  // keep raw
                }
              }

              if (res.statusCode >= 200 && res.statusCode < 300) {
                resolve({ status: res.statusCode, data: parsed, headers: res.headers });
              } else {
                const err = new Error('HTTP ' + res.statusCode);
                err.status = res.statusCode;
                err.data = parsed;
                err.raw = typeof data === 'string' ? data : '';
                reject(err);
              }
            });
          }
        );
        req.on('error', reject);
        req.on('timeout', () => {
          req.destroy();
          const err = new Error('Timeout');
          err.status = 408;
          reject(err);
        });
        if (body) req.write(typeof body === 'string' ? body : JSON.stringify(body));
        req.end();
      });
    } catch (err) {
      const canRetry = attempt < retries;
      console.error('[HTTP] Attempt ' + attempt + '/' + retries + ' failed:', err.message);
      if (!canRetry) throw err;
      await sleep(RETRY_DELAY() * attempt);
    }
  }
}

async function telegramAPI(method, params = {}, attempt = 1) {
  const url = 'https://api.telegram.org/bot' + TELEGRAM_TOKEN() + '/' + method;
  try {
    return await httpRequest(
      url,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, timeoutMs: 65000 },
      params,
      1
    );
  } catch (err) {
    // Telegram often returns JSON { ok:false, error_code, description, parameters:{retry_after} }
    const code = err.status;
    const data = err.data;

    if (code === 429) {
      const retryAfter =
        (data && data.parameters && Number(data.parameters.retry_after)) ||
        (data && Number(data.retry_after)) ||
        1;
      const waitMs = Math.max(1000, Math.min(60000, retryAfter * 1000));
      console.error('[Telegram] 429 rate limited; waiting', waitMs + 'ms');
      await sleep(waitMs);
      if (attempt < MAX_RETRIES()) return telegramAPI(method, params, attempt + 1);
    }

    if (code === 409) {
      // Conflict: another getUpdates polling instance running.
      // Back off a bit and let the loop continue.
      console.error('[Telegram] 409 conflict (another poller). Backing off.');
      await sleep(1500);
      return { status: 409, data: data || null };
    }

    if (attempt < MAX_RETRIES() && (code >= 500 || code === 408)) {
      await sleep(RETRY_DELAY() * attempt);
      return telegramAPI(method, params, attempt + 1);
    }

    // Surface a compact error; avoid dumping secrets.
    const desc =
      (data && (data.description || data.error || data.message)) ||
      (typeof err.raw === 'string' ? err.raw.slice(0, 200) : '') ||
      err.message;
    throw new Error('Telegram ' + method + ' failed: ' + desc);
  }
}

function chunkText(text, maxLen = 4000) {
  const chunks = [];
  let remaining = String(text || '');
  while (remaining.length > 0) {
    if (remaining.length <= maxLen) {
      chunks.push(remaining);
      break;
    }
    let bp = remaining.lastIndexOf('\n', maxLen);
    if (bp < maxLen * 0.5) bp = remaining.lastIndexOf(' ', maxLen);
    if (bp < maxLen * 0.5) bp = maxLen;
    chunks.push(remaining.slice(0, bp));
    remaining = remaining.slice(bp).trim();
  }
  return chunks;
}

async function sendMessage(text, chatId = null, parseMode = 'Markdown') {
  chatId = chatId || TELEGRAM_CHAT_ID();
  for (const chunk of chunkText(text)) {
    try {
      await telegramAPI('sendMessage', { chat_id: chatId, text: chunk, parse_mode: parseMode });
    } catch (e) {
      // fallback: no parse_mode
      await telegramAPI('sendMessage', { chat_id: chatId, text: chunk });
    }
  }

// Proactive notification system
async function sendNotification(message, title = "Notification", priority = "normal") {
  const chatId = TELEGRAM_CHAT_ID();
  if (!chatId) {
    console.error("[Notification] No TELEGRAM_CHAT_ID configured");
    return false;
  }

  const timestamp = new Date().toISOString();
  const priorityEmoji = {
    "low": "🔹",
    "normal": "🔸",
    "high": "🔴",
    "critical": "🚨"
  }[priority] || "🔸";

  const formattedMessage = `
${priorityEmoji} **${title}**

${message}

_${timestamp}_
`;

  try {
    await sendMessage(formattedMessage, chatId);
    state.metrics.notifications = (state.metrics.notifications || 0) + 1;
    saveState();
    return true;
  } catch (error) {
    console.error("[Notification] Failed to send:", error.message);
    return false;
  }
}

// System monitoring notifications
async function sendSystemAlert(type, message, priority = "normal") {
  const alerts = {
    "disk": "💾 Disk Space Alert",
    "memory": "🧠 Memory Usage Alert",
    "cpu": "⚙️ CPU Usage Alert",
    "network": "🌐 Network Alert",
    "service": "🛠️ Service Alert"
  };

  const title = alerts[type] || "⚠️ System Alert";
  return await sendNotification(message, title, priority);
}

// Task completion notifications
async function sendTaskNotification(taskName, status, details = "") {
  const statusEmoji = {
    "completed": "✅",
    "failed": "❌",
    "in_progress": "🔄",
    "cancelled": "⏹️"
  }[status] || "ℹ️";

  const title = `${statusEmoji} Task: ${taskName}`;
  const message = details ? `${status.charAt(0).toUpperCase() + status.slice(1)}

${details}` : status.charAt(0).toUpperCase() + status.slice(1);
  
  return await sendNotification(message, title, status === "failed" ? "high" : "normal");
}

// Scheduled report notifications
async function sendReport(title, content, frequency = "daily") {
  const frequencyEmoji = {
    "hourly": "🕐",
    "daily": "📆",
    "weekly": "📅",
    "monthly": "🗓️"
  }[frequency] || "📊";

  const message = `
**Report Details:**
```
${content}
```
`;

  return await sendNotification(message, `${frequencyEmoji} ${title}`, "normal");
}

}

async function pingUser(message, force = false) {
  const now = Date.now();
  if (!force && now - state.lastPingTime < PING_COOLDOWN()) return false;
  state.lastPingTime = now;
  state.metrics.pings++;
  saveState();
  await sendMessage('🔔 **PING**\n\n' + message + '\n\n_' + new Date().toISOString() + '_');
  return true;
}

function ensureChatSession(chatId) {
  const key = String(chatId);
  const existing = state.sessionsByChat[key];
  const now = Date.now();
  if (existing && existing.sessionId && (now - (existing.lastActive || 0)) <= CLAUDE_SESSION_TIMEOUT_MS()) {
    existing.lastActive = now;
    return existing;
  }

  // Create / rotate session
  const sessionId = 'tg-' + key + '-' + now;
  const sess = { sessionId, createdAt: now, lastActive: now };
  state.sessionsByChat[key] = sess;
  return sess;
}

function buildSystemPrompt() {
  const filePrompt = loadSystemPrompt();
  const envSystem = CLAUDE_SESSION_SYSTEM();
  const combined = [envSystem, filePrompt].filter(Boolean).join('\n\n').trim();
  return combined || filePrompt || '';
}

function spawnWithTimeout(cmd, args, opts, timeoutMs) {
  return new Promise((resolve) => {
    const proc = spawn(cmd, args, opts);
    let stdout = '';
    let stderr = '';
    let killed = false;

    const timer = setTimeout(() => {
      killed = true;
      try {
        proc.kill('SIGKILL');
      } catch {}
    }, timeoutMs);

    proc.stdout && proc.stdout.on('data', (d) => (stdout += d.toString('utf-8')));
    proc.stderr && proc.stderr.on('data', (d) => (stderr += d.toString('utf-8')));

    proc.on('close', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, stdout, stderr, killed });
    });

    proc.on('error', (err) => {
      clearTimeout(timer);
      resolve({ code: 1, signal: null, stdout: '', stderr: String(err.message || err), killed: false });
    });
  });
}

async function callClaudeViaWrapper(chatId, userMessage) {
  const sess = ensureChatSession(chatId);
  const wrapperPath = CLAUDE_WRAPPER_PATH();
  const system = buildSystemPrompt();

  // Wrapper interface varies across versions. We try a couple of common patterns:
  // 1) stdin message, args: --session/--max-tokens/--timeout-ms/--system
  // 2) arg message: --message
  // We keep attempts small and deterministic.

  const attempts = [
    {
      args: [
        wrapperPath,
        '--session',
        sess.sessionId,
        '--max-tokens',
        String(CLAUDE_SESSION_MAX_TOKENS()),
        '--timeout-ms',
        String(CLAUDE_SESSION_TIMEOUT_MS()),
        ...(system ? ['--system', system] : []),
      ],
      viaStdin: true,
    },
    {
      args: [
        wrapperPath,
        '--session',
        sess.sessionId,
        '--max-tokens',
        String(CLAUDE_SESSION_MAX_TOKENS()),
        '--timeout-ms',
        String(CLAUDE_SESSION_TIMEOUT_MS()),
        ...(system ? ['--system', system] : []),
        '--message',
        userMessage,
      ],
      viaStdin: false,
    },
  ];

  let lastErr = null;
  for (const a of attempts) {
    const proc = spawn('python3', a.args, {
      cwd: '/root',
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, ...fileEnv },
    });

    if (a.viaStdin) {
      try {
        proc.stdin.write(userMessage);
        proc.stdin.end();
      } catch {}
    }

    const res = await new Promise((resolve) => {
      let out = '';
      let err = '';
      proc.stdout.on('data', (d) => (out += d.toString('utf-8')));
      proc.stderr.on('data', (d) => (err += d.toString('utf-8')));
      proc.on('close', (code) => resolve({ code, out, err }));
      proc.on('error', (e) => resolve({ code: 1, out: '', err: String(e.message || e) }));
    });

    if (res.code === 0 && res.out && res.out.trim()) {
      state.metrics.claudeCalls++;
      saveState();
      return res.out.trim();
    }

    lastErr = res.err || ('wrapper exited ' + res.code);
  }

  state.metrics.errors++;
  saveState();
  throw new Error('Claude wrapper failed: ' + String(lastErr || 'unknown error').slice(0, 400));
}

function extractRunBlocks(text) {
  const blocks = [];
  const s = String(text || '');

  // ```bash ...```
  const reFenced = /```bash\s*\n([\s\S]*?)```/gi;
  let m;
  while ((m = reFenced.exec(s)) !== null) {
    const body = (m[1] || '').trim();
    if (body) blocks.push(body);
    if (blocks.length >= 3) break;
  }

  if (blocks.length < 3) {
    // [RUN]...[/RUN]
    const reRun = /\[RUN\]([\s\S]*?)\[\/RUN\]/gi;
    while ((m = reRun.exec(s)) !== null) {
      const body = (m[1] || '').trim();
      if (body) blocks.push(body);
      if (blocks.length >= 3) break;
    }
  }

  return blocks.slice(0, 3);
}

function truncateMid(s, maxLen) {
  s = String(s || '');
  if (s.length <= maxLen) return s;
  const head = Math.floor(maxLen * 0.7);
  const tail = maxLen - head;
  return s.slice(0, head) + '\n…[truncated]…\n' + s.slice(s.length - tail);
}

async function runBashBlocks(blocks) {
  const results = [];
  for (const block of blocks.slice(0, 3)) {
    const res = await spawnWithTimeout('bash', ['-lc', block], { cwd: '/root' }, 120000);
    state.metrics.bashExecs++;

    const stdout = truncateMid(res.stdout, 3500);
    const stderr = truncateMid(res.stderr, 3500);
    const statusLine = res.killed
      ? '⏱️ timed out (killed)'
      : res.code === 0
        ? '✅ exit 0'
        : '❌ exit ' + res.code;

    results.push({ command: block, status: statusLine, stdout, stderr });
  }
  saveState();
  return results;
}

function stripRunBlocksFromReply(reply) {
  let s = String(reply || '');
  s = s.replace(/```bash\s*\n[\s\S]*?```/gi, '').trim();
  s = s.replace(/\[RUN\][\s\S]*?\[\/RUN\]/gi, '').trim();
  return s;
}

function formatExecResults(execResults) {
  if (!execResults || execResults.length === 0) return '';
  let out = '\n\n---\n**Command results**\n';
  for (const r of execResults) {
    out += '\n**' + r.status + '**\n';
    out += '```bash\n' + truncateMid(r.command, 1500) + '\n```\n';
    if (r.stdout && r.stdout.trim()) out += '```text\n' + r.stdout.trim() + '\n```\n';
    if (r.stderr && r.stderr.trim()) out += '```text\n' + r.stderr.trim() + '\n```\n';
  }
  return out.trimEnd();
}

async function callOllama(model, message) {
  const response = await httpRequest(OLLAMA_HOST() + '/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
  }, { model, messages: [{ role: 'user', content: message }], stream: false });
  state.metrics.ollamaCalls++;
  saveState();
  return response.data.message?.content || response.data.response || '';
}

async function callCodex(task) {
  return new Promise((resolve) => {
    const proc = spawn('codex', ['-q', task], { timeout: 180000, shell: true, cwd: '/root' });
    let output = '';
    let error = '';
    proc.stdout.on('data', (d) => (output += d));
    proc.stderr.on('data', (d) => (error += d));
    proc.on('close', (code) => {
      state.metrics.codexCalls++;
      saveState();
      resolve(code === 0 ? (output || 'Codex completed') : 'Codex error: ' + (error || output));
    });
    proc.on('error', (err) => resolve('Codex failed: ' + err.message));
  });
}

async function getProposals() {
  try {
    return (await httpRequest('http://127.0.0.1:8000/proposals', {}, null, 1)).data.proposals || [];
  } catch {
    return [];
  }
}

async function runRoundtable(topic, chatId) {
  await sendMessage('🔄 **Roundtable:** ' + topic + '\n\nGathering perspectives...', chatId);
  const agents = ['architect', 'security', 'reviewer'];
  for (const name of agents) {
    const agent = PRIME_AGENTS[name];
    try {
      const r = await callOllama(agent.model, 'Topic: "' + topic + '"\n\nYour perspective (under 500 chars):');
      await sendMessage('**' + name + ':**\n' + r.slice(0, 1000), chatId);
    } catch {
      await sendMessage('**' + name + ':** _(error)_', chatId);
    }
  }
  await pingUser('Roundtable complete: ' + topic.slice(0, 50));
  await sendMessage('✅ **Roundtable Complete**', chatId);
}

const commands = {
  async status(args, chatId) {
    const uptime = process.uptime();
    let ollamaStatus = '❌';
    let apiStatus = '❌';
    try {
      await httpRequest(OLLAMA_HOST() + '/api/tags', {}, null, 1);
      ollamaStatus = '✅';
    } catch {}
    try {
      await httpRequest('http://127.0.0.1:8000/proposals', {}, null, 1);
      apiStatus = '✅';
    } catch {}

    const killSwitch = fs.existsSync('/root/vps-runner/KILL') ? '🔴 Active' : '🟢 Inactive';
    const proposals = await getProposals();
    const pending = proposals.filter((p) => p.status === 'pending' || p.status === 'approved').length;

    await sendMessage(
      '📊 **Status**\n\n' +
        'Uptime: ' + Math.floor(uptime / 3600) + 'h ' + Math.floor((uptime % 3600) / 60) + 'm\n' +
        'Messages: ' + state.metrics.messagesProcessed + '\n' +
        'Claude(wrapper): ' + state.metrics.claudeCalls + ' | Ollama: ' + state.metrics.ollamaCalls +
        ' | Codex: ' + state.metrics.codexCalls + ' | Bash: ' + state.metrics.bashExecs + '\n\n' +
        'Ollama: ' + ollamaStatus + ' | API: ' + apiStatus + '\n' +
        'Kill Switch: ' + killSwitch + '\n' +
        'Pending: ' + pending,
      chatId
    );
  },

  async proposals(args, chatId) {
    const proposals = await getProposals();
    if (!proposals.length) {
      await sendMessage('No proposals.', chatId);
      return;
    }
    let text = '📋 **Proposals**\n';
    const grouped = {};
    for (const p of proposals) {
      if (!grouped[p.status]) grouped[p.status] = [];
      grouped[p.status].push(p);
    }
    for (const [status, list] of Object.entries(grouped)) {
      text += '\n**' + status + '** (' + list.length + '):\n';
      for (const p of list.slice(0, 5)) {
        text += '• `' + String(p.id || '').slice(0, 8) + '` ' + String(p.description || '').slice(0, 40) + '\n';
      }
    }
    await sendMessage(text, chatId);
  },

  async approve(args, chatId) {
    if (!args[0]) {
      await sendMessage('Usage: /approve <id>', chatId);
      return;
    }
    try {
      await httpRequest(
        'http://127.0.0.1:8000/proposals/approve',
        { method: 'POST', headers: { 'Content-Type': 'application/json' } },
        { proposal_id: args[0], reason: args.slice(1).join(' ') }
      );
      await sendMessage('✅ Approved', chatId);
    } catch (e) {
      await sendMessage('❌ ' + e.message, chatId);
    }
  },

  async reject(args, chatId) {
    if (!args[0]) {
      await sendMessage('Usage: /reject <id> [reason]', chatId);
      return;
    }
    try {
      await httpRequest(
        'http://127.0.0.1:8000/proposals/reject',
        { method: 'POST', headers: { 'Content-Type': 'application/json' } },
        { proposal_id: args[0], reason: args.slice(1).join(' ') }
      );
      await sendMessage('✅ Rejected', chatId);
    } catch (e) {
      await sendMessage('❌ ' + e.message, chatId);
    }
  },

  async roundtable(args, chatId) {
    if (!args.length) {
      await sendMessage('Usage: /roundtable <topic>', chatId);
      return;
    }
    await runRoundtable(args.join(' '), chatId);
  },

  async ollama(args, chatId) {
    if (args.length < 2) {
      await sendMessage('Usage: /ollama <agent> <message>\nAgents: ' + Object.keys(PRIME_AGENTS).join(', '), chatId);
      return;
    }
    const agent = PRIME_AGENTS[args[0].toLowerCase()];
    if (!agent) {
      await sendMessage('Unknown agent. Available: ' + Object.keys(PRIME_AGENTS).join(', '), chatId);
      return;
    }
    await sendMessage('🔄 Querying ' + args[0] + '...', chatId);
    try {
      await sendMessage('**' + args[0] + ':**\n' + (await callOllama(agent.model, args.slice(1).join(' '))), chatId);
    } catch (e) {
      await sendMessage('❌ ' + e.message, chatId);
    }
  },

  async codex(args, chatId) {
    if (!args.length) {
      await sendMessage('Usage: /codex <task>', chatId);
      return;
    }
    await sendMessage('🔄 Running Codex...', chatId);
    await sendMessage('**Codex:**\n' + String(await callCodex(args.join(' '))).slice(0, 3500), chatId);
  },

  async ping(args, chatId) {
    await pingUser(args.join(' ') || 'Manual ping', true);
  },

  async clear(args, chatId) {
    // Clear wrapper session for this chat + legacy history
    const key = String(chatId);
    delete state.sessionsByChat[key];
    state.conversationHistory = [];
    saveState();
    await sendMessage('✅ Cleared (session reset)', chatId);
  },

  async help(args, chatId) {
    await sendMessage(
      '**Commands**\n' +
        '/status /proposals /approve /reject /roundtable /ollama /codex /ping /clear /help\n\n' +
        'Or just chat — replies come from Claude CLI via wrapper.\n' +
        'If Claude needs to act, it may include a ```bash``` block which I\'ll run (bounded).',
      chatId
    );
  },
};

async function processMessage(message) {
  const chatId = message.chat.id;
  const text = message.text?.trim();
  if (!text) return;

  state.metrics.messagesProcessed++;
  saveState();

  if (text.startsWith('/')) {
    const [cmd, ...args] = text.slice(1).split(/\s+/);
    const handler = commands[cmd.toLowerCase()];
    if (handler) {
      try {
        await handler(args, chatId);
      } catch (e) {
        state.metrics.errors++;
        saveState();
        await sendMessage('❌ ' + e.message, chatId);
      }
    } else {
      await sendMessage('Unknown: /' + cmd + '\nTry /help', chatId);
    }
    return;
  }

  try {
    await telegramAPI('sendChatAction', { chat_id: chatId, action: 'typing' });

    const rawReply = await callClaudeViaWrapper(chatId, text);

    // Optional attention ping protocol
    if (rawReply.includes('[PING_NEEDED]')) {
      const m = rawReply.match(/\[PING_NEEDED\]\s*(.+?)(?:\[|$)/s);
      if (m) await pingUser('Claude requests attention: ' + m[1].trim());
    }

    const blocks = extractRunBlocks(rawReply);
    let execResults = [];
    if (blocks.length) {
      execResults = await runBashBlocks(blocks);
    }

    let reply = stripRunBlocksFromReply(rawReply);
    reply = reply.replace(/\[PING_NEEDED\][^\[]*/g, '').trim();

    const appended = formatExecResults(execResults);
    if (appended) reply = (reply ? reply + appended : appended);

    await sendMessage(reply || '(no output)', chatId);
  } catch (e) {
    state.metrics.errors++;
    saveState();
    await sendMessage('❌ ' + e.message, chatId);
  }
}

async function pollUpdates() {
  try {
    const response = await telegramAPI('getUpdates', {
      offset: state.lastUpdateId + 1,
      timeout: 30,
      allowed_updates: ['message'],
    });

    // 409 conflicts are handled inside telegramAPI; treat as empty result.
    const updates = (response && response.data && response.data.result) || [];

    if (state.pollFailureStreak > 0) {
      state.pollFailureStreak = 0;
      saveState();
    }

    for (const update of updates) {
      state.lastUpdateId = update.update_id;
      // persist offset after each poll item (prevents replays on crash)
      saveState();

      if (update.message) {
        await processMessage(update.message);
      }

      // persist after processing too
      saveState();
    }
  } catch (e) {
    state.pollFailureStreak++;
    state.metrics.errors++;
    console.error('[Poll] Error (' + state.pollFailureStreak + '):', e.message);
    saveState();
  }
}

async function main() {
  console.log('🤖 Telegram Claude Bot starting...');
  loadState();

  if (!TELEGRAM_TOKEN() || TELEGRAM_TOKEN() === 'your_bot_token_here') {
    console.error('❌ TELEGRAM_BOT_TOKEN not set');
    process.exit(1);
  }

  console.log('✅ Config: wrapper=' + CLAUDE_WRAPPER_PATH() + ', ollama=' + OLLAMA_HOST());

  try {
    const me = await telegramAPI('getMe');
    console.log('✅ Bot: @' + me.data.result.username);
  } catch (e) {
    console.error('❌ Telegram failed:', e.message);
    process.exit(1);
  }

  console.log('🚀 Running...\n');
  while (true) {
    await pollUpdates();
    await sleep(100);
  }
}

main().catch((e) => {
  console.error('Fatal:', e);
  process.exit(1);
});
