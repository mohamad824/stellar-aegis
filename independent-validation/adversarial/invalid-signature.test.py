"""Invalid signature: flipped byte, wrong pinned key, truncated sig."""
from _harness import Suite, formats, load_fixture, clone, NOW
s = Suite("invalid-signature")
doc = load_fixture("sample-certificate.json"); cert, trusted = doc["certificate"], doc["trustedIssuers"]
s.check("baseline certificate verifies", formats.verify_certificate(cert, trusted, NOW)["result"] == "VERIFIED")
bad = clone(cert); sig = bad["signature"]["signatureHex"]
bad["signature"]["signatureHex"] = ("00" if sig[:2] != "00" else "ff") + sig[2:]
s.check("flipped signature byte rejected", formats.verify_certificate(bad, trusted, NOW)["result"] == "INVALID")
wrong = {k: "11" * 32 for k in trusted}
s.check("wrong pinned issuer key rejected", formats.verify_certificate(cert, wrong, NOW)["result"] == "INVALID")
trunc = clone(cert); trunc["signature"]["signatureHex"] = sig[:64]
s.check("truncated signature rejected", formats.verify_certificate(trunc, trusted, NOW)["result"] == "INVALID")
expired = clone(cert)
s.check("certificate past expiry rejected", formats.verify_certificate(cert, trusted, NOW + 10**13)["result"] == "INVALID")
raise SystemExit(s.finish())
