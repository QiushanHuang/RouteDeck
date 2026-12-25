"""Create an initial authentication record interactively, never replace one."""
import argparse
import getpass
import json
import os
from pathlib import Path
import sys
from security import password_record


def create_record(path: Path, password: str, confirmation: str):
    if not 8 <= len(password) <= 128 or password != confirmation:
        raise ValueError("Passwords must match and contain 8–128 characters.")
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    data = json.dumps(password_record(password)).encode()
    with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb") as stream:
        stream.write(data)
        stream.flush()
        os.fsync(stream.fileno())


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("file", type=Path)
    args = parser.parse_args()
    if not sys.stdin.isatty():
        parser.error("Run from an interactive terminal.")
    try:
        create_record(args.file, getpass.getpass("New password: "), getpass.getpass("Repeat password: "))
    except (ValueError, OSError) as error:
        parser.error(str(error))
