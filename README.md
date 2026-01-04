# Telegram Claude Bot

Minimal Telegram bot that proxies chat to the Claude CLI on a VPS, with optional command execution and Ollama helpers.

## Files
- `bot.js` — Node.js bot (polls Telegram, sends/receives messages, executes fenced ```bash``` blocks, calls Claude CLI wrapper, Ollama, Codex helpers).
- `system-prompt.md` — System prompt for the Claude session.
- `claude-memory-wrapper.py` — Python wrapper that maintains per-session memory for Claude CLI.
- `claude-memory.py` — SQLite-backed session store used by the wrapper.

## Requirements
- Node 18+
- Python 3.8+
- Claude CLI installed and logged in (`claude login`), available at `/usr/bin/claude` or set `CLAUDE_CLI_PATH`.
- Telegram bot token & chat id.

## Quick setup (VPS example)
1. Place files under `/root/telegram-claude-bot/` (bot.js, system-prompt.md).
2. Place wrapper files under `/root/claude-memory/` (claude-memory-wrapper.py -> `wrapper.py`, claude-memory.py -> `memory.py`), and create `/root/claude-memory/data/`.
3. Create `.env` file `/root/.telegram-env`:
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
5. Systemd service (optional): `/etc/systemd/system/telegram-claude-bot.service`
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
   Then `systemctl daemon-reload && systemctl enable --now telegram-claude-bot`.

## Notes
- Bot supports slash commands: `/status /proposals /approve /reject /roundtable /ollama /codex /ping /clear /help`.
- Non-command messages go to Claude via the wrapper; the bot executes up to 3 fenced ```bash``` blocks in replies (120s timeout, output truncated).
- Wrapper allows `/root` via `--add-dir /root`; adjust if you need tighter scope.
- State persists in `state.json` (per-chat sessions) and `claude-memory/data/sessions.db`.
- Logs: `/root/telegram-claude-bot/bot.log` when using systemd service.
