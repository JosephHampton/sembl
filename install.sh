#!/usr/bin/env sh
# sembl installer.  curl -fsSL https://raw.githubusercontent.com/JosephHampton/sembl/master/install.sh | sh
set -eu

REPO="JosephHampton/sembl"
BIN_DIR="${SEMBL_BIN_DIR:-$HOME/.local/bin}"

os=$(uname -s | tr '[:upper:]' '[:lower:]')
arch=$(uname -m)
case "$arch" in
  x86_64|amd64) arch=x64 ;;
  arm64|aarch64) arch=arm64 ;;
esac
asset="sembl-${os}-${arch}"

tag=$(curl -fsSL "https://api.github.com/repos/$REPO/releases/latest" | sed -n 's/.*"tag_name": *"\([^"]*\)".*/\1/p' | head -1)
[ -n "$tag" ] || { echo "sembl: no published release yet"; exit 1; }
url="https://github.com/$REPO/releases/download/$tag/$asset"

echo "sembl $tag  ($asset)"
if ! curl -fsSLI "$url" >/dev/null 2>&1; then
  cat <<MSG
No prebuilt binary for ${os}-${arch} yet. Build it yourself (needs Node 20+):

  git clone https://github.com/$REPO.git
  cd sembl && npm i && node scripts/build-binary.mjs --binary
  ./build/sembl
MSG
  exit 1
fi

mkdir -p "$BIN_DIR"
curl -fsSL "$url" -o "$BIN_DIR/sembl"
chmod +x "$BIN_DIR/sembl"
echo "installed -> $BIN_DIR/sembl"
case ":$PATH:" in
  *":$BIN_DIR:"*) echo "run: sembl" ;;
  *) echo "add to PATH:  export PATH=\"$BIN_DIR:\$PATH\"" ;;
esac
