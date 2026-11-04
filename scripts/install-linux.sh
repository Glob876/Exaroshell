#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname -- "${BASH_SOURCE[0]}")/.."
npm ci --no-audit
node node_modules/electron/install.js
cargo build --release --locked

data_home="${XDG_DATA_HOME:-$HOME/.local/share}"
install_root="$data_home/exaroshell"
mkdir -p -- "$install_root" "$data_home/applications" "$HOME/.local/bin"
stage=$(mktemp -d "$install_root/build.XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
cp -a node_modules/electron/dist/. "$stage/"
mkdir -- "$stage/resources/app"
cp -a app package.json LICENSE "$stage/resources/app/"
mkdir -- "$stage/resources/app/node_modules"
cp -a node_modules/ws "$stage/resources/app/node_modules/"
install -m 755 target/release/exaroshell-core "$stage/resources/exaroshell-core"
# The runtime's executable name provides a stable class for desktop launchers.
mv -- "$stage/electron" "$stage/exaroshell"

old_build=$(readlink "$install_root/current" || true)
ln -s -- "$(basename -- "$stage")" "$stage/current-link"
mv -Tf -- "$stage/current-link" "$install_root/current"
trap - EXIT

ln -sfn -- "$install_root/current/exaroshell" "$HOME/.local/bin/exaroshell"
cat > "$data_home/applications/io.github.glob876.Exaroshell.desktop" <<DESKTOP
[Desktop Entry]
Type=Application
Name=Exaroshell
Comment=Управление Minecraft-серверами exaroton
Exec="$install_root/current/exaroshell"
Icon=$install_root/current/resources/app/app/icon.svg
Terminal=false
Categories=Game;
StartupWMClass=exaroshell
DESKTOP

if [[ "$old_build" =~ ^build\.[A-Za-z0-9]{8}$ && "$old_build" != "$(basename -- "$stage")" ]]; then
  rm -rf -- "$install_root/$old_build"
fi
printf 'Exaroshell установлен. Запуск из меню приложений или %s\n' "$HOME/.local/bin/exaroshell"
