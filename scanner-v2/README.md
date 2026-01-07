# Scanner v2

Local scanner with memory + Claude curation + daily batching.

## Requirements
- `sqlite3` CLI installed (VPS): `apt install sqlite3`

## Run (manual)
```bash
cd /root/telegram-claude-bot/scanner-v2
node scanner.js
```

## systemd templates
Files are provided under `scanner-v2/systemd/`:
- `scanner-v2.service`
- `scanner-v2.timer`

The template sets:
```
SCANNER_V2_STATE_DIR=/var/lib/telegram-claude-bot/scanner-v2
```

## Environment
- `SCANNER_V2_STATE_DIR` (default: `scanner-v2/data`)
- `SCANNER_V2_DB_PATH` (default: `${STATE_DIR}/memory.db`)
- `SCANNER_V2_PENDING_PATH` (default: `${STATE_DIR}/pending.json`)
- `SCANNER_TELEGRAM_BOT_TOKEN` (fallback: `TELEGRAM_BOT_TOKEN`)
- `SCANNER_TELEGRAM_CHAT_ID` (fallback: `TELEGRAM_CHAT_ID`)
- `SCANNER_MAX_DAILY` (default: 2)
- `SCANNER_MIN_SCORE` (default: 8)
- `SCANNER_MAX_PREFILTER` (default: 25)
- `SCANNER_MAX_CURATION` (default: 12)
- `SCANNER_MAX_DAYS` (default: 30)
- `SCANNER_CLAUDE_WRAPPER_PATH` (default: `/root/claude-memory/wrapper.py`)
- `SCANNER_CLAUDE_SESSION` (default: `scanner-v2`)
- `SCANNER_CLAUDE_MAX_TOKENS` (default: 6000)
- `SCANNER_CLAUDE_TIMEOUT_MS` (default: 180000)

## Notes
- Uses the existing Claude wrapper for curation.
- Writes `pending.json` for the bot to detect approvals.
- Uses sqlite3 CLI (no npm deps).
