// TypeScript declarations for the Stellar Aegis public JS API:
//   'stellar-aegis'       -> src/index.mjs
//   'stellar-aegis/top5'  -> src/top5.mjs (incl. Soroban/account
//                            threat detection)
// Declarations only: the Rust kernel (rust/, aegis-kernel) remains
// the decision authority; this layer types the JS transport surface
// and must never override Rust verdicts. Shapes with an index
// signature are intentionally open records returned by the engines.
declare namespace StellarAegis {
  type AnyRecord = { [key: string]: unknown };
  type FetchFn = (url: string, init?: unknown) => Promise<{
    ok: boolean; status: number; json(): Promise<unknown>;
    [key: string]: unknown;
  }>;
  type Severity = 'fail' | 'risky' | 'unverified' | 'info';
  type RiskVerdict = 'GO' | 'RISKY' | 'WILL_FAIL' | 'UNVERIFIED';
  type Decision = 'ALLOW' | 'DENY' | 'HOLD' | 'UNKNOWN' | 'REAPPROVAL_REQUIRED';
  type ReceiptStatus = 'PROPOSED' | 'EXECUTED' | 'VERIFIED' | 'FAILED' | 'UNKNOWN';
  type LifecycleState = 'DRAFT' | 'VALIDATED' | 'RESERVED' | 'READY_TO_SIGN'
    | 'SIGNED_BY_OPERATOR' | 'SUBMITTED' | 'PENDING' | 'SETTLED' | 'FAILED'
    | 'UNKNOWN' | 'RECOVERY' | 'EXPIRED' | 'RELEASED';

  interface Payout {
    sender?: string; source?: string; from?: string;
    destination: string; asset: string; amount: string;
    memo?: string; idempotencyKey?: string | null;
    [key: string]: unknown;
  }
  interface PlanStep {
    step: number; action: string; signer?: string;
    xdr?: string | null; blocked?: string | null;
    sequenceUsed?: string | number | null; payments?: Payout[];
    [key: string]: unknown;
  }
  interface Plan { steps: PlanStep[]; [key: string]: unknown }
  interface Diagnosis {
    failureClass?: string; rawCode?: string; family?: string;
    payoutRelevant?: boolean; detail?: string;
    [key: string]: unknown;
  }
  interface ReservationRecord {
    reservationId?: string; status: string; payout: Payout;
    fingerprint?: string; hash?: string | null;
    [key: string]: unknown;
  }
  interface ReserveResult {
    reserved: boolean; requiresConfirmation?: boolean;
    reservationId?: string | null; detail?: string;
    [key: string]: unknown;
  }
  interface Receipt {
    paymentId: string; sender: string; destination: string;
    asset: string; amount: string; memo?: string;
    idempotencyKey?: string | null;
    preflightVerdict: string; finalGateResult: string;
    status: ReceiptStatus; transactionHash?: string | null;
    operationIndex?: number | null; ledger?: number | null;
    ledgerVerificationResult: string; recoveryActions?: string[];
    reconciliationResult: string; issuedAtMs: number;
    evidenceFetchedAtMs: number; evidenceFreshnessMs: number;
    integrityDigest?: string;
    [key: string]: unknown;
  }
  interface ChainEntry {
    index: number; prevHash: string; type: string;
    payload: unknown; atMs: number; expiresAtMs: number | null;
    hash: string;
  }
  interface ValidationResult {
    ok: boolean; errors: string[]; [key: string]: unknown;
  }
  interface Finding {
    code: string; severity: string; detail?: string;
    remediation?: string; [key: string]: unknown;
  }

