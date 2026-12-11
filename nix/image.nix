{
  dockerTools,
  brinketask,
  tag ? "dev",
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
  ];

  extraCommands = ''
    mkdir -p tmp
    chmod 1777 tmp
  '';

  config = {
    Entrypoint = [ "${brinketask}/bin/brinketask" ];
    User = "${uid}:${uid}";
    WorkingDir = "/var/empty";
    Env = [
      "HOST=0.0.0.0"
      "PORT=8080"
      "NODE_ENV=production"
    ];
    ExposedPorts."8080/tcp" = { };
    Labels = {
      "org.opencontainers.image.title" = "BrinkeTask";
      "org.opencontainers.image.description" = brinketask.meta.description;
      "org.opencontainers.image.source" = brinketask.meta.homepage;
      "org.opencontainers.image.version" = brinketask.version;
    };
  };
}
