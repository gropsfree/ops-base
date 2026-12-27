#!/usr/bin/env bash
# Idempotent Claude Code install for the Ubuntu Cloud Agent image.
# Signing key fingerprint: https://code.claude.com/docs/en/setup
set -euo pipefail

if ! command -v apt-get >/dev/null 2>&1; then
  echo "install-claude-code: apt-get not found; this script targets the Ubuntu cloud image" >&2
  exit 1
fi

if [ "$(id -u)" -eq 0 ]; then
  SUDO=""
elif command -v sudo >/dev/null 2>&1; then
  SUDO="sudo"
else
  echo "install-claude-code: need root or sudo" >&2
  exit 1
fi

$SUDO env DEBIAN_FRONTEND=noninteractive apt-get update
$SUDO env DEBIAN_FRONTEND=noninteractive apt-get install -y curl ca-certificates gnupg

$SUDO install -d -m 0755 /etc/apt/keyrings
$SUDO curl -fsSL https://downloads.claude.ai/keys/claude-code.asc \
  -o /etc/apt/keyrings/claude-code.asc
$SUDO chmod a+r /etc/apt/keyrings/claude-code.asc

fp="$(gpg --show-keys --with-colons /etc/apt/keyrings/claude-code.asc | awk -F: '$1=="fpr"{print $10; exit}')"
if [ "$fp" != "31DDDE24DDFAB679F42D7BD2BAA929FF1A7ECACE" ]; then
  echo "install-claude-code: unexpected signing key fingerprint: ${fp:-missing}" >&2
  exit 1
fi

echo "deb [signed-by=/etc/apt/keyrings/claude-code.asc] https://downloads.claude.ai/claude-code/apt/stable stable main" \
  | $SUDO tee /etc/apt/sources.list.d/claude-code.list >/dev/null

$SUDO env DEBIAN_FRONTEND=noninteractive apt-get update
$SUDO env DEBIAN_FRONTEND=noninteractive apt-get install -y claude-code unzip

if ! command -v bun >/dev/null 2>&1; then
  curl -fsSL https://bun.sh/install | $SUDO env BUN_INSTALL=/usr/local bash
fi

command -v claude >/dev/null
claude --version
command -v bun >/dev/null
bun --version