  // ---- top5: transaction intelligence + threat detection ----
  interface TransactionIntent {
    networkPassphrase?: string; source?: string;
    sequence?: string | number; maxFeeStroops?: string | number;
    memo?: string; destination?: string; asset?: string;
    amount?: string; allowedOperationTypes?: string[];
    allowInvokeHostFunction?: boolean;
    allowedContracts?: string[]; contractAllowlist?: string[];
    allowedContractFunctions?: string[];
    expectedAuthAddresses?: string[];
    expectedAuthInvocations?: Array<{
      contractAddress: string; functionName?: string | null }>;
    allowThirdPartyAuth?: boolean;
    allowAccountControlChanges?: boolean;
    allowClawback?: boolean; allowTrustlineFreeze?: boolean;
    allowFlagChanges?: boolean; allowAccountMerge?: boolean;
    currentThresholds?: { low?: number; med?: number; high?: number };
    [key: string]: unknown;
  }
  interface FirewallPolicy extends TransactionIntent {
    destinationAllowlist?: string[]; assetAllowlist?: string[];
    maxAmount?: number; velocityLimit?: { count: number; windowMs: number };
    validUntilMs?: number; requiredApprovals?: number;
    holdOnViolation?: boolean;
  }
  interface AuthEntryInfo {
    credentials: 'address' | 'source_account' | 'unknown';
    address: string | null; nonce: string | null;
    signatureExpirationLedger: number | null;
    rootInvocation: { kind: string; contractAddress: string | null;
      functionName: string | null; argCount: number | null };
    subInvocationCount: number;
  }
  interface NormalizedOperation {
    type: string; source: string; destination: string | null;
    asset: string | null; amount: string | null;
    startingBalance: string | null;
    hostFunction?: { kind: string; contractAddress?: string | null;
      functionName?: string | null; argCount?: number | null;
      wasmBytes?: number | null; executableKind?: string | null };
    authEntries?: AuthEntryInfo[];
    signer?: { kind: string; key: string | null;
      weight: number | null } | null;
    masterWeight?: number | null;
    thresholds?: { low: number | null; med: number | null;
      high: number | null };
    setFlags?: string[]; clearFlags?: string[];
    homeDomain?: string | null; inflationDestination?: string | null;
    from?: string | null; balanceId?: string | null;
    trustor?: string | null; assetCode?: string | null;
    authorize?: number | boolean | null;
    flags?: { authorized: boolean | null;
      authorizedToMaintainLiabilities: boolean | null;
      clawbackEnabled: boolean | null };
    limit?: string | null; bumpTo?: string | null;
    [key: string]: unknown;
  }
  interface InspectionInfo {
    source: string; sequence: string; fee: string; memo: string;
    minTime: string | number | null; maxTime: string | number | null;
    operations: NormalizedOperation[]; signatures: number;
    isFeeBump: boolean; hash: string;
  }
  interface ThreatFinding {
    code: string;
    severity: 'critical' | 'high' | 'medium' | 'low';
    /** 'fact': observed / mismatch vs declared intent.
     *  'heuristic': dangerous surface present but undeclared. */
    basis: 'fact' | 'heuristic';
    operationIndex: number; evidence: string; explanation: string;
  }
  interface ThreatFact {
    kind: string; operationIndex: number; [key: string]: unknown;
  }
  interface ThreatReport {
    facts: ThreatFact[]; findings: ThreatFinding[];
    riskScore: number;
    severity: 'critical' | 'high' | 'medium' | 'none';
    factFindings: number; heuristicFindings: number;
    confidence: 'deterministic-rule'; recommendedAction: string;
  }
  interface Inspection {
    ok: boolean; decision?: Decision; info?: InspectionInfo;
    findings: string[]; threats?: ThreatReport; fingerprint?: string;
  }
  interface ThreatEvent {
    id?: string; sender?: string; destination?: string; asset?: string;
    amount?: string; idempotencyKey?: string; issuer?: string;
    expectedDestination?: string; expectedIssuer?: string;
    feeStroops?: number; maxFeeStroops?: number;
    stale?: boolean; unauthorizedRecovery?: boolean;
    operationType?: string; contractAddress?: string;
    allowInvokeHostFunction?: boolean;
    expectedOperationTypes?: string[]; allowedContracts?: string[];
    authAddress?: string; expectedAuthAddresses?: string[];
    allowThirdPartyAuth?: boolean;
    signerChange?: { key?: string; weight?: number };
    thresholdChange?: AnyRecord;
    allowAccountControlChanges?: boolean;
    allowClawback?: boolean; freeze?: boolean;
    allowTrustlineFreeze?: boolean; setFlags?: string[];
    allowFlagChanges?: boolean;
    [key: string]: unknown;
  }
  interface Certificate {
    v: number; certificateId: string; txHash: string; network: string;
    ledger: number; reservationId: string; asset: string;
    amount: string; destinationHash: string; status: string;
    evidenceHash: string; verifiedAtMs: number; digest: string;
    issuerId: string; expiresAtMs: number | null;
    signature: { algorithm: 'Ed25519'; publicKeyHex: string;
      signatureHex: string; keyId: string };
    [key: string]: unknown;
  }
}

declare module 'stellar-aegis' {
  type AnyRecord = StellarAegis.AnyRecord;
  type FetchFn = StellarAegis.FetchFn;
  export type Payout = StellarAegis.Payout;
  export type Plan = StellarAegis.Plan;
  export type PlanStep = StellarAegis.PlanStep;
  export type Diagnosis = StellarAegis.Diagnosis;
  export type Receipt = StellarAegis.Receipt;
  export type ReceiptStatus = StellarAegis.ReceiptStatus;
  export type ChainEntry = StellarAegis.ChainEntry;
  export type RiskVerdict = StellarAegis.RiskVerdict;
  export type Decision = StellarAegis.Decision;
  export type Inspection = StellarAegis.Inspection;
  export type TransactionIntent = StellarAegis.TransactionIntent;
  export type FirewallPolicy = StellarAegis.FirewallPolicy;
  export type ThreatReport = StellarAegis.ThreatReport;
  export type ThreatFinding = StellarAegis.ThreatFinding;

  // Horizon transport (src/horizon.mjs)
  export const HORIZON: string;
  export const NETWORK: string;
  export function fetchTx(hash: string, fetchFn?: FetchFn): Promise<AnyRecord | null>;
  export function fetchAccount(account: string, fetchFn?: FetchFn): Promise<AnyRecord | null>;
  export function sequencesFor(accounts: string[] | AnyRecord, fetchFn?: FetchFn): Promise<Record<string, string>>;
  export function fetchAccountStates(accounts: string[], fetchFn?: FetchFn): Promise<Record<string, AnyRecord>>;
  export function fetchAccountEvidence(account: string, fetchFn?: FetchFn, nowMs?: number): Promise<AnyRecord>;

