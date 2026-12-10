# Runs the repository quality gates (typecheck, lint, unit + integration tests, build) in the
# sandbox, reusing the package's source and pre-fetched pnpm dependencies.
{ brinketask, postgresql }:

brinketask.overrideAttrs (old: {
  pname = "brinketask-quality";
  inherit (brinketask) pnpmDeps;

  nativeBuildInputs = old.nativeBuildInputs ++ [ postgresql ];

  buildPhase = ''
    runHook preBuild

    # Throwaway PostgreSQL for the server integration tests.
    export PGDATA=$TMPDIR/pgdata PGHOST=$TMPDIR/pgsocket
    mkdir -p $PGHOST
    initdb --auth=trust --username=postgres >/dev/null
    pg_ctl --wait --log=$TMPDIR/postgres.log \
      --options="-c listen_addresses= -c unix_socket_directories=$PGHOST" start
    createdb --username=postgres brinketask_test
    export BRINKETASK_TEST_DATABASE_URL="postgres://postgres@/brinketask_test?host=$PGHOST"

    pnpm typecheck
    pnpm lint
    pnpm test
    pnpm build

    pg_ctl --wait stop
    runHook postBuild
  '';

  installPhase = ''
    touch $out
  '';

  doCheck = false;
  dontFixup = true;
})
