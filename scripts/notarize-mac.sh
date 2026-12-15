#!/bin/bash
# Called explicitly by a maintainer. Submits a signed app to Apple's notary service.
set -euo pipefail
cd "$(dirname "$0")/.."
: "${DEVELOPER_ID_APPLICATION:?Set a Developer ID Application identity available in Keychain}"
: "${NOTARY_PROFILE:?Set the name of a stored notarytool Keychain profile}"
if [[ "$DEVELOPER_ID_APPLICATION" != "Developer ID Application: "* ]];then
  echo "Use a Developer ID Application identity." >&2
  exit 2
fi
root="$PWD/dist/notarized"
mkdir -p "$root"
bash scripts/mac-app.sh "$root"
app="$root/Corona.app"
codesign --verify --deep --strict --verbose=2 "$app"
ditto -c -k --keepParent "$app" "$root/Submission.zip"
xcrun notarytool submit "$root/Submission.zip" --keychain-profile "$NOTARY_PROFILE" --wait
xcrun stapler staple "$app"
xcrun stapler validate "$app"
spctl --assess --type execute --verbose=2 "$app"
ditto -c -k --keepParent "$app" "$root/Corona-Mac.zip"
shasum -a 256 "$root/Corona-Mac.zip"