  // Detector / root cause
  export function classifyTxStatus(input: { record?: AnyRecord | null; submittedAt?: unknown; maxTime?: unknown; now?: Date }): AnyRecord;
  export function detectTx(hash: string, opts?: { submittedAt?: unknown; maxTime?: unknown; fetchFn?: FetchFn }): Promise<AnyRecord>;
  export function detectRetryStorms(failedPayments: AnyRecord[], opts?: { threshold?: number }): AnyRecord[];
  export function classify(rawCode: string): string;
  export function failureFamily(rawCode?: string): string;
  export function isPayoutRelevantRaw(rawCode: string): boolean;
  export function payoutBreakdown(byRaw?: Record<string, number>): AnyRecord;
  export const PAYOUT_FAMILIES: string[];
  export const PAYOUT_CLASSES: string[];
  export const PAYOUT_DEFINITION: string;
  export const EXPLAIN: Record<string, string>;
  export function decodeResultCodes(resultXdr: string): AnyRecord;
  export function diagnoseTx(record: AnyRecord, opts?: { expectedMemo?: string }): Diagnosis;
  export function scanRecent(opts?: { pages?: number; fetchFn?: FetchFn }): Promise<AnyRecord>;

  // Planner
  export function recoveryPlan(diag: Diagnosis, opts?: { sequences?: Record<string, string>; networkPassphrase?: string }): Plan;
  export function reportMarkdown(diag: Diagnosis, plan: Plan): string;
  export function buildUnsigned(input: { source: string; sequence: string; operations: unknown[]; memo?: string; networkPassphrase?: string }): string;
  export function assetFromLabel(label: string): unknown;
  export function validatePlanSequences(plan: Plan, currentSequences: Record<string, string>, diag?: Diagnosis | null): AnyRecord;
  export function verifyBeforeSigning(plan: Plan, opts?: AnyRecord): AnyRecord;

  // Duplicate guard
  export function payoutDigest(payout: { destination: string; asset: string; amount: string; memo?: string }): string;
  export function payoutKey(payout: Payout): string;
  export const DEFAULT_RESERVATION_TTL_MS: number;
  export function reservationExpired(entry: AnyRecord, now?: number): boolean;
  export function planPayouts(plan: Plan): Payout[];
  export function planDigest(plan: Plan, networkName?: string | null): string;
  export function envelopeDigest(xdr: string | null): string | null;
  export function validateBinding(binding: unknown): { ok: boolean; binding?: AnyRecord | null; detail?: string };
  export class MemoryGuardStore {
    constructor();
    state: Record<string, StellarAegis.ReservationRecord>;
    transact<T>(fn: () => T): T;
    getByKey(k: string): StellarAegis.ReservationRecord | null;
    findSimilar(fp: string, sender: string): StellarAegis.ReservationRecord[];
    insert(record: StellarAegis.ReservationRecord): boolean;
    getByReservationId(id: string): StellarAegis.ReservationRecord | null;
    settle(id: string, hash: string): AnyRecord;
    release(id: string): AnyRecord;
    settleVerified(id: string, settlement: AnyRecord, nowMs?: number): AnyRecord;
  }
  export class FileGuardStore extends MemoryGuardStore {
    constructor(file: string, opts?: { staleLockMs?: number });
    file: string;
    refresh(): void;
  }
  export class DuplicateGuard {
    constructor(fileOrStore?: string | MemoryGuardStore, opts?: { staleLockMs?: number });
    store: MemoryGuardStore;
    check(payout: Payout): AnyRecord;
    reserve(payout: Payout, reservedBy?: string, opts?: {
      confirmSimilar?: boolean; confirmedBy?: string | null;
      ttlMs?: number; binding?: AnyRecord | null;
    }): StellarAegis.ReserveResult;
    getReservation(reservationId: string): StellarAegis.ReservationRecord | null;
    markSettledUnverifiedTestOnly(reservationId: string, hash: string): AnyRecord;
    markSettledVerified(reservationId: string, ledgerEvidence: AnyRecord, opts?: AnyRecord): AnyRecord;
    release(reservationId: string): AnyRecord;
  }
  export function guardPlan(plan: Plan, onchainSettled?: AnyRecord[], guard?: DuplicateGuard | null, opts?: { reservationIds?: string[]; confirmations?: string[] }): AnyRecord;
  export function reservePlan(plan: Plan, guard: DuplicateGuard, reservedBy?: string, opts?: AnyRecord): AnyRecord;
  export function releasePlanReservations(guard: DuplicateGuard, reservationIds?: string[]): AnyRecord;

  // Settlement evidence / settlement
  export const SETTLEMENT_NETWORKS: readonly string[];
  export function networkFromPassphrase(identifier: string): string | null;
  export function settlementEvidenceDigest(binding: AnyRecord, core: AnyRecord): string;
  export function evidenceIdentity(core: { network: string; hash: string; operationIndex: number }): string;
  export function validateLedgerEvidence(record: AnyRecord, evidence: AnyRecord, opts?: AnyRecord): AnyRecord;
  export function verifySettlement(payout: Payout, tx: AnyRecord, operations: AnyRecord[], operationIndex?: number | null): AnyRecord;
  export function fetchLedgerEvidence(hash: string, opts?: AnyRecord): Promise<AnyRecord>;
  export function fetchSettlementProof(payout: Payout, hash: string, fetchFn?: FetchFn, opts?: AnyRecord): Promise<AnyRecord>;
  export function settleWithLedgerProof(guard: DuplicateGuard, reservationId: string, hash: string, opts?: AnyRecord): Promise<AnyRecord>;
  export function fetchDualLedgerEvidence(hash: string, opts: { sources: Array<{ name?: string; baseUrl: string; fetchFn?: unknown }>; network?: string; fetchFn?: unknown; timeoutMs?: number; nowMs?: number }): Promise<AnyRecord>;
  export function settleWithDualLedgerProof(guard: DuplicateGuard, reservationId: string, hash: string, opts: AnyRecord): Promise<AnyRecord>;
  export function validateDualSources(sources: unknown, network?: string): AnyRecord;
  export const DUAL_HORIZON_LABELS: Readonly<Record<string, string>>;
  export const LIVE_HORIZON_SOURCES: Readonly<Record<string, ReadonlyArray<{ name: string; operator: string; baseUrl: string }>>>;
  export function validateTenants(tenants: unknown): Map<string, AnyRecord>;
  export const HORIZON_URLS: Record<string, string>;
  export function explorerTxUrl(hash: string, network?: string): string;
  export function fetchHorizonSettlement(reservation: AnyRecord, hash: string, opts?: AnyRecord): Promise<AnyRecord>;
  export function settleReservationFromLedger(guard: DuplicateGuard, reservation: AnyRecord, hash: string, opts?: AnyRecord): Promise<AnyRecord>;

