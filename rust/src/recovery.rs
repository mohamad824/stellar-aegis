//! Staged recovery state machine with repair verification (final
//! hardening, Zul 24 Dec 2026).
//!
//! ```text
//! DIAGNOSED -> REPAIR_REQUIRED -> REPAIR_PROPOSED
//!   -> REPAIR_EXECUTED_BY_OPERATOR -> REPAIR_VERIFIED
//!   -> REISSUE_ELIGIBLE -> REISSUE_PROPOSED -> SETTLEMENT_VERIFIED
//! ```
//!
//! A recovery plan is not proof of recovery. A repair submitted by the
//! operator is not proof the repair is effective: reissue eligibility
//! requires FRESH account/trustline/balance/authorization evidence
//! re-read from the ledger (transport: JS Horizon layer; decision: this
//! kernel), explicit operator authorization, and revalidation of every
//! precondition immediately before reissue. Unknown or ambiguous state
//! fails closed. Nothing here signs or submits.

use crate::diagnosis::REISSUE_ALLOWLIST;
use crate::guard::Payout;
use crate::receipt::sha256_hex;
use crate::settlement::{
    verify_fee_bump_settlement, verify_settlement, FeeBumpLedgerEvidence, LedgerTransaction,
    SettlementProof,
};
use crate::{normalize_asset, parse_stroops};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RecoveryState {
    Diagnosed,
    RepairRequired,
    RepairProposed,
    RepairExecutedByOperator,
    RepairVerified,
    ReissueEligible,
    ReissueProposed,
    SettlementVerified,
    /// Unknown/ambiguous/unrepairable: manual review, never reissued.
    Escalated,
}

