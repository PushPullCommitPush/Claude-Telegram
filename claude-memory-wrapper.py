"""
Claude CLI wrapper with session memory.
Builds a prompt from stored chat history and sends it to Claude CLI.
History is trimmed by an approximate token budget (characters/4).
"""
from __future__ import annotations
import argparse
import json
import os
import subprocess
import sys
from datetime import datetime, timezone
from typing import Optional
from memory import SessionStore, get_store
CLAUDE_PATH = os.environ.get("CLAUDE_CLI_PATH", "/usr/bin/claude")
DEFAULT_MAX_TOKENS = int(os.environ.get("CLAUDE_TOKEN_BUDGET", "12000"))
DEFAULT_TIMEOUT_MS = int(os.environ.get("CLAUDE_TIMEOUT_MS", "180000"))
DEFAULT_MODEL = os.environ.get("CLAUDE_SESSION_MODEL", "claude-cli")
DEFAULT_SYSTEM = os.environ.get("CLAUDE_SYSTEM_PROMPT", "")
def estimate_tokens(text: str) -> int:
    if not text:
        return 0
    return max(1, len(text) // 4)
def format_history(messages: list[dict]) -> str:
    lines = []
    for msg in messages:
        role = msg.get("role", "user")
        label = "User" if role == "user" else "Assistant"
        content = msg.get("content", "")
        lines.append(f"{label}: {content}")
    return "\n\n".join(lines)
def build_prompt(history: list[dict], user_prompt: str, system_prompt: str) -> str:
    parts = []
    if system_prompt:
        parts.append(f"System: {system_prompt}")
    if history:
        parts.append(format_history(history))
    parts.append(f"User: {user_prompt}\nAssistant:")
    return "\n\n".join(parts).strip()
def trim_history(messages: list[dict], user_prompt: str, system_prompt: str, max_tokens: int) -> list[dict]:
    if max_tokens <= 0:
        return messages
    history = list(messages)
    prompt = build_prompt(history, user_prompt, system_prompt)
    while history and estimate_tokens(prompt) > max_tokens:
        history = history[1:]
        prompt = build_prompt(history, user_prompt, system_prompt)
    return history
def run_claude(prompt: str, timeout_ms: int) -> str:
    try:
        result = subprocess.run(
            [
                CLAUDE_PATH,
                "-p",
                prompt,
                "--output-format",
                "text",
                "--permission-mode",
                "acceptEdits",
                "--add-dir",
                "/root",
            ],
            capture_output=True,
            text=True,
            timeout=max(1, timeout_ms // 1000),
        )
    except subprocess.TimeoutExpired:
        return "(timeout)"
    if result.returncode != 0:
        err = result.stderr.strip() or result.stdout.strip()
        return err or "(error)"
    return result.stdout.strip() or "(no output)"
def resolve_session(store: SessionStore, session: str, model: str) -> str:
    existing = store.get(session)
    if existing:
        return session
    sessions = store.search(session, limit=1)
    if sessions and sessions[0]["name"] == session:
        return sessions[0]["id"]
    return store.create(name=session, model=model)
def get_session_info(session: str) -> Optional[dict]:
    store = get_store()
    existing = store.get(session)
    if existing:
        return existing
    sessions = store.search(session, limit=1)
    if sessions:
        return store.get(sessions[0]["id"])
    return None
def clear_session(session: str, model: str) -> bool:
    store = get_store()
    info = get_session_info(session)
    if not info:
        store.create(name=session, model=model)
        return True
    store.delete(info["id"])
    store.create(name=info["name"], model=info.get("model") or model)
    return True
def chat(prompt: str, session: str, max_tokens: int, timeout_ms: int, system_prompt: str) -> str:
    store = get_store()
    session_id = resolve_session(store, session, DEFAULT_MODEL)
    messages = store.load(session_id)
    history = trim_history(messages, prompt, system_prompt, max_tokens)
    assembled = build_prompt(history, prompt, system_prompt)
    response = run_claude(assembled, timeout_ms)
    if response not in ("(timeout)", "(error)"):
        store.append(session_id, "user", prompt)
        store.append(session_id, "assistant", response)
    return response
def main() -> None:
    parser = argparse.ArgumentParser(description="Claude CLI session wrapper")
    parser.add_argument("--session", required=True)
    parser.add_argument("--prompt", default="-")
    parser.add_argument("--max-tokens", type=int, default=DEFAULT_MAX_TOKENS)
    parser.add_argument("--timeout-ms", type=int, default=DEFAULT_TIMEOUT_MS)
    parser.add_argument("--reset", action="store_true")
    parser.add_argument("--info", action="store_true")
    parser.add_argument("--system", default=DEFAULT_SYSTEM)
    args = parser.parse_args()
    if args.reset:
        clear_session(args.session, DEFAULT_MODEL)
        print("ok")
        return
    if args.info:
        info = get_session_info(args.session) or {}
        print(json.dumps(info, indent=2))
        return
    prompt = args.prompt
    if prompt == "-" or prompt == "":
        prompt = sys.stdin.read().strip()
    response = chat(
        prompt=prompt,
        session=args.session,
        max_tokens=args.max_tokens,
        timeout_ms=args.timeout_ms,
        system_prompt=args.system,
    )
    print(response)
if __name__ == "__main__":
    main()