  // Reconciler / simulator / batch / flow
  export function parseCsv(text: string): AnyRecord[];
  export function reconcile(expected: AnyRecord[], onchain: AnyRecord[], claimables?: AnyRecord[], opts?: { scanWindow?: unknown }): AnyRecord;
  export function classifyClaimable(cb: AnyRecord, now?: Date): AnyRecord;
  export function simulatePlan(plan: Plan, states: AnyRecord): AnyRecord;
  export function simulateBatch(rows: AnyRecord[], states: AnyRecord, sender: string): AnyRecord;
  export function analyzeBatch(rows: AnyRecord[], onchain: AnyRecord[], claimables?: AnyRecord[], failures?: AnyRecord[]): AnyRecord;
  export function runFlow(input: AnyRecord): AnyRecord;
  export function feeBumpQuote(originalEnvelopeXdr: string, opts?: { requestedFeeStroops?: number; replacingQueued?: boolean }): AnyRecord;
  export function buildFeeBumpXdr(originalEnvelopeXdr: string, feeSource: string, newFeeStroops: number, opts?: AnyRecord): string;
  export function runSimulator(opts?: { sender?: string; destination?: string; issuer?: string; nowMs?: number }): AnyRecord;

  // Integrations
  export function assertNoSecret(value: unknown, where?: string): void;
  export function walletAdapter(opts?: { signTransaction?: unknown; networkPassphrase?: string; burnRegistry?: { burn(key: string): boolean } | null }): AnyRecord;
  export function sorobanInvocation(input: { contractId: string; method: string; args?: unknown[]; source?: string }): AnyRecord;
  export function x402RequirementToPreflight(req?: AnyRecord): AnyRecord;
  export function x402SettleToRecovery(settle?: AnyRecord): AnyRecord;
  export function mppChallengeToPreflight(challenge?: AnyRecord): AnyRecord;
  export function mppReceiptToRecovery(receipt?: AnyRecord): AnyRecord;
  export function pspBatchToPayouts(rows?: AnyRecord[], opts?: { sender?: string }): Payout[];
  export function pspWebhookToEvent(evt?: AnyRecord): AnyRecord;
  export const MCP_TOOLS: Array<{ name: string; description: string; inputSchema: AnyRecord }>;
  export function handleMcpRequest(req?: AnyRecord): AnyRecord | null;

  // Recovery verification / submission state
  export const RECOVERY_STATES: string[];
  export const REISSUE_ALLOWLIST: string[];
  export class RecoveryCase {
    constructor(payout: Payout, failureClass: string, nowMs?: number);
    state: string;
    classifyRepair(nowMs?: number): AnyRecord;
    proposeRepair(opts?: { operatorAuthorized?: boolean; nowMs?: number }): AnyRecord;
    recordRepairExecuted(opts?: AnyRecord): AnyRecord;
    checkPreconditions(ev: AnyRecord): AnyRecord;
    verifyPreconditions(ev: AnyRecord): AnyRecord;
    proposeReissue(ev: AnyRecord): AnyRecord;
    verifySettlement(tx: AnyRecord, operations: AnyRecord[], nowMs?: number): AnyRecord;
    [key: string]: unknown;
  }
  export function collectPreconditionEvidence(payout: Payout, opts?: AnyRecord): AnyRecord;
  export const SUBMISSION_STATES: readonly string[];
  export const TERMINAL_STATES: readonly string[];
  export function classifySubmission(input: AnyRecord): AnyRecord;
  export class SubmissionTracker {
    constructor(opts?: { payout?: Payout | null });
    state: string;
    markSubmitted(opts?: { hash?: string | null; maxTime?: unknown }): AnyRecord;
    markPending(): AnyRecord;
    markUnknown(reason?: string): AnyRecord;
    confirm(evidence?: AnyRecord): AnyRecord;
    fail(evidence?: AnyRecord): AnyRecord;
    observe(classification: AnyRecord): AnyRecord;
  }

  // Evidence receipt
  export const RECEIPT_STATUSES: ReceiptStatus[];
  export function canonicalReceiptBytes(r: Receipt): Uint8Array;
  export function receiptDigest(r: Receipt): string;
  export function sealReceipt(r: Receipt): Receipt;
  export function verifyReceipt(r: Receipt, expectedDigest?: string | null): { ok: boolean; detail?: string; [key: string]: unknown };
  export class ReceiptReplayRegistry {
    constructor();
    register(r: Receipt): AnyRecord;
  }

