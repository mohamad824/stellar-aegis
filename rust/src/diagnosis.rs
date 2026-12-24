//! Diagnosis classification + recovery decision (SettleBack engines 2–3).
//!
//! Raw Horizon result codes are classified exactly as the JS root-cause
//! engine does, including the 23 Dec 2026 correction: payout-relevant
//! counts filter by raw-code family first, so trading-offer underfunded
//! failures are never counted as payout pain.

use crate::{format_stroops, parse_stroops};
use std::collections::BTreeMap;

pub fn classify(raw: &str) -> &'static str {
    match raw {
        "paymentNoTrust"
        | "pathPaymentStrictSendNoTrust"
        | "pathPaymentStrictReceiveNoTrust"
        | "claimClaimableBalanceNoTrust" => "op_no_trust",
        "paymentSrcNoTrust"
        | "pathPaymentStrictSendSrcNoTrust"
        | "pathPaymentStrictReceiveSrcNoTrust" => "op_src_no_trust",
        "paymentUnderfunded"
        | "pathPaymentStrictSendUnderfunded"
        | "pathPaymentStrictReceiveUnderfunded"
        | "createAccountUnderfunded"
        | "manageSellOfferUnderfunded"
        | "manageBuyOfferUnderfunded" => "op_underfunded",
        "paymentLineFull"
        | "pathPaymentStrictSendLineFull"
        | "pathPaymentStrictReceiveLineFull"
        | "claimClaimableBalanceLineFull" => "op_line_full",
        "paymentNoDestination"
        | "pathPaymentStrictSendNoDestination"
        | "pathPaymentStrictReceiveNoDestination" => "op_no_destination",
        "paymentNotAuthorized" => "op_not_authorized",
        "pathPaymentStrictSendUnderDestmin" => "op_under_destmin",
        "pathPaymentStrictReceiveOverSendmax" => "op_over_sendmax",
        "pathPaymentStrictSendTooFewOffers" | "pathPaymentStrictReceiveTooFewOffers" => {
            "op_too_few_offers"
        }
        "createAccountLowReserve"
        | "changeTrustLowReserve"
        | "manageSellOfferLowReserve"
        | "manageBuyOfferLowReserve" => "op_low_reserve",
        "createAccountAlreadyExist" => "op_already_exist",
        "changeTrustInvalidLimit" => "op_invalid_limit",
        "changeTrustNoIssuer" => "op_no_issuer",
        "manageSellOfferNotFound" | "manageBuyOfferNotFound" => "op_offer_not_found",
        "manageSellOfferCrossSelf" | "manageBuyOfferCrossSelf" => "op_cross_self",
        "claimClaimableBalanceDoesNotExist" => "op_claimable_missing",
        "invokeHostFunctionTrapped" => "op_contract_trapped",
        "opNoAccount" => "op_no_account",
        "opBadAuth" => "op_bad_auth",
        _ if raw.ends_with("Success") => "success",
        _ if raw.ends_with("SrcNoTrust")
            || raw.ends_with("SellNoTrust")
            || raw.ends_with("BuyNoTrust") =>
        {
            "op_src_no_trust"
        }
        _ if raw.ends_with("NoTrust") => "op_no_trust",
        _ if raw.ends_with("Underfunded") => "op_underfunded",
        _ if raw.ends_with("LineFull") => "op_line_full",
        _ if raw.ends_with("NoDestination") => "op_no_destination",
        _ if raw.ends_with("LowReserve") => "op_low_reserve",
        _ if raw.ends_with("NotFound") => "op_offer_not_found",
        _ if raw.ends_with("NotAuthorized") => "op_not_authorized",
        _ => "unknown",
    }
}

pub fn failure_family(raw: &str) -> &'static str {
    if raw.starts_with("pathPayment") {
        "path_payment"
    } else if raw.starts_with("payment") {
        "payment"
    } else if raw.starts_with("createAccount") {
        "create_account"
    } else if raw.starts_with("manageSellOffer")
        || raw.starts_with("manageBuyOffer")
        || raw.starts_with("createPassiveSellOffer")
    {
        "trading_offer"
    } else if raw.starts_with("createClaimableBalance") || raw.starts_with("claimClaimableBalance")
    {
        "claimable"
    } else if raw.starts_with("changeTrust") {
        "trustline"
    } else if raw.starts_with("invokeHostFunction") {
        "contract"
    } else {
        "other"
    }
}

pub const PAYOUT_FAMILIES: [&str; 3] = ["payment", "path_payment", "create_account"];
pub const PAYOUT_CLASSES: [&str; 5] = [
    "op_underfunded",
    "op_no_destination",
    "op_no_trust",
    "op_line_full",
    "op_not_authorized",
];

pub fn is_payout_relevant_raw(raw: &str) -> bool {
    PAYOUT_FAMILIES.contains(&failure_family(raw)) && PAYOUT_CLASSES.contains(&classify(raw))
}

