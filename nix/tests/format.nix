# Fails if any Nix file in the repository is not formatted with nixfmt (fix with `nix fmt`).
{
  lib,
  runCommand,
  nixfmt,
}:

let
  src = lib.fileset.toSource {
    root = ../..;
    fileset = lib.fileset.fileFilter (file: file.hasExt "nix") ../..;
  };
in
runCommand "brinketask-nix-format" { nativeBuildInputs = [ nixfmt ]; } ''
  cd ${src}
  find . -name '*.nix' -print0 | sort -z | xargs -0 nixfmt --check
  touch $out
''
