# End-to-end NixOS VM login test against nixpkgs `services.pocket-id` (v2.19.3 on nixos-26.11) and
# `services.brinketask`.
#
# Single-node on loopback: BrinkeTask's `isSecureOrLoopback` rule (apps/server/src/http/secure-url.ts)
# rejects plain HTTP for any non-loopback host on both `BRINKETASK_OIDC_ISSUER` and the endpoints
# advertised in OIDC discovery. Because TLS in the VM is out of scope, both services run on
# loopback (`http://localhost:1411` and `http://localhost:8080`), which also satisfies Pocket ID's
# loopback callback rule (`ALLOW_INSECURE_CALLBACK_URLS = false`).
{
  self,
  testers,
  pkgs,
}:

let
  appUrl = "http://localhost:8080";
  issuer = "http://localhost:1411";
  callbackUrl = "${appUrl}/auth/callback";
  clientId = "brinketask-nixos-test";
  allowedGroup = "brinketask";

  # Throwaway test secrets, used only inside the ephemeral test VM; asserted absent from journals.
  clientSecret = "nixos-login-test-oidc-client-secret-value";
  pocketIdApiKey = "nixos-login-test-pocket-id-static-api-key";
  pocketIdEncryptionKey = "nixos-login-test-pocket-id-encryption-key-32b";

  # Browserless OIDC test driver executed inside the VM. Reads secrets from /run/secrets/ so they
  # never appear in process arguments or test-driver command lines.
  loginHelper = pkgs.writers.writePython3Bin "nixos-login-helper" { flakeIgnore = [ "E501" ]; } ''
    import base64
    import http.client
    import json
    import os
    import subprocess
    import sys
    import urllib.parse
    from pathlib import Path

    APP_URL = "${appUrl}"
    ISSUER = "${issuer}"
    CALLBACK_URL = "${callbackUrl}"
    CLIENT_ID = "${clientId}"
    ALLOWED_GROUP = "${allowedGroup}"

    STATE_DIR = Path("/run/oidc-test")
    API_KEY_FILE = Path("/run/secrets/pocket-id-api-key")
    CLIENT_SECRET_FILE = Path("/run/secrets/oidc-client-secret")
    ENCRYPTION_KEY_FILE = Path("/run/secrets/pocket-id-encryption-key")


    def read_secret(path: Path) -> str:
        value = path.read_text(encoding="utf-8").strip()
        assert value, f"secret file {path} is empty"
        return value


    class LoopbackBrowser:
        """Minimal HTTP client with a cookie jar that treats http://localhost as a secure context."""

        def __init__(self, cookies: dict[str, dict[str, str]] | None = None):
            # cookies[host][name] = value (all test cookies use Path=/)
            self.cookies: dict[str, dict[str, str]] = cookies or {}

        @classmethod
        def load(cls, path: Path) -> "LoopbackBrowser":
            return cls(json.loads(path.read_text(encoding="utf-8")))

        def save(self, path: Path) -> None:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(json.dumps(self.cookies), encoding="utf-8")
            os.chmod(path, 0o600)

        def request(
            self,
            method: str,
            url: str,
            headers: dict[str, str] | None = None,
            body: bytes | None = None,
            extra_cookie: str | None = None,
        ) -> tuple[int, dict[str, str], list[str], bytes]:
            parsed = urllib.parse.urlsplit(url)
            assert parsed.scheme == "http", f"expected http URL, got {url}"
            host = parsed.hostname
            assert host in ("localhost", "127.0.0.1", "::1"), f"unexpected host in {url}"
            port = parsed.port or 80
            path = parsed.path or "/"
            if parsed.query:
                path = f"{path}?{parsed.query}"

            req_headers = dict(headers or {})
            jar = self.cookies.get(host, {})
            cookie_parts = [f"{k}={v}" for k, v in jar.items()]
            if extra_cookie:
                cookie_parts.append(extra_cookie)
            if cookie_parts:
                req_headers["Cookie"] = "; ".join(cookie_parts)

            conn = http.client.HTTPConnection("127.0.0.1", port, timeout=60)
            try:
                # Preserve Host header (e.g. localhost:8080 / localhost:1411).
                req_headers.setdefault("Host", parsed.netloc)
                conn.request(method, path, body=body, headers=req_headers)
                resp = conn.getresponse()
                resp_body = resp.read()
                set_cookies = resp.headers.get_all("Set-Cookie") or []
                lower_headers = {k.lower(): v for k, v in resp.getheaders()}
            finally:
                conn.close()

            host_jar = self.cookies.setdefault(host, {})
            for raw in set_cookies:
                parts = [p.strip() for p in raw.split(";")]
                name, value = parts[0].split("=", 1)
                attrs = {}
                for attr in parts[1:]:
                    if "=" in attr:
                        ak, av = attr.split("=", 1)
                        attrs[ak.strip().lower()] = av.strip()
                    else:
                        attrs[attr.strip().lower()] = ""
                if attrs.get("max-age") == "0" or value == "":
                    host_jar.pop(name, None)
                else:
                    host_jar[name] = value

            return resp.status, lower_headers, set_cookies, resp_body


    def pocket_id_api(method: str, path: str, payload: dict | None = None) -> tuple[int, dict | list | None]:
        api_key = read_secret(API_KEY_FILE)
        headers = {
            "X-API-Key": api_key,
            "Accept": "application/json",
            "Origin": ISSUER,
        }
        body = None
        if payload is not None:
            headers["Content-Type"] = "application/json"
            body = json.dumps(payload).encode("utf-8")
        browser = LoopbackBrowser()
        status, _, _, raw = browser.request(method, f"{ISSUER}{path}", headers=headers, body=body)
        data = json.loads(raw.decode("utf-8")) if raw else None
        return status, data


    def summarize_set_cookies(set_cookies: list[str]) -> list[dict[str, object]]:
        summaries: list[dict[str, object]] = []
        for raw in set_cookies:
            parts = [p.strip() for p in raw.split(";")]
            cookie_name = parts[0].split("=", 1)[0]
            attr_names = [p.split("=", 1)[0].strip().lower() for p in parts[1:] if p]
            summaries.append({"name": cookie_name, "attrs": attr_names})
        return summaries


    def summarize_cookie_jar(cookies: dict[str, dict[str, str]]) -> dict[str, list[str]]:
        return {host: sorted(jar.keys()) for host, jar in cookies.items()}


    def assert_host_cookie(set_cookies: list[str], name: str) -> str:
        matching = [c for c in set_cookies if c.startswith(f"{name}=")]
        assert len(matching) == 1, (
            f"expected 1 Set-Cookie for {name}, got {len(matching)} "
            f"(cookies={summarize_set_cookies(set_cookies)})"
        )
        header = matching[0]
        raw_attrs = [p.strip().lower() for p in header.split(";")[1:] if p.strip()]
        attr_names = [a.split("=", 1)[0] for a in raw_attrs]
        assert name.startswith("__Host-"), name
        for required in ("httponly", "secure", "samesite=lax", "path=/"):
            assert required in raw_attrs, (
                f"cookie {name} missing {required!r} (attrs={attr_names})"
            )
        assert not any(a.startswith("domain=") or a == "domain" for a in raw_attrs), (
            f"cookie {name} has unexpected Domain attribute (attrs={attr_names})"
        )
        value = header.split(";", 1)[0].split("=", 1)[1]
        assert value, f"cookie {name} has empty value (attrs={attr_names})"
        return value


    def cmd_seed() -> None:
        STATE_DIR.mkdir(parents=True, exist_ok=True)
        client_secret = read_secret(CLIENT_SECRET_FILE)

        # 1. Group `brinketask`
        status, group = pocket_id_api(
            "POST",
            "/api/user-groups",
            {"name": ALLOWED_GROUP, "friendlyName": "BrinkeTask"},
        )
        assert status == 201 and isinstance(group, dict), (status, group)
        group_id = group["id"]

        # 2. User `alice` in `brinketask`, user `bob` in no group
        users: dict[str, str] = {}
        for username, first_name, groups in [
            ("alice", "Alice", [group_id]),
            ("bob", "Bob", []),
        ]:
            status, user = pocket_id_api(
                "POST",
                "/api/users",
                {
                    "username": username,
                    "firstName": first_name,
                    "lastName": "Test",
                    "displayName": f"{first_name} Test",
                    "email": f"{username}@example.com",
                    "emailVerified": True,
                    "userGroupIds": groups,
                },
            )
            assert status == 201 and isinstance(user, dict), (status, user)
            users[username] = user["id"]

        # 3. Confidential OIDC client with PKCE, not group-restricted in Pocket ID so BrinkeTask
        #    itself enforces group admission and returns 403 for bob.
        status, client = pocket_id_api(
            "POST",
            "/api/oidc/clients",
            {
                "id": CLIENT_ID,
                "name": "BrinkeTask (NixOS test)",
                "callbackURLs": [CALLBACK_URL],
                "logoutCallbackURLs": [],
                "isPublic": False,
                "pkceEnabled": True,
                "isGroupRestricted": False,
                "requiresReauthentication": False,
                "skipConsent": False,
            },
        )
        assert status == 201 and isinstance(client, dict), (status, client)

        # Install the test client secret and remove any auto-generated secret (mirrors seed.sh).
        status, _ = pocket_id_api(
            "POST",
            f"/api/oidc/clients/{CLIENT_ID}/secrets",
            {"secret": client_secret},
        )
        assert status == 201, status

        status, secrets = pocket_id_api("GET", f"/api/oidc/clients/{CLIENT_ID}/secrets")
        assert status == 200 and isinstance(secrets, list), (status, secrets)
        kept = 0
        for item in secrets:
            if client_secret.startswith(item["prefix"]):
                kept += 1
            else:
                del_status, _ = pocket_id_api(
                    "DELETE",
                    f"/api/oidc/clients/{CLIENT_ID}/secrets/{item['id']}",
                )
                assert del_status == 204, del_status
        assert kept == 1, f"expected 1 matching client secret, kept {kept}"

        seed_file = STATE_DIR / "seed.json"
        seed_file.write_text(
            json.dumps({"groupId": group_id, "users": users}),
            encoding="utf-8",
        )
        print(f"seeded group={ALLOWED_GROUP} users={sorted(users)} client={CLIENT_ID}")


    def run_oidc_flow(username: str) -> tuple[LoopbackBrowser, int, dict[str, str], list[str], bytes]:
        seed = json.loads((STATE_DIR / "seed.json").read_text(encoding="utf-8"))
        user_id = seed["users"][username]
        browser = LoopbackBrowser()

        # Step 1: obtain a Pocket ID session via a one-time access token.
        # Pocket ID v2.19.3: POST /api/users/{id}/one-time-access-token -> POST /api/one-time-access-token/{token}
        status, token_resp = pocket_id_api(
            "POST",
            f"/api/users/{user_id}/one-time-access-token",
            {"ttl": "16m"},
        )
        assert status == 201 and isinstance(token_resp, dict), (
            status,
            sorted(token_resp.keys()) if isinstance(token_resp, dict) else type(token_resp).__name__,
        )
        token = token_resp["token"]

        status, _, _, body = browser.request(
            "POST",
            f"{ISSUER}/api/one-time-access-token/{token}",
            headers={"Origin": ISSUER, "Accept": "application/json"},
        )
        assert status == 200, (status, body)
        assert "access_token" in browser.cookies.get("localhost", {}), (
            f"missing access_token cookie (jar={summarize_cookie_jar(browser.cookies)})"
        )

        # Step 2: start OIDC login on BrinkeTask.
        status, headers, set_cookies, body = browser.request("GET", f"{APP_URL}/auth/login")
        assert status == 302, (status, body)
        authorize_url = headers["location"]
        assert authorize_url.startswith(f"{ISSUER}/authorize?"), authorize_url
        assert "code_challenge_method=S256" in authorize_url, authorize_url
        assert f"client_id={CLIENT_ID}" in authorize_url, authorize_url
        assert_host_cookie(set_cookies, "__Host-brinketask-login")

        # Step 3: follow to Pocket ID's /authorize endpoint and complete the v2 consent interaction.
        status, headers, _, body = browser.request("GET", authorize_url)
        assert status in (302, 303), (status, body)
        next_location = headers["location"]
        assert next_location.startswith("/interaction?"), (
            f"expected /interaction? redirect, got path={urllib.parse.urlsplit(next_location).path!r}"
        )
        interaction_id = urllib.parse.parse_qs(urllib.parse.urlsplit(next_location).query)[
            "interaction"
        ][0]
        status, _, _, body = browser.request(
            "GET",
            f"{ISSUER}/api/oidc/interactions/{interaction_id}",
            headers={"Accept": "application/json"},
        )
        assert status == 200, (status, body)
        interaction = json.loads(body.decode("utf-8"))
        assert interaction["currentStep"] == "consent", interaction

        status, _, _, body = browser.request(
            "POST",
            f"{ISSUER}/api/oidc/interactions/{interaction_id}/complete",
            headers={
                "Content-Type": "application/json",
                "Accept": "application/json",
                "Origin": ISSUER,
            },
            body=json.dumps({"step": "consent"}).encode("utf-8"),
        )
        assert status == 200, (status, body)
        completed = json.loads(body.decode("utf-8"))
        resume_path = completed["redirectUrl"]
        assert resume_path.startswith("/authorize?interaction="), (
            f"unexpected resume redirect path={urllib.parse.urlsplit(resume_path).path!r}"
        )

        status, headers, _, body = browser.request("GET", f"{ISSUER}{resume_path}")
        assert status in (302, 303), (status, body)
        next_location = headers["location"]

        parsed_callback = urllib.parse.urlsplit(next_location)
        callback_base = urllib.parse.urlunsplit(
            (parsed_callback.scheme, parsed_callback.netloc, parsed_callback.path, "", "")
        )
        assert next_location.startswith(f"{CALLBACK_URL}?"), (
            f"expected callback redirect to {CALLBACK_URL}, got {callback_base!r}"
        )
        cb_query = urllib.parse.parse_qs(parsed_callback.query)
        missing_params = [name for name in ("code", "state") if name not in cb_query]
        assert not missing_params, f"missing callback query parameters: {missing_params}"

        # Step 4: return to BrinkeTask's /auth/callback with the same cookie jar.
        status, headers, set_cookies, body = browser.request("GET", next_location)
        return browser, status, headers, set_cookies, body


    def cmd_login_alice() -> None:
        browser, status, headers, set_cookies, body = run_oidc_flow("alice")
        assert status == 302, (status, body)
        location = headers.get("location")
        assert location == "/", f"unexpected callback redirect location: {location!r}"

        session_token = assert_host_cookie(set_cookies, "__Host-brinketask-session")
        browser.save(STATE_DIR / "alice-cookies.json")
        (STATE_DIR / "alice-session-token").write_text(session_token, encoding="utf-8")
        os.chmod(STATE_DIR / "alice-session-token", 0o600)

        status, _, _, body = browser.request("GET", f"{APP_URL}/api/v1/me")
        assert status == 200, (status, body)
        me = json.loads(body.decode("utf-8"))
        assert me["displayName"] == "Alice Test", me
        assert me["email"] == "alice@example.com", me
        assert me["timeZone"] == "Europe/Madrid", me
        assert me["locale"] == "en", me
        print("alice login ok: /api/v1/me=200", json.dumps(me))


    def cmd_login_bob() -> None:
        browser, status, _, set_cookies, body = run_oidc_flow("bob")
        assert status == 403, (status, body)
        session_matches = [c for c in set_cookies if c.startswith("__Host-brinketask-session=")]
        assert len(session_matches) == 0, (
            f"expected 0 Set-Cookie for __Host-brinketask-session, got {len(session_matches)} "
            f"(cookies={summarize_set_cookies(set_cookies)})"
        )
        assert "__Host-brinketask-session" not in browser.cookies.get("localhost", {}), (
            f"unexpected __Host-brinketask-session in jar "
            f"(jar={summarize_cookie_jar(browser.cookies)})"
        )

        status, _, _, body = browser.request("GET", f"{APP_URL}/api/v1/me")
        assert status == 401, (status, body)
        print("bob denied ok: callback=403 /api/v1/me=401")


    def cmd_logout_alice() -> None:
        browser = LoopbackBrowser.load(STATE_DIR / "alice-cookies.json")
        old_token = (STATE_DIR / "alice-session-token").read_text(encoding="utf-8").strip()

        # CSRF protection: POST /auth/logout without Origin is rejected and keeps the session.
        status, _, _, body = browser.request("POST", f"{APP_URL}/auth/logout")
        assert status == 403, (status, body)
        status, _, _, _ = browser.request("GET", f"{APP_URL}/api/v1/me")
        assert status == 200, status

        # Logout with the matching Origin deletes the session row and clears the cookie.
        status, _, set_cookies, body = browser.request(
            "POST",
            f"{APP_URL}/auth/logout",
            headers={"Origin": APP_URL},
        )
        assert status == 204, (status, body)
        cleared_matches = [c for c in set_cookies if c.startswith("__Host-brinketask-session=;")]
        assert len(cleared_matches) == 1, (
            f"expected 1 cleared Set-Cookie for __Host-brinketask-session, got {len(cleared_matches)} "
            f"(cookies={summarize_set_cookies(set_cookies)})"
        )
        assert "__Host-brinketask-session" not in browser.cookies.get("localhost", {}), (
            f"__Host-brinketask-session still in jar "
            f"(jar={summarize_cookie_jar(browser.cookies)})"
        )

        status, _, _, _ = browser.request("GET", f"{APP_URL}/api/v1/me")
        assert status == 401, status

        # Even replaying the old cookie token directly must return 401 (session row is gone).
        replay = LoopbackBrowser()
        status, _, _, _ = replay.request(
            "GET",
            f"{APP_URL}/api/v1/me",
            extra_cookie=f"__Host-brinketask-session={old_token}",
        )
        assert status == 401, status
        print("alice logout ok: POST /auth/logout=204 /api/v1/me=401")


    def parse_json_lines(journal: str) -> list[dict]:
        records: list[dict] = []
        for line in journal.splitlines():
            line = line.strip()
            if not line.startswith("{"):
                continue
            try:
                parsed = json.loads(line)
            except json.JSONDecodeError:
                continue
            if isinstance(parsed, dict):
                records.append(parsed)
        return records


    def cmd_check_journals() -> None:
        journals: dict[str, str] = {}
        for unit in ("brinketask.service", "pocket-id.service"):
            journal = subprocess.check_output(
                ["journalctl", "-u", unit, "--output=cat", "--no-pager"],
                text=True,
            )
            assert journal.strip(), f"journal for {unit} is unexpectedly empty"
            journals[unit] = journal

        # Require evidence that both services logged the actual OIDC traffic before scanning, so
        # the secret scan cannot pass vacuously on systemd lifecycle messages alone.
        pocket_id_token_entries = [
            line
            for line in journals["pocket-id.service"].splitlines()
            if "HTTP request completed" in line and "method=POST" in line and "path=/api/oidc/token" in line
        ]
        assert len(pocket_id_token_entries) >= 1, (
            "pocket-id.service journal has no /api/oidc/token request log entry"
        )

        brinketask_records = parse_json_lines(journals["brinketask.service"])
        callback_entries = [
            rec
            for rec in brinketask_records
            if rec.get("msg") == "request" and rec.get("path") == "/auth/callback"
        ]
        assert len(callback_entries) >= 1, (
            "brinketask.service journal has no /auth/callback request log entry"
        )

        # Verify bob's 403 came from the allowed-group check, not another 403 source.
        group_denial_msg = "login denied: the user is not in the allowed group"
        denial_entries = [
            rec for rec in brinketask_records if rec.get("msg") == group_denial_msg
        ]
        raw_denial_count = journals["brinketask.service"].count(group_denial_msg)
        assert len(denial_entries) == 1 and raw_denial_count == 1, (
            f"expected {group_denial_msg!r} exactly once in brinketask.service journal, "
            f"got parsed={len(denial_entries)} raw={raw_denial_count}"
        )

        client_secret = read_secret(CLIENT_SECRET_FILE)
        api_key = read_secret(API_KEY_FILE)
        encryption_key = read_secret(ENCRYPTION_KEY_FILE)

        client_id_quoted = urllib.parse.quote(CLIENT_ID, safe="")
        client_secret_quoted = urllib.parse.quote(client_secret, safe="")
        api_key_quoted = urllib.parse.quote(api_key, safe="")
        basic_auth = base64.b64encode(
            f"{CLIENT_ID}:{client_secret}".encode("utf-8")
        ).decode("ascii")
        basic_auth_quoted = base64.b64encode(
            f"{client_id_quoted}:{client_secret_quoted}".encode("utf-8")
        ).decode("ascii")
        api_key_b64 = base64.b64encode(api_key.encode("utf-8")).decode("ascii")

        secrets = {
            "oidc-client-secret": client_secret,
            "oidc-client-secret (basic)": basic_auth,
            "oidc-client-secret (basic-urlencoded)": basic_auth_quoted,
            "oidc-client-secret (urlencoded)": client_secret_quoted,
            "pocket-id-api-key": api_key,
            "pocket-id-api-key (base64)": api_key_b64,
            "pocket-id-api-key (urlencoded)": api_key_quoted,
            "pocket-id-encryption-key": encryption_key,
        }
        for unit, journal in journals.items():
            for label, secret in secrets.items():
                count = journal.count(secret)
                assert count == 0, f"{label} appeared {count} time(s) in {unit} journal"
        print(
            f"journals ok: token_entries={len(pocket_id_token_entries)} "
            f"callback_entries={len(callback_entries)} "
            f"group_denials={len(denial_entries)} "
            "0 secret occurrences in brinketask.service and pocket-id.service"
        )


    COMMANDS = {
        "seed": cmd_seed,
        "login-alice": cmd_login_alice,
        "login-bob": cmd_login_bob,
        "logout-alice": cmd_logout_alice,
        "check-journals": cmd_check_journals,
    }

    if len(sys.argv) != 2 or sys.argv[1] not in COMMANDS:
        sys.exit(f"usage: {sys.argv[0]} [{'|'.join(COMMANDS)}]")
    COMMANDS[sys.argv[1]]()
  '';
