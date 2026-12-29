#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

DRY_RUN=0
if [[ "${1:-}" == "--dry-run" ]]; then
  DRY_RUN=1
fi

if ! command -v xcodegen >/dev/null 2>&1; then
  echo "Missing xcodegen. Install with: brew install xcodegen" >&2
  exit 1
fi

TEAM_ID=""
BUNDLE_ID=""
if [[ "$DRY_RUN" -eq 0 ]]; then
  SIGNING_FILE="$ROOT/Signing.local.xcconfig"
  if [[ ! -f "$SIGNING_FILE" ]]; then
    echo "Missing ios/Signing.local.xcconfig." >&2
    echo "Copy ios/Signing.local.xcconfig.example -> ios/Signing.local.xcconfig and set DEVELOPMENT_TEAM + GRADEVIEWER_BUNDLE_ID." >&2
    exit 1
  fi

  TEAM_ID="$(awk -F= '/^[[:space:]]*DEVELOPMENT_TEAM[[:space:]]*=/{sub(/\/\/.*$/,"",$2); gsub(/[[:space:]]/,"",$2); print $2}' "$SIGNING_FILE" | tail -n 1)"
  BUNDLE_ID="$(awk -F= '/^[[:space:]]*GRADEVIEWER_BUNDLE_ID[[:space:]]*=/{sub(/\/\/.*$/,"",$2); gsub(/[[:space:]]/,"",$2); print $2}' "$SIGNING_FILE" | tail -n 1)"

  if [[ -z "$TEAM_ID" || "$TEAM_ID" == "YOUR_TEAM_ID" || ! "$TEAM_ID" =~ ^[A-Z0-9]{10}$ ]]; then
    echo "Invalid DEVELOPMENT_TEAM in ios/Signing.local.xcconfig (expected 10-character Apple Team ID)." >&2
    exit 1
  fi
  if [[ -z "$BUNDLE_ID" || "$BUNDLE_ID" == "com.yourname.GradeViewer" ]]; then
    echo "Set a unique reverse-DNS GRADEVIEWER_BUNDLE_ID in ios/Signing.local.xcconfig." >&2
    exit 1
  fi
fi

xcodegen generate >/dev/null

BUILD_DIR="$ROOT/build"
ARCHIVE_PATH="$BUILD_DIR/GradeViewer.xcarchive"
EXPORT_DIR="$BUILD_DIR/export"
EXPORT_PLIST="$BUILD_DIR/ExportOptions.plist"
LOG_FILE="$BUILD_DIR/archive.log"
rm -rf "$ARCHIVE_PATH" "$EXPORT_DIR" "$EXPORT_PLIST" "$LOG_FILE"
mkdir -p "$BUILD_DIR"

if [[ "$DRY_RUN" -eq 1 ]]; then
  echo "Running Release archive dry-run (unsigned, generic/platform=iOS)..."
  if ! xcodebuild archive \
    -project "$ROOT/GradeViewer.xcodeproj" \
    -scheme GradeViewer \
    -configuration Release \
    -destination "generic/platform=iOS" \
    -archivePath "$ARCHIVE_PATH" \
    CODE_SIGNING_ALLOWED=NO >"$LOG_FILE" 2>&1; then
    tail -n 60 "$LOG_FILE" >&2
    exit 1
  fi
  tail -n 15 "$LOG_FILE"

  APP="$ARCHIVE_PATH/Products/Applications/GradeViewer.app"
  test -f "$APP/Info.plist"
  test -f "$APP/PrivacyInfo.xcprivacy"
  test -f "$APP/Assets.car"
  plutil -extract ITSAppUsesNonExemptEncryption raw "$APP/Info.plist" | grep -qx "false"
  plutil -extract NSFaceIDUsageDescription raw "$APP/Info.plist" >/dev/null
  echo "Release archive dry-run passed:"
  echo "  Archive: $ARCHIVE_PATH"
  echo "  PrivacyInfo.xcprivacy: present"
  echo "  Assets.car: present"
  echo "  ITSAppUsesNonExemptEncryption: false"
  rm -rf "$BUILD_DIR"
  exit 0
fi

AUTH_ARGS=()
if [[ -n "${ASC_KEY_PATH:-}" && -n "${ASC_KEY_ID:-}" && -n "${ASC_ISSUER_ID:-}" ]]; then
  AUTH_ARGS=(
    -authenticationKeyPath "$ASC_KEY_PATH"
    -authenticationKeyID "$ASC_KEY_ID"
    -authenticationKeyIssuerID "$ASC_ISSUER_ID"
  )
fi

echo "Archiving Release build for $BUNDLE_ID (Team $TEAM_ID)..."
xcodebuild archive \
  -project "$ROOT/GradeViewer.xcodeproj" \
  -scheme GradeViewer \
  -configuration Release \
  -destination "generic/platform=iOS" \
  -archivePath "$ARCHIVE_PATH" \
  -allowProvisioningUpdates \
  ${AUTH_ARGS[@]+"${AUTH_ARGS[@]}"}

sed "s/__DEVELOPMENT_TEAM__/$TEAM_ID/g" "$ROOT/Config/ExportOptions.plist.template" > "$EXPORT_PLIST"

echo "Uploading archive to App Store Connect / TestFlight..."
xcodebuild -exportArchive \
  -archivePath "$ARCHIVE_PATH" \
  -exportOptionsPlist "$EXPORT_PLIST" \
  -exportPath "$EXPORT_DIR" \
  -allowProvisioningUpdates \
  ${AUTH_ARGS[@]+"${AUTH_ARGS[@]}"}

echo "Upload complete. Check App Store Connect -> TestFlight in ~5 minutes."
