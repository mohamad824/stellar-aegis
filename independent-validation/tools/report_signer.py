"""Ed25519 report signer (RFC 8032), standard library only.

This is ISSUER tooling, deliberately kept outside the verifier
package: the verifier only verifies and holds no private keys.
Whoever runs reproduce.sh seals their own report with their own key;
a reader pins that issuer's public key out-of-band before trusting
the seal. An ephemeral key proves only "not altered since this run"
-- publish/pin the public key somewhere the report author cannot
rewrite if you want issuer identity to mean anything.
"""
import hashlib
import importlib
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "verifier"))
_ed = importlib.import_module("independent-verifier.ed25519")


def _clamp(h):
    a = int.from_bytes(h[:32], "little")
    a &= (1 << 254) - 8
    a |= 1 << 254
    return a


def public_key_hex(seed: bytes) -> str:
    if len(seed) != 32:
        raise ValueError("seed must be 32 bytes")
    a = _clamp(hashlib.sha512(seed).digest())
    return _ed._encode_point(_ed._scalarmult(_ed._B, a)).hex()


def sign(seed: bytes, message: bytes) -> bytes:
    if len(seed) != 32:
        raise ValueError("seed must be 32 bytes")
    h = hashlib.sha512(seed).digest()
    a = _clamp(h)
    pub = _ed._encode_point(_ed._scalarmult(_ed._B, a))
    r = int.from_bytes(hashlib.sha512(h[32:] + message).digest(),
                       "little") % _ed._L
    r_enc = _ed._encode_point(_ed._scalarmult(_ed._B, r))
    k = int.from_bytes(hashlib.sha512(r_enc + pub + message).digest(),
                       "little") % _ed._L
    s = (r + k * a) % _ed._L
    return r_enc + s.to_bytes(32, "little")
