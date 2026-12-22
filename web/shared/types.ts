export interface HealthResponse {
  ok: boolean;
  queueDepth: number;
  activeProbes: number;
  fundingMode: "prefunded_reserve" | "friendbot_with_backoff";
}

export interface CanaryProbeOutcome {
  passed: boolean;
  failureCode: number;
}

export interface LiveProbeDetails {
  network: string;
  fundingSource: "prefunded_reserve" | "friendbot";
  disposableManagers: {
    naive: string;
    multiActor: string;
  };
  txs: {
    uploadCandidate: string;
    naiveStage: string;
    naiveProbe: string;
    multiStage: string;
    multiProbe: string;
  };
  explorerLinks: {
    uploadCandidate: string;
    naiveProbe: string;
    multiProbe: string;
  };
  naiveResult: CanaryProbeOutcome;
  multiActorResult: CanaryProbeOutcome;
}

export type ProbeVerdict =
  | "REJECTED_MULTI_ACTOR_CANARY"
  | "PASSED_CANARY_AND_SEP55"
  | "PASSED_CANARY_UNATTESTED_SEP55";

export interface ProbeResponse {
  at: string;
  sha256: string;
  bytes: number;
  sourceRepo: string | null;
  sep55Attested: boolean;
  verdict: ProbeVerdict;
  liveProbe: LiveProbeDetails;
}

export interface StatsResponse {
  totalProbed: number;
  passed: number;
  rejected: number;
  recent: ProbeResponse[];
  trojanSuite: {
    total: number;
    usualSelfTest: { caught: number; missed: number };
    multiUserCheck: { caught: number; missed: number };
  };
  queueDepth: number;
  activeProbes: number;
  fundingMode: "prefunded_reserve" | "friendbot_with_backoff";
  limits: {
    maxBytes: number;
    rateMaxPerMin: number;
    maxQueueDepth: number;
  };
}

export interface ProofBranchCommit {
  sha: string;
  date: string;
  message: string;
  url: string;
}

export interface IncidentNote {
  id: string;
  date: string;
  status: "RESOLVED" | "MITIGATED" | "OPEN_LIMIT";
  component: string;
  note: string;
}

export interface ProofHistoryResponse {
  repo: string;
  branch: string;
  runs: ProofBranchCommit[];
  failedIncidents: IncidentNote[];
}

export interface TryOneMinuteResponse {
  ok: true;
  builtInTestWallet: string;
  friendbotFunded: boolean;
  trojanRejectedTx: string;
  trojanRejectedStatus: string;
  ownerExitDuringTimelockTx: string | null;
  ownerExitStatus: string | null;
}

export interface ApiErrorResponse {
  ok?: false;
  error: string;
}
