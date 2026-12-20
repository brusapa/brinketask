# End-to-end test of the NixOS module: BrinkeTask with a local PostgreSQL database behind an
# nginx reverse proxy that terminates TLS with a self-signed certificate. nginx also serves a
# static OIDC discovery document so the test can check that /auth/login redirects to the
# configured identity provider (the login itself is covered by the integration and e2e tests).
{
  self,
  brinketask,
  testers,
  runCommand,
  openssl,
}:

let
  domain = "brinketask.test";
  idpDomain = "idp.brinketask.test";
  issuer = "https://${idpDomain}";
  # Not a secret: only proves that variables from environmentFile reach the service.
  envMarker = "BRINKETASK_TEST_MARKER=from-environment-file";
  # Throwaway client secret, only used inside the test VM; must never reach the journal.
  clientSecret = "nixos-test-client-secret";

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

  # Generated at build time; only ever used inside the test VM.
  tlsCert = runCommand "brinketask-test-cert" { nativeBuildInputs = [ openssl ]; } ''
    mkdir -p $out
    openssl req -x509 -newkey rsa:2048 -nodes -days 3650 \
      -subj "/CN=${domain}" -addext "subjectAltName=DNS:${domain},DNS:${idpDomain}" \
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
        settings = {
          BRINKETASK_LOG_LEVEL = "debug";
          BRINKETASK_OIDC_ISSUER = issuer;
          BRINKETASK_OIDC_CLIENT_ID = "brinketask";
          # Exercises the *_FILE variant loaded via systemd LoadCredential from a root-owned 0400 file.
          BRINKETASK_OIDC_CLIENT_SECRET_FILE = "/run/secrets/brinketask-oidc-client-secret";
          BRINKETASK_TRUST_PROXY = "127.0.0.1";
          # Node.js uses its own CA bundle; make it trust the test certificate as well.
          NODE_EXTRA_CA_CERTS = "/etc/ssl/certs/ca-certificates.crt";
        };
        push = {
          vapidSubject = "mailto:admin@${domain}";
          vapidPrivateKeyFile = "/run/secrets/brinketask-vapid-private-key";
        };
        environmentFile = "/run/secrets/brinketask.env";
      };

      # Generate a fresh P-256 VAPID key pair at VM boot (runtime, never in the Nix store) and
      # write both secrets as root:root 0400 inside a root-only /run/secrets directory, mimicking
      # sops-nix / agenix. systemd loads the private key via LoadCredential and the env file via
      # EnvironmentFile before dropping privileges into DynamicUser + PrivateUsers.
      systemd.services.brinketask-test-secrets = {
        description = "Generate runtime test secrets for BrinkeTask VM test";
        wantedBy = [ "multi-user.target" ];
        before = [ "brinketask.service" ];
        serviceConfig = {
          Type = "oneshot";
          RemainAfterExit = true;
        };
        script = ''
          ${pkgs.nodejs-slim_24}/bin/node -e '
            const crypto = require("node:crypto");
            const fs = require("node:fs");
            const ecdh = crypto.createECDH("prime256v1");
            ecdh.generateKeys();
            const rawPriv = ecdh.getPrivateKey();
            const priv = rawPriv.length < 32
              ? Buffer.concat([Buffer.alloc(32 - rawPriv.length), rawPriv])
              : rawPriv;
            const pubB64 = ecdh.getPublicKey().toString("base64url");
            const privB64 = priv.toString("base64url");
            fs.mkdirSync("/run/secrets", { recursive: true, mode: 0o700 });
            fs.chmodSync("/run/secrets", 0o700);
            fs.writeFileSync("/run/secrets/brinketask-vapid-private-key", privB64 + "\n", { mode: 0o400 });
            fs.chmodSync("/run/secrets/brinketask-vapid-private-key", 0o400);
            fs.writeFileSync("/run/secrets/brinketask-oidc-client-secret", "${clientSecret}\n", { mode: 0o400 });
            fs.chmodSync("/run/secrets/brinketask-oidc-client-secret", 0o400);
            fs.writeFileSync(
              "/run/secrets/brinketask.env",
              "${envMarker}\nBRINKETASK_VAPID_PUBLIC_KEY=" + pubB64 + "\n",
              { mode: 0o400 },
            );
            fs.chmodSync("/run/secrets/brinketask.env", 0o400);
          '
        '';
      };
      systemd.services.brinketask = {
        after = [ "brinketask-test-secrets.service" ];
        requires = [ "brinketask-test-secrets.service" ];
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
        virtualHosts.${idpDomain} = {
          forceSSL = true;
          sslCertificate = "${tlsCert}/cert.pem";
          sslCertificateKey = "${tlsCert}/key.pem";
          locations."= /.well-known/openid-configuration".extraConfig = ''
            default_type application/json;
            return 200 '${discovery}';
          '';
        };
      };

      networking.hosts."127.0.0.1" = [
        domain
        idpDomain
      ];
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

    with subtest("health (database + scheduler with LoadCredential VAPID key) through the HTTPS proxy"):
        machine.wait_until_succeeds(
            f"curl --fail --silent {base}/healthz | grep -q '\"scheduler\":{{\"status\":\"ok\"'",
            timeout=30,
        )
        body = json.loads(machine.succeed(f"curl --fail --silent {base}/healthz"))
        assert body["status"] == "ok", body
        assert body["checks"]["database"]["status"] == "ok", body
        assert body["checks"]["scheduler"]["status"] == "ok", body
        assert body["checks"]["scheduler"]["lastTickAt"] is not None, body

    with subtest("API and SPA through the HTTPS proxy"):
        meta = json.loads(machine.succeed(f"curl --fail --silent {base}/api/v1/meta"))
        assert meta["name"] == "BrinkeTask", meta
        assert meta["version"] == "${brinketask.version}", meta
        machine.succeed(f"curl --fail --silent {base}/ | grep -q '<title>BrinkeTask</title>'")
        machine.succeed(f"curl --fail --silent {base}/some/client/route | grep -q '<div id=\"root\">'")

    with subtest("HTTP security headers forwarded cleanly through nginx without app-set HSTS"):
        expected_csp = (
            "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
            "img-src 'self' data:; connect-src 'self'; worker-src 'self'; manifest-src 'self'; "
            "frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'"
        )
        expected_permissions = (
            "accelerometer=(), autoplay=(), camera=(), display-capture=(), encrypted-media=(), "
            "fullscreen=(), geolocation=(), gyroscope=(), hid=(), magnetometer=(), microphone=(), "
            "midi=(), payment=(), picture-in-picture=(), serial=(), usb=()"
        )
        for path, expected_cc in [
            ("/", None),
            ("/sw.js", "no-cache"),
            ("/api/v1/meta", "no-store"),
            ("/api/v1/unknown", "no-store"),
        ]:
            raw = machine.succeed(
                f"curl --silent --show-error --output /dev/null --dump-header - {base}{path}"
            )
            hdrs = {}
            for line in raw.splitlines()[1:]:
                if ":" in line:
                    k, v = line.split(":", 1)
                    hdrs[k.strip().lower()] = v.strip()
            assert hdrs.get("content-security-policy") == expected_csp, (path, hdrs)
            assert hdrs.get("x-content-type-options") == "nosniff", (path, hdrs)
            assert hdrs.get("referrer-policy") == "no-referrer", (path, hdrs)
            assert hdrs.get("cross-origin-opener-policy") == "same-origin", (path, hdrs)
            assert hdrs.get("x-frame-options") == "DENY", (path, hdrs)
            assert hdrs.get("permissions-policy") == expected_permissions, (path, hdrs)
            assert "strict-transport-security" not in hdrs, (path, hdrs)
            if expected_cc is not None:
                assert hdrs.get("cache-control") == expected_cc, (path, hdrs)

    with subtest("CLI --healthcheck probe succeeds against healthy service"):
        machine.succeed("HOST=127.0.0.1 PORT=8080 ${brinketask}/bin/brinketask --healthcheck")

    with subtest("migrations applied"):
        machine.succeed(
            "sudo -u postgres psql -d brinketask -tAc "
            "'SELECT count(*) FROM drizzle.__drizzle_migrations' | grep -qx 10"
        )
        machine.succeed(
            "sudo -u postgres psql -d brinketask -tAc "
            "\"SELECT pg_get_constraintdef(oid) LIKE '%reopened%' FROM pg_constraint WHERE conname = 'task_completions_kind_check'\" | grep -qx t"
        )
        machine.succeed(
            "sudo -u postgres psql -d brinketask -tAc "
            "\"SELECT to_regclass('public.reminder_jobs_user_id_fire_at_idx') IS NOT NULL "
            "AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'notification_deliveries' AND column_name = 'first_attempt_at') "
            "AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'notification_deliveries' AND column_name = 'actioned_at')\" | grep -qx t"
        )
        machine.succeed(
            "sudo -u postgres psql -d brinketask -tAc "
            "\"SELECT to_regclass('public.checklist_items_text_trgm_idx') IS NOT NULL\" | grep -qx t"
        )
        machine.succeed(
            "sudo -u postgres psql -d brinketask -tAc "
            "\"SELECT to_regclass('public.sessions') IS NOT NULL\" | grep -qx t"
        )
        machine.succeed(
            "sudo -u postgres psql -d brinketask -tAc "
            "\"SELECT to_regclass('public.tasks') IS NOT NULL AND to_regclass('public.reminder_jobs') IS NOT NULL\" | grep -qx t"
        )
        machine.succeed(
            "sudo -u postgres psql -d brinketask -tAc "
            "\"SELECT to_regclass('public.push_subscriptions') IS NOT NULL "
            "AND to_regclass('public.notification_deliveries') IS NOT NULL "
            "AND to_regclass('public.notification_action_tokens') IS NOT NULL\" | grep -qx t"
        )
        machine.succeed(
            "sudo -u postgres psql -d brinketask -tAc "
            "\"SELECT to_regclass('public.tags') IS NOT NULL "
            "AND to_regclass('public.task_tags') IS NOT NULL\" | grep -qx t"
        )

    with subtest("/auth/login redirects to the configured identity provider"):
        out = machine.succeed(
            f"curl --silent --show-error --output /dev/null --dump-header - {base}/auth/login"
        )
        lines = out.splitlines()
        assert lines[0].split()[1] == "302", out
        location = next(l.split(" ", 1)[1].strip() for l in lines if l.lower().startswith("location:"))
        assert location.startswith("${issuer}/authorize?"), location
        assert "code_challenge_method=S256" in location, location
        assert "client_id=brinketask" in location, location
        cookie = next(l for l in lines if l.lower().startswith("set-cookie:"))
        assert "__Host-brinketask-login=" in cookie, cookie
        for attribute in ("HttpOnly", "Secure", "SameSite=Lax", "Path=/"):
            assert attribute in cookie, cookie
        assert "domain=" not in cookie.lower(), cookie

    with subtest("unauthenticated profile and CSRF through the proxy"):
        machine.succeed(f"curl --silent --output /dev/null --write-out '%{{http_code}}' {base}/api/v1/me | grep -qx 401")
        machine.succeed(
            f"curl --silent --output /dev/null --write-out '%{{http_code}}' -X POST {base}/auth/logout | grep -qx 403"
        )
        machine.succeed(
            f"curl --silent --output /dev/null --write-out '%{{http_code}}' -X POST -H 'Origin: {base}' {base}/auth/logout"
            " | grep -qx 204"
        )

    with subtest("service is hardened and not exposed"):
        machine.succeed("systemctl show brinketask -p DynamicUser | grep -qx DynamicUser=yes")
        machine.succeed("systemctl show brinketask -p PrivateUsers | grep -qx PrivateUsers=yes")
        machine.succeed("systemctl show brinketask -p NoNewPrivileges | grep -qx NoNewPrivileges=yes")
        machine.succeed("systemctl show brinketask -p ProtectSystem | grep -qx ProtectSystem=strict")
        machine.succeed("ss -ltnH 'sport = :8080' | grep -q '127.0.0.1:8080'")
        machine.fail("ss -ltnH 'sport = :8080' | grep -qE '0\\.0\\.0\\.0:8080|\\[::\\]:8080'")

    with subtest("environmentFile and root-owned 0400 secret files (via LoadCredential) are loaded"):
        machine.succeed("stat -c '%U:%G %a' /run/secrets/brinketask.env | grep -qx 'root:root 400'")
        machine.succeed("stat -c '%U:%G %a' /run/secrets/brinketask-vapid-private-key | grep -qx 'root:root 400'")
        machine.succeed("stat -c '%U:%G %a' /run/secrets/brinketask-oidc-client-secret | grep -qx 'root:root 400'")
        machine.succeed(
            "tr '\\0' '\\n' < /proc/$(systemctl show -p MainPID --value brinketask)/environ"
            " | grep -qx '${envMarker}'"
        )
        machine.succeed(
            "tr '\\0' '\\n' < /proc/$(systemctl show -p MainPID --value brinketask)/environ"
            " | grep -qx 'BRINKETASK_VAPID_PRIVATE_KEY_FILE=/run/credentials/brinketask.service/vapid-private-key'"
        )
        machine.succeed(
            "tr '\\0' '\\n' < /proc/$(systemctl show -p MainPID --value brinketask)/environ"
            " | grep -qx 'BRINKETASK_OIDC_CLIENT_SECRET_FILE=/run/credentials/brinketask.service/oidc-client-secret'"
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
        machine.fail("HOST=127.0.0.1 PORT=8080 ${brinketask}/bin/brinketask --healthcheck")
        machine.succeed(f"curl --fail --silent {base}/livez")
        machine.succeed(f"{psql} 'ALTER DATABASE brinketask ALLOW_CONNECTIONS true'")
        machine.wait_until_succeeds(f"curl --fail --silent {base}/healthz", timeout=60)

    with subtest("graceful restart"):
        machine.systemctl("restart brinketask.service")
        machine.wait_for_unit("brinketask.service")
        machine.wait_until_succeeds(f"curl --fail --silent {base}/healthz", timeout=60)
        machine.succeed("journalctl -u brinketask.service | grep -q 'shutdown complete'")

    with subtest("the OIDC client secret and VAPID private key never reach the journal"):
        # Debug logging, two starts, a login redirect and a database outage are in the journal now.
        machine.fail("journalctl -u brinketask.service --output=cat | grep -qF '${clientSecret}'")
        vapid_priv = machine.succeed("cat /run/secrets/brinketask-vapid-private-key").strip()
        assert len(vapid_priv) > 20, vapid_priv
        machine.fail(f"journalctl -u brinketask.service --output=cat | grep -qF '{vapid_priv}'")
  '';
}