/// Classes explicitly safe to reissue once their ordered repair step has
/// run. Everything else — unknown, ambiguous, unconfirmed, or a known
/// class with no automatic recovery — goes to manual review.
/// Only classes with an ordered repair step in `recovery_decision`
/// (trustline added / limit raised / sender topped up), plus healthy
/// payments rolled back by the atomic batch. `op_not_authorized` and
/// `op_src_no_trust` have NO automatic repair step here, so they
/// ESCALATE — reissuing them unchanged would just fail again.
pub const REISSUE_ALLOWLIST: [&str; 4] =
    ["success", "op_no_trust", "op_line_full", "op_underfunded"];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FailedOp {
    pub class: String,
    pub op_type: String,
    pub destination: Option<String>,
    pub asset: Option<String>,
    pub amount: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RecoveryAction {
    RecipientAddsTrustline {
        destination: String,
        asset: String,
    },
    RecipientRaisesTrustlineLimit {
        destination: String,
        asset: String,
    },
    /// Aggregated per destination+asset: 5 + 7 XLM to one missing account
    /// parks ONE claimable of 12 — never dedup the second amount away.
    SenderParksClaimable {
        destination: String,
        asset: String,
        amount: String,
        payments: usize,
    },
    OperatorTopsUpSender {
        asset: String,
    },
    /// Healthy-but-rolled-back payments plus previously failed payments
    /// (except no-destination, parked above), chunked at 100 per tx.
    SenderReissues {
        payments: usize,
        chunks: usize,
    },
    Escalate {
        class: String,
        detail: String,
    },
}

/// The recovery decision: safest ordered actions, each unsigned and for a
/// named human signer. Unknown classes escalate — never guess a retry.
pub fn recovery_decision(ops: &[FailedOp]) -> Vec<RecoveryAction> {
    let mut actions = Vec::new();
    let mut claimable: BTreeMap<(String, String), (i128, usize)> = BTreeMap::new();
    for o in ops {
        if o.class == "op_no_destination" {
            if let (Some(d), Some(a), Some(amt)) = (&o.destination, &o.asset, &o.amount) {
                let e = claimable.entry((d.clone(), a.clone())).or_insert((0, 0));
                e.0 += parse_stroops(amt).unwrap_or(0);
                e.1 += 1;
            }
        }
    }
    let mut seen: Vec<String> = Vec::new();
    for o in ops {
        if o.class == "success"
            && o.destination.as_deref().is_some_and(|d| !d.is_empty())
            && o.asset.as_deref().is_some_and(|a| !a.is_empty())
            && o.amount
                .as_deref()
                .and_then(parse_stroops)
                .is_some_and(|a| a > 0)
        {
            continue;
        }
        let (Some(dest), Some(asset)) = (&o.destination, &o.asset) else {
            actions.push(RecoveryAction::Escalate {
                class: o.class.clone(),
                detail: "failed op without destination/asset; manual review".into(),
            });
            continue;
        };
        let key = format!("{}:{dest}:{asset}", o.class);
        if seen.contains(&key) {
            continue;
        }
        seen.push(key);
        match o.class.as_str() {
            "op_no_trust" => actions.push(RecoveryAction::RecipientAddsTrustline {
                destination: dest.clone(),
                asset: asset.clone(),
            }),
            "op_line_full" => actions.push(RecoveryAction::RecipientRaisesTrustlineLimit {
                destination: dest.clone(),
                asset: asset.clone(),
            }),
            "op_no_destination" => {
                let (stroops, count) = claimable
                    .get(&(dest.clone(), asset.clone()))
                    .copied()
                    .unwrap_or((0, 0));
                actions.push(RecoveryAction::SenderParksClaimable {
                    destination: dest.clone(),
                    asset: asset.clone(),
                    amount: format_stroops(stroops),
                    payments: count,
                });
            }
            "op_underfunded" => actions.push(RecoveryAction::OperatorTopsUpSender {
                asset: asset.clone(),
            }),
            other => actions.push(RecoveryAction::Escalate {
                class: other.into(),
                detail: "no automatic recovery decision for this class; operator decides".into(),
            }),
        }
    }
    // Reissue is an ALLOWLIST (audit 24 Dec 2026), never "everything
    // except op_no_destination": only classes explicitly known safe to
    // reissue after their repair step (trustline added / limit raised /
    // sender topped up / authorization granted), plus healthy payments
    // rolled back by the atomic batch. Unknown, ambiguous or
    // unconfirmed classes escalate to manual review above and are
    // NEVER reissued automatically.
    let reissue = ops
        .iter()
        .filter(|o| {
            o.op_type == "payment"
                && REISSUE_ALLOWLIST.contains(&o.class.as_str())
                && o.destination.as_deref().is_some_and(|d| !d.is_empty())
                && o.asset.as_deref().is_some_and(|a| !a.is_empty())
                && o.amount
                    .as_deref()
                    .and_then(parse_stroops)
                    .is_some_and(|amount| amount > 0)
        })
        .count();
    if reissue > 0 {
        actions.push(RecoveryAction::SenderReissues {
            payments: reissue,
            chunks: reissue.div_ceil(100),
        });
    }
    actions
}
