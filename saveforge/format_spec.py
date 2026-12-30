"""Binary specification for ChronoCrypt (.sav) 128-byte save files."""

from __future__ import annotations

import struct
import zlib
from dataclasses import dataclass, field
from typing import Dict, List, Tuple

SAVE_SIZE = 128
HEADER_OFFSET = 0x00
HEADER_SIZE = 16
PAYLOAD_OFFSET = 0x10
PAYLOAD_SIZE = 104
FOOTER_OFFSET = 0x78
FOOTER_SIZE = 8

MAGIC_HEADER = b"CSAV"
MAGIC_FOOTER = b"OK"
ROLLING_XOR_MASK = 0xA55A

HEADER_STRUCT = struct.Struct("<4sHHII")
PAYLOAD_STRUCT = struct.Struct("<16sHHHHHHIII8BII48s")
FOOTER_STRUCT = struct.Struct("<IH2s")

DIFFICULTY_NAMES: Dict[int, str] = {
    0: "Normal",
    1: "Hard",
    2: "Nightmare",
}

RELIC_CATALOG: Tuple[Tuple[int, str], ...] = (
    (0, "Sunblade Shard"),
    (1, "Chrono Compass"),
    (2, "Iron Aegis"),
    (3, "Shadow Cloak"),
    (4, "Crypt Lantern"),
    (5, "Runed Signet"),
    (6, "Vampiric Fang"),
    (7, "Crown of Echoes"),
)

BAG_SLOT_NAMES: Tuple[str, ...] = (
    "HP Potions",
    "Mana Elixirs",
    "Bronze Keys",
    "Silver Keys",
    "Boss Keys",
    "Bombs",
    "Smoke Orbs",
    "Phoenix Feathers",
)


@dataclass(frozen=True)
class FieldMeta:
    """Metadata describing a single binary field inside the 128-byte save."""

    name: str
    offset: int
    size: int
    region: str  # "header", "key", "payload", "checksum", "footer"
    dtype: str
    description: str


FIELD_MAP: Tuple[FieldMeta, ...] = (
    FieldMeta("magic", 0x00, 4, "header", "char[4]", "Magic signature ('CSAV')"),
    FieldMeta("version", 0x04, 2, "header", "uint16", "Save schema version"),
    FieldMeta("difficulty", 0x06, 2, "header", "uint16", "0=Normal, 1=Hard, 2=Nightmare"),
    FieldMeta("xor_seed", 0x08, 4, "key", "uint32", "LCG XOR keystream seed"),
    FieldMeta("playtime_sec", 0x0C, 4, "header", "uint32", "Total elapsed playtime (seconds)"),
    FieldMeta("hero_name", 0x10, 16, "payload", "utf8[16]", "Null-padded hero name"),
    FieldMeta("level", 0x20, 2, "payload", "uint16", "Hero level (1-99)"),
    FieldMeta("hp", 0x22, 2, "payload", "uint16", "Current hit points"),
    FieldMeta("max_hp", 0x24, 2, "payload", "uint16", "Maximum hit points"),
    FieldMeta("attack", 0x26, 2, "payload", "uint16", "Attack power"),
    FieldMeta("defense", 0x28, 2, "payload", "uint16", "Defense rating"),
    FieldMeta("floor", 0x2A, 2, "payload", "uint16", "Current dungeon floor"),
    FieldMeta("xp", 0x2C, 4, "payload", "uint32", "Accumulated experience points"),
    FieldMeta("gold", 0x30, 4, "payload", "uint32", "Gold coins"),
    FieldMeta("relic_mask", 0x34, 4, "payload", "uint32", "Bitmask of unlocked relics"),
    FieldMeta("bag_counts", 0x38, 8, "payload", "uint8[8]", "Consumable & key item counts"),
    FieldMeta("monsters_slain", 0x40, 4, "payload", "uint32", "Total enemies defeated"),
    FieldMeta("steps_taken", 0x44, 4, "payload", "uint32", "Total dungeon steps"),
    FieldMeta("reserved", 0x48, 48, "payload", "uint8[48]", "Zero-padded reserved region"),
    FieldMeta("crc32", 0x78, 4, "checksum", "uint32", "IEEE CRC-32 over raw bytes 0x00..0x77"),
    FieldMeta("rolling16", 0x7C, 2, "checksum", "uint16", "(sum(decrypted[0x10..0x77]) ^ 0xA55A)"),
    FieldMeta("end_magic", 0x7E, 2, "footer", "char[2]", "Footer sentinel ('OK')"),
)


@dataclass
class SaveData:
    """Structured representation of a ChronoCrypt save file."""

    version: int = 1
    difficulty: int = 0
    xor_seed: int = 0x1337CAFE
    playtime_sec: int = 0
    hero_name: str = "Aiden"
    level: int = 1
    hp: int = 100
    max_hp: int = 100
    attack: int = 12
    defense: int = 8
    floor: int = 1
    xp: int = 0
    gold: int = 50
    relic_mask: int = 0
    bag_counts: List[int] = field(default_factory=lambda: [2, 1, 1, 0, 0, 0, 0, 0])
    monsters_slain: int = 0
    steps_taken: int = 0
    reserved: bytes = b"\x00" * 48
    magic: bytes = MAGIC_HEADER
    end_magic: bytes = MAGIC_FOOTER
    stored_crc32: int = 0
    stored_rolling16: int = 0

    @property
    def unlocked_relics(self) -> List[str]:
        """Return names of all relics enabled in relic_mask."""
        return [name for bit, name in RELIC_CATALOG if self.relic_mask & (1 << bit)]


def generate_keystream(seed: int, length: int = PAYLOAD_SIZE) -> bytes:
    """Derive a deterministic XOR keystream using a 32-bit LCG (Numerical Recipes)."""
    state = seed & 0xFFFFFFFF
    out = bytearray(length)
    for idx in range(length):
        state = (state * 1664525 + 1013904223) & 0xFFFFFFFF
        out[idx] = (state >> 16) & 0xFF
    return bytes(out)


def xor_payload(data: bytes, seed: int) -> bytes:
    """Encrypt or decrypt the 104-byte payload region with the seed-derived keystream."""
    if len(data) != PAYLOAD_SIZE:
        raise ValueError(f"Payload must be {PAYLOAD_SIZE} bytes, got {len(data)}")
    stream = generate_keystream(seed, PAYLOAD_SIZE)
    return bytes(b ^ k for b, k in zip(data, stream))


def compute_crc32(raw_prefix: bytes) -> int:
    """Compute IEEE 802.3 CRC-32 over raw bytes 0x00..0x77."""
    if len(raw_prefix) != HEADER_SIZE + PAYLOAD_SIZE:
        raise ValueError("CRC-32 input must cover header + payload (120 bytes)")
    return zlib.crc32(raw_prefix) & 0xFFFFFFFF


def compute_rolling16(decrypted_payload: bytes) -> int:
    """Compute inner 16-bit masked additive checksum over decrypted payload."""
    if len(decrypted_payload) != PAYLOAD_SIZE:
        raise ValueError(f"Decrypted payload must be {PAYLOAD_SIZE} bytes")
    return (sum(decrypted_payload) ^ ROLLING_XOR_MASK) & 0xFFFF


def field_at_offset(offset: int) -> FieldMeta | None:
    """Look up which FieldMeta owns a given byte offset."""
    for meta in FIELD_MAP:
        if meta.offset <= offset < meta.offset + meta.size:
            return meta
    return None
