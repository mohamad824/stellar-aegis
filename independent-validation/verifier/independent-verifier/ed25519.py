"""Pure-Python Ed25519 verification (RFC 8032), standard library only.

Written for this validation package so certificate signatures can be
checked without trusting, importing, or even installing the main
Praesidium implementation. Verification only -- no signing code, no
private-key handling. Slow by design (affine arithmetic); a handful of
signatures per run is the intended use.
"""
import hashlib

_Q = 2 ** 255 - 19
_L = 2 ** 252 + 27742317777372353535851937790883648493
_D = (-121665 * pow(121666, _Q - 2, _Q)) % _Q
_I = pow(2, (_Q - 1) // 4, _Q)


def _xrecover(y):
    xx = (y * y - 1) * pow(_D * y * y + 1, _Q - 2, _Q) % _Q
    x = pow(xx, (_Q + 3) // 8, _Q)
    if (x * x - xx) % _Q != 0:
        x = (x * _I) % _Q
    if (x * x - xx) % _Q != 0:
        raise ValueError("point not on curve")
    if x % 2 != 0:
        x = _Q - x
    return x


_BY = (4 * pow(5, _Q - 2, _Q)) % _Q
_BX = _xrecover(_BY)
_B = (_BX, _BY)


def _edwards(p, q):
    x1, y1 = p
    x2, y2 = q
    denom = pow(1 + _D * x1 * x2 * y1 * y2, _Q - 2, _Q)
    x3 = (x1 * y2 + x2 * y1) * denom % _Q
    denom = pow(1 - _D * x1 * x2 * y1 * y2, _Q - 2, _Q)
    y3 = (y1 * y2 + x1 * x2) * denom % _Q
    return x3, y3


def _scalarmult(p, e):
    if e == 0:
        return (0, 1)
    q = _scalarmult(p, e // 2)
    q = _edwards(q, q)
    if e & 1:
        q = _edwards(q, p)
    return q


def _decode_int(s):
    return int.from_bytes(s, "little")


def _decode_point(s):
    if len(s) != 32:
        raise ValueError("encoded point must be 32 bytes")
    y = _decode_int(s) & ((1 << 255) - 1)
    sign = (s[31] >> 7) & 1
    if y >= _Q:
        raise ValueError("non-canonical y")
    x = _xrecover(y)
    if x & 1 != sign:
        x = _Q - x
    return (x, y)


def _encode_point(p):
    x, y = p
    bits = [(y >> i) & 1 for i in range(255)] + [x & 1]
    return bytes(sum(bits[i * 8 + j] << j for j in range(8)) for i in range(32))


def verify(public_key: bytes, message: bytes, signature: bytes) -> bool:
    """Return True iff `signature` is a valid Ed25519 signature.

    Fail-closed: any malformed input returns False, never raises.
    Checks the cofactored equation [S]B = R + [H(R,A,M)]A with
    S < L, matching RFC 8032 verification.
    """
    try:
        if len(public_key) != 32 or len(signature) != 64:
            return False
        r_bytes, s_bytes = signature[:32], signature[32:]
        s = _decode_int(s_bytes)
        if s >= _L:
            return False
        a_point = _decode_point(public_key)
        r_point = _decode_point(r_bytes)
        h = _decode_int(hashlib.sha512(r_bytes + public_key + message).digest())
        left = _scalarmult(_B, s)
        right = _edwards(r_point, _scalarmult(a_point, h))
        return _encode_point(left) == _encode_point(right)
    except Exception:
        return False
