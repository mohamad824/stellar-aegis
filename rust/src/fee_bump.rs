//! Fee-bump replace-by-fee pricing. Replacing a queued transaction needs
//! bid-per-op >= 10x the queued bid-per-op; the fee bump itself counts as
//! one extra operation. Inner + 100 stroops is never enough.

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FeeBumpQuote {
    pub inner_ops: i64,
    pub inner_fee_stroops: i64,
    pub total_ops: i64,
    pub validity_min_stroops: i64,
    pub replacement_min_stroops: Option<i64>,
    pub required_fee_stroops: i64,
    pub fee_stroops: i64,
}

fn ceil_div(a: i128, b: i128) -> i128 {
    (a + b - 1) / b
}

pub fn fee_bump_quote(
    inner_ops: i64,
    inner_fee_stroops: i64,
    requested_fee_stroops: i64,
    replacing_queued: bool,
) -> FeeBumpQuote {
    let total_ops = inner_ops + 1;
    let validity_min = (100 * total_ops).max(
        ceil_div(inner_fee_stroops as i128, inner_ops as i128) as i64 * total_ops,
    );
    let replacement_min = ceil_div(
        10 * inner_fee_stroops as i128 * total_ops as i128,
        inner_ops as i128,
    ) as i64;
    let required = if replacing_queued {
        validity_min.max(replacement_min)
    } else {
        validity_min
    };
    FeeBumpQuote {
        inner_ops,
        inner_fee_stroops,
        total_ops,
        validity_min_stroops: validity_min,
        replacement_min_stroops: replacing_queued.then_some(replacement_min),
        required_fee_stroops: required,
        fee_stroops: requested_fee_stroops.max(required),
    }
}
