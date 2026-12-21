{
  description = "Development shell for Pebble";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs = { nixpkgs, ... }:
    let
      systems = [
        "x86_64-linux"
        "aarch64-linux"
        "x86_64-darwin"
        "aarch64-darwin"
      ];
      forAllSystems = nixpkgs.lib.genAttrs systems;
    in
    {
      devShells = forAllSystems (system:
        let
          pkgs = import nixpkgs { inherit system; };
        in
        {
          default = pkgs.mkShell {
            packages = with pkgs; [
              nodejs_22
              pnpm
              postgresql_17
              google-cloud-sdk

              # infra/: the Firebase project for push notifications.
              opentofu
              # Compose v2. Podman's `docker compose` finds it on PATH; Docker Desktop ships its own.
              docker-compose
            ];
          };
        });
    };
}