impl RecoveryState {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Diagnosed => "DIAGNOSED",
            Self::RepairRequired => "REPAIR_REQUIRED",
            Self::RepairProposed => "REPAIR_PROPOSED",
            Self::RepairExecutedByOperator => "REPAIR_EXECUTED_BY_OPERATOR",
            Self::RepairVerified => "REPAIR_VERIFIED",
            Self::ReissueEligible => "REISSUE_ELIGIBLE",
            Self::ReissueProposed => "REISSUE_PROPOSED",
            Self::SettlementVerified => "SETTLEMENT_VERIFIED",
            Self::Escalated => "ESCALATED",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BalanceEvidence {
    pub asset: String,
    pub balance: String,
    /// Trustline limit; None for native XLM.
    pub limit: Option<String>,
    /// None = authorization state unknown -> fail closed for
    /// auth-required assets.
    pub authorized: Option<bool>,
    /// None = issuer flags unknown -> fail closed for non-native assets.
    pub auth_required: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AccountEvidence {
    pub account: String,
    /// None = account state could not be read (Horizon timeout/unknown).
    /// Unknown is never treated as exists or as missing.
    pub exists: Option<bool>,
    pub sequence: Option<i64>,
    pub ledger: Option<i64>,
    pub fetched_at_ms: i64,
    pub balances: Vec<BalanceEvidence>,
}

/// Fresh precondition evidence re-read from the ledger immediately
/// before a transition that depends on it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PreconditionEvidence {
    pub sender: Option<AccountEvidence>,
    pub recipient: Option<AccountEvidence>,
    pub now_ms: i64,
    pub max_age_ms: i64,
    pub operator_authorized: bool,
    pub authorization_id: String,
    /// Authorization validity window. A stale or replayed
    /// authorization (expired, not yet valid, empty window) never
    /// authorizes a transition, however fresh the ledger evidence is.
    pub authorized_at_ms: i64,
    pub authorization_expires_at_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RepairExecutionEvidence {
    pub operator_id: String,
    /// Hash of the repair transaction the operator signed/submitted
    /// outside Aegis. Its existence proves submission, not effect.
    pub repair_tx_hash: String,
    pub explicit_authorization: bool,
    pub submitted_at_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AuditEvent {
    pub at_ms: i64,
    pub from: RecoveryState,
    pub to: RecoveryState,
    pub accepted: bool,
    pub reason: String,
    pub evidence_digest: String,
    /// Hash chain over the audit log: each event binds the previous
    /// event digest, so deleted/reordered/rewritten audit history is
    /// detectable by `verify_audit_chain` without a database.
    pub prev_digest: String,
    pub event_digest: String,
}

/// Recompute the audit hash chain. False on any modified, missing,
/// reordered or duplicated event.
pub fn verify_audit_chain(audit: &[AuditEvent]) -> bool {
    let mut prev = digest(&["stellar-aegis/recovery-audit/v1/genesis"]);
    for event in audit {
        if event.prev_digest != prev {
            return false;
        }
        let expected = digest(&[
            "stellar-aegis/recovery-audit/v1/event",
            &prev,
            &event.at_ms.to_string(),
            event.from.as_str(),
            event.to.as_str(),
            if event.accepted {
                "accepted"
            } else {
                "rejected"
            },
            &event.reason,
            &event.evidence_digest,
        ]);
        if event.event_digest != expected {
            return false;
        }
        prev = event.event_digest.clone();
    }
    true
}

#[derive(Debug, Clone)]
pub struct RecoveryCase {
    pub payout: Payout,
    pub class: String,
    pub state: RecoveryState,
    pub repair_action: Option<String>,
    pub audit: Vec<AuditEvent>,
}

fn digest(parts: &[&str]) -> String {
    let mut buf = Vec::new();
    for part in parts {
        buf.extend_from_slice(&(part.len() as u64).to_be_bytes());
        buf.extend_from_slice(part.as_bytes());
    }
    sha256_hex(&buf)
}

impl RecoveryCase {
    pub fn new(payout: Payout, class: &str, now_ms: i64) -> Self {
        let mut case = Self {
            payout,
            class: class.into(),
            state: RecoveryState::Diagnosed,
            repair_action: None,
            audit: Vec::new(),
        };
        case.record(
            now_ms,
            RecoveryState::Diagnosed,
            RecoveryState::Diagnosed,
            true,
            &format!("diagnosed class {class}"),
            &[],
        );
        case
    }

    fn record(
        &mut self,
        at_ms: i64,
        from: RecoveryState,
        to: RecoveryState,
        accepted: bool,
        reason: &str,
        evidence: &[&str],
    ) {
        let evidence_digest = digest(evidence);
        // Audit timestamps never go backwards, even for rejected
        // attempts carrying a stale clock.
        let at_ms = self
            .audit
            .last()
            .map(|last| at_ms.max(last.at_ms))
            .unwrap_or(at_ms);
        let prev_digest = self
            .audit
            .last()
            .map(|last| last.event_digest.clone())
            .unwrap_or_else(|| digest(&["stellar-aegis/recovery-audit/v1/genesis"]));
        let event_digest = digest(&[
            "stellar-aegis/recovery-audit/v1/event",
            &prev_digest,
            &at_ms.to_string(),
            from.as_str(),
            to.as_str(),
            if accepted { "accepted" } else { "rejected" },
            reason,
            &evidence_digest,
        ]);
        self.audit.push(AuditEvent {
            at_ms,
            from,
            to,
            accepted,
            reason: reason.into(),
            evidence_digest,
            prev_digest,
            event_digest,
        });
    }

    fn clock_regressed(&self, at_ms: i64) -> bool {
        at_ms < 0 || self.audit.last().is_some_and(|last| at_ms < last.at_ms)
    }

    fn reject(&mut self, at_ms: i64, reason: &str) -> String {
        let state = self.state;
        self.record(at_ms, state, state, false, reason, &[]);
        reason.into()
    }

    fn transition(&mut self, at_ms: i64, to: RecoveryState, reason: &str, evidence: &[&str]) {
        let from = self.state;
        self.state = to;
        self.record(at_ms, from, to, true, reason, evidence);
    }

    /// DIAGNOSED -> REPAIR_REQUIRED for repairable allowlist classes,
    /// -> REISSUE_ELIGIBLE path for healthy rolled-back payments is via
    /// `verify_preconditions` (no repair needed), everything else
    /// ESCALATED. Unknown/bad-auth/ambiguous never enter reissue.
    pub fn classify_repair(&mut self, now_ms: i64) -> Result<RecoveryState, String> {
        if self.clock_regressed(now_ms) {
            return Err(self.reject(now_ms, "clock regressed; stale attempt refused"));
        }
        if !self.payout.is_well_formed() {
            let class = self.class.clone();
            self.transition(
                now_ms,
                RecoveryState::Escalated,
                "malformed payout; manual review, never reissued",
                &[&class],
            );
            return Ok(self.state);
        }
        if self.state != RecoveryState::Diagnosed {
            return Err(self.reject(now_ms, "classify_repair only from DIAGNOSED"));
        }
        let action = match self.class.as_str() {
            "op_no_trust" => Some("recipient_adds_trustline"),
            "op_line_full" => Some("recipient_raises_trustline_limit"),
            "op_underfunded" => Some("operator_tops_up_sender"),
            "success" => None,
            _ => {
                let class = self.class.clone();
                self.transition(
                    now_ms,
                    RecoveryState::Escalated,
                    "class has no verified automatic repair; manual review",
                    &[&class],
                );
                return Ok(self.state);
            }
        };
        if !REISSUE_ALLOWLIST.contains(&self.class.as_str()) {
            let class = self.class.clone();
            self.transition(
                now_ms,
                RecoveryState::Escalated,
                "class not on reissue allowlist; manual review",
                &[&class],
            );
            return Ok(self.state);
        }
        match action {
            Some(action) => {
                self.repair_action = Some(action.into());
                self.transition(
                    now_ms,
                    RecoveryState::RepairRequired,
                    "repair required before any reissue",
                    &[action],
                );
            }
            None => {
                // Healthy payment rolled back atomically: no repair, but
                // eligibility still requires fresh precondition evidence.
                let class = self.class.clone();
                self.transition(
                    now_ms,
                    RecoveryState::RepairVerified,
                    "no repair required for healthy rolled-back payment; \
                     preconditions still must be verified fresh",
                    &[&class],
                );
            }
        }
        Ok(self.state)
    }

    pub fn propose_repair(
        &mut self,
        now_ms: i64,
        operator_authorized: bool,
        authorization_id: &str,
    ) -> Result<RecoveryState, String> {
        if self.clock_regressed(now_ms) {
            return Err(self.reject(now_ms, "clock regressed; stale attempt refused"));
        }
        if self.state != RecoveryState::RepairRequired {
            return Err(self.reject(now_ms, "propose_repair only from REPAIR_REQUIRED"));
        }
        if !operator_authorized || authorization_id.is_empty() {
            return Err(self.reject(
                now_ms,
                "explicit operator authorization (with authorization id) required to propose repair",
            ));
        }
        let action = self.repair_action.clone().unwrap_or_default();
        self.transition(
            now_ms,
            RecoveryState::RepairProposed,
            "repair proposed as unsigned action for operator signer",
            &[&action, authorization_id],
        );
        Ok(self.state)
    }

    /// Record that the operator executed the repair outside Aegis. This
    /// proves submission only; the state does NOT become eligible here.
    pub fn record_repair_executed(
        &mut self,
        evidence: &RepairExecutionEvidence,
    ) -> Result<RecoveryState, String> {
        // submitted_at_ms is the operator's event time, which may
        // precede a rejected attempt's timestamp; the audit chain
        // clamps record time monotonic instead of refusing evidence.
        let now_ms = evidence.submitted_at_ms;
        if now_ms < 0 {
            return Err(self.reject(now_ms, "negative repair submission time refused"));
        }
        if self.state != RecoveryState::RepairProposed {
            return Err(self.reject(now_ms, "record_repair_executed only from REPAIR_PROPOSED"));
        }
        if !evidence.explicit_authorization
            || evidence.operator_id.is_empty()
            || evidence.repair_tx_hash.is_empty()
        {
            return Err(self.reject(
                now_ms,
                "repair execution requires explicit authorization, operator id and repair tx hash",
            ));
        }
        self.transition(
            now_ms,
            RecoveryState::RepairExecutedByOperator,
            "repair submitted by operator; effect not yet verified",
            &[&evidence.operator_id, &evidence.repair_tx_hash],
        );
        Ok(self.state)
    }

    fn check_account_fresh(
        &self,
        label: &str,
        evidence: Option<&AccountEvidence>,
        want_account: &str,
        ev: &PreconditionEvidence,
    ) -> Result<(), String> {
        let account = evidence.ok_or_else(|| format!("{label} account evidence missing"))?;
        if account.account != want_account {
            return Err(format!("{label} evidence is for a different account"));
        }
        if account.exists != Some(true) {
            return Err(format!(
                "{label} account existence unknown or missing; fail closed"
            ));
        }
        if account.sequence.is_none_or(|s| s < 0) || account.ledger.is_none_or(|l| l <= 0) {
            return Err(format!("{label} evidence lacks sequence/ledger binding"));
        }
        if ev.max_age_ms <= 0
            || account.fetched_at_ms < 0
            || account.fetched_at_ms > ev.now_ms
            || ev.now_ms as i128 - account.fetched_at_ms as i128 > ev.max_age_ms as i128
        {
            return Err(format!("{label} account evidence is stale; fail closed"));
        }
        Ok(())
    }

    fn balance_of<'a>(account: &'a AccountEvidence, asset: &str) -> Option<&'a BalanceEvidence> {
        account
            .balances
            .iter()
            .find(|b| normalize_asset(&b.asset) == normalize_asset(asset))
    }

    /// Verify every precondition from fresh evidence. This is the only
    /// path to REISSUE_ELIGIBLE, from REPAIR_EXECUTED_BY_OPERATOR (via
    /// REPAIR_VERIFIED) or from the no-repair REPAIR_VERIFIED state.
    pub fn verify_preconditions(
        &mut self,
        ev: &PreconditionEvidence,
    ) -> Result<RecoveryState, String> {
        let now_ms = ev.now_ms;
        if self.clock_regressed(now_ms) {
            return Err(self.reject(now_ms, "clock regressed; stale attempt refused"));
        }
        if !matches!(
            self.state,
            RecoveryState::RepairExecutedByOperator | RecoveryState::RepairVerified
        ) {
            return Err(self.reject(
                now_ms,
                "preconditions can only be verified after repair execution \
                 (or no-repair diagnosis); a plan alone proves nothing",
            ));
        }
        if let Err(reason) = self.check_preconditions(ev) {
            return Err(self.reject(now_ms, &reason));
        }
        let evidence_refs: Vec<String> = vec![
            ev.authorization_id.clone(),
            ev.sender
                .as_ref()
                .map(|a| format!("{}:{}", a.account, a.ledger.unwrap_or(0)))
                .unwrap_or_default(),
            ev.recipient
                .as_ref()
                .map(|a| format!("{}:{}", a.account, a.ledger.unwrap_or(0)))
                .unwrap_or_default(),
        ];
        let refs: Vec<&str> = evidence_refs.iter().map(String::as_str).collect();
        if self.state == RecoveryState::RepairExecutedByOperator {
            self.transition(
                now_ms,
                RecoveryState::RepairVerified,
                "repair effect verified from fresh ledger evidence",
                &refs,
            );
        }
        self.transition(
            now_ms,
            RecoveryState::ReissueEligible,
            "all preconditions verified fresh; eligible for reissue proposal",
            &refs,
        );
        Ok(self.state)
    }

    fn check_preconditions(&self, ev: &PreconditionEvidence) -> Result<(), String> {
        if !ev.operator_authorized || ev.authorization_id.is_empty() {
            return Err("explicit operator authorization required".into());
        }
        if ev.authorized_at_ms < 0
            || ev.authorization_expires_at_ms <= ev.authorized_at_ms
            || ev.now_ms < ev.authorized_at_ms
            || ev.now_ms >= ev.authorization_expires_at_ms
        {
            return Err(
                "operator authorization is stale, expired or not yet valid; fail closed".into(),
            );
        }
        let amount = parse_stroops(&self.payout.amount)
            .filter(|a| *a > 0)
            .ok_or("payout amount invalid")?;
        self.check_account_fresh("sender", ev.sender.as_ref(), &self.payout.sender, ev)?;
        self.check_account_fresh(
            "recipient",
            ev.recipient.as_ref(),
            &self.payout.destination,
            ev,
        )?;
        let sender = ev.sender.as_ref().expect("checked above");
        let recipient = ev.recipient.as_ref().expect("checked above");
        let native = normalize_asset(&self.payout.asset) == "XLM";

        // Ambiguous evidence fails closed: duplicate balance entries
        // for the payout asset (one flattering, one real) are never
        // resolved by taking the first.
        for account in [sender, recipient] {
            let entries = account
                .balances
                .iter()
                .filter(|b| normalize_asset(&b.asset) == normalize_asset(&self.payout.asset))
                .count();
            if entries > 1 {
                return Err("duplicate balance evidence for payout asset; fail closed".into());
            }
            for balance in &account.balances {
                if parse_stroops(&balance.balance).is_none_or(|v| v < 0) {
                    return Err("balance evidence malformed or negative; fail closed".into());
                }
            }
        }
        // Sender balance after any top-up must cover the payout.
        let sender_balance = Self::balance_of(sender, &self.payout.asset)
            .ok_or("sender balance evidence missing for payout asset")?;
        let sender_amount =
            parse_stroops(&sender_balance.balance).ok_or("sender balance evidence unparsable")?;
        if sender_amount < amount {
            return Err("sender balance insufficient after top-up; reissue refused".into());
        }
        if !native {
            // Sender side too: an unauthorized/missing sender
            // trustline fails on-chain (op_src_no_trust /
            // op_not_authorized) however healthy the recipient is.
            match sender_balance.auth_required {
                None => return Err("issuer authorization requirement unknown; fail closed".into()),
                Some(true) if sender_balance.authorized != Some(true) => {
                    return Err(
                        "sender trustline not authorized for auth-required asset; reissue refused"
                            .into(),
                    )
                }
                _ => {}
            }
        }

        if !native {
            // Trustline must exist, be authorized when required, and
            // have limit headroom for balance + payout.
            let trustline = Self::balance_of(recipient, &self.payout.asset)
                .ok_or("recipient trustline not verified; reissue refused")?;
            match trustline.auth_required {
                None => return Err("issuer authorization requirement unknown; fail closed".into()),
                Some(true) if trustline.authorized != Some(true) => {
                    return Err(
                        "trustline not authorized for auth-required asset; reissue refused".into(),
                    )
                }
                _ => {}
            }
            let limit = trustline
                .limit
                .as_deref()
                .and_then(parse_stroops)
                .ok_or("trustline limit evidence missing; fail closed")?;
            let held =
                parse_stroops(&trustline.balance).ok_or("trustline balance evidence unparsable")?;
            if limit < 0 || held < 0 || held.saturating_add(amount) > limit {
                return Err("trustline limit headroom insufficient; reissue refused".into());
            }
        }
        Ok(())
    }

    /// REISSUE_ELIGIBLE -> REISSUE_PROPOSED, revalidating every
    /// precondition against fresh evidence immediately before proposal.
    /// The proposal is unsigned; Aegis never signs or submits.
    pub fn propose_reissue(&mut self, ev: &PreconditionEvidence) -> Result<RecoveryState, String> {
        let now_ms = ev.now_ms;
        if self.clock_regressed(now_ms) {
            return Err(self.reject(now_ms, "clock regressed; stale attempt refused"));
        }
        if self.state != RecoveryState::ReissueEligible {
            return Err(self.reject(now_ms, "reissue can only be proposed from REISSUE_ELIGIBLE"));
        }
        if let Err(reason) = self.check_preconditions(ev) {
            return Err(self.reject(
                now_ms,
                &format!("precondition revalidation failed: {reason}"),
            ));
        }
        self.transition(
            now_ms,
            RecoveryState::ReissueProposed,
            "reissue proposed unsigned after fresh revalidation",
            &[&ev.authorization_id],
        );
        Ok(self.state)
    }

    /// SETTLEMENT_VERIFIED only from ledger proof of the reissue
    /// payment itself. A proposal is not settlement.
    pub fn verify_settlement(
        &mut self,
        now_ms: i64,
        tx: &LedgerTransaction,
    ) -> Result<RecoveryState, String> {
        if self.clock_regressed(now_ms) {
            return Err(self.reject(now_ms, "clock regressed; stale attempt refused"));
        }
        if self.state != RecoveryState::ReissueProposed {
            return Err(self.reject(
                now_ms,
                "settlement can only be verified after reissue proposal",
            ));
        }
        match verify_settlement(&self.payout, tx) {
            SettlementProof::Proven {
                hash,
                operation_index,
                ..
            } => {
                let op = operation_index.to_string();
                self.transition(
                    now_ms,
                    RecoveryState::SettlementVerified,
                    "settlement proven from ledger operation evidence",
                    &[&hash, &op],
                );
                Ok(self.state)
            }
            proof => Err(self.reject(
                now_ms,
                &format!("ledger does not prove settlement: {proof:?}"),
            )),
        }
    }
}

impl RecoveryCase {
    /// SETTLEMENT_VERIFIED through a fee-bump envelope: outer and
    /// inner must both have succeeded and the inner operations must
    /// prove the payout. Outer failure / inner failure / inconsistent
    /// binding never settle the case (see fee_bump::fee_bump_recovery
    /// for the recovery decision each outcome requires).
    pub fn verify_settlement_fee_bump(
        &mut self,
        now_ms: i64,
        evidence: &FeeBumpLedgerEvidence,
    ) -> Result<RecoveryState, String> {
        if self.clock_regressed(now_ms) {
            return Err(self.reject(now_ms, "clock regressed; stale attempt refused"));
        }
        if self.state != RecoveryState::ReissueProposed {
            return Err(self.reject(
                now_ms,
                "settlement can only be verified after reissue proposal",
            ));
        }
        match verify_fee_bump_settlement(&self.payout, evidence) {
            Ok(proof) => {
                let op = proof.operation_index.to_string();
                self.transition(
                    now_ms,
                    RecoveryState::SettlementVerified,
                    "settlement proven from fee-bump inner operation evidence",
                    &[&proof.outer_hash, &proof.inner_hash, &op],
                );
                Ok(self.state)
            }
            Err(proof) => Err(self.reject(
                now_ms,
                &format!("fee-bump ledger evidence does not prove settlement: {proof:?}"),
            )),
        }
    }
}
