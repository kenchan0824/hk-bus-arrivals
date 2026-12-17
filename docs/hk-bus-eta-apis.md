# HK bus ETA from a stop

Scope: KMB (+LWB), Citybus, NLB, GMB. All endpoints are `GET` and return JSON. Verified 2026-12-16/17.

Each operator has its own stop ID. There is no shared cross-operator stop ID.

All endpoints below send `access-control-allow-origin: *`, so a browser/PWA can call them directly.

## 1. Query all ETA at a stop

| Operator | Request | Required | Response |
|---|---|---|---|
| KMB | `https://data.etabus.gov.hk/v1/transport/kmb/stop-eta/{stop}` | `stop` | One row per `(route, dir, service_type, eta_seq)`; includes `route`, `dest_en`, `eta`. |
| Citybus | `https://rt.data.gov.hk/v1/transport/batch/stop-eta/CTB/{stop}` | `stop` | One row per `(route, dir, eta_seq)`; includes `route`, `dest`, `eta`. |
| NLB | `https://rt.data.gov.hk/v1/transport/batch/stop-eta/NLB/{stop}` | `stop` | One row per arrival; includes `route`, `dest`, `eta`. `dir`, `seq`, `eta_seq` are null. |
| GMB | `https://data.etagmb.gov.hk/eta/stop/{stop_id}` | `stop_id` | Grouped by `(route_id, route_seq, stop_seq)`; each group has a nested `eta[]`. |

Notes:

- **KMB:** no route or `service_type` needed for the stop board. The payload has no `stop` field, and `eta` can be null.
- **Citybus:** native `/stop-eta/CTB/{stop}` returns `422`; use the batch URL above.
- **NLB:** native ETA requires `routeId` and `stopId`; the batch URL is the stop-only path. Missing `routeId` fails silently with HTTP 200.
- **GMB:** flatten `data[].eta[]` to get one arrival per row. Each ETA item has `eta_seq`, `diff` (minutes), `timestamp` (ETA time), and remarks.

## 2. Get the route code and destination

| Operator | From the stop ETA | Extra call |
|---|---|---|
| KMB | `route`, `dir`, `dest_en` already present | none |
| Citybus | `route`, `dir`, `dest` already present | none |
| NLB | `route`, `dest` present; `routeId` absent | `https://rt.data.gov.hk/v1.1/transport/batch/stop-route/NLB/{stop}` for `routeId` and `routeName`. |
| GMB | only `route_id`, `route_seq`, `stop_seq` | `https://data.etagmb.gov.hk/route/{route_id}` for `region`, `route_code`, and `directions[].dest_en`. |

### NLB

Example `data[]` entry from the stop-route response:

```json
{
  "route": "1",
  "routeId": 2,
  "routeName": "Tai O > Mui Wo Ferry Pier"
}
```

`routeName` gives the origin and destination. `routeId` is the value needed for a targeted ETA query.

Note: NLB route IDs are per direction. `https://rt.data.gov.hk/v2/transport/nlb/route.php?action=list` returns one entry per direction (e.g. `routeId: 1` is "Mui Wo Ferry Pier > Tai O", while the other direction has its own `routeId`), each with `routeName_e` in `origin > destination` form.

### GMB

Example `data[]` entry from the stop ETA response:

```json
{
  "route_id": 2006408,
  "route_seq": 1,
  "stop_seq": 1,
  "eta": []
}
```

Resolve the route:

```http
GET https://data.etagmb.gov.hk/route/2006408
```

Response, trimmed to `data[0]`:

```json
{
  "region": "HKI",
  "route_code": "1",
  "directions": [
    {
      "route_seq": 1,
      "orig_en": "The Peak (Public Transport Terminus)",
      "dest_en": "Central (Hong Kong Station Public Transport Interchange)"
    },
    {
      "route_seq": 2,
      "orig_en": "Central (Hong Kong Station Public Transport Interchange)",
      "dest_en": "The Peak (Public Transport Terminus)"
    }
  ]
}
```

Pick the direction whose `route_seq` matches the ETA group. That gives the route code and destination.

## 3. Stop lists and coordinates

There is no single cross-operator stop list. Stop coordinates per operator:

| Operator | Endpoint | Coordinates | Notes |
|---|---|---|---|
| KMB/LWB | `https://data.etabus.gov.hk/v1/transport/kmb/stop` | `lat`, `long` (strings) | Bulk list (~7k stops, ~1 MB). Send a normal browser `User-Agent` / `Accept: application/json`; requests without a UA saw `403`. |
| Citybus | No bulk stop list. | Single stop endpoint has `lat`, `long` (strings). | `https://rt.data.gov.hk/v2/transport/citybus/stop/{stop}` returns name, lat, long. `/v2/transport/citybus/stops` returns `422`. Build the index: route list → route-stop → unique stop IDs → stop detail. |
| NLB | Per-route list only. | `latitude`, `longitude` (strings) | `https://rt.data.gov.hk/v2/transport/nlb/stop.php?action=list&routeId={routeId}`. Without `routeId` returns `{"stops":[]}`. Build the index by crawling every route in `.../nlb/route.php?action=list` and deduping `stopId`. Stop IDs are numeric strings. |
| GMB | Per-stop detail. | `data.coordinates.wgs84.latitude/longitude` (numbers) | Route-stop gives IDs/names without coords: `https://data.etagmb.gov.hk/route-stop/{route_id}/{route_seq}`. Stop detail: `https://data.etagmb.gov.hk/stop/{stop_id}`. |

