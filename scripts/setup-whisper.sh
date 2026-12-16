#!/usr/bin/env bash
# Idempotent: clones whisper.cpp (pinned), builds it, downloads the small.en model.
# Safe against partial state: build uses a stamp file, model is sha1-verified,
# cmake is extracted into a temp dir and moved into place.
set -euo pipefail

WHISPER_TAG="v1.9.6"
CMAKE_VERSION="3.31.6"
MODEL="small.en"
MODEL_SHA1="db8a495a91d927739e50b3fc1cc4c6b8f6c2d022"

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VENDOR="$ROOT/vendor"
SRC="$VENDOR/whisper.cpp"
MODEL_FILE="$SRC/models/ggml-$MODEL.bin"
STAMP="$SRC/build/.ave-built-$WHISPER_TAG"

die() { echo "ERROR: $*" >&2; exit 1; }

command -v git >/dev/null || die "git is required but not installed"
if ! command -v g++ >/dev/null && ! command -v c++ >/dev/null && ! command -v clang++ >/dev/null; then
  die "a C++ compiler (g++/clang++) is required but not installed"
fi
command -v make >/dev/null || command -v ninja >/dev/null || die "make or ninja is required"
command -v sha1sum >/dev/null || die "sha1sum is required"

mkdir -p "$VENDOR"
TMP="$(mktemp -d "$VENDOR/.tmp.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT

# cmake: use system one, else portable tarball in vendor/cmake
if command -v cmake >/dev/null; then
  CMAKE="$(command -v cmake)"
else
  CMAKE="$VENDOR/cmake/bin/cmake"
  if [ ! -x "$CMAKE" ]; then
    [ "$(uname -s)" = "Linux" ] && [ "$(uname -m)" = "x86_64" ] || die "cmake missing and portable download only supported on linux x86_64"
    command -v curl >/dev/null || die "curl is required to download cmake"
    echo "cmake not found; downloading portable cmake $CMAKE_VERSION"
    curl -fL "https://github.com/Kitware/CMake/releases/download/v${CMAKE_VERSION}/cmake-${CMAKE_VERSION}-linux-x86_64.tar.gz" -o "$TMP/cmake.tgz"
    mkdir "$TMP/cmake"
    tar -xzf "$TMP/cmake.tgz" -C "$TMP/cmake" --strip-components=1
    [ -x "$TMP/cmake/bin/cmake" ] || die "downloaded cmake archive is invalid"
    rm -rf "$VENDOR/cmake"
    mv "$TMP/cmake" "$VENDOR/cmake"
  fi
fi
echo "using cmake: $CMAKE"

if [ ! -d "$SRC/.git" ]; then
  rm -rf "$SRC"
  git clone --depth 1 --branch "$WHISPER_TAG" https://github.com/ggml-org/whisper.cpp "$SRC"
fi
CURRENT_TAG="$(git -C "$SRC" describe --tags --exact-match HEAD 2>/dev/null || true)"
[ "$CURRENT_TAG" = "$WHISPER_TAG" ] || die "vendor/whisper.cpp is at '${CURRENT_TAG:-unknown}', expected $WHISPER_TAG; delete vendor/whisper.cpp and re-run"

if [ ! -f "$STAMP" ] || [ ! -x "$SRC/build/bin/whisper-cli" ]; then
  rm -f "$STAMP"
  (cd "$SRC" && "$CMAKE" -B build && "$CMAKE" --build build -j"$(nproc)" --config Release)
  [ -x "$SRC/build/bin/whisper-cli" ] || die "build finished but whisper-cli is missing"
  touch "$STAMP"
else
  echo "build: up to date ($WHISPER_TAG)"
fi

model_ok() { [ -f "$MODEL_FILE" ] && [ "$(sha1sum "$MODEL_FILE" | cut -d' ' -f1)" = "$MODEL_SHA1" ]; }
if ! model_ok; then
  [ -e "$MODEL_FILE" ] && echo "model: invalid or truncated, re-downloading"
  rm -f "$MODEL_FILE"
  (cd "$SRC" && bash models/download-ggml-model.sh "$MODEL") || { rm -f "$MODEL_FILE"; die "model download failed"; }
  model_ok || { rm -f "$MODEL_FILE"; die "model sha1 mismatch after download"; }
fi
echo "model: ggml-$MODEL.bin sha1 validated"

echo "OK: $SRC/build/bin/whisper-cli with model ggml-$MODEL.bin"
