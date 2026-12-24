import { describe, expect, it } from 'vitest';
import { StopValidationError, type Stop } from '../src/shared/stop';
import { serializeStopsDocument, sortStops } from '../src/shared/serialization';

const coordinates = { lat: 22.3193, lon: 114.1694 };
const geohash = 'wecnvzp';

function makeStop(operator: Stop['operator'], stopId: string, name = stopId): Stop {
  return {
    operator,
    stop_id: stopId,
    name_tc: `中${name}`,
    name_sc: `中${name}`,
    name_en: `Stop ${name}`,
    ...coordinates,
    geohash,
  };
}

describe('sortStops', () => {
  it('sorts by operator then stop_id without mutating the input', () => {
    const stops = [
      makeStop('NLB', 'NLB-1'),
      makeStop('KMB', 'KMB-2'),
      makeStop('CTB', 'CTB-1'),
      makeStop('KMB', 'KMB-1'),
      makeStop('GMB', 'GMB-1'),
    ];
    const originalOrder = [...stops];

    expect(sortStops(stops).map((stop) => `${stop.operator}/${stop.stop_id}`)).toEqual([
      'CTB/CTB-1',
      'GMB/GMB-1',
      'KMB/KMB-1',
      'KMB/KMB-2',
      'NLB/NLB-1',
    ]);
    expect(stops).toEqual(originalOrder);
  });
});

describe('serializeStopsDocument', () => {
  it('writes the exact document shape, canonical key order, and trailing newline', () => {
    const stopA: Stop = {
      geohash,
      lon: 114.1694,
      lat: 22.3193,
      name_en: 'Stop A',
      name_sc: '中A',
      name_tc: '中A',
      stop_id: 'A',
      operator: 'KMB',
    };
    const stopB = makeStop('KMB', 'B');

    const serialized = serializeStopsDocument('KMB', [stopB, stopA]);

    expect(serialized).toBe(
      `{
  "schema_version": 1,
  "operator": "KMB",
  "stops": [
    {
      "operator": "KMB",
      "stop_id": "A",
      "name_tc": "中A",
      "name_sc": "中A",
      "name_en": "Stop A",
      "lat": 22.3193,
      "lon": 114.1694,
      "geohash": "wecnvzp"
    },
    {
      "operator": "KMB",
      "stop_id": "B",
      "name_tc": "中B",
      "name_sc": "中B",
      "name_en": "Stop B",
      "lat": 22.3193,
      "lon": 114.1694,
      "geohash": "wecnvzp"
    }
  ]
}
`,
    );
  });

  it('produces identical bytes when input order changes', () => {
    const stops = [makeStop('CTB', '3'), makeStop('CTB', '1'), makeStop('CTB', '2')];

    expect(serializeStopsDocument('CTB', stops)).toBe(
      serializeStopsDocument('CTB', [...stops].reverse()),
    );
  });

  it('rejects invalid Stops, Stops from another operator, and duplicate stop ids', () => {
    expect(() =>
      serializeStopsDocument('KMB', [{ ...makeStop('KMB', 'A'), geohash: 'invalid' }]),
    ).toThrow(StopValidationError);

    expect(() => serializeStopsDocument('KMB', [makeStop('CTB', 'A')])).toThrow(
      StopValidationError,
    );

    expect(() =>
      serializeStopsDocument('KMB', [makeStop('KMB', 'A'), makeStop('KMB', 'A')]),
    ).toThrow(StopValidationError);
  });
});
