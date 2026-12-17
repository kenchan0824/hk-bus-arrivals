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
  operator: Operator;
  stops: Stop[];
}

export interface OperatorManifestEntry {
  count: number;
  sha256: string;
  updatedAt: string;
}

export type StopsManifest = Partial<Record<Operator, OperatorManifestEntry>>;
