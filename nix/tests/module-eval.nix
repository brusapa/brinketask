# Evaluation-only checks of the NixOS module options (no VM). Each case evaluates a NixOS system
# with the module; the check derivation only exists if every expectation holds, so a regression
# makes `nix flake check` fail at evaluation time with the message of the failing case.
{
  self,
  lib,
  nixpkgs,
  system,
  runCommand,
}:

let
  evalWith =
    brinketaskConfig:
    (nixpkgs.lib.nixosSystem {
      inherit system;
      modules = [
        self.nixosModules.default
        {
          services.brinketask = {
            enable = true;
          }
          // brinketaskConfig;
          system.stateVersion = "26.11";
        }
      ];
    }).config;

  # True if evaluating the value throws (for example a module type error).
  throws = value: !(builtins.tryEval (builtins.deepSeq value value)).success;

  # Only this module's assertions: the minimal system also fails generic ones (no root file
  # system, no boot loader) that are irrelevant here.
  failedAssertions =
    config:
    builtins.filter (lib.hasPrefix "services.brinketask") (
      map (a: a.message) (builtins.filter (a: !a.assertion) config.assertions)
    );

  runtimeFile = "/run/secrets/x.env";
  accepted = evalWith { environmentFile = runtimeFile; };

  cases = {
    "a runtime path string is accepted and passed to systemd unchanged" =
      accepted.systemd.services.brinketask.serviceConfig.EnvironmentFile == runtimeFile
      && failedAssertions accepted == [ ];

    "a path literal is rejected (it would be copied to the Nix store)" =
      throws
        (evalWith { environmentFile = ./module-eval.nix; })
        .systemd.services.brinketask.serviceConfig.EnvironmentFile;

    "a Nix store path string is rejected" =
      throws
        (evalWith { environmentFile = "${./module-eval.nix}"; })
        .systemd.services.brinketask.serviceConfig.EnvironmentFile;

    "a relative path string is rejected" =
      throws
        (evalWith { environmentFile = "secrets.env"; })
        .systemd.services.brinketask.serviceConfig.EnvironmentFile;

    "settings must not override host, port, publicUrl, scheduler or push options" =
      lib.all
        (
          name:
          failedAssertions (evalWith {
            settings.${name} = "x";
          }) != [ ]
        )
        [
          "HOST"
          "PORT"
          "BRINKETASK_PUBLIC_URL"
          "BRINKETASK_SCHEDULER"
          "BRINKETASK_VAPID_PUBLIC_KEY"
          "BRINKETASK_VAPID_SUBJECT"
          "BRINKETASK_VAPID_PRIVATE_KEY_FILE"
        ];

    "settings must not contain DATABASE_URL" =
      failedAssertions (evalWith {
        settings.DATABASE_URL = "postgres://u:p@h/db";
      }) != [ ];

    "settings must not contain BRINKETASK_OIDC_CLIENT_SECRET" =
      failedAssertions (evalWith {
        settings.BRINKETASK_OIDC_CLIENT_SECRET = "not-a-real-secret";
      }) != [ ];

    "settings must not contain BRINKETASK_VAPID_PRIVATE_KEY" =
      failedAssertions (evalWith {
        settings.BRINKETASK_VAPID_PRIVATE_KEY = "not-a-real-secret";
      }) != [ ];

    "every secret variable of the server is rejected in settings" = lib.all (
      name:
      failedAssertions (evalWith {
        settings.${name} = "x";
      }) != [ ]
    ) (builtins.fromJSON (builtins.readFile ../../apps/server/src/secret-variables.json));

    "the _FILE variants of secrets in settings are wired through systemd LoadCredential" =
      let
        configured = evalWith {
          settings = {
            DATABASE_URL_FILE = "/run/secrets/database-url";
            BRINKETASK_OIDC_CLIENT_SECRET_FILE = "/run/secrets/oidc-client-secret";
          };
          push.vapidPrivateKeyFile = "/run/secrets/vapid-private.key";
        };
      in
      failedAssertions configured == [ ]
      &&
        configured.systemd.services.brinketask.serviceConfig.LoadCredential == [
          "vapid-private-key:/run/secrets/vapid-private.key"
          "database-url:/run/secrets/database-url"
          "oidc-client-secret:/run/secrets/oidc-client-secret"
        ]
      &&
        configured.systemd.services.brinketask.environment.DATABASE_URL_FILE
        == "/run/credentials/brinketask.service/database-url"
      &&
        configured.systemd.services.brinketask.environment.BRINKETASK_OIDC_CLIENT_SECRET_FILE
        == "/run/credentials/brinketask.service/oidc-client-secret"
      &&
        configured.systemd.services.brinketask.environment.BRINKETASK_VAPID_PRIVATE_KEY_FILE
        == "/run/credentials/brinketask.service/vapid-private-key";

    "the _FILE variants of secrets in settings reject path literals, store paths and relative paths" =
      failedAssertions (evalWith {
        settings.BRINKETASK_OIDC_CLIENT_SECRET_FILE = ./module-eval.nix;
      }) != [ ]
      &&
        failedAssertions (evalWith {
          settings.BRINKETASK_OIDC_CLIENT_SECRET_FILE = "${./module-eval.nix}";
        }) != [ ]
      &&
        failedAssertions (evalWith {
          settings.BRINKETASK_OIDC_CLIENT_SECRET_FILE = "oidc-client-secret";
        }) != [ ]
      &&
        failedAssertions (evalWith {
          settings.DATABASE_URL_FILE = ./module-eval.nix;
        }) != [ ]
      &&
        failedAssertions (evalWith {
          settings.DATABASE_URL_FILE = "database-url";
        }) != [ ];

    "DATABASE_URL_FILE cannot be combined with database.createLocally" =
      failedAssertions (evalWith {
        database.createLocally = true;
        settings.DATABASE_URL_FILE = "/run/secrets/database-url";
      }) != [ ];

    "scheduler.enable defaults to true and can be disabled" =
      accepted.systemd.services.brinketask.environment.BRINKETASK_SCHEDULER == "true"
      &&
        (evalWith {
          scheduler.enable = false;
        }).systemd.services.brinketask.environment.BRINKETASK_SCHEDULER == "false";

    "BRINKETASK_PURGE_INTERVAL_SECONDS is accepted in settings and forwarded to the service" =
      let
        configured = evalWith {
          settings.BRINKETASK_PURGE_INTERVAL_SECONDS = 300;
        };
      in
      failedAssertions configured == [ ]
      && configured.systemd.services.brinketask.environment.BRINKETASK_PURGE_INTERVAL_SECONDS == "300";

    "push options accept public key, subject and runtime private key file via LoadCredential" =
      let
        configured = evalWith {
          push = {
            vapidPublicKey = "test-public-key";
            vapidSubject = "mailto:admin@example.com";
            vapidPrivateKeyFile = "/run/secrets/vapid-private.key";
          };
        };
      in
      failedAssertions configured == [ ]
      &&
        configured.systemd.services.brinketask.environment.BRINKETASK_VAPID_PUBLIC_KEY == "test-public-key"
      &&
        configured.systemd.services.brinketask.environment.BRINKETASK_VAPID_SUBJECT
        == "mailto:admin@example.com"
      &&
        configured.systemd.services.brinketask.serviceConfig.LoadCredential == [
          "vapid-private-key:/run/secrets/vapid-private.key"
        ]
      &&
        configured.systemd.services.brinketask.environment.BRINKETASK_VAPID_PRIVATE_KEY_FILE
        == "/run/credentials/brinketask.service/vapid-private-key";

    "push.vapidPrivateKeyFile rejects path literals, store paths and relative paths" =
      throws
        (evalWith { push.vapidPrivateKeyFile = ./module-eval.nix; })
        .systemd.services.brinketask.serviceConfig.LoadCredential
      &&
        throws
          (evalWith { push.vapidPrivateKeyFile = "${./module-eval.nix}"; })
          .systemd.services.brinketask.serviceConfig.LoadCredential
      &&
        throws
          (evalWith { push.vapidPrivateKeyFile = "vapid.key"; })
          .systemd.services.brinketask.serviceConfig.LoadCredential;
  };

  failures = lib.attrNames (lib.filterAttrs (_: ok: !ok) cases);
in
assert lib.assertMsg (failures == [ ]) (
  "NixOS module evaluation checks failed:\n" + lib.concatMapStringsSep "\n" (n: "  - ${n}") failures
);
runCommand "brinketask-module-eval" { } ''
  ${lib.concatMapStringsSep "\n" (n: "echo ${lib.escapeShellArg "ok: ${n}"}") (lib.attrNames cases)}
  touch $out
''
