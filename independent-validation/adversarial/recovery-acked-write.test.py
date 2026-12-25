"""Recovery after acknowledged write + settlement proof fail-closed."""
from _harness import Suite, formats, make_receipt, NOW
s = Suite("recovery-acked-write")
log = [{"seq": i, "epoch": 1, "leader": "A", "writeId": f"w{i}", "acked": True} for i in range(3)]
s.check("acked writes present after recovery", formats.verify_fencing_log(log, acked_ids=["w0", "w1", "w2"])["ok"])
lost = log[:2]
s.check("lost acked write detected", not formats.verify_fencing_log(lost, acked_ids=["w0", "w1", "w2"])["ok"])
dup = log + [{"seq": 3, "epoch": 2, "leader": "B", "writeId": "w1", "acked": True}]
s.check("duplicate write after failover rejected", not formats.verify_fencing_log(dup)["ok"])
r = make_receipt()
two = [{"origin": "sdf", "found": True, "successful": True, "ledger": r["ledger"]},
       {"origin": "lobstr", "found": True, "successful": True, "ledger": r["ledger"]}]
s.check("settlement proof dual-source SETTLED", formats.verify_settlement_proof(r, two)["verdict"] == "SETTLED")
s.check("single source stays UNKNOWN", formats.verify_settlement_proof(r, two[:1])["verdict"] == "UNKNOWN")
dis = [two[0], {"origin": "lobstr", "found": True, "successful": False, "ledger": r["ledger"]}]
s.check("disagreement stays UNKNOWN", formats.verify_settlement_proof(r, dis)["verdict"] == "UNKNOWN")
raise SystemExit(s.finish())
