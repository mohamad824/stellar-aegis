"""Recovery after acknowledged write + settlement proof binding.

Settlement proof must bind BOTH sources to the receipt's exact
transactionHash and operationIndex: sources agreeing about some
other transaction at the same ledger prove nothing here."""
from _harness import Suite, formats, make_receipt, make_bundle, clone, NOW
s = Suite("recovery-acked-write")
log = [{"seq": i, "epoch": 1, "leader": "A", "writeId": f"w{i}", "acked": True} for i in range(3)]
s.check("acked writes present after recovery", formats.verify_fencing_log(log, acked_ids=["w0", "w1", "w2"])["ok"])
lost = log[:2]
s.check("lost acked write detected", not formats.verify_fencing_log(lost, acked_ids=["w0", "w1", "w2"])["ok"])
dup = log + [{"seq": 3, "epoch": 2, "leader": "B", "writeId": "w1", "acked": True}]
s.check("duplicate write after failover rejected", not formats.verify_fencing_log(dup)["ok"])
r = make_receipt()
def obs(origin, **kw):
    o = {"origin": origin, "found": True, "successful": True,
         "ledger": r["ledger"], "transactionHash": r["transactionHash"],
         "operationIndex": r["operationIndex"]}
    o.update(kw); return o
two = [obs("sdf"), obs("lobstr")]
s.check("settlement proof dual-source bound SETTLED",
        formats.verify_settlement_proof(r, two)["verdict"] == "SETTLED")
s.check("single source stays UNKNOWN", formats.verify_settlement_proof(r, two[:1])["verdict"] == "UNKNOWN")
dis = [two[0], obs("lobstr", successful=False)]
s.check("disagreement stays UNKNOWN", formats.verify_settlement_proof(r, dis)["verdict"] == "UNKNOWN")
# P1 binding attacks: same ledger, wrong transaction / operation.
wrong_tx = [obs("sdf"), obs("lobstr", transactionHash="f" * 64)]
v = formats.verify_settlement_proof(r, wrong_tx)
s.check("one source wrong txHash stays UNKNOWN",
        v["verdict"] == "UNKNOWN" and "TRANSACTION_HASH_MISMATCH" in v["reason"], str(v))
both_wrong = [obs("sdf", transactionHash="f" * 64),
              obs("lobstr", transactionHash="f" * 64)]
s.check("both sources agree on OTHER tx stays UNKNOWN",
        formats.verify_settlement_proof(r, both_wrong)["verdict"] == "UNKNOWN")
wrong_op = [obs("sdf"), obs("lobstr", operationIndex=r["operationIndex"] + 1)]
v = formats.verify_settlement_proof(r, wrong_op)
s.check("one source wrong operationIndex stays UNKNOWN",
        v["verdict"] == "UNKNOWN" and "OPERATION_INDEX_MISMATCH" in v["reason"], str(v))
unbound = [{"origin": "sdf", "found": True, "successful": True, "ledger": r["ledger"]},
           {"origin": "lobstr", "found": True, "successful": True, "ledger": r["ledger"]}]
v = formats.verify_settlement_proof(r, unbound)
s.check("unbound observations (no hash/op) stay UNKNOWN",
        v["verdict"] == "UNKNOWN" and "NOT_BOUND" in v["reason"], str(v))
no_op = [obs("sdf"), obs("lobstr")]; del no_op[1]["operationIndex"]
s.check("missing operationIndex stays UNKNOWN",
        formats.verify_settlement_proof(r, no_op)["verdict"] == "UNKNOWN")

# Recovery evidence bundle: acked writes + bundle + fencing as one unit.
r2 = make_receipt(paymentId="pay-0002", idempotencyKey="adv-2",
                  transactionHash="2" * 64, issuedAtMs=NOW - 500)
bundle = make_bundle([r, r2])
fence = [{"seq": 0, "epoch": 1, "leader": "A", "writeId": "pay-0001", "acked": True},
         {"seq": 1, "epoch": 1, "leader": "A", "writeId": "pay-0002", "acked": True},
         {"seq": 2, "epoch": 2, "leader": "B", "writeId": "pay-0003", "acked": False}]
doc = {"fencing": {"entries": fence, "ackedIds": ["pay-0001", "pay-0002"]},
       "bundle": bundle, "expectedHead": bundle["headDigest"],
       "expectedCount": 2, "expectedNetwork": "testnet"}
v = formats.verify_recovery_evidence(doc, NOW)
s.check("recovery evidence bundle VERIFIED (acked present, dup=0)",
        v["ok"] and v["duplicateSettlement"] == 0, str(v))
stale = clone(doc); stale["fencing"]["entries"].append(
    {"seq": 3, "epoch": 1, "leader": "A", "writeId": "pay-0004", "acked": True})
s.check("stale leader write after epoch bump rejected",
        not formats.verify_recovery_evidence(stale, NOW)["ok"])
same_epoch = clone(doc); same_epoch["fencing"]["entries"][1]["leader"] = "C"
s.check("leader change without epoch bump rejected (split-brain)",
        not formats.verify_recovery_evidence(same_epoch, NOW)["ok"])
lost_doc = clone(doc); lost_doc["fencing"]["ackedIds"] = ["pay-0001", "pay-9999"]
s.check("acknowledged write lost in recovery detected",
        not formats.verify_recovery_evidence(lost_doc, NOW)["ok"])
dup_r = make_receipt(paymentId="pay-0003", idempotencyKey="adv-3",
                     issuedAtMs=NOW - 400)  # same tx/op as r
dup_bundle = make_bundle([r, dup_r])
dup_doc = clone(doc); dup_doc["bundle"] = dup_bundle
dup_doc["expectedHead"] = dup_bundle["headDigest"]
v = formats.verify_recovery_evidence(dup_doc, NOW)
s.check("duplicate settlement in recovered bundle rejected (count>0)",
        not v["ok"] and v["duplicateSettlement"] >= 1, str(v))
s.check("two-VM limit stated in recovery verdict",
        "not production HA" in v["limit"])
raise SystemExit(s.finish())
