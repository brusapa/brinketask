{ self }:
{
  config,
  lib,
  pkgs,
  ...
}:

let
  cfg = config.services.brinketask;
  inherit (lib)
    mkEnableOption
    mkIf
    mkOption
    types
    ;

  toEnvValue =
    value:
    if lib.isBool value then
      lib.boolToString value
    else if lib.isPath value then
      "${value}"
    else
      toString value;

  # Environment variables holding secrets: the server's own list (it also accepts `<NAME>_FILE`).
  # Set through `settings`, they would be written to the world-readable Nix store.
  secretVariables = builtins.fromJSON (builtins.readFile ../apps/server/src/secret-variables.json);
  secretSettings = builtins.filter (name: cfg.settings ? ${name}) secretVariables;

  # Environment variables owned by dedicated, typed options.
  reservedSettingNames = [
    "HOST"
    "PORT"
    "BRINKETASK_PUBLIC_URL"
    "BRINKETASK_SCHEDULER"
    "BRINKETASK_VAPID_PUBLIC_KEY"
    "BRINKETASK_VAPID_SUBJECT"
    "BRINKETASK_VAPID_PRIVATE_KEY_FILE"
  ];
  reservedSettings = builtins.filter (name: cfg.settings ? ${name}) reservedSettingNames;

  # Runtime secret-file settings (`<SECRET>_FILE` variants not owned by a dedicated option, such as
  # `DATABASE_URL_FILE` and `BRINKETASK_OIDC_CLIENT_SECRET_FILE`) are automatically delivered via
  # systemd `LoadCredential` so root-owned 0400 files work under `DynamicUser` + `PrivateUsers`.
  secretFileSettingNames = builtins.filter (name: !(builtins.elem name reservedSettingNames)) (
    map (name: "${name}_FILE") secretVariables
  );
  configuredSecretFileSettings = builtins.filter (
    name: cfg.settings ? ${name}
  ) secretFileSettingNames;

  isExternalSecretPath =
    value:
    lib.isString value
    && !(builtins.hasContext value)
    && lib.hasPrefix "/" value
    && !(lib.hasPrefix builtins.storeDir value);

  invalidSecretFileSettings = builtins.filter (
    name: !(isExternalSecretPath cfg.settings.${name})
  ) configuredSecretFileSettings;

  credentialNameFor =
    varName:
    lib.toLower (
      lib.replaceStrings [ "_" ] [ "-" ] (
        lib.removePrefix "BRINKETASK_" (lib.removeSuffix "_FILE" varName)
      )
    );

  validSecretFileSettings = builtins.filter (
    name: isExternalSecretPath cfg.settings.${name}
  ) configuredSecretFileSettings;

  loadCredentials =
    lib.optional (
      cfg.push.vapidPrivateKeyFile != null
    ) "vapid-private-key:${cfg.push.vapidPrivateKeyFile}"
    ++ map (name: "${credentialNameFor name}:${cfg.settings.${name}}") validSecretFileSettings;

  localDatabaseUrl = "postgresql://${cfg.database.user}@/${cfg.database.name}?host=/run/postgresql";

  renderedSettings = lib.mapAttrs (
    name: value:
    if builtins.elem name validSecretFileSettings then
      "/run/credentials/brinketask.service/${credentialNameFor name}"
    else
      toEnvValue value
  ) cfg.settings;

  environment = {
    HOST = cfg.host;
    PORT = toString cfg.port;
    NODE_ENV = "production";
    BRINKETASK_SCHEDULER = lib.boolToString cfg.scheduler.enable;
  }
  // lib.optionalAttrs (cfg.publicUrl != null) { BRINKETASK_PUBLIC_URL = cfg.publicUrl; }
  // lib.optionalAttrs (cfg.push.vapidPublicKey != null) {
    BRINKETASK_VAPID_PUBLIC_KEY = cfg.push.vapidPublicKey;
  }
  // lib.optionalAttrs (cfg.push.vapidSubject != null) {
    BRINKETASK_VAPID_SUBJECT = cfg.push.vapidSubject;
  }
  // lib.optionalAttrs (cfg.push.vapidPrivateKeyFile != null) {
    BRINKETASK_VAPID_PRIVATE_KEY_FILE = "/run/credentials/brinketask.service/vapid-private-key";
  }
  // lib.optionalAttrs cfg.database.createLocally { DATABASE_URL = localDatabaseUrl; }
  // renderedSettings;
