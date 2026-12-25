"""Recovery after acknowledged write + settlement proof binding.

Settlement proof must bind BOTH sources to the receipt's exact
transactionHash and operationIndex: sources agreeing about some
other transaction at the same ledger prove nothing here."""
from _harness import Suite, formats, make_receipt, clone, NOW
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
raise SystemExit(s.finish())
