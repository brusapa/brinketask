"""Extract named fenced code blocks from docs/deployment.md for the deployment-guide VM test.

Usage: extract-guide-blocks.py <deployment.md> <outdir>
       extract-guide-blocks.py --self-test

Each block is selected by a unique marker line that must appear in exactly one fenced block of the
guide, so a reworded or removed command fails the build instead of silently drifting away from
what the VM test executes.
"""

import pathlib
import re
import sys
import textwrap

# name -> substring that must occur in exactly one ```-fenced block
SELECTORS = {
    "vapid-node.sh": "const e = c.createECDH",
    "vapid-openssl.sh": "openssl ecparam -name prime256v1",
    "nixos-dump.sh": "sudo -u postgres pg_dump -Fc",
    "nixos-restore.sh": "sudo -u postgres pg_restore -d brinketask",
    "nixos-restore-sql.sh": "sudo zcat \"$DUMP\"",
    "nixos-secrets-setup.sh": "install -d -m 0700 /var/lib/brinketask-secrets",
    "offsite-setup.sh": "ssh-keygen -t ed25519",
    "nixos-backup-config.nix": "services.postgresqlBackup = {",
    "compose-backup.sh": "BRINKETASK_COMPOSE_DIR:?",
    "compose-backup.service": "ExecStart=/usr/local/bin/brinketask-backup.sh",
    "compose-backup.timer": "OnCalendar=",
    "compose-dump.sh": "docker compose exec -T db pg_dump",
    "compose-restore.sh": "docker compose exec -T db pg_restore -U brinketask",
}

# CommonMark-style backtick fences: an opening fence of 3+ backticks (optionally indented, e.g.
# inside list items) with an info string that contains no backtick, closed by a fence of at least
# the same length followed only by whitespace.
OPEN_FENCE = re.compile(r"^( *)(`{3,})([^`]*)$")
CLOSE_FENCE = re.compile(r"^ *(`{3,})\s*$")


def fenced_blocks(text):
    """Return the dedented contents of every backtick-fenced block, in document order."""
    blocks = []
    fence_len = None  # length of the currently open fence, None outside a block
    body = []
    for lineno, line in enumerate(text.splitlines(), start=1):
        if fence_len is None:
            match = OPEN_FENCE.match(line)
            if match:
                fence_len, body, start = len(match.group(2)), [], lineno
            continue
        match = CLOSE_FENCE.match(line)
        if match and len(match.group(1)) >= fence_len:
            blocks.append(textwrap.dedent("\n".join(body) + "\n"))
            fence_len = None
        else:
            body.append(line)
    if fence_len is not None:
        raise ValueError(f"unterminated fenced block opened on line {start}")
    return blocks


def self_test():
    doc = "\n".join(
        [
            "prose",
            "```sh-session ",  # hyphenated info string, trailing whitespace
            "echo a",
            "```  ",  # closing fence with trailing whitespace
            "prose with ``` inline",
            "1. item",
            "   ```Caddyfile",  # indented, uppercase info string
            "   example.com {",
            "     reverse_proxy app:8080",
            "   }",
            "   ```",
            "````md",  # longer fence containing a shorter one
            "```sh",
            "inner",
            "```",
            "````",
            "```",  # no info string
            "",
            "echo b",
            "```",
        ]
    )
    expected = [
        "echo a\n",
        "example.com {\n  reverse_proxy app:8080\n}\n",
        "```sh\ninner\n```\n",
        "\necho b\n",
    ]
    got = fenced_blocks(doc)
    assert got == expected, got
    try:
        fenced_blocks("```sh\nnever closed\n``\n")
    except ValueError:
        pass
    else:
        raise AssertionError("unterminated block was not rejected")


def main():
    if sys.argv[1:] == ["--self-test"]:
        self_test()
        return
    text = pathlib.Path(sys.argv[1]).read_text(encoding="utf-8")
    out = pathlib.Path(sys.argv[2])
    out.mkdir(parents=True, exist_ok=True)
    blocks = fenced_blocks(text)
    for name, marker in SELECTORS.items():
        hits = [b for b in blocks if marker in b]
        if len(hits) != 1:
            sys.exit(f"{name}: expected exactly one block containing {marker!r}, found {len(hits)}")
        (out / name).write_text(hits[0], encoding="utf-8")


if __name__ == "__main__":
    main()