in
{
  options.services.brinketask = {
    enable = mkEnableOption "BrinkeTask, a self-hosted task manager";

    package = mkOption {
      type = types.package;
      default = self.packages.${pkgs.stdenv.hostPlatform.system}.brinketask;
      defaultText = lib.literalExpression "brinketask.packages.\${pkgs.stdenv.hostPlatform.system}.brinketask";
      description = "The BrinkeTask package to run.";
    };

    host = mkOption {
      type = types.str;
      default = "127.0.0.1";
      example = "0.0.0.0";
      description = "Address the HTTP server listens on. Put a TLS-terminating reverse proxy in front of it.";
    };

    port = mkOption {
      type = types.port;
      default = 8080;
      description = "Port the HTTP server listens on.";
    };

    publicUrl = mkOption {
      type = types.nullOr types.str;
      default = null;
      example = "https://tasks.example.com";
      description = "Public URL users reach BrinkeTask at (through the reverse proxy). Sets `BRINKETASK_PUBLIC_URL`.";
    };

    environmentFile = mkOption {
      # externalPath: an absolute path string outside the Nix store. Path literals such as
      # ./secrets.env are rejected because Nix would copy them into the world-readable store.
      type = types.nullOr types.externalPath;
      default = null;
      example = "/run/secrets/brinketask.env";
      description = ''
        Absolute path, as a string, of a file with additional environment variables, typically
        secrets (for example `DATABASE_URL`). systemd reads it when the service starts, so its
        contents never enter the Nix store. Nix path literals (`./secrets.env`) and store paths are
        rejected. Compatible with sops-nix and agenix (pass their `.path` string).
      '';
    };

    settings = mkOption {
      type = types.attrsOf (
        types.oneOf [
          types.str
          types.int
          types.bool
          types.path
        ]
      );
      default = { };
      example = {
        BRINKETASK_LOG_LEVEL = "debug";
        BRINKETASK_MIGRATE = false;
      };
      description = ''
        Extra environment variables for the service (see the configuration reference in the
        README). Do not put secrets here: they would end up in the world-readable Nix store; use
        {option}`services.brinketask.environmentFile` instead. The secret variables (`DATABASE_URL`,
        `BRINKETASK_OIDC_CLIENT_SECRET`, `BRINKETASK_VAPID_PRIVATE_KEY`) are rejected; the remaining
        `<NAME>_FILE` variants (`DATABASE_URL_FILE`, `BRINKETASK_OIDC_CLIENT_SECRET_FILE`) must be
        absolute runtime path strings outside the Nix store and are automatically passed through
        systemd `LoadCredential` so root-owned `0400` files work under `DynamicUser` and
        `PrivateUsers`. Booleans become `true`/`false`.
        Variables owned by dedicated options (`HOST`, `PORT`, `BRINKETASK_PUBLIC_URL`,
        `BRINKETASK_SCHEDULER`, `BRINKETASK_VAPID_PUBLIC_KEY`, `BRINKETASK_VAPID_SUBJECT`,
        `BRINKETASK_VAPID_PRIVATE_KEY_FILE`) are rejected: use the corresponding options instead.
      '';
    };

    scheduler = {
      enable = mkOption {
        type = types.bool;
        default = true;
        description = ''
          Run the in-process reminder scheduler loop. Sets `BRINKETASK_SCHEDULER`. Set to `false`
          on replicas that should only serve HTTP traffic.
        '';
      };
    };

    push = {
      vapidPublicKey = mkOption {
        type = types.nullOr types.str;
        default = null;
        example = "BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U";
        description = ''
          Base64url-encoded P-256 public VAPID key for Web Push. Sets
          `BRINKETASK_VAPID_PUBLIC_KEY`. Rotating the VAPID key pair invalidates all existing push
          subscriptions.
        '';
      };

      vapidSubject = mkOption {
        type = types.nullOr types.str;
        default = null;
        example = "mailto:admin@example.com";
        description = ''
          Contact URI for VAPID (`mailto:` or `https://`). Sets `BRINKETASK_VAPID_SUBJECT`.
        '';
      };

      vapidPrivateKeyFile = mkOption {
        type = types.nullOr types.externalPath;
        default = null;
        example = "/run/secrets/brinketask-vapid-private-key";
        description = ''
          Absolute path, as a string outside the Nix store, to a file containing the VAPID private
          key. systemd loads it via `LoadCredential` before dropping privileges and exposes it to
          the service through `BRINKETASK_VAPID_PRIVATE_KEY_FILE`, so root-owned `0400` files
          (sops-nix, agenix) work directly with `DynamicUser` and `PrivateUsers`. Alternatively set
          `BRINKETASK_VAPID_PRIVATE_KEY` inside {option}`services.brinketask.environmentFile`.
          Path literals and Nix store paths are rejected so the private key never enters the store.
        '';
      };
    };

    database = {
      createLocally = mkOption {
        type = types.bool;
        default = false;
        description = ''
          Provision a local PostgreSQL database and role and connect to it through the Unix socket
          with peer authentication (no password). When false, set `DATABASE_URL` through
          {option}`services.brinketask.environmentFile`.
        '';
      };

      name = mkOption {
        type = types.str;
        default = "brinketask";
        description = "Database name used when {option}`services.brinketask.database.createLocally` is true.";
      };

      user = mkOption {
        type = types.str;
        default = "brinketask";
        description = ''
          Name of the (dynamic) system user and group the service always runs as. When
          {option}`services.brinketask.database.createLocally` is true it is also the PostgreSQL
          role that is created and used, since peer authentication requires both names to match.
        '';
      };
    };

    openFirewall = mkOption {
      type = types.bool;
      default = false;
      description = "Open {option}`services.brinketask.port` in the firewall.";
    };
  };

  config = mkIf cfg.enable {
    assertions = [
      {
        assertion = reservedSettings == [ ];
        message = "services.brinketask.settings must not set ${lib.concatStringsSep ", " reservedSettings}; use the dedicated options (host, port, publicUrl, scheduler.enable, push.vapid*).";
      }
      {
        assertion = cfg.database.createLocally -> cfg.database.name == cfg.database.user;
        message = "services.brinketask.database: name and user must be equal when createLocally is true (ensureDBOwnership).";
      }
      {
        assertion = secretSettings == [ ];
        message = "services.brinketask.settings must not set ${lib.concatStringsSep ", " secretSettings}: secrets would leak to the Nix store; use environmentFile (or the matching _FILE variable).";
      }
      {
        assertion = invalidSecretFileSettings == [ ];
        message = "services.brinketask.settings must pass an absolute path string outside the Nix store for ${lib.concatStringsSep ", " invalidSecretFileSettings} (loaded via systemd LoadCredential).";
      }
      {
        assertion = !(cfg.database.createLocally && (cfg.settings ? DATABASE_URL_FILE));
        message = "services.brinketask.settings.DATABASE_URL_FILE cannot be set when services.brinketask.database.createLocally is true.";
      }
    ];

    services.postgresql = mkIf cfg.database.createLocally {
      enable = true;
      ensureDatabases = [ cfg.database.name ];
      ensureUsers = [
        {
          name = cfg.database.user;
          ensureDBOwnership = true;
        }
      ];
    };

    networking.firewall.allowedTCPPorts = mkIf cfg.openFirewall [ cfg.port ];

    systemd.services.brinketask = {
      description = "BrinkeTask task manager";
      wantedBy = [ "multi-user.target" ];
      wants = [ "network-online.target" ];
      after = [
        "network-online.target"
      ]
      ++ lib.optional cfg.database.createLocally "postgresql.target";
      requires = lib.optional cfg.database.createLocally "postgresql.target";

      inherit environment;

      serviceConfig = {
        ExecStart = lib.getExe cfg.package;
        EnvironmentFile = lib.mkIf (cfg.environmentFile != null) cfg.environmentFile;
        LoadCredential = lib.mkIf (loadCredentials != [ ]) loadCredentials;
        Restart = "on-failure";
        RestartSec = 5;
        TimeoutStopSec = 20;

        DynamicUser = true;
        User = cfg.database.user;
        Group = cfg.database.user;
        RuntimeDirectory = "brinketask";
        WorkingDirectory = "/run/brinketask";
        UMask = "0077";

        # Hardening
        CapabilityBoundingSet = "";
        AmbientCapabilities = "";
        NoNewPrivileges = true;
        ProtectSystem = "strict";
        ProtectHome = true;
        PrivateTmp = true;
        PrivateDevices = true;
        PrivateUsers = true;
        ProtectHostname = true;
        ProtectClock = true;
        ProtectKernelTunables = true;
        ProtectKernelModules = true;
        ProtectKernelLogs = true;
        ProtectControlGroups = true;
        ProtectProc = "invisible";
        ProcSubset = "pid";
        RestrictAddressFamilies = [
          "AF_UNIX"
          "AF_INET"
          "AF_INET6"
        ];
        RestrictNamespaces = true;
        RestrictRealtime = true;
        RestrictSUIDSGID = true;
        RemoveIPC = true;
        LockPersonality = true;
        # V8 needs writable and executable memory for its JIT.
        MemoryDenyWriteExecute = false;
        SystemCallArchitectures = "native";
        SystemCallFilter = [
          "@system-service"
          "~@privileged"
          "~@resources"
        ];
        DevicePolicy = "closed";
      };
    };
  };
}
