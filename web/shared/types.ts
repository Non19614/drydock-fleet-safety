export interface HealthResponse {
  ok: boolean;
  queueDepth: number;
  activeProbes: number;
  fundingMode: "prefunded_reserve" | "friendbot_with_backoff";
  estimatedLiveCheckXlm: number;
  estimatedWalletDemoXlm: number;
}

export interface CanaryProbeOutcome {
  passed: boolean;
  failureCode: number;
}

export interface LiveProbeDetails {
  network: string;
  fundingSource: "prefunded_reserve" | "friendbot";
  actorPublicKey: string;
  disposableManagers: {
    naive: string;
    multiActor: string;
  };
  prodVaultId?: string;
  txs: {
    uploadCandidate: string;
    naiveStage: string;
    naiveProbe: string;
    multiStage: string;
    multiProbe: string;
    ownerExit?: string;
  };
  explorerLinks: {
    uploadCandidate: string;
    naiveProbe: string;
    multiProbe: string;
    ownerExit?: string;
  };
  naiveResult: CanaryProbeOutcome;
  multiActorResult: CanaryProbeOutcome;
}

export type ProbeVerdict =
  | "REJECTED_MULTI_ACTOR_CANARY"
  | "PASSED_CANARY_AND_SEP55"
  | "PASSED_CANARY_UNATTESTED_SEP55";

export interface ProbeAccepted {
  ok: true;
  jobId: string;
}

export interface ProbeJob {
  ok: true;
  status: "running" | "done" | "failed";
  elapsedMs: number;
  steps: TryOneMinuteStep[];
  totalFeesXlm?: number;
  result?: ProbeResponse;
  error?: string;
}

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

export type TryOneMinuteStepId = "fund" | "upload" | "deploy" | "naive" | "multi" | "exit";

export type TryOneMinuteStepStatus = "pending" | "running" | "done" | "failed";

export interface TryOneMinuteStep {
  id: TryOneMinuteStepId;
  label: string;
  status: TryOneMinuteStepStatus;
  tx?: string;
  ms?: number;
}

export interface TryOneMinuteAccepted {
  ok: true;
  jobId: string;
  status?: "queued" | "running";
  queuePosition?: number;
}

export interface TryOneMinuteJob {
  ok: true;
  status: "queued" | "running" | "done" | "failed";
  queuePosition?: number;
  elapsedMs: number;
  steps: TryOneMinuteStep[];
  totalFeesXlm?: number;
  result?: TryOneMinuteResponse;
  error?: string;
}

export interface TryOneMinuteResponse {
  ok: true;
  live: true;
  network: string;
  elapsedMs: number;
  fundingSource: "prefunded_reserve" | "friendbot";
  builtInTestWallet: string;
  friendbotFunded: boolean;
  disposableManagers: {
    naive: string;
    multiActor: string;
  };
  prodVaultId: string;
  trojanRejectedTx: string;
  trojanRejectedStatus: string;
  ownerExitDuringTimelockTx: string;
  ownerExitStatus: string;
  naiveResult: CanaryProbeOutcome;
  multiActorResult: CanaryProbeOutcome;
  txs: {
    uploadCandidate: string;
    naiveStage: string;
    naiveProbe: string;
    multiStage: string;
    multiProbe: string;
    ownerExit: string;
  };
  explorerLinks: {
    uploadCandidate: string;
    naiveProbe: string;
    multiProbe: string;
    ownerExit: string;
  };
}

export interface ApiErrorResponse {
  ok?: false;
  error: string;
}

export type WalletDemoStepId = "fund" | "deploy" | "vault" | "stage";

export interface WalletDemoStep {
  id: WalletDemoStepId;
  label: string;
  status: "pending" | "running" | "done" | "failed";
  tx?: string;
  ms?: number;
}

export interface WalletDemoSession {
  managerId: string;
  vaultId: string;
  timelockSeconds: 60;
  networkPassphrase: string;
  rpcUrl: string;
  adminPublicKey: string;
  txs: {
    deployManager: string;
    deployVault: string;
    stageCandidate: string;
  };
}

export interface WalletDemoAccepted {
  ok: true;
  jobId: string;
  status?: "queued" | "running";
  queuePosition?: number;
}

export interface WalletDemoJob {
  ok: true;
  status: "queued" | "running" | "done" | "failed";
  queuePosition?: number;
  elapsedMs: number;
  steps: WalletDemoStep[];
  totalFeesXlm?: number;
  session?: WalletDemoSession;
  error?: string;
}

export interface WalletDemoEarlyPromote {
  ok: true;
  rejected: boolean;
  errorCode: number | null;
  error: string;
}
