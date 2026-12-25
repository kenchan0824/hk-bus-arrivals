import { join } from 'node:path';
import {
  OPERATORS,
  HttpError,
  createHttpClient,
  summarizeStopsDocument,
  type HttpClientOptions,
} from '../shared';
import { STOPS_META_FILENAME, parseStopsMeta, stopsFilename } from './meta';
import { atomicWriteText } from './fs';

export interface SeedOptions {
  outputDir: string;
  /** Base URL of the current production deployment; absent on a first-ever build. */
  productionBaseUrl?: string;
  httpOptions?: HttpClientOptions;
}

function isHttpNotFound(error: unknown): boolean {
  return error instanceof HttpError && error.status === 404;
}

/**
 * Seeds the working directory with the current production deployment's
 * published Stop files and meta. Returns false when there is no production
 * deployment (no URL configured, or the deployment has no published meta yet).
 */
export async function seedFromProduction(options: SeedOptions): Promise<boolean> {
  const rawBaseUrl = options.productionBaseUrl?.trim();
  if (rawBaseUrl === undefined || rawBaseUrl === '') {
    return false;
  }
  const baseUrl = rawBaseUrl.replace(/\/+$/, '');

  const http = createHttpClient(options.httpOptions);

  let metaText: string;
  try {
    metaText = await http.getText(`${baseUrl}/${STOPS_META_FILENAME}`);
  } catch (error) {
    if (isHttpNotFound(error)) {
      return false;
    }
    throw error;
  }

  const meta = parseStopsMeta(metaText, `production ${STOPS_META_FILENAME}`);
  const seededOperators = OPERATORS.filter((operator) => meta.operators[operator] !== undefined);

  for (const operator of seededOperators) {
    const filename = stopsFilename(operator);
    const fileText = await http.getText(`${baseUrl}/${filename}`);
    const summary = summarizeStopsDocument(operator, fileText);
    const metaEntry = meta.operators[operator];
    if (
      metaEntry !== undefined &&
      (metaEntry.sha1 !== summary.sha1 || metaEntry.stops_count !== summary.stops_count)
    ) {
      throw new Error(
        `Production ${filename} does not match ${STOPS_META_FILENAME} (sha1/stops_count mismatch)`,
      );
    }
    await atomicWriteText(join(options.outputDir, filename), fileText);
  }

  await atomicWriteText(join(options.outputDir, STOPS_META_FILENAME), metaText);
  return true;
}
