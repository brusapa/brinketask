{
  description = "BrinkeTask - self-hosted task manager with lists, reminders and recurring tasks";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-26.11";

  outputs =
    { self, nixpkgs }:
    let
      inherit (nixpkgs) lib;
      # Add "aarch64-linux" here once it is tested.
      systems = [ "x86_64-linux" ];
      forAllSystems = f: lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});
    in
    {
      packages = forAllSystems (pkgs: rec {
        brinketask = pkgs.callPackage ./nix/package.nix { };
        image = pkgs.callPackage ./nix/image.nix {
          inherit brinketask;
          revision = self.rev or null;
        };
        default = brinketask;
      });

      nixosModules.default = import ./nix/module.nix { inherit self; };

      checks = forAllSystems (
        pkgs:
        let
          inherit (self.packages.${pkgs.stdenv.hostPlatform.system}) brinketask;
        in
        {
          inherit brinketask;
          quality = pkgs.callPackage ./nix/tests/quality.nix { inherit brinketask; };
          nixos = pkgs.callPackage ./nix/tests/nixos.nix { inherit self brinketask; };
          nixos-login = pkgs.callPackage ./nix/tests/nixos-login.nix { inherit self; };
          nixos-guide = pkgs.callPackage ./nix/tests/nixos-guide.nix { inherit self brinketask; };
          format = pkgs.callPackage ./nix/tests/format.nix { };
          shellcheck = pkgs.callPackage ./nix/tests/shellcheck.nix { };
          actionlint = pkgs.callPackage ./nix/tests/actionlint.nix { };
          module-eval = pkgs.callPackage ./nix/tests/module-eval.nix {
            inherit self nixpkgs;
            inherit (pkgs.stdenv.hostPlatform) system;
          };
        }
      );

      devShells = forAllSystems (pkgs: {
        default = pkgs.mkShell {
          packages = [
            pkgs.nodejs_24
            pkgs.pnpm_12
            pkgs.postgresql
            pkgs.nixfmt
            pkgs.shellcheck
            pkgs.actionlint
          ];
          # Browsers for the Playwright end-to-end tests (dev/testenv/e2e.sh) come from nixpkgs;
          # @playwright/test in package.json is pinned to the same version as playwright-driver.
          env = {
            PLAYWRIGHT_BROWSERS_PATH = "${pkgs.playwright-driver.browsers}";
            PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD = "1";
            PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS = "true";
          };
        };
      });

      formatter = forAllSystems (pkgs: pkgs.nixfmt-tree);
    };
}
