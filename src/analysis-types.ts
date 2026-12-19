// Public, content-free observations from an audited PatchTally matrix run.
export interface Observation {
  status: "accepted" | "failed" | "incomplete";
  elapsedMs: number | null;
  tokens: number | null;
}
export interface AgentSummary {
  label: string;
  requested: string;
  accepted: number;
  failed: number;
  incomplete: number;
  totalMs: number | null;
  meanMs: number | null;
  medianMs: number | null;
  tokens: number | null;
  results: Observation[]; // same order as Analysis.tasks
}
export interface PairAnalysis {
  candidate: string; // label
  gains: number;
  regressions: number;
  faster: number;
  slower: number;
  tied: number;
  timedPairs: number;
  // Signed percent change (candidate minus baseline) / baseline. Negative = lower.
  elapsedChangePct: number | null;
  tokenChangePct: number | null;
  largestEffect: {
    task: string;
    deltaMs: number;
    withoutTaskChangePct: number | null;
  } | null;
}
export interface Analysis {
  version: 1;
  synthetic?: true; // Set on the built-in illustration only.
  suite: "js-trace-v1";
  assigned: number;
  calls: number;
  tasks: string[];
  agents: AgentSummary[]; // baseline first
  pairs: PairAnalysis[];
}
