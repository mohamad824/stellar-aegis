#!/usr/bin/env bash
# Judge one-command verification from a clean clone:
#   git clone https://github.com/mohamad824/stellar-praesidium
#   cd stellar-praesidium && ./verify.sh
# python3 >= 3.9 standard library only. No install, no network,
# no secret, no account, no personal configuration.
set -u
cd "$(dirname "$0")/independent-validation"
exec ./reproduce.sh "$@"
