#!/bin/bash
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
output="$root/build"
bundle_id="${KNOPKA_BUNDLE_ID:-ru.knopka.safari}"
identity="${KNOPKA_SIGN_IDENTITY:--}"
build_number="${KNOPKA_BUILD_NUMBER:-1}"
version="$(/usr/bin/plutil -extract version raw "$root/extension/manifest.json")"

if [[ ! "$bundle_id" =~ ^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$ || ! "$build_number" =~ ^[1-9][0-9]*$ ]]; then
    echo "Укажите допустимый KNOPKA_BUNDLE_ID и положительный KNOPKA_BUILD_NUMBER." >&2
    exit 1
fi

mkdir -p "$output"
stage="$(mktemp -d "$output/.Knopka.XXXXXX")"
trap 'rm -rf "$stage"' EXIT

app="$stage/Knopka.app"
extension="$app/Contents/PlugIns/KnopkaExtension.appex"
mkdir -p "$app/Contents/MacOS" "$extension/Contents/MacOS" "$extension/Contents/Resources"

cp "$root/macos/App-Info.plist" "$app/Contents/Info.plist"
cp "$root/macos/Extension-Info.plist" "$extension/Contents/Info.plist"
/usr/bin/ditto "$root/extension" "$extension/Contents/Resources"

for bundle in "$app" "$extension"; do
    identifier="$bundle_id"
    if [[ "$bundle" == "$extension" ]]; then identifier="$bundle_id.Extension"; fi
    plist="$bundle/Contents/Info.plist"
    /usr/bin/plutil -insert CFBundleIdentifier -string "$identifier" "$plist"
    /usr/bin/plutil -insert CFBundleShortVersionString -string "$version" "$plist"
    /usr/bin/plutil -insert CFBundleVersion -string "$build_number" "$plist"
    /usr/bin/plutil -lint "$plist"
done

compiler_flags=(-arch arm64 -arch x86_64 -mmacosx-version-min=12.0 -fobjc-arc -Wall -Wextra -Werror)
xcrun --sdk macosx clang "${compiler_flags[@]}" -framework AppKit -framework SafariServices \
    "$root/macos/Knopka.m" -o "$app/Contents/MacOS/Knopka"
xcrun --sdk macosx clang "${compiler_flags[@]}" -fapplication-extension -Wl,-e,_NSExtensionMain \
    -framework Foundation "$root/macos/SafariWebExtensionHandler.m" -o "$extension/Contents/MacOS/KnopkaExtension"

sign_flags=(--sign "$identity" --force --options runtime --entitlements "$root/macos/Sandbox.entitlements")
if [[ "$identity" == "-" ]]; then sign_flags+=(--timestamp=none); fi
/usr/bin/codesign "${sign_flags[@]}" "$extension"
/usr/bin/codesign "${sign_flags[@]}" "$app"
/usr/bin/codesign --verify --deep --strict "$app"

rm -rf "$output/Knopka.app"
mv "$app" "$output/Knopka.app"
echo "Собрано $output/Knopka.app"
if [[ "$identity" == "-" ]]; then
    echo "Локальная подпись ad hoc. Для обычной установки в Safari нужна подпись Apple."
fi
