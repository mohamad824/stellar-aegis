// Stellar SettleBack — Autonomous Payment Recovery & Reconciliation
// Infrastructure. Independent layer beside SDP/wallets/x402 facilitators,
// not a replacement for SDP. Individual + mass scope, same six engines.
export { HORIZON, NETWORK, HORIZON_TIMEOUT_MS, HORIZON_UNAVAILABLE_LABEL, fetchWithTimeout, probeHorizon, fetchTx, fetchAccount, sequencesFor, fetchAccountStates, fetchAccountEvidence } from './horizon.mjs';
export { classifyTxStatus, detectTx, detectRetryStorms } from './engines/detector.mjs';
export { classify, failureFamily, isPayoutRelevantRaw, payoutBreakdown, PAYOUT_FAMILIES, PAYOUT_CLASSES, PAYOUT_DEFINITION, EXPLAIN, decodeResultCodes, diagnoseTx, scanRecent } from './engines/root-cause.mjs';
export { recoveryPlan, reportMarkdown, buildUnsigned, assetFromLabel, validatePlanSequences, verifyBeforeSigning, verifyBeforeSigningAsync } from './engines/planner.mjs';
export { payoutDigest, payoutKey, DuplicateGuard, MemoryGuardStore, FileGuardStore, guardPlan, reservePlan, reservePlanAsync, releasePlanReservations, planPayouts, planDigest, envelopeDigest, validateBinding, DEFAULT_RESERVATION_TTL_MS, reservationExpired } from './engines/guard.mjs';
export { validateLedgerEvidence, settlementEvidenceDigest, evidenceIdentity, networkFromPassphrase, SETTLEMENT_NETWORKS } from './engines/settlement-evidence.mjs';
// Shared transactional stores live outside this browser-safe entry:
//   src/stores/sqlite-store.mjs   (SqliteGuardStore, reference backend)
//   src/stores/postgres-store.mjs (PostgresGuardStore + AsyncDuplicateGuard)
//   src/stores/postgres-recovery.mjs (PostgresRecoveryRepository)
export { parseCsv, reconcile, classifyClaimable } from './engines/reconciler.mjs';
export { simulatePlan, simulateBatch } from './engines/simulator.mjs';
export { runFlow, feeBumpQuote, buildFeeBumpXdr } from './flow.mjs';
export { analyzeBatch } from './batch.mjs';
export { assertNoSecret, walletAdapter, sorobanInvocation, x402RequirementToPreflight, x402SettleToRecovery, pspBatchToPayouts, pspWebhookToEvent, mppChallengeToPreflight, mppReceiptToRecovery, handleMcpRequest, MCP_TOOLS } from './integrations.mjs';
export { RecoveryCase, RECOVERY_STATES, REISSUE_ALLOWLIST, collectPreconditionEvidence } from './engines/recovery-verification.mjs';
export { verifySettlement, fetchSettlementProof, fetchLedgerEvidence, settleWithLedgerProof } from './engines/settlement.mjs';
export { RECEIPT_STATUSES, canonicalReceiptBytes, receiptDigest, sealReceipt, verifyReceipt, signReceipt, verifySignedReceipt, ReceiptReplayRegistry } from './evidence-receipt.mjs';
// Aegis core surface (Validate / Execute-handoff / Recover / Verify).
export { TAGLINE, POSITIONING, MODULES, STAGES, preflight, gatePlan, recover, receipt, closedLoop } from './aegis.mjs';
// Fail-closed input validation (passphrase / issuer / destination).
export { KNOWN_NETWORK_PASSPHRASES, addressKind, validateDestination, validateIssuer, validateAsset, validateAssetLabel, validateNetworkPassphrase, validatePaymentInput } from './validate.mjs';
// Minimal REST API (decision/read only; no sign/submit endpoint).
export { REST_ROUTES, createRestHandler, createAegisServer } from './rest.mjs';
// Offline end-to-end demo + local benchmarks (simulated fixtures).
export { runDemo, DEMO_FIXTURE } from './demo.mjs';
export { runBenchmarks, formatBenchmarkMarkdown, summarize, checkBenchmarks, BENCH_P95_CEILINGS_MS } from './benchmark.mjs';
// Signing security: XDR-to-plan binding + one-time signing authorization
// (nonce + expiry + tx fingerprint; signed durable authorizations are
// registered/consumed via src/shared-registry.mjs, outside this entry).
export { inspectUnsignedXdr, bindPlanXdr, issueSigningAuthorization, consumeSigningAuthorization, consumeSigningAuthorizationAsync, isLiveSigningAuthorization, verifySigningAuthorization, registerSigningAuthorization, registerSigningAuthorizationAsync, signingAuthorizationRecord, signingTxFingerprint, SIGNING_AUTHORIZATION_DOMAIN, DEFAULT_SIGNING_AUTHORIZATION_TTL_MS, MAX_SIGNING_AUTHORIZATION_TTL_MS } from './signing-gate.mjs';
// Explicit submission/recovery outcome states (uncertain != confirmed).
export { SUBMISSION_STATES, TERMINAL_STATES, classifySubmission, SubmissionTracker } from './engines/submission-state.mjs';
// TOP5 assurance engine + Monitor + hash chain + P0-A/B/C.
export { validateAssurance, assetIntelligence, Lifecycle, LIFECYCLE_STATES, lifecycleTransition, Monitor, MONITOR_EVENTS, RISK_VERDICTS } from './assurance.mjs';
export { appendEntry, verifyChain, exportChain, importAndVerifyChain, canonicalJson, GENESIS_HASH } from './chain.mjs';
export { RecoveryMachine, RECOVERY_MACHINE_STATES } from './recovery-machine.mjs';
export { fetchHorizonSettlement, settleReservationFromLedger, explorerTxUrl, HORIZON_URLS } from './ledger-settlement.mjs';
export { runSimulator } from './simulator12.mjs';
export { verifyEvidence, buildEvidenceBundle, VERIFIER_STATUSES } from './verifier.mjs';
export { aggregateRisk } from './assurance.mjs';
export { sha256Hex } from './sha256.mjs';
export { inspectTransaction, transactionFingerprint, preSigningDecision, evaluateFirewall, evaluateFirewallAsync, detectThreats, RecoveryAutopilot, issueCertificate, verifyCertificate, multiNodeSimulation, redTeamScenarios, DECISIONS } from './top5.mjs';
// P0 authenticated surfaces: Ed25519-signed certificates, approvals,
// policies (keys held outside the repo; verification pins public keys).
export { generateOperatorKeyPair, ed25519PublicKeyHex, operatorPrivateKeyFromEnv, signOperatorPayload, verifyOperatorPayload, issueSignedCertificate, verifySignedCertificate, issueApproval, verifyApproval, verifyApprovalAsync, operatorKeyIdOf, ApprovalReplayRegistry, signPolicy, verifySignedPolicy, policyDigestOf } from './operator-auth.mjs';
// Operator key rotation/revocation registry (certificate issuer +
// evidence authorizer lifecycle; file-backed variant lives in
// src/operator-key-registry.mjs alongside these).
export { KEY_ROLES, KEY_REGISTRY_DOMAIN, KEY_POSSESSION_DOMAIN, operatorKeyId, keyPossessionPayload, proveKeyPossession, createOperatorKeyRegistry, registerOperatorKey, rotateOperatorKey, revokeOperatorKey, verifyOperatorKeyRegistry, operatorKeyStatusAt, verifyCertificateWithKeyRegistry, verifySignedPolicyWithKeyRegistry, verifyAuthorizerAnchor, signingAuthorizerStatusCheck } from './operator-key-registry.mjs';
// Persistent Recovery Autopilot + file replay registry live outside
// this entry (Node fs): src/persistent-recovery.mjs
//   (PersistentRecoveryAutopilot, FileApprovalReplayRegistry).
// Elite engineering: Sentinel, Proof Network (Merkle), Recovery Intelligence, fault injection.
export { Sentinel, evaluateSentinel, explainSentinel, SENTINEL_DECISIONS, SENTINEL_RULES } from './sentinel.mjs';
export { buildProofBatch, getProof, verifyProof, exportProofBatch, importAndVerifyProof, ProofNetworkRegistry, PROOF_STATUSES } from './proof-network.mjs';
export { AutomatedFailoverController } from './auto-failover.mjs';
export { assessFailoverSafety, planFailover, FencingAuthority, analyzeStaleReservations, reconcileAfterFailover, buildRecoveryEvidence, verifyRecoveryEvidence, FAILOVER_VERDICTS } from './recovery-intelligence.mjs';
export { runFaultSuite, FAULT_SCENARIOS } from './fault-injection.mjs';
// V2 surfaces (previously module-only, now part of the public API):
// Sentinel 2.0 + labelled outcomes, Proof Network public packages +
// staged verification, distributed recovery metrics + Distributed 2.0
// sweep, independent verifier, claim-consistency gate.
export { evaluateSentinel2, explainSentinel2, SentinelDetectionHistory, verifySentinelDetectionHistory, SENTINEL2_RULES, DEFAULT_SENTINEL2_POLICY } from './sentinel.mjs';
export { runSentinelOutcomes, formatSentinelOutcomesMarkdown, SENTINEL_OUTCOME_CLASSES } from './sentinel-outcomes.mjs';
export { exportPublicVerificationPackage, verifyPublicVerificationPackage, verifyPublicVerificationPackageAsync, verifyPublicVerificationPackageStaged, verifyPublicVerificationPackageStagedAsync, publicVerificationSigningMessage, PROOF_STAGES, AEGIS_SOROBAN_TESTNET_ANCHOR } from './proof-network.mjs';
export { measureRecoveryMetrics, computeRecoveryMetrics, runReconciliationBenchmark, formatRecoveryMetricsMarkdown } from './recovery-metrics.mjs';
export { runDistributed2Sweep, classifyDistributedOutcome, formatDistributed2Markdown, DISTRIBUTED2_OUTCOMES } from './distributed2.mjs';
export { verifyIndependentBundle, buildExampleBundles, INDEPENDENT_FORMAT } from './independent-verifier.mjs';
export { checkClaimConsistency, CLAIM_DOCS } from './claim-consistency.mjs';
export { validateApiKey, assertRestExposure, validateTenants } from './rest.mjs';
// P1 dual-Horizon corroboration (two independent ledger sources,
// disagreement = UNKNOWN/UNVERIFIED, never pick the favourable one).
export { fetchDualLedgerEvidence, settleWithDualLedgerProof, validateDualSources, DUAL_HORIZON_LABELS, LIVE_HORIZON_SOURCES } from './dual-horizon.mjs';
export { fetchLedgerEvidenceWithFallback, createEvidenceCache, STALE_CACHE_LABEL } from './horizon-fallback.mjs';
// P1 shared signing-burn registry + Fase 4 durable signing
// authorization registry live outside this browser-safe entry
// (Node fs + cross-process lock): src/shared-registry.mjs
//   (FileSigningBurnRegistry, MemorySigningBurnRegistry,
//    FileSigningAuthorizationRegistry,
//    MemorySigningAuthorizationRegistry).
export { createStructuredLogger, formatLogLine, attachPoolErrorHandler } from './observability.mjs';
export { OPERATOR_RISK_CLASSES, parsePayoutCsv, classifyOperatorBatch, signWebhookPayload, verifyWebhookSignature, deliverWebhook, samplePayoutCsv } from './operator.mjs';

