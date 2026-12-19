export interface Attempt {
  costMicros: number | null;
  reviewSeconds: number | null;
  tokens: number | null;
}
export interface Run {
  status: "accepted" | "failed" | "critical" | "incomplete";
  attempts: Attempt[];
}
export interface Pair {
  id: string;
  baseline: Run;
  candidate: Run;
}
export interface Study {
  version: 1;
  synthetic: boolean;
  costBasis?: "provider" | "estimate";
  commit: string;
  evaluator: string;
  environment: string;
  baseline: string;
  candidate: string;
  tasks: Pair[];
}
export interface Metrics {
  accepted: number;
  critical: number;
  incomplete: number;
  attempts: number;
  costMicros: number | null;
  reviewSeconds: number | null;
  tokens: number | null;
  costPerAcceptedMicros: number | null;
}
export interface Report {
  study: Study;
  baseline: Metrics;
  candidate: Metrics;
  regressions: number;
  gains: number;
  verdict: "reject" | "inconclusive" | "review";
  reasons: string[];
}
