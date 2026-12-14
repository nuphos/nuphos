# Everything scripts/docs-shots.sh needs on Linux: bun, node, pnpm, avifenc, mongod, a virtual
# display, the fonts the shots are drawn with, and an Electron linked against the same libraries
# (the one pnpm downloads expects them on the system). `nix develop path:scripts/shots`.
{
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";

  outputs =
    { nixpkgs, ... }:
    let
      systems = [ "x86_64-linux" "aarch64-linux" ];
      shell =
        system:
        let
          pkgs = import nixpkgs {
            inherit system;
            # mongodb-ce is the upstream binary under the SSPL.
            config.allowUnfreePredicate = pkg: nixpkgs.lib.getName pkg == "mongodb-ce";
          };
          fonts = pkgs.makeFontsConf {
            fontDirectories = with pkgs; [ inter noto-fonts noto-fonts-cjk-sans noto-fonts-color-emoji ];
          };
        in
        pkgs.mkShell {
          packages = with pkgs; [
            bun nodejs_24 pnpm_10 libavif jq mongodb-ce xvfb-run xauth fontconfig electron gnumake gcc python3
          ];
          # apps/desktop's electron package starts this one instead of its own download.
          ELECTRON_OVERRIDE_DIST_PATH = "${pkgs.electron}/bin";
          ELECTRON_SKIP_BINARY_DOWNLOAD = "1";
          FONTCONFIG_FILE = fonts;
        };
    in
    {
      devShells = nixpkgs.lib.genAttrs systems (system: { default = shell system; });
    };
}