  // Aegis core surface
  export const TAGLINE: string;
  export const POSITIONING: string;
  export const MODULES: Record<string, string>;
  export const STAGES: string[];
  export function preflight(input: AnyRecord, opts?: { provider?: unknown }): Promise<AnyRecord>;
  export function gatePlan(plan: Plan, opts?: AnyRecord): AnyRecord;
  export function recover(hash: string, opts?: { fetchRecord?: unknown; sequences?: unknown }): Promise<AnyRecord>;
  export function receipt(input?: AnyRecord): AnyRecord;
  export function closedLoop(hash: string, opts?: AnyRecord): Promise<AnyRecord>;

  // Input validation
  export const KNOWN_NETWORK_PASSPHRASES: Readonly<Record<string, string>>;
  export function addressKind(address: string): 'account' | 'muxed' | 'contract' | 'secret' | null;
  export function validateDestination(destination: string, opts?: { allowMuxed?: boolean; allowContract?: boolean }): StellarAegis.ValidationResult;
  export function validateIssuer(issuer: string): StellarAegis.ValidationResult;
  export function validateAsset(code: string, issuer: string): StellarAegis.ValidationResult;
  export function validateAssetLabel(label: string): StellarAegis.ValidationResult;
  export function validateNetworkPassphrase(passphrase: string, opts?: { expected?: string | null; allowCustom?: boolean }): StellarAegis.ValidationResult;
  export function validatePaymentInput(input?: AnyRecord, opts?: { expectedNetwork?: string | null; allowCustomPassphrase?: boolean }): StellarAegis.ValidationResult;

  // REST (decision/read only; no sign/submit endpoint)
  export const REST_ROUTES: readonly string[];
  export function createRestHandler(opts?: { guard?: DuplicateGuard; provider?: unknown; apiKey?: string | null; tenants?: Record<string, { apiKey: string; guard?: DuplicateGuard; rateLimit?: { max: number; windowMs: number } | false }> | Array<{ id: string; apiKey: string }>; tenantRateLimit?: { max: number; windowMs: number } | false; idempotency?: { ttlMs?: number; maxEntries?: number } | false; nowMs?: () => number }): (req: { method?: string; path?: string; body?: AnyRecord; headers?: Record<string, string> }) => Promise<{ status: number; body: AnyRecord }>;
  export function createAegisServer(opts?: AnyRecord): unknown;

  // Demo / benchmarks
  export function runDemo(opts?: { log?: (...args: unknown[]) => void }): Promise<AnyRecord>;
  export const DEMO_FIXTURE: Readonly<AnyRecord>;
  export function runBenchmarks(opts?: { quick?: boolean }): Promise<AnyRecord>;
  export function formatBenchmarkMarkdown(result: AnyRecord): string;
  export function summarize(samplesMs: number[], recordsPerIteration: number): AnyRecord;

  // Signing gate
  export function inspectUnsignedXdr(xdr: string, networkPassphrase?: string): AnyRecord;
  export function bindPlanXdr(plan: Plan, opts: AnyRecord): AnyRecord;
  export function issueSigningAuthorization(input: { binding: AnyRecord; reservationIds?: string[]; authorizerId?: string | null; authorizerPrivateKey?: unknown; issuedAtMs?: number; ttlMs?: number; expiresAtMs?: number | null; nonce?: string | null; registry?: AnyRecord | null }): AnyRecord;
  export function consumeSigningAuthorization(value: unknown, opts?: { xdr?: string; networkPassphrase?: string | null; burnRegistry?: { burn(key: string): boolean } | null; authorizationRegistry?: AnyRecord | null; trustedAuthorizers?: Record<string, string> | null; keyStatusCheck?: ((input: AnyRecord) => AnyRecord | boolean) | null; nowMs?: number }): AnyRecord;
  export function isLiveSigningAuthorization(value: unknown): boolean;
  export function verifySigningAuthorization(value: unknown, opts?: AnyRecord): AnyRecord;
  export function registerSigningAuthorization(authorization: unknown, registry: AnyRecord, opts?: { nowMs?: number }): AnyRecord;
  export function signingAuthorizationRecord(authorization: unknown): AnyRecord;
  export function signingTxFingerprint(step: AnyRecord, networkPassphrase: string): string;
  export const SIGNING_AUTHORIZATION_DOMAIN: string;
  export const DEFAULT_SIGNING_AUTHORIZATION_TTL_MS: number;
  export const MAX_SIGNING_AUTHORIZATION_TTL_MS: number;
  export function signingAuthorizerStatusCheck(registry: unknown, opts?: { trustedAdminPublicKeyHex?: string | null }): (input: AnyRecord) => AnyRecord;

