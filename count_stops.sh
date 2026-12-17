#!/usr/bin/env bash
set -euo pipefail

# Requires: curl, jq, xargs
PARALLEL=20
TMP_DIR=$(mktemp -d)
trap 'rm -rf "$TMP_DIR"' EXIT

echo "1/4 Fetching KMB & LWB stops (bulk endpoint)..."
KMB_COUNT=$(curl -s "https://data.etabus.gov.hk/v1/transport/kmb/stop" | jq '.data | length')
echo "    KMB/LWB: $KMB_COUNT"

echo "2/4 Crawling Citybus (CTB) routes -> route-stops..."
curl -s "https://rt.data.gov.hk/v2/transport/citybus/route/CTB" \
  | jq -r '.data[].route | "https://rt.data.gov.hk/v2/transport/citybus/route-stop/CTB/\(.)/inbound\nhttps://rt.data.gov.hk/v2/transport/citybus/route-stop/CTB/\(.)/outbound"' \
  | xargs -P "$PARALLEL" -I {} curl -s "{}" \
  | jq -r '.data[]?.stop' \
  | sort -u > "$TMP_DIR/ctb_ids.txt"
CTB_COUNT=$(wc -l < "$TMP_DIR/ctb_ids.txt" | tr -d ' ')
echo "    CTB:     $CTB_COUNT"

echo "3/4 Crawling New Lantao Bus (NLB) routes -> stops..."
curl -s "https://rt.data.gov.hk/v2/transport/nlb/route.php?action=list" \
  | jq -r '.routes[].routeId' \
  | xargs -P "$PARALLEL" -I {} curl -s "https://rt.data.gov.hk/v2/transport/nlb/stop.php?action=list&routeId={}" \
  | jq -r '.stops[]?.stopId' \
  | sort -u > "$TMP_DIR/nlb_ids.txt"
NLB_COUNT=$(wc -l < "$TMP_DIR/nlb_ids.txt" | tr -d ' ')
echo "    NLB:     $NLB_COUNT"

echo "4/4 Crawling Green Minibus (GMB) regions -> variants -> route-stops..."
curl -s "https://data.etagmb.gov.hk/route" \
  | jq -r '.data.routes | to_entries[] | .key as $reg | .value[] | "https://data.etagmb.gov.hk/route/\($reg)/\(.)"' \
  | xargs -P "$PARALLEL" -I {} curl -s "{}" \
  | jq -r '.data[]? | .route_id as $id | .directions[]? | "https://data.etagmb.gov.hk/route-stop/\($id)/\(.route_seq)"' \
  | sort -u \
  | xargs -P "$PARALLEL" -I {} curl -s "{}" \
  | jq -r '.data.route_stops[]?.stop_id' \
  | sort -u > "$TMP_DIR/gmb_ids.txt"
GMB_COUNT=$(wc -l < "$TMP_DIR/gmb_ids.txt" | tr -d ' ')
echo "    GMB:     $GMB_COUNT"

TOTAL=$((KMB_COUNT + CTB_COUNT + NLB_COUNT + GMB_COUNT))

echo "----------------------------------------"
printf "KMB / LWB : %6d\n" "$KMB_COUNT"
printf "Citybus   : %6d\n" "$CTB_COUNT"
printf "NLB       : %6d\n" "$NLB_COUNT"
printf "GMB       : %6d\n" "$GMB_COUNT"
echo "----------------------------------------"
printf "TOTAL     : %6d\n" "$TOTAL"
