"""Check the Git index, not the developer's untracked files, before publishing."""
from pathlib import Path
import re
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
SKIP = {"scripts/check_public.py"}
BANNED_NAMES = {".env", "auth.json", "networkplan.json", "id_ed25519", "id_rsa", "known_hosts",
                "initial-password.txt", "boards.json", "config.yaml", "script.original.js"}
BANNED_DIRECTORIES = {"backups", "release", "dist", ".local", "profiles", "node_modules", ".venv",
                      "logs", "__pycache__", "userdata", ".ssh", "credentials"}
BANNED_EXTENSIONS = {".sqlite", ".sqlite3", ".db", ".p12", ".mobileprovision", ".pem", ".zip", ".gz",
                     ".exe", ".log", ".pyc", ".dmg", ".key", ".dylib", ".so"}
CHECKS = {
    "local path": rb"/Users/[^/\s]+/|/private/var/folders/|[A-Z]:\\Users\\",
    "private key": rb"-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----",
    "token": rb"(?:gh[pousr]_[a-zA-Z0-9]{25,}|github_pat_[a-zA-Z0-9_]{30,}|sk-[a-zA-Z0-9_-]{32,})",
    "embedded credentials": rb"https?://[^/\s:@]+:[^/\s]+@",
    "provider import": rb"(?:vmess|vless|ss|trojan|hysteria2)://[A-Za-z0-9/_+=-]{16,}",
    "local data": rb"SQLite format 3\x00",
    "LAN host": rb"(?<![.\d])192\.168\.\d{1,3}\.(?!0(?:/|\b))\d{1,3}(?!\d)",
}
def git(*args):
    return subprocess.check_output(["git",*args],cwd=ROOT)


def main():
    failures=[]
    paths=git("ls-files","-z").decode().split("\0")
    deliberate_invalid_inputs = {
        "macos/NetworkScopeTests.swift": b"https://name:password@example.org",
        "gateway/backend/test_subscriptions.py": b"https://user:pass@example.com/x",
    }
    for name in filter(None,paths):
        p=Path(name)
        if name in SKIP:
            continue
        if (p.name.lower() in BANNED_NAMES or p.suffix.lower() in BANNED_EXTENSIONS or
                set(p.parts)&BANNED_DIRECTORIES or p.name.startswith(".env.") or (ROOT/p).is_symlink()):
            failures.append((name,"unexpected artifact"))
            continue
        data=git("show",":"+name)
        if name in deliberate_invalid_inputs:
            data=data.replace(deliberate_invalid_inputs[name],b"")
        for label,pattern in CHECKS.items():
            if re.search(pattern,data):
                failures.append((name,label))
    for path,reason in failures:
        print(f"Review {path} ({reason})",file=sys.stderr)
    if failures:
        raise SystemExit(1)
    print(f"{len(paths)-1} staged files checked. Review screenshots and release assets separately.")


if __name__=="__main__":
    main()
