#!/bin/sh
# Sign outpost.exe with Azure Artifact Signing (formerly Trusted Signing),
# on Linux, with Jsign. A signature from a trusted CA lets Windows Smart App
# Control run the client and lets SmartScreen show a known publisher.
#
#   scripts/sign-windows.sh [path/to/outpost.exe]
#
# Settings, as environment variables:
#   OUTPOST_SIGN_ENDPOINT  the account's region endpoint, such as
#                          weu.codesigning.azure.net or eus.codesigning.azure.net
#   OUTPOST_SIGN_ACCOUNT   the Artifact Signing account name
#   OUTPOST_SIGN_PROFILE   the certificate profile name
#   AZURE_TENANT_ID, AZURE_CLIENT_ID, AZURE_CLIENT_SECRET
#                          a service principal with the "Certificate Profile
#                          Signer" role on the profile (named "Trusted Signing
#                          …" or "Artifact Signing …" in the portal). Without them
#                          the script asks the Azure CLI (`az login`) for a token.
#   JSIGN                  how to run Jsign (default: `jsign`, else
#                          `java -jar $JSIGN_JAR`)
#
# Jsign 7.6 or newer: https://github.com/ebourg/jsign/releases
set -eu

root=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
exe=${1:-$root/windows/target/x86_64-pc-windows-msvc/release/outpost.exe}

fail() {
  echo "sign-windows: $*" >&2
  exit 1
}

[ -f "$exe" ] || fail "no file at $exe. Build it with scripts/build-windows.sh."
: "${OUTPOST_SIGN_ENDPOINT:?set OUTPOST_SIGN_ENDPOINT, such as weu.codesigning.azure.net}"
: "${OUTPOST_SIGN_ACCOUNT:?set OUTPOST_SIGN_ACCOUNT to the Artifact Signing account name}"
: "${OUTPOST_SIGN_PROFILE:?set OUTPOST_SIGN_PROFILE to the certificate profile name}"

if [ -n "${JSIGN:-}" ]; then
  jsign=$JSIGN
elif command -v jsign >/dev/null 2>&1; then
  jsign=jsign
elif [ -n "${JSIGN_JAR:-}" ]; then
  jsign="java -jar $JSIGN_JAR"
else
  fail "Jsign is not installed. Install it, or set JSIGN_JAR to jsign-<version>.jar."
fi

if [ -n "${AZURE_TENANT_ID:-}" ] && [ -n "${AZURE_CLIENT_ID:-}" ] && [ -n "${AZURE_CLIENT_SECRET:-}" ]; then
  # Jsign reads the service principal from these variables itself.
  set -- --storetype TRUSTEDSIGNING --keystore "$OUTPOST_SIGN_ENDPOINT"
else
  command -v az >/dev/null 2>&1 \
    || fail "set AZURE_TENANT_ID, AZURE_CLIENT_ID and AZURE_CLIENT_SECRET, or install the Azure CLI and run az login."
  token=$(az account get-access-token --resource https://codesigning.azure.net --query accessToken --output tsv) \
    || fail "the Azure CLI gave no access token. Run az login."
  set -- --storetype TRUSTEDSIGNING --keystore "$OUTPOST_SIGN_ENDPOINT" --storepass "$token"
fi

# shellcheck disable=SC2086 # $jsign may be "java -jar <jar>".
$jsign "$@" \
  --alias "$OUTPOST_SIGN_ACCOUNT/$OUTPOST_SIGN_PROFILE" \
  --alg SHA-256 \
  --name outpost \
  --url https://github.com/amirhosseindavoody/outpost \
  "$exe"
echo "Signed $exe." >&2