  // Assurance / lifecycle / monitor / hash chain
  export const RISK_VERDICTS: RiskVerdict[];
  export function aggregateRisk(severities: StellarAegis.Severity[]): RiskVerdict;
  export function validateAssurance(input?: AnyRecord, evidence?: AnyRecord, opts?: { nowMs?: number; maxEvidenceAgeMs?: number }): AnyRecord;
  export function assetIntelligence(assetLabel: string, opts?: { knownIssuers?: Record<string, string>; issuerAccount?: AnyRecord | null }): AnyRecord;
  export const LIFECYCLE_STATES: StellarAegis.LifecycleState[];
  export function lifecycleTransition(from: string, to: string): { ok: boolean; [key: string]: unknown };
  export class Lifecycle {
    constructor(id: string, nowMs?: number);
    id: string; state: StellarAegis.LifecycleState;
    history: Array<{ state: string; atMs: number }>;
    transition(to: StellarAegis.LifecycleState, nowMs?: number, note?: string): AnyRecord;
  }
  export const MONITOR_EVENTS: string[];
  export class Monitor {
    constructor(opts?: { pollFn?: unknown; baseDelayMs?: number; maxDelayMs?: number; maxPolls?: number; sleep?: (ms: number) => Promise<void> });
    alert(type: string, id: string, detail: unknown, atMs?: number): void;
    pollOnce(items: unknown[], nowMs?: number): Promise<AnyRecord>;
    pollUntil(items: unknown[], isDone: (r: AnyRecord) => boolean, nowFn?: () => number): Promise<AnyRecord>;
  }
  export const GENESIS_HASH: string;
  export function canonicalJson(value: unknown): string;
  export function appendEntry(chain: ChainEntry[], entry: { type: string; payload: unknown; atMs?: number; expiresAtMs?: number | null }): ChainEntry[];
  export function verifyChain(chain: ChainEntry[], opts?: { nowMs?: number; expectedHead?: string | null; expectedLength?: number | null }): AnyRecord;
  export function exportChain(chain: ChainEntry[]): string;
  export function importAndVerifyChain(json: string, opts?: AnyRecord): AnyRecord;
  export const RECOVERY_MACHINE_STATES: string[];
  export class RecoveryMachine {
    constructor(opts: { id: string; payout: Payout; file?: string | null; nowMs?: number });
    state: string;
    snapshot(): AnyRecord;
    transition(to: string, evidence?: AnyRecord, nowMs?: number): AnyRecord;
    nextAction(): string;
  }

  // Evidence verifier / hashing
  export const VERIFIER_STATUSES: string[];
  export function verifyEvidence(input: unknown, opts?: AnyRecord): AnyRecord;
  export function buildEvidenceBundle(receipts: Receipt[], opts?: { network?: string; exportedAtMs?: number }): AnyRecord;
  export function sha256Hex(data: string | Uint8Array): string;

  // Top-5 surface re-exported from src/top5.mjs (see module below
  // for the full top5-only surface, incl. threat detection).
  export const DECISIONS: Decision[];
  export function inspectTransaction(xdr: string | null, opts?: {
    networkPassphrase?: string;
    intent?: TransactionIntent | null;
    policy?: FirewallPolicy | null;
    currentLedger?: number | null; nowMs?: number;
  }): Inspection;
  export function transactionFingerprint(info: StellarAegis.InspectionInfo, networkPassphrase: string): string;
  export function preSigningDecision(input?: {
    inspection?: Inspection | null; policy?: FirewallPolicy | null;
    alreadyExecuted?: boolean | null; evidenceValid?: boolean | null;
  }): { decision: Decision; reasons: string[] };
  export function evaluateFirewall(policy: FirewallPolicy, inspection: Inspection, opts?: {
    recentPayments?: number[]; nowMs?: number; approvals?: AnyRecord[];
      signedPolicy?: AnyRecord | null;
      trustedPolicySigners?: Record<string, string> | null;
      trustedApprovers?: Record<string, string> | null;
      approvalReplayRegistry?: { has(a: AnyRecord): boolean; record(a: AnyRecord): boolean } | null;
  }): { decision: Decision; reasons: string[] };
  export function detectThreats(events?: StellarAegis.ThreatEvent[]): {
    riskScore: number;
    findings: Array<{ code: string; severity: string;
      basis?: 'fact' | 'heuristic'; evidence: string }>;
    severity: string; confidence: 'deterministic-rule';
    recommendedAction: string;
  };
  export class RecoveryAutopilot {
    constructor(opts?: { lookup?: (hash: string) => Promise<AnyRecord | null>; audit?: AnyRecord[] });
    track(id: string, payment: { hash: string; [key: string]: unknown }): void;
    reconcile(id: string): Promise<{ state: string; action: string; reasons: string[] }>;
  }
  export function issueCertificate(input: {
    txHash: string; network: string; ledger: number;
    reservationId: string; asset: string; amount: string;
    destination: string; status: string; evidenceHash: string;
    expiresAtMs?: number | null;
  }, options: { signer: { issuerId: string; privateKey: string | AnyRecord } }): StellarAegis.Certificate;
  export function verifyCertificate(
    cert: StellarAegis.Certificate | AnyRecord,
    options?: { trustedIssuers?: Record<string, string> | null; nowMs?: number }):
    { result: 'VERIFIED' | 'INVALID'; reasons: string[] };
  export function multiNodeSimulation(opts?: { requests?: number; nodes?: number; partition?: boolean }): Promise<AnyRecord>;
  export function redTeamScenarios(): Array<{ id: string; attack: string; surface: string; expected: string }>;

