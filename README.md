# Exaroshell

Unofficial desktop panel for [exaroton](https://exaroton.com/) Minecraft servers. The interface is an Electron app. HTTP API calls, file transfers, and JAR checks run in a small Rust helper.

[![CI](https://github.com/Glob876/Exaroshell/actions/workflows/ci.yml/badge.svg)](https://github.com/Glob876/Exaroshell/actions/workflows/ci.yml)

The UI language is Russian.

## Features

- List servers, start and stop them, and follow status changes.
- Live console, log viewer, memory use, and tick time.
- RAM and MOTD settings, server software, player lists, and a file editor.
- Search Modrinth for mods and plugins, pick a version, and install required dependencies.
- Light, dark, and system themes, plus accent and background colors.
- Credit balance and shared credit pools. Backups, payments, and shared access open on the exaroton website.

![Connect screen](docs/connect.png)

The screenshots below use the real interface with mock account data. They do not contain a real API token.

![Server list](docs/servers.png)

![Server overview](docs/overview.png)

## Requirements

- Linux (the install script and day-to-day checks target Linux)
- Node.js **22.12.0 or newer** and npm (see [`.nvmrc`](.nvmrc))
- Rust **1.88 or newer** with Cargo, rustfmt, and Clippy (see [`rust-toolchain.toml`](rust-toolchain.toml))
- An [exaroton API token](https://exaroton.com/account/) to manage servers

JavaScript dependencies are locked in `package-lock.json`. Rust dependencies are locked in `Cargo.lock`.

## Install

```sh
git clone https://github.com/Glob876/Exaroshell.git
cd Exaroshell
npm ci
```

`npm ci` installs Electron and downloads the Electron binary through the `postinstall` script.

## Configuration

Exaroshell does not read the token from the environment or from a committed file.

1. Start the app.
2. Open **Приложение**.
3. Paste the API token from [exaroton account settings](https://exaroton.com/account/).

After a successful check, the token is stored in `api-token` in the Electron user data directory (on Linux, `~/.config/Exaroshell/api-token`). The file is written with mode `0600`. It is **not encrypted**. **Отключить** deletes the file.

Do not commit tokens, `.env` files, or copies of `api-token`. `.gitignore` already excludes `.env` files.

## Run

```sh
npm start
```

That builds the debug Rust helper (`cargo build --locked`) and launches Electron. The first launch needs a display.

To install a desktop launcher for the current Linux user:

```sh
./scripts/install-linux.sh
```

The script builds a release helper, copies the app under `$XDG_DATA_HOME/exaroshell` (default `~/.local/share/exaroshell`), and adds a menu entry. Re-running it updates the installed copy. App settings stay in the Electron profile.

## Modrinth

Supported software: Fabric, Forge, NeoForge, Quilt, Paper, Purpur, and Spigot. Stop the server before installing. Exaroshell downloads JARs from the Modrinth CDN, checks size and SHA-512, and uploads them to `mods` or `plugins`. A JAR with the same name and content is skipped. A different file with the same name stops the install. After a partial failure, the same plan can be run again. Each file is limited to 64 MiB. File uploads are unavailable on the free exaroton trial server.

The installer handles individual JARs, including required dependencies declared on Modrinth. Modpack archives and a full compatibility check against every already installed mod are out of scope.

[exaroton API](https://developers.exaroton.com/) · [Modrinth API](https://docs.modrinth.com/api/)

## Development

```sh
npm ci
npm run lint    # ESLint
npm run check   # rustfmt, Clippy, JS syntax, ESLint
npm run build   # cargo build --locked
npm start
```

There is no automated GUI test suite. `npm run check` is the local equivalent of CI.

GitHub Actions runs on every push and pull request: `npm ci`, lint, `npm run check`, and `npm run build`.

## License

[GNU General Public License v3.0 only](LICENSE).

Interface icons come from [Lucide](https://lucide.dev/). License terms and the source revision are in the [Lucide notice](app/lucide-license.txt).
