{
  lib,
  stdenv,
  nodejs_24,
  nodejs-slim_24,
  pnpm_12,
  fetchPnpmDeps,
  pnpmConfigHook,
  makeBinaryWrapper,
}:

let
  # Full Node.js (with npm headers etc.) to build; the slim variant at runtime.
  nodejs = nodejs_24;
  pnpm = pnpm_12;
in
stdenv.mkDerivation (finalAttrs: {
  pname = "brinketask";
  version = (lib.importJSON ../package.json).version;

  src = lib.fileset.toSource {
    root = ../.;
    fileset = lib.fileset.unions [
      ../package.json
      ../pnpm-lock.yaml
      ../pnpm-workspace.yaml
      ../tsconfig.base.json
      ../eslint.config.js
      ../.prettierrc.json
      ../.prettierignore
      ../packages
      ../apps
    ];
  };

  pnpmDeps = fetchPnpmDeps {
    inherit (finalAttrs) pname version src;
    inherit pnpm;
    fetcherVersion = 5;
    # Update after every pnpm-lock.yaml change: set to lib.fakeHash, build, copy the "got:" hash.
    hash = "sha256-WljzlQFP2lyQg/UZXoBJC6yI52b3UCuhbuYTv2du4HE=";
  };

  nativeBuildInputs = [
    nodejs
    pnpm
    pnpmConfigHook
    makeBinaryWrapper
  ];

  buildPhase = ''
    runHook preBuild
    pnpm build
    runHook postBuild
  '';

  # Layout mirrors apps/server so that paths resolved relative to dist/main.js keep working:
  #   lib/brinketask/dist/main.js, lib/brinketask/drizzle/, lib/brinketask/public/
  installPhase = ''
    runHook preInstall
    app=$out/lib/brinketask
    mkdir -p $app
    cp -r apps/server/dist apps/server/drizzle $app/
    cp -r apps/web/dist $app/public
    # A compiled wrapper (makeBinaryWrapper still provides the makeWrapper function), so the
    # runtime closure and the OCI image contain no shell.
    makeWrapper ${lib.getExe nodejs-slim_24} $out/bin/brinketask \
      --add-flags "--enable-source-maps $app/dist/main.js" \
      --set-default NODE_ENV production \
      --set-default BRINKETASK_STATIC_DIR $app/public
    runHook postInstall
  '';

  passthru = { inherit nodejs pnpm; };

  meta = {
    license = lib.licenses.agpl3Plus;
    description = "Self-hosted task manager with lists, reminders and recurring tasks";
    homepage = "https://github.com/brusapa/brinketask";
    mainProgram = "brinketask";
    platforms = lib.platforms.linux;
  };
})