  // V2: Sentinel 2.0 + labelled outcomes. Decisions are three-valued
  // and fail-closed; a risk score never upgrades a decision.
  export type SentinelDecision = 'ALLOW' | 'HOLD' | 'UNKNOWN';
  export const SENTINEL_DECISIONS: readonly SentinelDecision[];
  export const SENTINEL_RULES: readonly AnyRecord[];
  export const SENTINEL2_RULES: readonly AnyRecord[];
  export const DEFAULT_SENTINEL2_POLICY: Readonly<AnyRecord>;
  export function evaluateSentinel(events: AnyRecord[], opts?: AnyRecord): AnyRecord & { decision: SentinelDecision };
  export function explainSentinel(result: AnyRecord): string;
  export function evaluateSentinel2(events: AnyRecord[], opts?: AnyRecord): AnyRecord & { decision: SentinelDecision; riskScore: number };
  export function explainSentinel2(result: AnyRecord): string;
  export class Sentinel {
    constructor(policy?: AnyRecord);
    readonly size: number;
    observe(event: AnyRecord, opts?: AnyRecord): AnyRecord;
    snapshot(): string;
    static restore(json: string): AnyRecord;
  }
  export class SentinelDetectionHistory {
    constructor();
    readonly length: number;
    readonly head: string | null;
    evaluateAndRecord(events: AnyRecord[], opts?: AnyRecord): AnyRecord;
    record(result: AnyRecord, opts?: AnyRecord): AnyRecord;
    export(): string;
    verify(opts?: AnyRecord): AnyRecord;
    static import(json: string, opts?: AnyRecord): AnyRecord;
  }
  export function verifySentinelDetectionHistory(json: string, opts?: AnyRecord): AnyRecord;
  export const SENTINEL_OUTCOME_CLASSES: readonly AnyRecord[];
  export function runSentinelOutcomes(opts?: { variantsPerClass?: number }): AnyRecord & { falseAllow: number; falseHold: number; digest: string };
  export function formatSentinelOutcomesMarkdown(report: AnyRecord): string;

  // V2: Proof Network (Merkle) + public packages + staged verification.
  // A digest seal is tamper-evidence, not a signature; VERIFIED without
  // an expected root/digest is internally-consistent only (unanchored).
  export const PROOF_STATUSES: readonly string[];
  export const PROOF_STAGES: readonly string[];
  export const AEGIS_SOROBAN_TESTNET_ANCHOR: Readonly<AnyRecord>;
  export function buildProofBatch(items: AnyRecord[], opts?: AnyRecord): AnyRecord;
  export function getProof(batch: AnyRecord, index: number): AnyRecord;
  export function verifyProof(proof: AnyRecord, opts?: AnyRecord): AnyRecord;
  export function exportProofBatch(batch: AnyRecord, opts?: AnyRecord): AnyRecord;
  export function importAndVerifyProof(json: string | AnyRecord, opts?: AnyRecord): AnyRecord;
  export class ProofNetworkRegistry {
    constructor(opts?: AnyRecord);
    [key: string]: unknown;
  }
  export function exportPublicVerificationPackage(batch: AnyRecord, opts?: AnyRecord): AnyRecord;
  export function verifyPublicVerificationPackage(json: string | AnyRecord, opts?: AnyRecord): AnyRecord;
  export function verifyPublicVerificationPackageAsync(json: string | AnyRecord, opts?: AnyRecord): Promise<AnyRecord>;
  export function verifyPublicVerificationPackageStaged(json: string | AnyRecord, opts?: AnyRecord): AnyRecord & { anchored: boolean; stages: AnyRecord[] };
  export function verifyPublicVerificationPackageStagedAsync(json: string | AnyRecord, opts?: AnyRecord): Promise<AnyRecord>;
  export function publicVerificationSigningMessage(bundleDigest: string): string;

  // V2: Recovery Intelligence + Distributed 2.0 (single-host simulation).
  export const FAILOVER_VERDICTS: readonly string[];
  export const DISTRIBUTED2_OUTCOMES: readonly string[];
  export class FencingAuthority {
    constructor(opts?: { highestToken?: number; fenced?: Record<string, number>; holder?: { nodeId: string; token: number } | null });
    highestToken: number;
    issue(nodeId: string): number;
    fence(nodeId: string): number;
    isFenced(nodeId: string, token: number): boolean;
    validateWrite(input: { nodeId: string; token: number }): AnyRecord;
    snapshot(): AnyRecord;
    restore(snap: AnyRecord): AnyRecord;
  }
  export function assessFailoverSafety(cluster: AnyRecord, opts?: AnyRecord): AnyRecord;
  export function planFailover(cluster: AnyRecord, opts?: AnyRecord): AnyRecord;
  export function analyzeStaleReservations(reservations: AnyRecord[], opts?: AnyRecord): AnyRecord;
  export function reconcileAfterFailover(expected: AnyRecord[], ledgerPayments: AnyRecord[], opts?: AnyRecord): AnyRecord;
  export function buildRecoveryEvidence(assessment: AnyRecord, opts?: AnyRecord): AnyRecord;
  export function verifyRecoveryEvidence(bundle: AnyRecord): AnyRecord;
  export const FAULT_SCENARIOS: readonly AnyRecord[];
  export function runFaultSuite(opts?: AnyRecord): AnyRecord;
  export function measureRecoveryMetrics(opts?: AnyRecord): AnyRecord;
  export function computeRecoveryMetrics(results: AnyRecord[]): AnyRecord;
  export function runReconciliationBenchmark(opts?: AnyRecord): AnyRecord;
  export function formatRecoveryMetricsMarkdown(report: AnyRecord): string;
  export function runDistributed2Sweep(opts?: AnyRecord): AnyRecord & { ok: boolean; totalRuns: number; digest: string };
  export function classifyDistributedOutcome(result: AnyRecord): { outcome: string; reasons: string[] };
  export function formatDistributed2Markdown(report: AnyRecord): string;

