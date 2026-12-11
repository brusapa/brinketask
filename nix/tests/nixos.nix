# End-to-end test of the NixOS module: BrinkeTask with a local PostgreSQL database behind an
# nginx reverse proxy that terminates TLS with a self-signed certificate.
{
  self,
  testers,
  runCommand,
  openssl,
}:

let
  domain = "brinketask.test";
  # Not a secret: only proves that variables from environmentFile reach the service.
  envMarker = "BRINKETASK_TEST_MARKER=from-environment-file";

  # Generated at build time; only ever used inside the test VM.
  tlsCert = runCommand "brinketask-test-cert" { nativeBuildInputs = [ openssl ]; } ''
    mkdir -p $out
    openssl req -x509 -newkey rsa:2048 -nodes -days 3650 \
      -subj "/CN=${domain}" -addext "subjectAltName=DNS:${domain}" \
      -keyout $out/key.pem -out $out/cert.pem
  '';
in
testers.runNixOSTest {
  name = "brinketask";

  nodes.machine =
    { pkgs, ... }:
    {
      imports = [ self.nixosModules.default ];

      services.brinketask = {
        enable = true;
        publicUrl = "https://${domain}";
        database.createLocally = true;
        settings.BRINKETASK_LOG_LEVEL = "debug";
        environmentFile = "/run/secrets/brinketask.env";
      };

      # A root-owned, owner-read-only environment file created at boot, as a secrets manager
      # (sops-nix, agenix) would do. systemd reads it before dropping privileges.
      systemd.tmpfiles.settings."10-brinketask-test"."/run/secrets/brinketask.env".f = {
        user = "root";
        group = "root";
        mode = "0400";
        argument = "${envMarker}";
      };

      services.nginx = {
        enable = true;
        recommendedProxySettings = true;
        recommendedTlsSettings = true;
        virtualHosts.${domain} = {
          forceSSL = true;
          sslCertificate = "${tlsCert}/cert.pem";
          sslCertificateKey = "${tlsCert}/key.pem";
          locations."/".proxyPass = "http://127.0.0.1:8080";
        };
      };

      networking.hosts."127.0.0.1" = [ domain ];
      security.pki.certificateFiles = [ "${tlsCert}/cert.pem" ];
      environment.systemPackages = [ pkgs.curl ];
    };

  testScript = ''
    import json

    machine.start()
    machine.wait_for_unit("postgresql.target")
    machine.wait_for_unit("brinketask.service")
    machine.wait_for_open_port(8080)
    machine.wait_for_unit("nginx.service")
    machine.wait_for_open_port(443)

    base = "https://${domain}"

    with subtest("liveness through the HTTPS proxy"):
        body = json.loads(machine.succeed(f"curl --fail --silent {base}/livez"))
        assert body == {"status": "ok"}, body

    with subtest("health (database) through the HTTPS proxy"):
        body = json.loads(machine.succeed(f"curl --fail --silent {base}/healthz"))
        assert body["status"] == "ok", body

    with subtest("API and SPA through the HTTPS proxy"):
        meta = json.loads(machine.succeed(f"curl --fail --silent {base}/api/v1/meta"))
        assert meta["name"] == "BrinkeTask", meta
        machine.succeed(f"curl --fail --silent {base}/ | grep -q '<title>BrinkeTask</title>'")
        machine.succeed(f"curl --fail --silent {base}/some/client/route | grep -q '<div id=\"root\">'")

    with subtest("baseline migration applied"):
        machine.succeed(
            "sudo -u postgres psql -d brinketask -tAc "
            "'SELECT count(*) FROM drizzle.__drizzle_migrations' | grep -qx 1"
        )

    with subtest("service is hardened and not exposed"):
        machine.succeed("systemctl show brinketask -p DynamicUser | grep -qx DynamicUser=yes")
        machine.succeed("systemctl show brinketask -p NoNewPrivileges | grep -qx NoNewPrivileges=yes")
        machine.succeed("systemctl show brinketask -p ProtectSystem | grep -qx ProtectSystem=strict")
        machine.succeed("ss -ltnH 'sport = :8080' | grep -q '127.0.0.1:8080'")

    with subtest("environmentFile is loaded into the service environment"):
        machine.succeed("stat -c '%U:%G %a' /run/secrets/brinketask.env | grep -qx 'root:root 400'")
        machine.succeed(
            "tr '\\0' '\\n' < /proc/$(systemctl show -p MainPID --value brinketask)/environ"
            " | grep -qx '${envMarker}'"
        )

    with subtest("health reports 503 when the database is unreachable"):
        psql = "sudo -u postgres psql -v ON_ERROR_STOP=1 -tAc"
        machine.succeed(
            f"{psql} 'ALTER DATABASE brinketask ALLOW_CONNECTIONS false'",
            f"{psql} \"SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'brinketask'\"",
        )
        machine.wait_until_succeeds(
            f"test \"$(curl --silent --output /dev/null --write-out '%{{http_code}}' {base}/healthz)\" = 503",
            timeout=60,
        )
        body = json.loads(machine.succeed(f"curl --silent {base}/healthz"))
        assert body["checks"]["database"]["status"] == "error", body
        # Only a stable code reaches clients; the driver error stays in the journal.
        assert body["checks"]["database"]["error"] in ("database_unreachable", "timeout"), body
        machine.succeed("journalctl -u brinketask.service | grep -q 'health check failed'")
        machine.succeed(f"curl --fail --silent {base}/livez")
        machine.succeed(f"{psql} 'ALTER DATABASE brinketask ALLOW_CONNECTIONS true'")
        machine.wait_until_succeeds(f"curl --fail --silent {base}/healthz", timeout=60)

    with subtest("graceful restart"):
        machine.systemctl("restart brinketask.service")
        machine.wait_for_unit("brinketask.service")
        machine.wait_until_succeeds(f"curl --fail --silent {base}/healthz", timeout=60)
        machine.succeed("journalctl -u brinketask.service | grep -q 'shutdown complete'")
  '';
}
