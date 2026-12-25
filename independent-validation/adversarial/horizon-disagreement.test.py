#!/usr/bin/env python3
"""Dual-source ledger corroboration: disagreement, single source,
not-found and agreement. Disagreement must fail closed as UNKNOWN --
never settled, never failed."""
from _harness import Suite, formats

s = Suite("horizon-disagreement")
agree = formats.corroborate_ledger_sources([
    {"origin": "sdf", "found": True, "successful": True, "ledger": 6418737},
    {"origin": "tatum", "found": True, "successful": True, "ledger": 6418737},
])
s.check("two agreeing sources settle", agree["verdict"] == "SETTLED")

disagree = formats.corroborate_ledger_sources([
    {"origin": "sdf", "found": True, "successful": True, "ledger": 6418737},
    {"origin": "tatum", "found": True, "successful": False, "ledger": 6418737},
])
s.check("success disagreement is UNKNOWN (fail-closed)",
        disagree["verdict"] == "UNKNOWN", str(disagree))

ledger_split = formats.corroborate_ledger_sources([
    {"origin": "sdf", "found": True, "successful": True, "ledger": 6418737},
    {"origin": "lobstr", "found": True, "successful": True, "ledger": 6418738},
])
s.check("ledger disagreement is UNKNOWN",
        ledger_split["verdict"] == "UNKNOWN", str(ledger_split))

single = formats.corroborate_ledger_sources([
    {"origin": "sdf", "found": True, "successful": True, "ledger": 6418737},
    {"origin": "sdf", "found": True, "successful": True, "ledger": 6418737},
])
s.check("same origin twice is not corroboration",
        single["verdict"] == "UNKNOWN", str(single))

missing = formats.corroborate_ledger_sources([
    {"origin": "sdf", "found": False, "successful": False, "ledger": None},
    {"origin": "tatum", "found": False, "successful": False, "ledger": None},
])
s.check("not found anywhere stays UNKNOWN, not FAILED",
        missing["verdict"] == "UNKNOWN", str(missing))

failed = formats.corroborate_ledger_sources([
    {"origin": "sdf", "found": True, "successful": False, "ledger": 6418737},
    {"origin": "tatum", "found": True, "successful": False, "ledger": 6418737},
])
s.check("agreeing on-chain failure is FAILED_ON_LEDGER",
        failed["verdict"] == "FAILED_ON_LEDGER", str(failed))
raise SystemExit(s.finish())