export { MARKET_FIT_POSITIONING, buildMarketFitDemo, formatMarketFitDemo } from './market-fit.mjs';
// Ecosystem-native assurance layer: policy-as-code, cross-system
// idempotency, independent reconciliation, verifiable receipts,
// execution authorization gate, SDP-shaped adapter (mapping-and-local
// engine; not tested against an actual SDP deployment).
export { ECOSYSTEM_POSITIONING, normalizePaymentInstruction, instructionWellFormed, evaluatePolicy, evaluatePolicyAsync, CrossSystemIdempotencyGuard, reconcileIndependent, issueVerifiableReceipt, verifyVerifiableReceipt, ExecutionAuthorizationGate, MAX_EXECUTION_AUTHORIZATION_TTL_MS, createSdpAdapter, runComparativeValidation, stroopsOf } from './ecosystem.mjs';
// Self-service pilot recovery check: operator brings own tx hash(es),
// read-only Horizon classification CONFIRMED/FAILED/UNKNOWN/HOLD.
// Running it is not a pilot (pilot 0); no custody/signing/submission.
export { SELF_SERVICE_PILOT_NETWORKS, SELF_SERVICE_HORIZON_BASES, SELF_SERVICE_PILOT_LABEL, assertExplicitPilotNetwork, validatePilotHash, amountToStroops, normalizePilotInput, parsePilotCsv, runSelfServicePilot, formatSelfServicePilotMarkdown } from './self-service-pilot.mjs';
// Generic external payment-system adapter (SDP/operator backend keeps
// disbursement + signing; Praesidium assures recovery/reconcile).
export { EXTERNAL_SUCCESS_STATUSES, EXTERNAL_FAILURE_STATUSES, classifyExternalStatus, mapExternalPaymentRecord, mapExternalPaymentRecords } from './external-payment-adapter.mjs';

export { DEPLOYMENT_MODES, resolveDeploymentMode, permissiveWarnings, assertProductionDeployment, parseEnvBoolean, isProductionEnv }
  from './deployment-mode.mjs';
// Capability branding: honest registry/store scope (memory is not
// shared/durable; only branded persistent registries satisfy gates).
export { capabilityOf, isBrandedPersistent, isBrandedAsync, isPostgresShared, CAPABILITY_SCOPES }
  from './capability.mjs';