### Stop list response shapes

KMB `data[0]`:

```json
{"stop":"18492910339410B1","name_en":"CHUK YUEN ESTATE BUS TERMINUS","name_tc":"竹園邨總站","name_sc":"竹园邨总站","lat":"22.345415","long":"114.192640"}
```

Citybus `data` from `stop/{stop}`:

```json
{"stop":"002403","name_tc":"跑馬地 (上)","name_en":"Happy Valley (Upper)","lat":"22.264400182091","long":"114.18864188053","name_sc":"跑马地 (上)","data_timestamp":"2026-12-17T05:00:03+08:00"}
```

Citybus `route-stop/{route}/{dir}` entry (no coords):

```json
{"co":"CTB","route":"1","dir":"I","seq":1,"stop":"002403","data_timestamp":"2026-12-17T05:00:04+08:00"}
```

NLB `stops[0]` from `stop.php?action=list&routeId=1`:

```json
{"stopId":1,"stopName_e":"Mui Wo Ferry Pier","stopLocation_e":"Mui Wo Ferry Pier","latitude":"22.26466400","longitude":"114.00155400"}
```

(Response also includes `stopName_c/s`, `stopLocation_c/s`, `fare`, `fareHoliday`, `someDepartureObserveOnly`.)

GMB `route-stop/{id}/{seq}` entry (no coords):

```json
{"stop_seq":1,"stop_id":20014489,"name_tc":"山頂廣場（下層巴士總站）","name_sc":"山顶广场（下层巴士总站）","name_en":"The Peak Galleria (Bus Terminus under)"}
```

GMB `stop/{stop_id}` `data`:

```json
{"coordinates":{"wgs84":{"latitude":22.401405651712416,"longitude":113.97395942532658},"hk80":{"latitude":829138.9998000676,"longitude":815374.0004952265}},"enabled":true,"remarks_en":null,"data_timestamp":"2026-11-05T18:11:10.083+08:00"}
```

### Other list endpoints used for crawling

- KMB routes: `https://data.etabus.gov.hk/v1/transport/kmb/route/` → `data[]` with `route`, `bound`, `service_type`, `orig_en`, `dest_en`. Route-stops: `https://data.etabus.gov.hk/v1/transport/kmb/route-stop/{route}/{bound}/{service_type}`. Stop list endpoint above already covers all KMB/LWB stops, so no crawl is needed for coordinates.
- Citybus routes: `https://rt.data.gov.hk/v2/transport/citybus/route/CTB` → `data[]` with `route`, `orig_en`, `dest_en`. Route-stops: `https://rt.data.gov.hk/v2/transport/citybus/route-stop/CTB/{route}/inbound` and `/outbound`.
- NLB routes: `https://rt.data.gov.hk/v2/transport/nlb/route.php?action=list` → `routes[]` with `routeId`, `routeNo`, `routeName_e`, etc.
- GMB routes: `https://data.etagmb.gov.hk/route` → `data.routes` maps region (`HKI`, `KLN`, `NT`) → route codes. Route detail: `https://data.etagmb.gov.hk/route/{region}/{route_code}` (returns `route_id` and `directions`). Route-stops: `https://data.etagmb.gov.hk/route-stop/{route_id}/{route_seq}`.

## 4. Common stop schema (proposed)

Used to store stops of all operators in one index:

```ts
type Operator = "kmb" | "ctb" | "nlb" | "gmb";

interface Stop {
  id: string;        // "{operator}:{stopId}" stable unique key
  operator: Operator;
  stopId: string;    // operator-native ID (string; GMB IDs are numeric)
  nameEn: string;
  nameTc?: string;
  nameSc?: string;
  lat: number;       // parsed from operator string/number
  lng: number;
}
```

Stop IDs collide across operators (e.g. Citybus `002403` vs NLB `1`), so always key by `operator + stopId`.

## References

- KMB: [API spec](https://data.etabus.gov.hk/datagovhk/kmb_eta_api_specification.pdf)
- Citybus: [API spec](https://www.citybus.com.hk/datagovhk/bus_eta_spi_specifications.pdf)
- NLB: [API doc](http://www.nlb.com.hk/datagovhk/BusServiceOpenAPIDocumentation2.0.pdf)
- GMB: [API spec](https://data.etagmb.gov.hk/static/GMB_ETA_API_Specification.pdf)
