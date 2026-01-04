# Telegram Claude Bot

Telegram bot that proxies chat to Claude CLI on a VPS, with persistent memory, command execution, and an autonomous AI news scanner.

## Architecture

```
/root/telegram-claude-bot/     (canonical runtime)
/root/Telegram-Claude/         (source repo)
/root/claude-memory/           (session storage + wrapper)
```

## Files

- `bot.js` — Node.js bot (polls Telegram, sends/receives messages, executes fenced ```bash``` blocks, calls Claude CLI wrapper, Ollama, Codex helpers).
- `system-prompt.md` — System prompt for the Claude session.
- `scanner/` — Autonomous AI news scanner (see below).

### Memory Wrapper (in `/root/claude-memory/`)
- `wrapper.py` — Python wrapper that maintains per-session memory for Claude CLI.
- `memory.py` — SQLite-backed session store used by the wrapper.

## Requirements

- Node 18+
- Python 3.8+
- Claude CLI installed and logged in (`claude login`), available at `/usr/bin/claude` or set `CLAUDE_CLI_PATH`.
- Telegram bot token & chat id.

## Quick Setup (VPS)

1. Place files under `/root/telegram-claude-bot/` (bot.js, system-prompt.md, scanner/).
2. Place wrapper files under `/root/claude-memory/` (wrapper.py, memory.py), and create `/root/claude-memory/data/`.
3. Create env file `/root/.telegram-env`:
   ```
   TELEGRAM_BOT_TOKEN=xxxxx
   TELEGRAM_CHAT_ID=123456789
   CLAUDE_WRAPPER_PATH=/root/claude-memory/wrapper.py
   CLAUDE_SESSION_MAX_TOKENS=12000
   CLAUDE_SESSION_TIMEOUT_MS=180000
   CLAUDE_SESSION_SYSTEM=   # optional extra system prompt
   OLLAMA_HOST=http://localhost:11434
   ```
4. Ensure directories for Claude CLI add-dirs exist:
   ```bash
   mkdir -p /root/.claude/bridge /root/.claude/sessions
   ```

## Systemd Services

### Bot Service (`/etc/systemd/system/telegram-claude-bot.service`)
```ini
[Unit]
Description=Telegram Claude Bot
After=network-online.target

[Service]
WorkingDirectory=/root/telegram-claude-bot
ExecStart=/usr/bin/node /root/telegram-claude-bot/bot.js
Restart=always
RestartSec=2
StandardOutput=append:/root/telegram-claude-bot/bot.log
StandardError=append:/root/telegram-claude-bot/bot.log

[Install]
WantedBy=multi-user.target
```

### Scanner Timer (`/etc/systemd/system/telegram-claude-scanner.timer`)
```ini
[Unit]
Description=Run AI News Scanner every 4 hours

[Timer]
OnBootSec=5min
OnUnitActiveSec=4h
Persistent=true

[Install]
WantedBy=timers.target
```

### Scanner Service (`/etc/systemd/system/telegram-claude-scanner.service`)
```ini
[Unit]
Description=Telegram Claude AI News Scanner
After=network.target

[Service]
Type=oneshot
WorkingDirectory=/root/telegram-claude-bot/scanner
ExecStart=/usr/bin/node /root/telegram-claude-bot/scanner/daemon.js

[Install]
WantedBy=multi-user.target
```

Enable with:
```bash
systemctl daemon-reload
systemctl enable --now telegram-claude-bot
systemctl enable --now telegram-claude-scanner.timer
```

## Scanner

Autonomous AI news scanner that:
- Fetches from high-quality sources (ArXiv, HuggingFace, GitHub releases, Simon Willison)
- Filters for AGI/autonomous systems relevance
- Reviews items via Ollama
- Sends proactive proposals to Telegram
- Requires user approval before any action

**Files:**
- `scanner/sources.js` — Fetchers for each news source
- `scanner/daemon.js` — Orchestrates scanning, review, and notification
- `scanner/seen.json` — Deduplication state (gitignored, created at runtime)
- `scanner/pending-proposal.json` — Current proposal for bot context (gitignored)

**Sources:**
| Source | What | Filter |
|--------|------|--------|
| ArXiv | Papers | autonomous, agent, LLM, self-improving |
| HuggingFace | Models | agent, reasoning, code tags |
| GitHub | Releases | AutoGPT, LangChain, AutoGen, CrewAI, Ollama |
| Simon Willison | Blog | AI/LLM keywords |

## Commands

Bot supports slash commands:
- `/status` — System status
- `/ollama <agent> <message>` — Query Ollama agents
- `/codex <message>` — Query Codex
- `/ping` — Ping notification
- `/clear` — Clear session
- `/help` — Show help

Non-command messages go to Claude via the wrapper; the bot executes up to 3 fenced ```bash``` blocks in replies (120s timeout, output truncated).

## Session Memory

- Sessions use stable IDs per chat: `tg-{chatId}`
- History persists in SQLite: `/root/claude-memory/data/sessions.db`
- System prompt loaded fresh on every call
- Scanner proposals injected into context when user replies

## Logs

- Bot: `/root/telegram-claude-bot/bot.log`
- Scanner: `journalctl -u telegram-claude-scanner.service`
