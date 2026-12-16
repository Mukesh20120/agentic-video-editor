#!/usr/bin/env bash
# Idempotent: clones whisper.cpp (pinned), builds it, downloads the small.en model.
set -euo pipefail

WHISPER_TAG="v1.9.6"
CMAKE_VERSION="3.31.6"
MODEL="small.en"

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VENDOR="$ROOT/vendor"
SRC="$VENDOR/whisper.cpp"

die() { echo "ERROR: $*" >&2; exit 1; }

command -v git >/dev/null || die "git is required but not installed"
if ! command -v g++ >/dev/null && ! command -v c++ >/dev/null && ! command -v clang++ >/dev/null; then
  die "a C++ compiler (g++/clang++) is required but not installed"
fi
command -v make >/dev/null || command -v ninja >/dev/null || die "make or ninja is required"

mkdir -p "$VENDOR"

# cmake: use system one, else portable tarball in vendor/cmake
if command -v cmake >/dev/null; then
  CMAKE="$(command -v cmake)"
else
  CMAKE="$VENDOR/cmake/bin/cmake"
  if [ ! -x "$CMAKE" ]; then
    [ "$(uname -s)" = "Linux" ] && [ "$(uname -m)" = "x86_64" ] || die "cmake missing and portable download only supported on linux x86_64"
    command -v curl >/dev/null || die "curl is required to download cmake"
    echo "cmake not found; downloading portable cmake $CMAKE_VERSION"
    TMP="$(mktemp -d)"
    curl -fL "https://github.com/Kitware/CMake/releases/download/v${CMAKE_VERSION}/cmake-${CMAKE_VERSION}-linux-x86_64.tar.gz" -o "$TMP/cmake.tgz"
    mkdir -p "$VENDOR/cmake"
    tar -xzf "$TMP/cmake.tgz" -C "$VENDOR/cmake" --strip-components=1
    rm -rf "$TMP"
  fi
fi
echo "using cmake: $CMAKE"

if [ ! -d "$SRC/.git" ]; then
  git clone --depth 1 --branch "$WHISPER_TAG" https://github.com/ggml-org/whisper.cpp "$SRC"
fi

if [ ! -x "$SRC/build/bin/whisper-cli" ]; then
  (cd "$SRC" && "$CMAKE" -B build && "$CMAKE" --build build -j --config Release)
fi

if [ ! -f "$SRC/models/ggml-$MODEL.bin" ]; then
  (cd "$SRC" && bash models/download-ggml-model.sh "$MODEL")
fi

echo "OK: $SRC/build/bin/whisper-cli with model ggml-$MODEL.bin"
