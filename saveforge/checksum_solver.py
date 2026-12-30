"""Differential byte analyzer & automated checksum solver for binary saves."""

from __future__ import annotations

import zlib
from dataclasses import dataclass
from typing import Any, Dict, List

from saveforge.format_spec import (
    FOOTER_OFFSET,
    HEADER_OFFSET,
    HEADER_STRUCT,
    MAGIC_FOOTER,
    MAGIC_HEADER,
    PAYLOAD_OFFSET,
    PAYLOAD_SIZE,
    ROLLING_XOR_MASK,
    SAVE_SIZE,
    compute_crc32,
    compute_rolling16,
    field_at_offset,
    xor_payload,
)
from saveforge.parser import decrypt_full_buffer, inspect_integrity


@dataclass
class DiffHunk:
    """Contiguous byte range that differs between two save files."""

    offset: int
    length: int
    bytes_a: bytes
    bytes_b: bytes
    fields: List[str]

    def to_dict(self) -> Dict[str, Any]:
        return {
            "offset": f"0x{self.offset:02X}",
            "offset_int": self.offset,
            "length": self.length,
            "bytes_a": self.bytes_a.hex(" ").upper(),
            "bytes_b": self.bytes_b.hex(" ").upper(),
            "fields": self.fields,
        }


@dataclass
class SolverHypothesis:
    """Result of testing a candidate checksum algorithm against a save buffer."""

    name: str
    target_field: str
    stored_value: int
    computed_value: int
    matched: bool

    def to_dict(self) -> Dict[str, Any]:
        return {
            "name": self.name,
            "target_field": self.target_field,
            "stored": f"0x{self.stored_value:08X}",
            "computed": f"0x{self.computed_value:08X}",
            "matched": self.matched,
        }


def diff_saves(raw_a: bytes, raw_b: bytes, *, decrypt: bool = True) -> List[DiffHunk]:
    """Compare two 128-byte saves and group differing offsets into contiguous hunks.

    When decrypt=True, both payloads are XOR-decoded with their respective header seeds
    so actual changed fields stand out cleanly even when seeds differ.
    """
    if len(raw_a) != SAVE_SIZE or len(raw_b) != SAVE_SIZE:
        raise ValueError(f"Both saves must be exactly {SAVE_SIZE} bytes")

    buf_a = decrypt_full_buffer(raw_a) if decrypt else raw_a
    buf_b = decrypt_full_buffer(raw_b) if decrypt else raw_b

    hunks: List[DiffHunk] = []
    idx = 0
    while idx < SAVE_SIZE:
        if buf_a[idx] == buf_b[idx]:
            idx += 1
            continue
        start = idx
        fields: List[str] = []
        seen = set()
        while idx < SAVE_SIZE and buf_a[idx] != buf_b[idx]:
            meta = field_at_offset(idx)
            if meta and meta.name not in seen:
                seen.add(meta.name)
                fields.append(meta.name)
            idx += 1
        hunks.append(
            DiffHunk(
                offset=start,
                length=idx - start,
                bytes_a=buf_a[start:idx],
                bytes_b=buf_b[start:idx],
                fields=fields,
            )
        )
    return hunks


def probe_checksum_hypotheses(raw: bytes) -> List[SolverHypothesis]:
    """Test common reverse-engineering checksum hypotheses against the footer."""
    if len(raw) != SAVE_SIZE:
        raise ValueError(f"Expected {SAVE_SIZE} bytes, got {len(raw)}")

    _magic, _ver, _diff, xor_seed, _play = HEADER_STRUCT.unpack_from(raw, HEADER_OFFSET)
    dec_payload = xor_payload(raw[PAYLOAD_OFFSET : PAYLOAD_OFFSET + PAYLOAD_SIZE], xor_seed)
    stored_crc32 = int.from_bytes(raw[0x78:0x7C], "little")
    stored_roll16 = int.from_bytes(raw[0x7C:0x7E], "little")

    crc_raw_all = zlib.crc32(raw[:FOOTER_OFFSET]) & 0xFFFFFFFF
    crc_payload_only = zlib.crc32(raw[PAYLOAD_OFFSET:FOOTER_OFFSET]) & 0xFFFFFFFF
    crc_dec_payload = zlib.crc32(dec_payload) & 0xFFFFFFFF

    sum16_plain = sum(dec_payload) & 0xFFFF
    sum16_masked = (sum(dec_payload) ^ ROLLING_XOR_MASK) & 0xFFFF
    sum16_raw = sum(raw[:FOOTER_OFFSET]) & 0xFFFF

    return [
        SolverHypothesis(
            name="CRC-32 IEEE (raw 0x00..0x77)",
            target_field="crc32 @ 0x78",
            stored_value=stored_crc32,
            computed_value=crc_raw_all,
            matched=(stored_crc32 == crc_raw_all),
        ),
        SolverHypothesis(
            name="CRC-32 IEEE (encrypted payload 0x10..0x77)",
            target_field="crc32 @ 0x78",
            stored_value=stored_crc32,
            computed_value=crc_payload_only,
            matched=(stored_crc32 == crc_payload_only),
        ),
        SolverHypothesis(
            name="CRC-32 IEEE (decrypted payload 0x10..0x77)",
            target_field="crc32 @ 0x78",
            stored_value=stored_crc32,
            computed_value=crc_dec_payload,
            matched=(stored_crc32 == crc_dec_payload),
        ),
        SolverHypothesis(
            name="Rolling Sum16 ^ 0xA55A (decrypted payload)",
            target_field="rolling16 @ 0x7C",
            stored_value=stored_roll16,
            computed_value=sum16_masked,
            matched=(stored_roll16 == sum16_masked),
        ),
        SolverHypothesis(
            name="Rolling Sum16 unmasked (decrypted payload)",
            target_field="rolling16 @ 0x7C",
            stored_value=stored_roll16,
            computed_value=sum16_plain,
            matched=(stored_roll16 == sum16_plain),
        ),
        SolverHypothesis(
            name="Rolling Sum16 unmasked (raw 0x00..0x77)",
            target_field="rolling16 @ 0x7C",
            stored_value=stored_roll16,
            computed_value=sum16_raw,
            matched=(stored_roll16 == sum16_raw),
        ),
    ]


def repair_save_checksums(raw: bytes) -> tuple[bytes, Dict[str, Any]]:
    """Recalculate magic markers, CRC-32, and Rolling-16 checksum on a raw buffer."""
    if len(raw) != SAVE_SIZE:
        raise ValueError(f"Expected {SAVE_SIZE} bytes, got {len(raw)}")

    before = inspect_integrity(raw)
    buf = bytearray(raw)
    buf[0x00:0x04] = MAGIC_HEADER
    buf[0x7E:0x80] = MAGIC_FOOTER

    _magic, _ver, _diff, xor_seed, _play = HEADER_STRUCT.unpack_from(buf, HEADER_OFFSET)
    dec_payload = xor_payload(bytes(buf[PAYLOAD_OFFSET:FOOTER_OFFSET]), xor_seed)

    new_crc = compute_crc32(bytes(buf[:FOOTER_OFFSET]))
    new_roll = compute_rolling16(dec_payload)
    buf[0x78:0x7C] = new_crc.to_bytes(4, "little")
    buf[0x7C:0x7E] = new_roll.to_bytes(2, "little")

    fixed = bytes(buf)
    after = inspect_integrity(fixed)
    return fixed, {"before": before.to_dict(), "after": after.to_dict()}
