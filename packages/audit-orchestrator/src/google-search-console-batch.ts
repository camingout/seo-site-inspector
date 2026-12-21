import {
  GoogleSearchConsoleError,
  inspectGoogleIndexedUrl,
  type GoogleSearchConsoleErrorCode,
  type GoogleUrlInspectionResult,
} from './google-search-console-client.js';
import {
  GOOGLE_INSPECTION_MAX_URLS_PER_AUDIT,
  isValidGoogleSearchConsoleProperty,
  type GoogleInspectionSample,
} from './google-search-console-sampling.js';

export interface InspectGoogleUrlSampleInput {
  sample: GoogleInspectionSample;
  accessToken: string;
  languageCode?: string;
}

export interface GoogleInspectionFailure {
  inspectionUrl: string;
  code: GoogleSearchConsoleErrorCode;
  httpStatus: number | null;
}

export interface GoogleInspectionBatchResult {
  siteUrl: string;
  selectedUrlCount: number;
  attemptedUrlCount: number;
  inspectedUrlCount: number;
  remainingUrlCount: number;
  results: GoogleUrlInspectionResult[];
  failures: GoogleInspectionFailure[];
  stoppedReason: 'unauthorized' | 'forbidden' | 'quota_exceeded' | null;
}

const STOP_BATCH_CODES = new Set<GoogleSearchConsoleErrorCode>([
  'unauthorized',
  'forbidden',
  'quota_exceeded',
]);

/**
 * Inspects a previously selected URL sample sequentially.
 * Authentication, permission and quota failures stop the batch so that
 * remaining URLs are not needlessly submitted or repeatedly rejected.
 * This helper does not implement persistent daily quota accounting.
 */
export async function inspectGoogleUrlSample(
  input: InspectGoogleUrlSampleInput,
  fetcher: typeof fetch = fetch,
): Promise<GoogleInspectionBatchResult> {
  if (typeof input.accessToken !== 'string' || !input.accessToken.trim()) {
    throw new GoogleSearchConsoleError('invalid_input', 'accessToken is required.');
  }

  const { sample } = input;
  if (!sample || !Array.isArray(sample.urls) || typeof sample.siteUrl !== 'string' ||
      !isValidGoogleSearchConsoleProperty(sample.siteUrl)) {
    throw new GoogleSearchConsoleError('invalid_input', 'A valid Search Console property and URL inspection sample are required.');
  }
  const siteUrl = sample.siteUrl.trim();
  if (sample.urls.length > GOOGLE_INSPECTION_MAX_URLS_PER_AUDIT) {
    throw new RangeError('A Google inspection sample cannot exceed 50 URLs.');
  }

  const results: GoogleUrlInspectionResult[] = [];
  const failures: GoogleInspectionFailure[] = [];
  let attemptedUrlCount = 0;
  let stoppedReason: GoogleInspectionBatchResult['stoppedReason'] = null;

  for (const inspectionUrl of sample.urls) {
    attemptedUrlCount += 1;
    try {
      const result = await inspectGoogleIndexedUrl({
        inspectionUrl,
        siteUrl,
        accessToken: input.accessToken.trim(),
        ...(input.languageCode ? { languageCode: input.languageCode } : {}),
      }, fetcher);
      results.push(result);
    } catch (error) {
      if (!(error instanceof GoogleSearchConsoleError)) throw error;
      failures.push({
        inspectionUrl,
        code: error.code,
        httpStatus: error.httpStatus,
      });
      if (STOP_BATCH_CODES.has(error.code)) {
        stoppedReason = error.code as GoogleInspectionBatchResult['stoppedReason'];
        break;
      }
    }
  }

  return {
    siteUrl,
    selectedUrlCount: sample.urls.length,
    attemptedUrlCount,
    inspectedUrlCount: results.length,
    remainingUrlCount: sample.urls.length - attemptedUrlCount,
    results,
    failures,
    stoppedReason,
  };
}
