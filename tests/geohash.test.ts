import { describe, expect, it } from 'vitest';
import { encodeGeohash } from '../src/shared/geohash';

describe('encodeGeohash', () => {
  it.each([
    [22.3193, 114.1694, 'wecnvzp'],
    [22.2783, 114.1747, 'wecnwpe'],
    [22.3, 114.1, 'wecnu7t'],
    [22.4445, 114.0222, 'wecpdtu'],
    [22.2667, 114.25, 'wecnxvd'],
    [22.2106, 113.9756, 'wecn3e6'],
  ])('encodes Hong Kong coordinates (%f, %f) to precision 7 geohash %s', (lat, lon, expected) => {
    expect(encodeGeohash(lat, lon)).toBe(expected);
  });

  it('supports another precision when requested', () => {
    expect(encodeGeohash(22.3193, 114.1694, 5)).toBe('wecnv');
  });

  it('rejects coordinates outside the valid latitude/longitude range', () => {
    expect(() => encodeGeohash(91, 114.1694)).toThrow(RangeError);
    expect(() => encodeGeohash(22.3193, -181)).toThrow(RangeError);
  });

  it('rejects invalid precision', () => {
    expect(() => encodeGeohash(22.3193, 114.1694, 0)).toThrow(RangeError);
    expect(() => encodeGeohash(22.3193, 114.1694, 1.5)).toThrow(RangeError);
  });
});
