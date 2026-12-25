"""Network partition: minority side writes / seq gaps / stale epoch."""
from _harness import Suite, formats
s = Suite("network-partition")
log = [{"seq": i, "epoch": 1, "leader": "A", "writeId": f"w{i}", "acked": True} for i in range(3)]
s.check("clean log verifies", formats.verify_fencing_log(log)["ok"])
gap = [dict(e) for e in log]; gap[2]["seq"] = 5
s.check("partition seq gap rejected", not formats.verify_fencing_log(gap)["ok"])
minority = log + [{"seq": 3, "epoch": 2, "leader": "B", "writeId": "w3", "acked": True},
                  {"seq": 4, "epoch": 1, "leader": "A", "writeId": "w4", "acked": False}]
s.check("minority stale-epoch write after heal rejected", not formats.verify_fencing_log(minority)["ok"])
s.check("empty log is INCOMPLETE not VERIFIED", formats.verify_fencing_log([])["status"] == "INCOMPLETE")
raise SystemExit(s.finish())
