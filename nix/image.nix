{
  lib,
  dockerTools,
  brinketask,
  tag ? "dev",
  revision ? null,
}:

let
  uid = "10001";
  # Minimal /etc/passwd and /etc/group with an unprivileged user for the service.
  nss = dockerTools.fakeNss.override {
    extraPasswdLines = [ "brinketask:x:${uid}:${uid}:BrinkeTask:/var/empty:/bin/false" ];
    extraGroupLines = [ "brinketask:x:${uid}:" ];
  };
in
dockerTools.buildLayeredImage {
  name = "brinketask";
  inherit tag;

  contents = [
    nss
    dockerTools.caCertificates
    brinketask
  ];

  extraCommands = ''
    mkdir -p tmp
    chmod 1777 tmp
  '';

  config = {
    Entrypoint = [ "/bin/brinketask" ];
    User = "${uid}:${uid}";
    WorkingDir = "/var/empty";
    Env = [
      "HOST=0.0.0.0"
      "PORT=8080"
      "NODE_ENV=production"
    ];
    ExposedPorts."8080/tcp" = { };
    Healthcheck = {
      Test = [
        "CMD"
        "/bin/brinketask"
        "--healthcheck"
      ];
      Interval = 30000000000;
      Timeout = 5000000000;
      StartPeriod = 15000000000;
      Retries = 3;
    };
    # Omit org.opencontainers.image.licenses until a license is decided (see DECISIONS.md).
    Labels = {
      "org.opencontainers.image.title" = "BrinkeTask";
      "org.opencontainers.image.description" = brinketask.meta.description;
      "org.opencontainers.image.source" = brinketask.meta.homepage;
      "org.opencontainers.image.version" = brinketask.version;
    }
    // lib.optionalAttrs (revision != null) {
      "org.opencontainers.image.revision" = revision;
    };
  };
}
