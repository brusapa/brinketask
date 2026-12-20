"""Extract named fenced code blocks from docs/deployment.md for the deployment-guide VM test.

Usage: extract-guide-blocks.py <deployment.md> <outdir>

Each block is selected by a unique marker line that must appear in exactly one fenced block of the
guide, so a reworded or removed command fails the build instead of silently drifting away from
what the VM test executes.
"""

import pathlib
import re
import sys

# name -> substring that must occur in exactly one ```-fenced block
SELECTORS = {
    "vapid-node.sh": "const e = c.createECDH",
    "vapid-openssl.sh": "openssl ecparam -name prime256v1",
    "nixos-dump.sh": "sudo -u postgres pg_dump -Fc",
    "nixos-restore.sh": "sudo -u postgres pg_restore -d brinketask",
    "nixos-restore-sql.sh": "zcat \"$DUMP\"",
    "nixos-secrets-setup.sh": "install -d -m 0700 /var/lib/brinketask-secrets",
    "offsite-setup.sh": "ssh-keygen -t ed25519",
    "nixos-backup-config.nix": "services.postgresqlBackup = {",
    "compose-backup.sh": "BRINKETASK_COMPOSE_DIR:?",
    "compose-backup.service": "ExecStart=/usr/local/bin/brinketask-backup.sh",
    "compose-backup.timer": "OnCalendar=",
    "compose-dump.sh": "docker compose exec -T db pg_dump",
    "compose-restore.sh": "docker compose exec -T db pg_restore -U brinketask",
}

text = pathlib.Path(sys.argv[1]).read_text(encoding="utf-8")
out = pathlib.Path(sys.argv[2])
out.mkdir(parents=True, exist_ok=True)

blocks = re.findall(r"^[ ]*```[a-z]*\n(.*?)^[ ]*```$", text, flags=re.S | re.M)
for name, marker in SELECTORS.items():
    hits = [b for b in blocks if marker in b]
    if len(hits) != 1:
        sys.exit(f"{name}: expected exactly one block containing {marker!r}, found {len(hits)}")
    # Fenced blocks inside list items are indented; undo the indentation.
    lines = hits[0].splitlines()
    indent = min((len(l) - len(l.lstrip()) for l in lines if l.strip()), default=0)
    (out / name).write_text("\n".join(l[indent:] for l in lines) + "\n", encoding="utf-8")
