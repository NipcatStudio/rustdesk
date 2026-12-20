#!/usr/bin/env bash
set -euo pipefail

# Only the outer app receives the release entitlements. Do not preserve flags
# from a previous signature, even if signing an already packaged application.
app=$1
identity=$2
entitlements=$3
if [[ ${DRY_RUN:-false} == true && $identity != - ]]; then
  echo "Dry runs must use ad-hoc signing" >&2
  exit 1
fi
python3 "$(dirname "$0")/macos_signing.py" sign "$app" "$identity" "$entitlements"
