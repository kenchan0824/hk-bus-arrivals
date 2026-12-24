const BASE32 = '0123456789bcdefghjkmnpqrstuvwxyz';

/**
 * Encodes WGS84 coordinates as a standard geohash.
 * Precision 7 is the Stop index precision used by HK Bus Arrivals.
 */
export function encodeGeohash(latitude: number, longitude: number, precision = 7): string {
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) {
    throw new RangeError(`Latitude must be between -90 and 90, got ${latitude}`);
  }
  if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
    throw new RangeError(`Longitude must be between -180 and 180, got ${longitude}`);
  }
  if (!Number.isInteger(precision) || precision < 1) {
    throw new RangeError(`Precision must be a positive integer, got ${precision}`);
  }

  let latMin = -90;
  let latMax = 90;
  let lonMin = -180;
  let lonMax = 180;

  let hash = '';
  let bits = 0;
  let charValue = 0;
  let isLongitude = true;

  while (hash.length < precision) {
    if (isLongitude) {
      const mid = (lonMin + lonMax) / 2;
      if (longitude >= mid) {
        charValue = (charValue << 1) | 1;
        lonMin = mid;
      } else {
        charValue <<= 1;
        lonMax = mid;
      }
    } else {
      const mid = (latMin + latMax) / 2;
      if (latitude >= mid) {
        charValue = (charValue << 1) | 1;
        latMin = mid;
      } else {
        charValue <<= 1;
        latMax = mid;
      }
    }

    isLongitude = !isLongitude;
    bits += 1;

    if (bits === 5) {
      hash += BASE32.charAt(charValue);
      bits = 0;
      charValue = 0;
    }
  }

  return hash;
}
