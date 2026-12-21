# Deployment-guide rehearsal: boots the NixOS example from docs/deployment.md (section 4) as
# literally as possible and runs the guide's own backup and restore commands against it.
#
# - The `services.brinketask` / `services.nginx` / `services.postgresqlBackup` blocks below are
#   copies of the guide's examples. Only what cannot work inside an offline VM is overridden in the
#   separate "test overrides" module: ACME is replaced by a self-signed certificate, the OIDC issuer
#   `id.example.com` is a static discovery stub, and sops-nix is replaced by a stub that creates the
#   same root-owned 0400 files under /run/secrets.
# - The VAPID key pair is produced by the exact Node.js command from the guide (extracted from
#   docs/deployment.md at build time, see extract-guide-blocks.py); the OpenSSL variant is executed
#   in the VM and cross-checked against Node.js.
# - The dump and restore procedures are extracted from the guide too, so the test fails when a
#   documented command stops working.
{
  self,
  brinketask,
  lib,
  testers,
  runCommand,
  writeText,
  openssl,
  openssh,
  python3,
  nodejs-slim_24,
}:

let
  domain = "tasks.example.com";
  idpDomain = "id.example.com";
  issuer = "https://${idpDomain}";
  migrationCount = builtins.length (
    builtins.filter (name: lib.hasSuffix ".sql" name) (
      builtins.attrNames (builtins.readDir ../../apps/server/drizzle)
    )
  );

  # Fenced code blocks of docs/deployment.md, one file per block (build fails if one disappears).
  guideBlocks =
    runCommand "deployment-guide-blocks"
      {
        nativeBuildInputs = [ python3 ];
      }
      ''
        python3 -I ${./extract-guide-blocks.py} --self-test
        python3 -I ${./extract-guide-blocks.py} ${../../docs/deployment.md} $out
      '';

  # The guide's own VAPID command, executed at build time to obtain a throwaway key pair.
  vapidKeys =
    runCommand "deployment-guide-vapid-keys"
      {
        nativeBuildInputs = [ nodejs-slim_24 ];
      }
      ''
        sh ${guideBlocks}/vapid-node.sh > $out
      '';
  vapidPublicKey = lib.removePrefix "BRINKETASK_VAPID_PUBLIC_KEY=" (
    lib.head (
      builtins.filter (lib.hasPrefix "BRINKETASK_VAPID_PUBLIC_KEY=") (
        lib.splitString "\n" (builtins.readFile vapidKeys)
      )
    )
  );
  vapidPrivateKey = lib.removePrefix "BRINKETASK_VAPID_PRIVATE_KEY=" (
    lib.head (
      builtins.filter (lib.hasPrefix "BRINKETASK_VAPID_PRIVATE_KEY=") (
        lib.splitString "\n" (builtins.readFile vapidKeys)
      )
    )
  );

  tlsCert = runCommand "deployment-guide-test-cert" { nativeBuildInputs = [ openssl ]; } ''
    mkdir -p $out
    openssl req -x509 -newkey rsa:2048 -nodes -days 3650 \
      -subj "/CN=${domain}" -addext "subjectAltName=DNS:${domain},DNS:${idpDomain}" \
      -keyout $out/key.pem -out $out/cert.pem
  '';

  # Stand-in for `docker` / `podman` in the Compose blocks: logs every call and, like the real
  # `compose exec -T`, forwards (here: drains) stdin, recording where it came from and how many
  # bytes it held. A restore block that lets `exec -T` read its own script therefore loses lines.
  dockerStub = writeText "docker-stub" ''
    #!/usr/bin/env bash
    set -euo pipefail
    entry="$*"
    if [[ " $* " == *" exec -T "* ]]; then
      source=$(readlink "/proc/$$/fd/0" || echo unknown)
      bytes=$(wc -c | tr -d ' ')
      entry+=" [stdin=$source bytes=$bytes]"
    fi
    printf '%s\n' "$entry" >> "''${DOCKER_STUB_LOG:?}"
    if [[ " $* " == *" pg_dump "* ]]; then
      printf 'PGDMP stub archive\n'
    fi
  '';

  # SSH host key of the "backup host" node, so the guide's `programs.ssh.knownHosts` entry can be
  # pinned statically. Throwaway key, only used inside the test VMs.
  backupHostKey =
    runCommand "deployment-guide-backup-host-key" { nativeBuildInputs = [ openssh ]; }
      ''
        mkdir -p $out
        ssh-keygen -q -t ed25519 -N "" -C backup-host -f $out/host_key
      '';

  discovery = builtins.toJSON {
    inherit issuer;
    authorization_endpoint = "${issuer}/authorize";
    token_endpoint = "${issuer}/api/oidc/token";
    userinfo_endpoint = "${issuer}/api/oidc/userinfo";
    jwks_uri = "${issuer}/.well-known/jwks.json";
    response_types_supported = [ "code" ];
    subject_types_supported = [ "public" ];
    id_token_signing_alg_values_supported = [ "RS256" ];
    code_challenge_methods_supported = [ "S256" ];
  };

  # Throwaway values for the sops-nix stand-in; never reach the journal (asserted below).
  testSecrets = {
    "brinketask/oidc_client_secret" = "guide-rehearsal-oidc-client-secret";
    "brinketask/vapid_private_key" = vapidPrivateKey;
  };
