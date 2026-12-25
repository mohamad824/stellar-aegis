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
same_epoch_two_leaders = log + [{"seq": 3, "epoch": 1, "leader": "B", "writeId": "w3", "acked": True}]
s.check("leader change within same epoch rejected (one epoch one leader)",
        not formats.verify_fencing_log(same_epoch_two_leaders)["ok"])
back_and_forth = [{"seq": 0, "epoch": 1, "leader": "A", "writeId": "x0", "acked": True},
                  {"seq": 1, "epoch": 2, "leader": "B", "writeId": "x1", "acked": True},
                  {"seq": 2, "epoch": 2, "leader": "A", "writeId": "x2", "acked": True}]
s.check("second leader reappearing in newer epoch rejected",
        not formats.verify_fencing_log(back_and_forth)["ok"])
clean_handover = back_and_forth[:2] + [{"seq": 2, "epoch": 3, "leader": "A", "writeId": "x2", "acked": True}]
s.check("leader change with epoch bump verifies",
        formats.verify_fencing_log(clean_handover)["ok"])
s.check("empty log is INCOMPLETE not VERIFIED", formats.verify_fencing_log([])["status"] == "INCOMPLETE")
raise SystemExit(s.finish())
