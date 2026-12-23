import { describe, expect, it } from 'vitest';
import { StopValidationError, normalizeStop, validateStop } from '../src/shared/stop';

const validStop = {
  operator: 'KMB' as const,
  stop_id: 'STOP-1',
  name_tc: '中環',
  name_sc: '中环',
  name_en: 'Central',
  lat: 22.3193,
  lon: 114.1694,
  geohash: 'wecnvzp',
};

describe('validateStop', () => {
  it('accepts a complete Stop with a matching precision-7 geohash', () => {
    expect(validateStop(validStop)).toEqual(validStop);
  });

  it.each([
    ['operator', 'UNKNOWN'],
    ['stop_id', ''],
    ['name_tc', ''],
    ['name_sc', 123],
    ['name_en', null],
    ['lat', 91],
    ['lon', -181],
    ['geohash', 'not-a-geohash'],
  ])('rejects invalid %s', (field, value) => {
    expect(() => validateStop({ ...validStop, [field]: value })).toThrow(StopValidationError);
  });

  it.each(['operator', 'stop_id', 'name_tc', 'name_sc', 'name_en', 'lat', 'lon', 'geohash'])(
    'rejects a Stop missing %s',
    (field) => {
      const candidate: Record<string, unknown> = { ...validStop };
      delete candidate[field];
      expect(() => validateStop(candidate)).toThrow(StopValidationError);
    },
  );

  it('rejects non-finite coordinates', () => {
    expect(() => validateStop({ ...validStop, lat: Number.NaN })).toThrow(StopValidationError);
    expect(() => validateStop({ ...validStop, lon: Number.POSITIVE_INFINITY })).toThrow(
      StopValidationError,
    );
  });

  it('rejects a geohash that does not match the Stop coordinates', () => {
    expect(() => validateStop({ ...validStop, geohash: 'wecnwpe' })).toThrow(StopValidationError);
  });
});

describe('normalizeStop', () => {
  const rawStop = {
    operator: 'CTB' as const,
    stop_id: '  CTB-1  ',
    name_tc: '  金鐘  ',
    name_sc: ' 金钟 ',
    name_en: ' Admiralty ',
    lat: 22.2783,
    lon: 114.1747,
  };

  it('trims fields and derives the precision-7 geohash', () => {
    expect(normalizeStop(rawStop)).toEqual({
      operator: 'CTB',
      stop_id: 'CTB-1',
      name_tc: '金鐘',
      name_sc: '金钟',
      name_en: 'Admiralty',
      lat: 22.2783,
      lon: 114.1747,
      geohash: 'wecnwpe',
    });
  });

  it('fills every missing language name from the available English name', () => {
    expect(
      normalizeStop({
        operator: 'NLB',
        stop_id: 'NLB-1',
        name_en: 'Mui Wo',
        lat: 22.2106,
        lon: 113.9756,
      }),
    ).toMatchObject({
      name_tc: 'Mui Wo',
      name_sc: 'Mui Wo',
      name_en: 'Mui Wo',
    });
  });

  it('uses Traditional Chinese as the fallback for missing languages', () => {
    expect(
      normalizeStop({
        operator: 'GMB',
        stop_id: 'GMB-1',
        name_tc: '旺角',
        name_en: 'Mong Kok',
        lat: 22.3193,
        lon: 114.1694,
      }),
    ).toMatchObject({
      name_tc: '旺角',
      name_sc: '旺角',
      name_en: 'Mong Kok',
    });
  });

  it('uses Simplified Chinese as the fallback when Traditional Chinese is missing', () => {
    expect(
      normalizeStop({
        operator: 'GMB',
        stop_id: 'GMB-2',
        name_sc: '旺角',
        name_en: 'Mong Kok',
        lat: 22.3193,
        lon: 114.1694,
      }),
    ).toMatchObject({
      name_tc: '旺角',
      name_sc: '旺角',
      name_en: 'Mong Kok',
    });
  });

  it('treats blank names as missing', () => {
    expect(
      normalizeStop({
        operator: 'KMB',
        stop_id: 'KMB-1',
        name_tc: '   ',
        name_en: 'Central',
        lat: 22.3193,
        lon: 114.1694,
      }),
    ).toMatchObject({
      name_tc: 'Central',
      name_sc: 'Central',
      name_en: 'Central',
    });
  });

  it('rejects a Stop with no names, blank stop id, or invalid coordinates', () => {
    expect(() =>
      normalizeStop({ operator: 'KMB', stop_id: 'KMB-1', lat: 22.3193, lon: 114.1694 }),
    ).toThrow(StopValidationError);
    expect(() =>
      normalizeStop({
        operator: 'KMB',
        stop_id: '   ',
        name_en: 'Central',
        lat: 22.3193,
        lon: 114.1694,
      }),
    ).toThrow(StopValidationError);
    expect(() =>
      normalizeStop({
        operator: 'KMB',
        stop_id: 'KMB-1',
        name_en: 'Central',
        lat: 100,
        lon: 114.1694,
      }),
    ).toThrow(StopValidationError);
  });
});
