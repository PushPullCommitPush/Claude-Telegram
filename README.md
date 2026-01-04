# Telegram Claude Bot

A Telegram bot that interfaces with Claude CLI, featuring persistent chat memory and an autonomous AI news scanner.

## Architecture

```
/root/telegram-claude-bot/     (canonical runtime)
/root/Telegram-Claude/         (source repo)
/root/claude-memory/           (session storage + wrapper)
```

## Components

### bot.js
Main Telegram bot with:
- Natural chat via Claude CLI wrapper (persistent sessions)
- Slash commands: `/status`, `/ollama`, `/codex`, `/ping`, `/clear`, `/help`
- Bash execution from Claude's responses
- Telegram resilience (chunking, markdown fallback, rate limit handling)

### scanner/
Autonomous AI news scanner that:
- Fetches from high-quality sources (ArXiv, HuggingFace, GitHub releases, Simon Willison)
- Filters for AGI/autonomous systems relevance
- Reviews items via Ollama
- Sends proactive proposals to Telegram
- Requires user approval before any action

**Files:**
- `sources.js` - Fetchers for each news source
- `daemon.js` - Orchestrates scanning, review, and notification
- `seen.json` - Deduplication state (gitignored)
- `pending-proposal.json` - Current proposal for bot context (gitignored)

### system-prompt.md
Identity and rules for the Telegram Claude instance.

## Setup

### Environment
Create `/root/.telegram-env`:
```
TELEGRAM_BOT_TOKEN=<your-token>
TELEGRAM_CHAT_ID=<your-chat-id>
CLAUDE_WRAPPER_PATH=/root/claude-memory/wrapper.py
```

### Systemd Services

**Bot service** (`/etc/systemd/system/telegram-claude-bot.service`):
```ini
[Unit]
Description=Telegram Claude Bot
After=network.target

[Service]
Type=simple
WorkingDirectory=/root/telegram-claude-bot
ExecStart=/usr/bin/node /root/telegram-claude-bot/bot.js
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
```

**Scanner timer** (`/etc/systemd/system/telegram-claude-scanner.timer`):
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

### Deploy
```bash
# Copy source to runtime
cp bot.js system-prompt.md /root/telegram-claude-bot/
cp -r scanner /root/telegram-claude-bot/

# Restart services
systemctl restart telegram-claude-bot
systemctl enable --now telegram-claude-scanner.timer
```

## Commands

```bash
# Bot status
systemctl status telegram-claude-bot
tail -f /root/telegram-claude-bot/bot.log

# Scanner
node /root/telegram-claude-bot/scanner/daemon.js  # Manual run
systemctl list-timers telegram-claude-scanner.timer
journalctl -u telegram-claude-scanner.service -f
```

## Session Memory

Chat history persists in SQLite:
- Location: `/root/claude-memory/data/sessions.db`
- Session ID per chat: `tg-{chatId}` (stable, not timestamped)
- System prompt loaded fresh each call

## Scanner Sources

| Source | What | Filter |
|--------|------|--------|
| ArXiv | Papers | autonomous, agent, LLM, self-improving |
| HuggingFace | Models | agent, reasoning, code tags |
| GitHub | Releases | AutoGPT, LangChain, AutoGen, CrewAI, Ollama |
| Simon Willison | Blog | AI/LLM keywords |

## Flow

```
User message → bot.js
            → check pending proposal (scanner context)
            → wrapper.py --session tg-{chatId} --system <prompt>
            → Claude CLI
            → response (may include bash blocks)
            → execute bash if present
            → reply to Telegram

Scanner (every 4h) → fetch sources
                   → filter new items
                   → Ollama review
                   → if interesting → save proposal + notify Telegram
                   → user replies → bot includes proposal context
```
