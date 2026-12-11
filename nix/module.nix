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
  reservedSettings = builtins.filter (name: cfg.settings ? ${name}) [
    "HOST"
    "PORT"
    "BRINKETASK_PUBLIC_URL"
  ];

  localDatabaseUrl = "postgresql://${cfg.database.user}@/${cfg.database.name}?host=/run/postgresql";

  environment = {
    HOST = cfg.host;
    PORT = toString cfg.port;
    NODE_ENV = "production";
  }
  // lib.optionalAttrs (cfg.publicUrl != null) { BRINKETASK_PUBLIC_URL = cfg.publicUrl; }
  // lib.optionalAttrs cfg.database.createLocally { DATABASE_URL = localDatabaseUrl; }
  // lib.mapAttrs (_: toEnvValue) cfg.settings;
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
        `BRINKETASK_OIDC_CLIENT_SECRET`) are rejected; a `<NAME>_FILE` variable pointing to a
        runtime path is accepted. Booleans become `true`/`false`.
        `HOST`, `PORT` and `BRINKETASK_PUBLIC_URL` are rejected: use the
        {option}`services.brinketask.host`, {option}`services.brinketask.port` and
        {option}`services.brinketask.publicUrl` options.
      '';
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
        message = "services.brinketask.settings must not set ${lib.concatStringsSep ", " reservedSettings}; use the dedicated options (host, port, publicUrl).";
      }
      {
        assertion = cfg.database.createLocally -> cfg.database.name == cfg.database.user;
        message = "services.brinketask.database: name and user must be equal when createLocally is true (ensureDBOwnership).";
      }
      {
        assertion = secretSettings == [ ];
        message = "services.brinketask.settings must not set ${lib.concatStringsSep ", " secretSettings}: secrets would leak to the Nix store; use environmentFile (or the matching _FILE variable).";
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