in
testers.runNixOSTest {
  name = "brinketask-nixos-login";

  nodes.machine =
    { ... }:
    {
      imports = [ self.nixosModules.default ];

      virtualisation.memorySize = 1536;

      services.pocket-id = {
        enable = true;
        settings = {
          APP_URL = issuer;
          HOST = "127.0.0.1";
          PORT = 1411;
          TRUST_PROXY = false;
          ANALYTICS_DISABLED = true;
          VERSION_CHECK_DISABLED = true;
          ICON_LIBRARY_URL = "disabled";
          ALLOW_INSECURE_CALLBACK_URLS = false;
          LOG_LEVEL = "info";
        };
        credentials = {
          ENCRYPTION_KEY = "/run/secrets/pocket-id-encryption-key";
          STATIC_API_KEY = "/run/secrets/pocket-id-api-key";
        };
      };

      services.brinketask = {
        enable = true;
        publicUrl = appUrl;
        database.createLocally = true;
        settings = {
          BRINKETASK_LOG_LEVEL = "debug";
          BRINKETASK_OIDC_ISSUER = issuer;
          BRINKETASK_OIDC_CLIENT_ID = clientId;
          BRINKETASK_OIDC_ALLOWED_GROUP = allowedGroup;
        };
        environmentFile = "/run/secrets/brinketask.env";
      };

      # Root-owned, mode-0400 secret files created at boot (before services start), as a secrets
      # manager (sops-nix, agenix) would provision. Nothing secret is put in module `settings`.
      systemd.tmpfiles.settings."10-brinketask-login-test" = {
        "/run/secrets/brinketask.env".f = {
          user = "root";
          group = "root";
          mode = "0400";
          argument = "BRINKETASK_OIDC_CLIENT_SECRET=${clientSecret}";
        };
        "/run/secrets/oidc-client-secret".f = {
          user = "root";
          group = "root";
          mode = "0400";
          argument = clientSecret;
        };
        "/run/secrets/pocket-id-api-key".f = {
          user = "root";
          group = "root";
          mode = "0400";
          argument = pocketIdApiKey;
        };
        "/run/secrets/pocket-id-encryption-key".f = {
          user = "root";
          group = "root";
          mode = "0400";
          argument = pocketIdEncryptionKey;
        };
      };

      environment.systemPackages = [
        pkgs.curl
        loginHelper
      ];
    };

  testScript = ''
    import json

    machine.start()
    machine.wait_for_unit("postgresql.target")
    machine.wait_for_unit("pocket-id.service")
    machine.wait_for_open_port(1411)
    machine.wait_for_unit("brinketask.service")
    machine.wait_for_open_port(8080)

    psql = "sudo -u postgres psql -d brinketask -v ON_ERROR_STOP=1 -tAc"

    with subtest("Pocket ID discovery and BrinkeTask health are ready"):
        discovery = json.loads(
            machine.wait_until_succeeds(
                "curl --fail --silent ${issuer}/.well-known/openid-configuration",
                timeout=60,
            )
        )
        assert discovery["issuer"] == "${issuer}", discovery
        health = json.loads(
            machine.wait_until_succeeds("curl --fail --silent ${appUrl}/healthz", timeout=60)
        )
        assert health["status"] == "ok", health

    with subtest("seed group, users and confidential OIDC client via Pocket ID v2 API"):
        print(machine.succeed("nixos-login-helper seed"))

    with subtest("alice logs in through Pocket ID and receives a valid __Host- session"):
        print(machine.succeed("nixos-login-helper login-alice"))
        seed = json.loads(machine.succeed("cat /run/oidc-test/seed.json"))
        alice_sub = seed["users"]["alice"]
        assert machine.succeed(f"{psql} 'SELECT count(*) FROM users'").strip() == "1"
        assert (
            machine.succeed(
                f"{psql} \"SELECT count(*) FROM users WHERE oidc_issuer = '${issuer}' AND oidc_subject = '{alice_sub}'\""
            ).strip()
            == "1"
        )
        assert machine.succeed(f"{psql} \"SELECT count(*) FROM lists WHERE kind = 'inbox'\"").strip() == "1"
        assert (
            machine.succeed(f"{psql} \"SELECT count(*) FROM list_members WHERE role = 'owner'\"").strip()
            == "1"
        )
        assert machine.succeed(f"{psql} 'SELECT count(*) FROM sessions'").strip() == "1"

    with subtest("bob (not in brinketask group) gets 403 and creates no user"):
        print(machine.succeed("nixos-login-helper login-bob"))
        assert machine.succeed(f"{psql} 'SELECT count(*) FROM users'").strip() == "1"
        assert machine.succeed(f"{psql} \"SELECT count(*) FROM lists WHERE kind = 'inbox'\"").strip() == "1"
        assert machine.succeed(f"{psql} 'SELECT count(*) FROM sessions'").strip() == "1"

    with subtest("alice logs out and her session row is deleted"):
        print(machine.succeed("nixos-login-helper logout-alice"))
        assert machine.succeed(f"{psql} 'SELECT count(*) FROM sessions'").strip() == "0"

    with subtest("client secret and API key never appear in either service journal"):
        print(machine.succeed("nixos-login-helper check-journals"))
  '';
}
