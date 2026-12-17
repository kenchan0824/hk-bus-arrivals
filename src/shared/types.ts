// Shared domain types for the whole project (crawler + client app).
// Defines the common stop schema, per-operator snapshot file shape, and
// the manifest the client uses to detect updated stop data.

export type Operator = "kmb" | "ctb" | "nlb" | "gmb";

export interface Stop {
  operator: Operator;
  stopId: string;
  nameEn: string;
  nameTc?: string;
  nameSc?: string;
  lat: number;
  lng: number;
  geohash: string;
}

export interface StopFile {
  schemaVersion: 1;
  operator: Operator;
  stops: Stop[];
}

export interface OperatorManifestEntry {
  version: string;
  url: string;
  count: number;
  sha256: string;
  sourceGeneratedAt?: string;
}

export interface StopsManifest {
  schemaVersion: 1;
  updatedAt: string;
  operators: Partial<Record<Operator, OperatorManifestEntry>>;
}
