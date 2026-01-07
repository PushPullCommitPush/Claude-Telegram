// Scanner v2 Claude curation
const fs = require('fs');
const { spawn } = require('child_process');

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

function spawnWithTimeout(cmd, args, input, timeoutMs, env) {
  return new Promise((resolve) => {
    const proc = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'], env });
    let stdout = '';
    let stderr = '';
    let killed = false;

    const timer = setTimeout(() => {
      killed = true;
      try {
        proc.kill('SIGKILL');
      } catch {}
    }, timeoutMs);

    proc.stdout.on('data', (d) => (stdout += d.toString()));
    proc.stderr.on('data', (d) => (stderr += d.toString()));

    proc.on('close', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, stdout, stderr, killed });
    });

    proc.on('error', (err) => {
      clearTimeout(timer);
      resolve({ code: 1, signal: null, stdout: '', stderr: String(err), killed: false });
    });

    if (input) proc.stdin.write(input);
    proc.stdin.end();
  });
}

function extractJson(text) {
  const t = String(text || '');
  const firstBrace = t.indexOf('{');
  const firstBracket = t.indexOf('[');
  let start = -1;
  if (firstBrace === -1) start = firstBracket;
  else if (firstBracket === -1) start = firstBrace;
  else start = Math.min(firstBrace, firstBracket);
  if (start === -1) return null;

  const lastBrace = t.lastIndexOf('}');
  const lastBracket = t.lastIndexOf(']');
  let end = Math.max(lastBrace, lastBracket);
  if (end === -1 || end <= start) return null;
  const slice = t.slice(start, end + 1).trim();
  try {
    return JSON.parse(slice);
  } catch {
    return null;
  }
}

function buildPrompt({ items, context, interests, accepted, rejected }) {
  const contextLines = Object.entries(context || {})
    .map(([k, v]) => `- ${k}: ${v}`)
    .join('\n');
  const interestsLine = (interests || []).map((i) => `${i.keyword}(${i.weight})`).join(', ');
  const acceptedLines = (accepted || []).map((i) => `- ${i.title} (${i.url})`).join('\n');
  const rejectedLines = (rejected || []).map((i) => `- ${i.title} (${i.url})`).join('\n');

  const itemLines = items
    .map((item) => {
      return [
        `ID: ${item.id}`,
        `Source: ${item.source}`,
        `Title: ${item.title}`,
        `Summary: ${item.summary}`,
        `URL: ${item.url}`,
        item.points ? `Points: ${item.points}` : null,
        item.likes ? `Likes: ${item.likes}` : null,
        item.downloads ? `Downloads: ${item.downloads}` : null,
        item.date ? `Date: ${item.date}` : null,
      ]
        .filter(Boolean)
        .join('\n');
    })
    .join('\n\n');

  return `You are a curation engine for Cole. Evaluate items for relevance and actionability.

Return STRICT JSON ONLY in this shape:
{
  "picks": [
    {
      "id": "<ID from input>",
      "score": 1-10,
      "actionable": true|false,
      "summary": "short why",
      "action": "one concrete action you could take",
      "reason": "brief reasoning"
    }
  ]
}

Only include items you would score >= 7. Score 8+ means sendable.

Context:
${contextLines || '- (none)'}

Interests (weighted): ${interestsLine || 'none'}

Recently accepted:
${acceptedLines || '- (none)'}

Recently rejected:
${rejectedLines || '- (none)'}

Items:
${itemLines}
`;
}

async function curateItems({ items, context, interests, accepted, rejected, config = {} }) {
  const fileEnv = loadEnvFile();
  const wrapperPath =
    config.wrapperPath ||
    process.env.SCANNER_CLAUDE_WRAPPER_PATH ||
    process.env.CLAUDE_WRAPPER_PATH ||
    '/root/claude-memory/wrapper.py';

  const session = config.session || process.env.SCANNER_CLAUDE_SESSION || 'scanner-v2';
  const maxTokens = Number(config.maxTokens || process.env.SCANNER_CLAUDE_MAX_TOKENS || 6000);
  const timeoutMs = Number(config.timeoutMs || process.env.SCANNER_CLAUDE_TIMEOUT_MS || 180000);
  const system =
    config.system ||
    process.env.SCANNER_CLAUDE_SYSTEM ||
    'You are a strict JSON emitter. Output JSON only, no markdown, no prose.';

  const prompt = buildPrompt({ items, context, interests, accepted, rejected });

  const args = [
    wrapperPath,
    '--session',
    session,
    '--max-tokens',
    String(maxTokens),
    '--timeout-ms',
    String(timeoutMs),
    '--system',
    system,
    '--prompt',
    '-',
  ];

  const res = await spawnWithTimeout('python3', args, prompt, timeoutMs, { ...process.env, ...fileEnv });
  if (res.killed) {
    throw new Error('Claude curation timeout');
  }
  if (res.code !== 0) {
    throw new Error(res.stderr.trim() || 'Claude curation failed');
  }

  const parsed = extractJson(res.stdout);
  if (!parsed) return [];
  if (Array.isArray(parsed)) return parsed;
  if (parsed.picks && Array.isArray(parsed.picks)) return parsed.picks;
  return [];
}

module.exports = {
  curateItems,
  buildPrompt,
};
