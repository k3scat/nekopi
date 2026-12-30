#!/bin/sh
# Install or update nek for the current user:
#   curl -fsSL https://raw.githubusercontent.com/k3scat/nekopi/main/install.sh | sh
# From a local build: sh install.sh nek.tgz
# NEK_HOME and NEK_BIN change where the program and its command go.
set -eu

fail() { printf 'nek install: %s\n' "$*" >&2; exit 1; }
has() { command -v "$1" >/dev/null 2>&1; }

package_command() {
  if has brew; then echo "brew install $1"
  elif has apt-get; then echo "sudo apt-get install $1"
  elif has dnf; then echo "sudo dnf install $1"
  elif has pacman; then echo "sudo pacman -S $1"
  elif has apk; then echo "sudo apk add $1"
  fi
}

# Everything runs from main, so a download cut short runs nothing.
main() {
  url=https://github.com/k3scat/nekopi/releases/latest/download/nek.tgz
  home=${NEK_HOME:-$HOME/.local/share/nek}
  bin=${NEK_BIN:-$HOME/.local/bin}

  has node || fail "Node.js 22 or newer is required: https://nodejs.org/en/download"
  node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)' \
    || fail "Node.js 22 or newer is required; this is $(node --version)"
  if [ -e "$home" ] && [ ! -f "$home/nek.mjs" ]; then fail "$home exists and is not a nek install; set NEK_HOME"; fi
  if [ -e "$bin/nek" ] && [ "$(readlink "$bin/nek" || true)" != "$home/nek.mjs" ]; then
    fail "$bin/nek belongs to something else; remove it or set NEK_BIN"
  fi

  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  if [ $# -gt 0 ]; then cp "$1" "$tmp/nek.tgz"
  elif has curl; then curl -fsSL "$url" -o "$tmp/nek.tgz" || fail "could not download $url"
  elif has wget; then wget -qO "$tmp/nek.tgz" "$url" || fail "could not download $url"
  else fail "curl or wget is required"
  fi
  tar -xzf "$tmp/nek.tgz" -C "$tmp"
  version=$(node "$tmp/package/nek.mjs" --version) || fail "the downloaded nek does not run"

  mkdir -p "$(dirname "$home")" "$bin"
  rm -rf "$home"
  mv "$tmp/package" "$home"
  chmod +x "$home/nek.mjs"
  ln -sf "$home/nek.mjs" "$bin/nek"
  echo "Installed nek $version: $bin/nek"

  has git || echo "Missing Git, which nek patch needs. $(package_command git)"
  has rg || echo "Missing ripgrep, which nek grep and find need. $(package_command ripgrep)"
  case ":$PATH:" in
    *":$bin:"*)
      found=$(command -v nek || true)
      [ "$found" = "$bin/nek" ] || echo "Another nek comes first on your PATH: $found" ;;
    *) echo "Add it to your PATH, in your shell's startup file: export PATH=\"$bin:\$PATH\"" ;;
  esac
  echo "Next, tell your coding agent about it, for example: nek --guide >> AGENTS.md"
}

main "$@"