  // Independent verifier (node:crypto only) + claim-consistency gate.
  export const INDEPENDENT_FORMAT: string;
  export function verifyIndependentBundle(input: unknown, opts?: AnyRecord): AnyRecord;
  export function buildExampleBundles(): AnyRecord;
  export const CLAIM_DOCS: readonly string[];
  export function checkClaimConsistency(docs: Record<string, string>): { ok: boolean; errors: string[]; headlines: AnyRecord };
  /** Throws on a present-but-invalid apiKey instead of disabling auth. */
  export function validateApiKey(apiKey: string | null | undefined): string | null;
  export function assertRestExposure(host: string, apiKey: string | null | undefined, tenants?: unknown): { host: string; loopback: boolean; authenticated: boolean; tenants: string[] };
  /** One JSON log line per event; secret-shaped fields redacted. */
  export function createStructuredLogger(write?: (line: string) => void): (fields: AnyRecord) => void;
  export function formatLogLine(fields?: AnyRecord, now?: Date): string;
  /** Attach a pg Pool idle-error handler if none exists; true if attached. */
  export function attachPoolErrorHandler(client: unknown, logger?: ((fields: AnyRecord) => void) | null): boolean;
}

declare module 'stellar-aegis/top5' {
  type AnyRecord = StellarAegis.AnyRecord;
  export type Decision = StellarAegis.Decision;
  export type Inspection = StellarAegis.Inspection;
  export type InspectionInfo = StellarAegis.InspectionInfo;
  export type NormalizedOperation = StellarAegis.NormalizedOperation;
  export type AuthEntryInfo = StellarAegis.AuthEntryInfo;
  export type TransactionIntent = StellarAegis.TransactionIntent;
  export type FirewallPolicy = StellarAegis.FirewallPolicy;
  export type ThreatFinding = StellarAegis.ThreatFinding;
  export type ThreatFact = StellarAegis.ThreatFact;
  export type ThreatReport = StellarAegis.ThreatReport;
  export type ThreatEvent = StellarAegis.ThreatEvent;
  export type Certificate = StellarAegis.Certificate;

  export const DECISIONS: Decision[];
  /** Account flag bit -> name (1 AUTH_REQUIRED, 2 AUTH_REVOCABLE,
   *  4 AUTH_IMMUTABLE, 8 AUTH_CLAWBACK_ENABLED). */
  export const ACCOUNT_FLAG_NAMES: Readonly<Record<number, string>>;

  export function inspectTransaction(xdr: string | null, opts?: {
    networkPassphrase?: string;
    intent?: TransactionIntent | null;
    policy?: FirewallPolicy | null;
    currentLedger?: number | null; nowMs?: number;
  }): Inspection;
  export function transactionFingerprint(
    info: InspectionInfo, networkPassphrase: string): string;
  export function preSigningDecision(input?: {
    inspection?: Inspection | null; policy?: FirewallPolicy | null;
    alreadyExecuted?: boolean | null; evidenceValid?: boolean | null;
  }): { decision: Decision; reasons: string[] };
  export function evaluateFirewall(
    policy: FirewallPolicy, inspection: Inspection, opts?: {
      recentPayments?: number[]; nowMs?: number; approvals?: AnyRecord[];
      signedPolicy?: AnyRecord | null;
      trustedPolicySigners?: Record<string, string> | null;
      trustedApprovers?: Record<string, string> | null;
      approvalReplayRegistry?: { has(a: AnyRecord): boolean; record(a: AnyRecord): boolean } | null;
    }): { decision: Decision; reasons: string[] };
  export function detectThreats(events?: ThreatEvent[]): {
    riskScore: number;
    findings: Array<{ code: string; severity: string;
      basis?: 'fact' | 'heuristic'; evidence: string }>;
    severity: string; confidence: 'deterministic-rule';
    recommendedAction: string;
  };
  export class RecoveryAutopilot {
    constructor(opts?: {
      lookup?: (hash: string) => Promise<AnyRecord | null>;
      audit?: AnyRecord[] });
    track(id: string,
      payment: { hash: string; [key: string]: unknown }): void;
    reconcile(id: string): Promise<{
      state: string; action: string; reasons: string[] }>;
  }
  export function issueCertificate(input: {
    txHash: string; network: string; ledger: number;
    reservationId: string; asset: string; amount: string;
    destination: string; status: string; evidenceHash: string;
    expiresAtMs?: number | null;
  }, options: { signer: { issuerId: string; privateKey: string | AnyRecord } }): Certificate;
  export function verifyCertificate(
    cert: Certificate | AnyRecord,
    options?: { trustedIssuers?: Record<string, string> | null; nowMs?: number }): {
      result: 'VERIFIED' | 'INVALID'; reasons: string[] };
  export function multiNodeSimulation(opts?: {
    requests?: number; nodes?: number; partition?: boolean;
  }): Promise<AnyRecord>;
  export function redTeamScenarios(): Array<{
    id: string; attack: string; surface: string; expected: string }>;

  // Soroban / account threat detection (deterministic;
  // facts vs heuristics labelled per finding).
  export function normalizeOperation(
    op: AnyRecord, txSource?: string | null): NormalizedOperation;
  export function analyzeOperationThreats(
    operations?: NormalizedOperation[], opts?: {
      source?: string | null;
      intent?: TransactionIntent | null;
      policy?: FirewallPolicy | null;
      currentLedger?: number | null;
    }): ThreatReport;
  export function detectTransactionThreats(
    xdr: string | null, opts?: {
      networkPassphrase?: string;
      intent?: TransactionIntent | null;
      policy?: FirewallPolicy | null;
      currentLedger?: number | null; nowMs?: number;
    }): (ThreatReport & {
        ok: boolean; inspectionFindings: string[];
        fingerprint: string;
      }) | {
        ok: false; decision: Decision; findings: string[];
        facts: ThreatFact[]; riskScore: null;
        confidence: 'deterministic-rule'; recommendedAction: string;
      };
}
