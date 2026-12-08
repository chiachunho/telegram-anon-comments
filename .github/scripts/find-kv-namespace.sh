#!/usr/bin/env bash
# Print the id of the KV namespace with the given title, or nothing if there is none.
# Uses CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID, the same endpoint wrangler lists namespaces with.
set -euo pipefail

title="$1"
page=1
while :; do
  response=$(curl -sS --fail-with-body \
    -H "Authorization: Bearer ${CLOUDFLARE_API_TOKEN}" \
    "https://api.cloudflare.com/client/v4/accounts/${CLOUDFLARE_ACCOUNT_ID}/storage/kv/namespaces?per_page=100&page=${page}&order=title&direction=asc") || {
    echo "::error::Listing KV namespaces failed: $(echo "$response" | jq -c '.errors' 2>/dev/null || echo "$response")" >&2
    exit 1
  }
  id=$(echo "$response" | jq -r --arg title "$title" '.result[] | select(.title == $title) | .id' | head -n1)
  if [ -n "$id" ]; then echo "$id"; exit 0; fi
  count=$(echo "$response" | jq '.result | length // 0')
  if [ "${count:-0}" -lt 100 ]; then exit 0; fi
  page=$((page + 1))
done
