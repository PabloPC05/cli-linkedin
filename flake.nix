{
  description = "cli-linkedin: tu LinkedIn como comandos (leer, publicar y borrar), sin dependencias";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-26.05";

  outputs =
    { self, nixpkgs }:
    let
      sistemas = [
        "x86_64-linux"
        "aarch64-linux"
        "x86_64-darwin"
        "aarch64-darwin"
      ];
      paraTodos = f: nixpkgs.lib.genAttrs sistemas (sistema: f nixpkgs.legacyPackages.${sistema});
    in
    {
      packages = paraTodos (pkgs: rec {
        linkedin = pkgs.callPackage ./nix/linkedin.nix { };
        default = linkedin;
      });

      apps = paraTodos (pkgs: {
        linkedin = {
          type = "app";
          program = "${self.packages.${pkgs.stdenv.hostPlatform.system}.linkedin}/bin/linkedin";
        };
        default = self.apps.${pkgs.stdenv.hostPlatform.system}.linkedin;
      });
    };
}