in
testers.runNixOSTest {
  name = "brinketask-guide";

  nodes.machine =
    {
      pkgs,
      lib,
      nodes,
      ...
    }:
    {
      imports = [
        self.nixosModules.default

        # ---- Test stand-in for sops-nix: declares `sops.secrets.<name>` and creates the files ----
        {
          options.sops.secrets = lib.mkOption {
            type = lib.types.attrsOf (lib.types.submodule { });
            default = { };
          };
          config.systemd.services.fake-sops = {
            wantedBy = [ "multi-user.target" ];
            before = [ "brinketask.service" ];
            serviceConfig = {
              Type = "oneshot";
              RemainAfterExit = true;
            };
            script = ''
              umask 077
              mkdir -p -m 0700 /run/secrets/brinketask
              ${lib.concatStrings (
                lib.mapAttrsToList (name: value: ''
                  printf '%s' ${lib.escapeShellArg value} > /run/secrets/${name}
                  chmod 0400 /run/secrets/${name}
                '') testSecrets
              )}
            '';
          };
          config.systemd.services.brinketask = {
            after = [ "fake-sops.service" ];
            requires = [ "fake-sops.service" ];
          };
        }

        # ---- Copy of the guide's example (docs/deployment.md, section 4) ----
        {
          # Example sops-nix secret declarations (encrypted in your own NixOS config repo;
          # agenix works the same way via config.age.secrets.<name>.path).
          sops.secrets."brinketask/oidc_client_secret" = { };
          sops.secrets."brinketask/vapid_private_key" = { };

          # Required by `enableACME` below (use your own address):
          security.acme = {
            acceptTerms = true;
            defaults.email = "admin@example.com";
          };

          services.brinketask = {
            enable = true;
            host = "127.0.0.1";
            port = 8080;
            openFirewall = false;
            publicUrl = "https://tasks.example.com";

            database.createLocally = true;

            settings = {
              BRINKETASK_LOG_LEVEL = "info";
              BRINKETASK_OIDC_ISSUER = "https://id.example.com";
              BRINKETASK_OIDC_CLIENT_ID = "brinketask";
              BRINKETASK_OIDC_ALLOWED_GROUP = "brinketask";
              BRINKETASK_DEFAULT_TIME_ZONE = "Europe/Madrid";
              BRINKETASK_OIDC_CLIENT_SECRET_FILE = "/run/secrets/brinketask/oidc_client_secret";
              BRINKETASK_TRUST_PROXY = "127.0.0.1";
            };

            push = {
              # Replace with the public key printed by the generator command (value only):
              vapidPublicKey = "<your-base64url-vapid-public-key>";
              vapidSubject = "mailto:admin@example.com";
              vapidPrivateKeyFile = "/run/secrets/brinketask/vapid_private_key";
            };
          };

          services.nginx = {
            enable = true;
            recommendedProxySettings = true;
            recommendedTlsSettings = true;
            virtualHosts."tasks.example.com" = {
              enableACME = true;
              forceSSL = true;
              extraConfig = ''
                add_header Strict-Transport-Security "max-age=31536000" always;
              '';
              locations."/".proxyPass = "http://127.0.0.1:8080";
            };
          };

          networking.firewall.allowedTCPPorts = [
            80
            443
          ];
        }

        # ---- Test overrides: the only deviations from the guide ----
        {
          # Placeholder replaced by the key generated with the guide's command.
          services.brinketask.push.vapidPublicKey = lib.mkForce vapidPublicKey;

          # No ACME in an offline VM: use a self-signed certificate that the VM trusts.
          services.nginx.virtualHosts.${domain} = {
            enableACME = lib.mkForce false;
            sslCertificate = "${tlsCert}/cert.pem";
            sslCertificateKey = "${tlsCert}/key.pem";
          };
          security.pki.certificateFiles = [ "${tlsCert}/cert.pem" ];
          # Node.js ships its own CA bundle; make it trust the self-signed identity provider stub.
          services.brinketask.settings.NODE_EXTRA_CA_CERTS = "/etc/ssl/certs/ca-certificates.crt";

          # Static OIDC discovery document standing in for Pocket ID at id.example.com.
          services.nginx.virtualHosts.${idpDomain} = {
            forceSSL = true;
            sslCertificate = "${tlsCert}/cert.pem";
            sslCertificateKey = "${tlsCert}/key.pem";
            locations."= /.well-known/openid-configuration".extraConfig = ''
              default_type application/json;
              return 200 '${discovery}';
            '';
          };
          networking.hosts."127.0.0.1" = [
            domain
            idpDomain
          ];

          environment.systemPackages = [
            pkgs.curl
            pkgs.openssl
            pkgs.nodejs-slim_24
            pkgs.rsync
          ];
        }

        # ---- The guide's "Automated backups" example for NixOS, imported verbatim ----
        (import "${guideBlocks}/nixos-backup-config.nix")

        {
          # Pin the backup host's key instead of the guide's placeholder, and resolve its name.
          programs.ssh.knownHosts."backup.example.com".publicKey = lib.mkForce (
            lib.removeSuffix "\n" (builtins.readFile "${backupHostKey}/host_key.pub")
          );
          networking.hosts.${nodes.backup.networking.primaryIPAddress} = [ "backup.example.com" ];
        }
      ];

      system.stateVersion = "26.11";
    };

  # Stand-in for the remote machine that receives the off-host copy.
  nodes.backup =
    { pkgs, ... }:
    {
      system.activationScripts.deploymentGuideHostKey = ''
        install -D -m 0600 ${backupHostKey}/host_key /etc/ssh/ssh_host_ed25519_key
        install -m 0644 ${backupHostKey}/host_key.pub /etc/ssh/ssh_host_ed25519_key.pub
      '';
      services.openssh = {
        enable = true;
        settings.PasswordAuthentication = false;
      };
      users.users.backup = {
        isNormalUser = true;
        home = "/srv/backup-home";
        createHome = true;
      };
      environment.systemPackages = [ pkgs.rsync ];
    };

  testScript = ''
    import json
    import pathlib

    blocks = pathlib.Path("${guideBlocks}")
    base = "https://${domain}"


    def stage_guide_block(name):
        """Copy a command block extracted from docs/deployment.md into the VM."""
        machine.copy_from_host(str(blocks / name), f"/tmp/{name}")


    def run_guide_block(name):
        stage_guide_block(name)
        return machine.succeed(f"bash /tmp/{name}")


    def psql(sql, db="brinketask"):
        return machine.succeed(f"sudo -u postgres psql -d {db} -v ON_ERROR_STOP=1 -tAc \"{sql}\"").strip()


    machine.start()
    machine.wait_for_unit("postgresql.target")
    machine.wait_for_unit("brinketask.service")
    machine.wait_for_unit("nginx.service")
    machine.wait_for_open_port(443)
    machine.wait_for_open_port(8080)

    with subtest("/livez directly and /healthz through nginx, as the guide's checklist says"):
        assert json.loads(machine.succeed("curl --fail --silent http://127.0.0.1:8080/livez")) == {"status": "ok"}
        assert json.loads(machine.succeed(f"curl --fail --silent {base}/livez")) == {"status": "ok"}
        machine.wait_until_succeeds(
            f"curl --fail --silent {base}/healthz | grep -q '\"scheduler\":{{\"status\":\"ok\"'", timeout=60
        )
        body = json.loads(machine.succeed(f"curl --fail --silent {base}/healthz"))
        assert body["status"] == "ok" and body["checks"]["database"]["status"] == "ok", body
        meta = json.loads(machine.succeed(f"curl --fail --silent {base}/api/v1/meta"))
        assert meta["version"] == "${brinketask.version}", meta

    with subtest("PostgreSQL major version and migrations"):
        assert psql("SHOW server_version_num", "postgres").startswith("18"), "expected PostgreSQL 18"
        assert psql("SELECT count(*) FROM drizzle.__drizzle_migrations") == "${toString migrationCount}"

    with subtest("both VAPID generation commands from the guide produce a matching, valid key pair"):
        node_out = run_guide_block("vapid-node.sh")
        ossl_out = run_guide_block("vapid-openssl.sh")
        for out in (node_out, ossl_out):
            kv = dict(line.split("=", 1) for line in out.strip().splitlines())
            assert set(kv) == {"BRINKETASK_VAPID_PUBLIC_KEY", "BRINKETASK_VAPID_PRIVATE_KEY"}, out
            # Same rules as apps/server/src/config.ts: exactly 32 decoded bytes, canonical unpadded
            # base64url; the public key must belong to the private key.
            check = (
                "const c=require('node:crypto');"
                f"const priv='{kv['BRINKETASK_VAPID_PRIVATE_KEY']}';const pub='{kv['BRINKETASK_VAPID_PUBLIC_KEY']}';"
                "const raw=Buffer.from(priv,'base64url');"
                "if(raw.length!==32||raw.toString('base64url')!==priv)process.exit(2);"
                "const e=c.createECDH('prime256v1');e.setPrivateKey(raw);"
                "process.exit(e.getPublicKey().toString('base64url')===pub?0:1)"
            )
            machine.succeed(f"node -e \"{check}\"")

    with subtest("secrets are root-owned 0400 and the service reads them through LoadCredential"):
        for f in ("oidc_client_secret", "vapid_private_key"):
            machine.succeed(f"stat -c '%U:%G %a' /run/secrets/brinketask/{f} | grep -qx 'root:root 400'")
        machine.succeed(
            "tr '\\0' '\\n' < /proc/$(systemctl show -p MainPID --value brinketask)/environ"
            " | grep -qx 'BRINKETASK_VAPID_PRIVATE_KEY_FILE=/run/credentials/brinketask.service/vapid-private-key'"
        )

    with subtest("sample data survives the guide's manual dump and restore (custom format)"):
        user = "018f0000-0000-7000-8000-000000000001"
        lst = "018f0000-0000-7000-8000-000000000002"
        psql(
            f"INSERT INTO users (id, oidc_issuer, oidc_subject, time_zone) VALUES ('{user}', '${issuer}', 'sub-1', 'Europe/Madrid');"
            f"INSERT INTO lists (id, owner_id, name, sort_key) VALUES ('{lst}', '{user}', 'Rehearsal list', 'a0');"
            f"INSERT INTO tasks (id, list_id, created_by, title, sort_key) VALUES ('018f0000-0000-7000-8000-000000000003', '{lst}', '{user}', 'task before dump', 'a0')"
        )
        run_guide_block("offsite-setup.sh")  # also proves the documented ssh-keygen commands work
        stage_guide_block("nixos-dump.sh")
        machine.succeed("cd /root && bash /tmp/nixos-dump.sh")
        dump = machine.succeed("ls /root/brinketask-*.dump").strip()
        machine.succeed(f"stat -c '%U %a' {dump} | grep -qx 'root 600'")  # the guide's (umask 077; ...)
        psql(f"INSERT INTO tasks (id, list_id, created_by, title, sort_key) VALUES ('018f0000-0000-7000-8000-000000000004', '{lst}', '{user}', 'task after dump', 'a1')")
        assert psql("SELECT count(*) FROM tasks") == "2"
        stage_guide_block("nixos-restore.sh")
        machine.succeed(f"sed -i 's|brinketask-YYYYMMDDTHHMMSSZ.dump|{dump}|' /tmp/nixos-restore.sh")
        machine.succeed("cd /root && bash /tmp/nixos-restore.sh")
        machine.fail("systemctl is-active brinketask.service")  # the procedure leaves the app stopped
        assert psql("SELECT title FROM tasks") == "task before dump"
        assert psql("SELECT tableowner FROM pg_tables WHERE tablename = 'tasks'") == "brinketask"
        machine.succeed("systemctl start brinketask.service")
        machine.wait_until_succeeds(f"curl --fail --silent {base}/healthz", timeout=60)
        assert psql("SELECT count(*) FROM drizzle.__drizzle_migrations") == "${toString migrationCount}"

    with subtest("secret-file commands for hosts without sops-nix/agenix, read through LoadCredential"):
        stage_guide_block("nixos-secrets-setup.sh")
        machine.succeed(
            "sed -i -e 's|<your-oidc-client-secret>|plain-secret-value|' "
            "-e 's|<your-vapid-private-key>|plain-vapid-value|' /tmp/nixos-secrets-setup.sh"
        )
        machine.succeed("bash /tmp/nixos-secrets-setup.sh")
        for f, expected in (("oidc_client_secret", "plain-secret-value"), ("vapid_private_key", "plain-vapid-value")):
            machine.succeed(f"stat -c '%U:%G %a' /var/lib/brinketask-secrets/{f} | grep -qx 'root:root 400'")
            out = machine.succeed(
                "systemd-run --wait --pipe --quiet -p DynamicUser=yes -p PrivateUsers=yes "
                f"-p LoadCredential=c:/var/lib/brinketask-secrets/{f} "
                "/bin/sh -c 'read -r v < \"$CREDENTIALS_DIRECTORY/c\"; echo \"$v\"'"
            )
            assert out.strip() == expected, out

    with subtest("Compose backup script and systemd units from the guide are well-formed"):
        for name in ("compose-backup.sh", "compose-backup.service", "compose-backup.timer"):
            stage_guide_block(name)
        machine.succeed("bash -n /tmp/compose-backup.sh && chmod 0755 /tmp/compose-backup.sh")
        machine.succeed(
            "sed -e 's|/usr/local/bin/brinketask-backup.sh|/tmp/compose-backup.sh|' "
            "-e '/^After=/d' -e '/^Requires=/d' /tmp/compose-backup.service > /tmp/brinketask-backup.service"
        )
        machine.succeed("cp /tmp/compose-backup.timer /tmp/brinketask-backup.timer")
        machine.succeed("systemd-analyze verify /tmp/brinketask-backup.service /tmp/brinketask-backup.timer")
        machine.succeed("systemd-analyze calendar '*-*-* 03:30:00' | grep -q 'Next elapse'")

    with subtest("Compose backup script, dump and restore blocks run every step (stub docker)"):
        for name in ("compose-dump.sh", "compose-restore.sh"):
            stage_guide_block(name)
            machine.succeed(f"bash -n /tmp/{name}")
        machine.copy_from_host("${dockerStub}", "/tmp/stub-bin/docker")
        machine.succeed("chmod 0755 /tmp/stub-bin/docker && mkdir -p /tmp/compose /tmp/caller")
        stub_env = "PATH=/tmp/stub-bin:$PATH DOCKER_STUB_LOG"
        stub_size = len("PGDMP stub archive\n")

        # Backup script: relative BRINKETASK_BACKUP_DIR resolves against the caller's directory.
        machine.succeed(
            f"cd /tmp/caller && {stub_env}=/tmp/backup.log BRINKETASK_COMPOSE_DIR=/tmp/compose "
            "BRINKETASK_BACKUP_DIR=rel-backups bash /tmp/compose-backup.sh < /dev/null"
        )
        out = machine.succeed("ls /tmp/caller/rel-backups/").split()
        assert len(out) == 1 and out[0].startswith("brinketask-") and out[0].endswith(".dump"), out
        machine.succeed(f"stat -c '%a' /tmp/caller/rel-backups/{out[0]} | grep -qx 600")
        calls = machine.succeed("cat /tmp/backup.log").splitlines()
        assert calls == [
            "compose exec -T db pg_dump -U brinketask -Fc --no-owner --no-acl brinketask [stdin=/dev/null bytes=0]",
            f"compose exec -T db pg_restore --file=- [stdin=/tmp/caller/rel-backups/{out[0]}.tmp bytes={stub_size}]",
        ], calls

        # Manual dump block.
        machine.succeed(f"cd /tmp/compose && {stub_env}=/tmp/dump.log bash /tmp/compose-dump.sh < /dev/null")
        cdump = machine.succeed("ls /tmp/compose/brinketask-*.dump").strip()
        machine.succeed(f"stat -c '%a' {cdump} | grep -qx 600")

        # Restore block: every step must run, and no `exec -T` call without input may read stdin.
        machine.succeed(f"sed -i 's|brinketask-YYYYMMDDTHHMMSSZ.dump|{cdump}|' /tmp/compose-restore.sh")
        machine.succeed(f"cd /tmp/compose && {stub_env}=/tmp/restore.log bash /tmp/compose-restore.sh")
        calls = machine.succeed("cat /tmp/restore.log").splitlines()
        counts = (
            "SELECT count(*) AS users FROM users; SELECT count(*) AS tasks FROM tasks; "
            "SELECT count(*) AS migrations FROM drizzle.__drizzle_migrations;"
        )
        assert calls == [
            "compose stop app",
            f"compose exec -T db pg_restore --file=- [stdin={cdump} bytes={stub_size}]",
            "compose exec -T db psql -U brinketask -d postgres -v ON_ERROR_STOP=1 "
            "-c DROP DATABASE IF EXISTS brinketask; -c CREATE DATABASE brinketask OWNER brinketask; "
            "[stdin=/dev/null bytes=0]",
            "compose exec -T db pg_restore -U brinketask -d brinketask --no-owner --no-acl "
            f"--role=brinketask --exit-on-error [stdin={cdump} bytes={stub_size}]",
            f"compose exec -T db psql -U brinketask -d brinketask -v ON_ERROR_STOP=1 -c {counts} "
            "[stdin=/dev/null bytes=0]",
        ], calls

        # Negative control: without `{ ... }` and `< /dev/null` (the original gap), the stub really
        # swallows the rest of the script, so the restore never runs while the block exits 0.
        machine.succeed(
            "sed -e '/^{$/d' -e '/^}$/d' -e 's| < /dev/null$||' /tmp/compose-restore.sh > /tmp/compose-restore-broken.sh"
        )
        machine.succeed(f"cd /tmp/compose && {stub_env}=/tmp/broken.log bash /tmp/compose-restore-broken.sh")
        calls = machine.succeed("cat /tmp/broken.log").splitlines()
        assert len(calls) == 3 and "DROP DATABASE" in calls[2] and "bytes=0" not in calls[2], calls

    with subtest("automated backup writes a dump and copies it off-host"):
        backup.wait_for_unit("sshd.service")
        pub = machine.succeed("cat /var/lib/brinketask-offsite/id_ed25519.pub").strip()
        backup.succeed(
            "install -d -m 0700 -o backup /srv/backup-home/.ssh && "
            f"echo '{pub}' > /srv/backup-home/.ssh/authorized_keys && "
            "chown backup /srv/backup-home/.ssh/authorized_keys && chmod 0600 /srv/backup-home/.ssh/authorized_keys"
        )
        machine.succeed("systemctl list-timers postgresqlBackup-brinketask.timer --all | grep -q postgresqlBackup-brinketask")
        machine.succeed("systemctl start postgresqlBackup-brinketask.service")
        machine.succeed("stat -c '%U %a' /var/backup/postgresql/brinketask.sql.gz | grep -qx 'postgres 600'")
        machine.succeed("gzip -t /var/backup/postgresql/brinketask.sql.gz")
        backup.wait_until_succeeds("ls /srv/backup-home/brinketask-*.sql.gz", timeout=60)
        copied = backup.succeed("ls /srv/backup-home/brinketask-*.sql.gz").strip()
        backup.succeed(f"stat -c '%U %a' {copied} | grep -qx 'backup 600'")
        backup.succeed(f"zcat {copied} > /tmp/copied.sql && grep -q 'task before dump' /tmp/copied.sql")
        # Fetch the copy back as an operator would for disaster recovery: root-owned, mode 0600, in a
        # directory the postgres user cannot read.
        machine.succeed(
            "install -d -m 0700 /root/offsite-restore && "
            "rsync -e 'ssh -i /var/lib/brinketask-offsite/id_ed25519 -o BatchMode=yes' "
            f"backup@backup.example.com:{copied.rsplit('/', 1)[1]} /root/offsite-restore/"
        )
        offsite_dump = machine.succeed("ls /root/offsite-restore/brinketask-*.sql.gz").strip()
        machine.succeed(f"stat -c '%U %a' {offsite_dump} | grep -qx 'root 600'")
        machine.fail(f"sudo -u postgres test -r {offsite_dump}")

    with subtest("restore from the plain SQL dump after data loss (local and off-host copy)"):
        stage_guide_block("nixos-restore-sql.sh")
        machine.succeed(
            "sed 's|/var/backup/postgresql/brinketask.sql.gz|" + offsite_dump + "|' "
            "/tmp/nixos-restore-sql.sh > /tmp/nixos-restore-sql-offsite.sh"
        )
        for script in ("nixos-restore-sql.sh", "nixos-restore-sql-offsite.sh"):
            psql("DELETE FROM tasks")
            assert psql("SELECT count(*) FROM tasks") == "0"
            machine.succeed(f"bash /tmp/{script}")
            machine.fail("systemctl is-active brinketask.service")
            assert psql("SELECT title FROM tasks") == "task before dump"
            assert psql("SELECT tableowner FROM pg_tables WHERE tablename = 'tasks'") == "brinketask"
            machine.succeed("systemctl start brinketask.service")
            machine.wait_until_succeeds(f"curl --fail --silent {base}/healthz", timeout=60)
            assert psql("SELECT count(*) FROM drizzle.__drizzle_migrations") == "${toString migrationCount}"

    with subtest("no secret reaches the journal"):
        # Positive control first, so an empty or unreadable journal cannot pass vacuously.
        machine.succeed("journalctl -u brinketask.service --output=cat | grep -qF 'database migrations up to date'")
        machine.fail("journalctl -u brinketask.service --output=cat | grep -qF 'guide-rehearsal-oidc-client-secret'")
        machine.fail("journalctl -u brinketask.service --output=cat | grep -qF '${vapidPrivateKey}'")
  '';
}
