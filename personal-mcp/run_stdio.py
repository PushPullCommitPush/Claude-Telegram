#!/usr/bin/env /root/telegram-claude-bot/personal-mcp/venv/bin/python
import sys
import os
os.chdir('/root/telegram-claude-bot/personal-mcp')
sys.path.insert(0, '/root/telegram-claude-bot/personal-mcp')

from server import app

if __name__ == '__main__':
    app.run(transport='stdio')
