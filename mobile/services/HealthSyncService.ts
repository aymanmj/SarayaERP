import AsyncStorage from '@react-native-async-storage/async-storage';
import api from './api';

export type HealthDataSource = 'APPLE_HEALTHKIT' | 'GOOGLE_HEALTH_CONNECT';

export interface HealthSyncReading {
  externalId: string;
  source: HealthDataSource;
  recordedAt: string;
  heartRate?: number;
  respRate?: number;
  temperature?: number;
  o2Sat?: number;
  bpSystolic?: number;
  bpDiastolic?: number;
  weightKg?: number;
  heightCm?: number;
  deviceName?: string;
  note?: string;
}

export interface HealthSyncBatchResponse {
  syncedCount: number;
  deduplicatedCount: number;
  encounterId: number;
  items: Array<{
    id: number;
    externalId: string;
    source: HealthDataSource;
    status: 'created' | 'deduplicated';
  }>;
}

export interface NativeHealthAdapter {
  readonly source: HealthDataSource;
  isAvailable(): Promise<boolean>;
  requestPermissions(): Promise<boolean>;
  fetchReadingsSince(sinceIso: string): Promise<HealthSyncReading[]>;
}

const CURSOR_PREFIX = 'saraya_health_sync_cursor:';

export function validatePhysiologicalBounds(reading: HealthSyncReading): void {
  const checks: Array<[string, number | undefined, number, number]> = [
    ['heartRate', reading.heartRate, 20, 260],
    ['respRate', reading.respRate, 4, 80],
    ['temperature', reading.temperature, 30, 45],
    ['o2Sat', reading.o2Sat, 50, 100],
    ['bpSystolic', reading.bpSystolic, 40, 300],
    ['bpDiastolic', reading.bpDiastolic, 20, 200],
    ['weightKg', reading.weightKg, 0.3, 500],
    ['heightCm', reading.heightCm, 20, 260],
  ];

  let hasMetric = false;
  for (const [field, value, min, max] of checks) {
    if (value === undefined) continue;
    hasMetric = true;
    if (!Number.isFinite(value) || value < min || value > max) {
      throw new Error(`${field} out of physiological bounds (${min}..${max})`);
    }
  }
  if (!hasMetric) {
    throw new Error('At least one physiological metric is required');
  }
  if (
    reading.bpSystolic !== undefined &&
    reading.bpDiastolic !== undefined &&
    reading.bpSystolic <= reading.bpDiastolic
  ) {
    throw new Error('bpSystolic must exceed bpDiastolic');
  }
}

export function normalizeReading(
  raw: Omit<HealthSyncReading, 'recordedAt'> & { recordedAt: Date | string },
): HealthSyncReading {
  const iso =
    raw.recordedAt instanceof Date
      ? raw.recordedAt.toISOString()
      : new Date(raw.recordedAt).toISOString();
  const normalized: HealthSyncReading = {
    externalId: raw.externalId.trim(),
    source: raw.source,
    recordedAt: iso,
    ...(raw.heartRate !== undefined ? { heartRate: Math.round(raw.heartRate) } : {}),
    ...(raw.respRate !== undefined ? { respRate: Math.round(raw.respRate) } : {}),
    ...(raw.temperature !== undefined
      ? { temperature: Number(raw.temperature.toFixed(2)) }
      : {}),
    ...(raw.o2Sat !== undefined ? { o2Sat: Math.round(raw.o2Sat) } : {}),
    ...(raw.bpSystolic !== undefined
      ? { bpSystolic: Math.round(raw.bpSystolic) }
      : {}),
    ...(raw.bpDiastolic !== undefined
      ? { bpDiastolic: Math.round(raw.bpDiastolic) }
      : {}),
    ...(raw.weightKg !== undefined
      ? { weightKg: Number(raw.weightKg.toFixed(2)) }
      : {}),
    ...(raw.heightCm !== undefined
      ? { heightCm: Number(raw.heightCm.toFixed(2)) }
      : {}),
    ...(raw.deviceName ? { deviceName: raw.deviceName.trim().slice(0, 60) } : {}),
    ...(raw.note ? { note: raw.note.trim().slice(0, 200) } : {}),
  };
  validatePhysiologicalBounds(normalized);
  return normalized;
}

export async function getLastSyncCursor(
  source: HealthDataSource,
): Promise<string | null> {
  return AsyncStorage.getItem(`${CURSOR_PREFIX}${source}`);
}

export async function setLastSyncCursor(
  source: HealthDataSource,
  isoTimestamp: string,
): Promise<void> {
  await AsyncStorage.setItem(`${CURSOR_PREFIX}${source}`, isoTimestamp);
}

export async function uploadHealthReadings(
  readings: HealthSyncReading[],
): Promise<HealthSyncBatchResponse> {
  if (!readings.length) {
    return { syncedCount: 0, deduplicatedCount: 0, encounterId: 0, items: [] };
  }
  const validated = readings.map((item) => normalizeReading(item));
  const response = await api.post<HealthSyncBatchResponse>(
    '/patient-portal/v1/fhir/health-sync',
    { readings: validated },
  );
  return response.data;
}

export async function runHealthAdapterSync(
  adapter: NativeHealthAdapter,
  defaultLookbackDays = 7,
): Promise<HealthSyncBatchResponse> {
  const available = await adapter.isAvailable();
  if (!available) {
    return { syncedCount: 0, deduplicatedCount: 0, encounterId: 0, items: [] };
  }
  const granted = await adapter.requestPermissions();
  if (!granted) {
    throw new Error(`Health permissions denied for ${adapter.source}`);
  }

  const existingCursor = await getLastSyncCursor(adapter.source);
  const sinceIso =
    existingCursor ??
    new Date(Date.now() - defaultLookbackDays * 24 * 60 * 60 * 1000).toISOString();

  const readings = await adapter.fetchReadingsSince(sinceIso);
  if (!readings.length) {
    return { syncedCount: 0, deduplicatedCount: 0, encounterId: 0, items: [] };
  }

  const batchResult = await uploadHealthReadings(readings.slice(0, 50));
  const latestTimestamp = readings
    .map((r) => new Date(r.recordedAt).getTime())
    .reduce((max, t) => Math.max(max, t), Date.now());
  await setLastSyncCursor(adapter.source, new Date(latestTimestamp).toISOString());

  return batchResult;
}
