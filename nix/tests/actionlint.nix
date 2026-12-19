# Fails if any GitHub Actions workflow has an actionlint (or embedded shellcheck) finding.
{
  lib,
  runCommand,
  actionlint,
  shellcheck,
}:

let
  src = lib.fileset.toSource {
    root = ../..;
    fileset = ../../.github/workflows;
  };
in
runCommand "brinketask-actionlint"
  {
    nativeBuildInputs = [
      actionlint
      shellcheck
    ];
  }
  ''
    cd ${src}
    actionlint -color -shellcheck=${lib.getExe shellcheck} .github/workflows/*.yml
    touch $out
  ''
