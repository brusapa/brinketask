# Fails if any shell script in the repository has a ShellCheck finding.
{
  lib,
  runCommand,
  shellcheck,
}:

let
  src = lib.fileset.toSource {
    root = ../..;
    fileset = lib.fileset.fileFilter (file: file.hasExt "sh") ../..;
  };
in
runCommand "brinketask-shellcheck" { nativeBuildInputs = [ shellcheck ]; } ''
  cd ${src}
  # -x follows `source` directives; their paths are relative to the repository root.
  find . -name '*.sh' -print0 | sort -z | xargs -0 shellcheck --external-sources
  touch $out
''
