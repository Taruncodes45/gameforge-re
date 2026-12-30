"""Binary parser, serializer, and hex-annotation utilities for .sav files."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Dict, List

from saveforge.format_spec import (
    BAG_SLOT_NAMES,
    DIFFICULTY_NAMES,
    FIELD_MAP,
    FOOTER_OFFSET,
    FOOTER_STRUCT,
    HEADER_OFFSET,
    HEADER_SIZE,
    HEADER_STRUCT,
    MAGIC_FOOTER,
    MAGIC_HEADER,
    PAYLOAD_OFFSET,
    PAYLOAD_SIZE,
    PAYLOAD_STRUCT,
    RELIC_CATALOG,
    SAVE_SIZE,
    SaveData,
    compute_crc32,
    compute_rolling16,
    field_at_offset,
    xor_payload,
)


@dataclass
class IntegrityReport:
    """Verification outcome for a binary save buffer."""

    valid_size: bool
    valid_header_magic: bool
    valid_footer_magic: bool
    stored_crc32: int
    computed_crc32: int
    crc32_match: bool
    stored_rolling16: int
    computed_rolling16: int
    rolling16_match: bool

    @property
    def is_valid(self) -> bool:
        """True when size, magic bytes, and both checksums match."""
        return (
            self.valid_size
            and self.valid_header_magic
            and self.valid_footer_magic
            and self.crc32_match
            and self.rolling16_match
        )

    def to_dict(self) -> Dict[str, Any]:
        return {
            "is_valid": self.is_valid,
            "valid_size": self.valid_size,
            "valid_header_magic": self.valid_header_magic,
            "valid_footer_magic": self.valid_footer_magic,
            "stored_crc32": f"0x{self.stored_crc32:08X}",
            "computed_crc32": f"0x{self.computed_crc32:08X}",
            "crc32_match": self.crc32_match,
            "stored_rolling16": f"0x{self.stored_rolling16:04X}",
            "computed_rolling16": f"0x{self.computed_rolling16:04X}",
            "rolling16_match": self.rolling16_match,
        }


def inspect_integrity(raw: bytes) -> IntegrityReport:
    """Verify structure and checksums of a raw 128-byte save buffer."""
    if len(raw) != SAVE_SIZE:
        raise ValueError(f"Expected {SAVE_SIZE} bytes, got {len(raw)}")

    magic, _ver, _diff, xor_seed, _playtime = HEADER_STRUCT.unpack_from(raw, HEADER_OFFSET)
    enc_payload = raw[PAYLOAD_OFFSET : PAYLOAD_OFFSET + PAYLOAD_SIZE]
    dec_payload = xor_payload(enc_payload, xor_seed)
    stored_crc, stored_roll, end_magic = FOOTER_STRUCT.unpack_from(raw, FOOTER_OFFSET)

    calc_crc = compute_crc32(raw[:FOOTER_OFFSET])
    calc_roll = compute_rolling16(dec_payload)

    return IntegrityReport(
        valid_size=True,
        valid_header_magic=(magic == MAGIC_HEADER),
        valid_footer_magic=(end_magic == MAGIC_FOOTER),
        stored_crc32=stored_crc,
        computed_crc32=calc_crc,
        crc32_match=(stored_crc == calc_crc),
        stored_rolling16=stored_roll,
        computed_rolling16=calc_roll,
        rolling16_match=(stored_roll == calc_roll),
    )


def parse_save(raw: bytes, *, strict: bool = False) -> tuple[SaveData, IntegrityReport]:
    """Decode raw 128-byte binary save into SaveData and IntegrityReport."""
    report = inspect_integrity(raw)
    if strict and not report.is_valid:
        raise ValueError(f"Save integrity verification failed: {report.to_dict()}")

    magic, version, difficulty, xor_seed, playtime_sec = HEADER_STRUCT.unpack_from(raw, HEADER_OFFSET)
    dec_payload = xor_payload(raw[PAYLOAD_OFFSET : PAYLOAD_OFFSET + PAYLOAD_SIZE], xor_seed)
    unpacked = PAYLOAD_STRUCT.unpack(dec_payload)

    name_bytes = unpacked[0]
    hero_name = name_bytes.split(b"\x00", 1)[0].decode("utf-8", errors="replace")
    level, hp, max_hp, attack, defense, floor, xp, gold, relic_mask = unpacked[1:10]
    bag_counts = list(unpacked[10:18])
    monsters_slain, steps_taken, reserved = unpacked[18:21]
    stored_crc, stored_roll, end_magic = FOOTER_STRUCT.unpack_from(raw, FOOTER_OFFSET)

    save = SaveData(
        version=version,
        difficulty=difficulty,
        xor_seed=xor_seed,
        playtime_sec=playtime_sec,
        hero_name=hero_name,
        level=level,
        hp=hp,
        max_hp=max_hp,
        attack=attack,
        defense=defense,
        floor=floor,
        xp=xp,
        gold=gold,
        relic_mask=relic_mask,
        bag_counts=bag_counts,
        monsters_slain=monsters_slain,
        steps_taken=steps_taken,
        reserved=reserved,
        magic=magic,
        end_magic=end_magic,
        stored_crc32=stored_crc,
        stored_rolling16=stored_roll,
    )
    return save, report


def _clamp_u8(val: int) -> int:
    return max(0, min(0xFF, int(val)))


def _clamp_u16(val: int) -> int:
    return max(0, min(0xFFFF, int(val)))


def _clamp_u32(val: int) -> int:
    return max(0, min(0xFFFFFFFF, int(val)))


def serialize_save(save: SaveData) -> bytes:
    """Serialize SaveData into a valid 128-byte obfuscated binary with fresh checksums."""
    name_raw = save.hero_name.encode("utf-8")[:15]
    name_padded = name_raw.ljust(16, b"\x00")
    bag = [_clamp_u8(save.bag_counts[i] if i < len(save.bag_counts) else 0) for i in range(8)]
    reserved = (save.reserved or b"\x00" * 48)[:48].ljust(48, b"\x00")

    header = HEADER_STRUCT.pack(
        MAGIC_HEADER,
        _clamp_u16(save.version),
        _clamp_u16(save.difficulty),
        _clamp_u32(save.xor_seed),
        _clamp_u32(save.playtime_sec),
    )
    dec_payload = PAYLOAD_STRUCT.pack(
        name_padded,
        _clamp_u16(save.level),
        _clamp_u16(save.hp),
        _clamp_u16(save.max_hp),
        _clamp_u16(save.attack),
        _clamp_u16(save.defense),
        _clamp_u16(save.floor),
        _clamp_u32(save.xp),
        _clamp_u32(save.gold),
        _clamp_u32(save.relic_mask),
        *bag,
        _clamp_u32(save.monsters_slain),
        _clamp_u32(save.steps_taken),
        reserved,
    )

    enc_payload = xor_payload(dec_payload, save.xor_seed)
    prefix = header + enc_payload
    crc_val = compute_crc32(prefix)
    roll_val = compute_rolling16(dec_payload)
    footer = FOOTER_STRUCT.pack(crc_val, roll_val, MAGIC_FOOTER)

    save.stored_crc32 = crc_val
    save.stored_rolling16 = roll_val
    return prefix + footer


def decrypt_full_buffer(raw: bytes) -> bytes:
    """Return a 128-byte buffer with the payload region (0x10..0x77) decrypted for inspection."""
    if len(raw) != SAVE_SIZE:
        raise ValueError(f"Expected {SAVE_SIZE} bytes, got {len(raw)}")
    _magic, _ver, _diff, xor_seed, _play = HEADER_STRUCT.unpack_from(raw, HEADER_OFFSET)
    dec_payload = xor_payload(raw[PAYLOAD_OFFSET : PAYLOAD_OFFSET + PAYLOAD_SIZE], xor_seed)
    return raw[:PAYLOAD_OFFSET] + dec_payload + raw[FOOTER_OFFSET:]


def save_to_dict(save: SaveData, report: IntegrityReport | None = None) -> Dict[str, Any]:
    """Convert SaveData to a JSON-friendly dictionary."""
    data: Dict[str, Any] = {
        "header": {
            "magic": save.magic.decode("ascii", errors="replace"),
            "version": save.version,
            "difficulty": save.difficulty,
            "difficulty_name": DIFFICULTY_NAMES.get(save.difficulty, "Unknown"),
            "xor_seed": save.xor_seed,
            "xor_seed_hex": f"0x{save.xor_seed:08X}",
            "playtime_sec": save.playtime_sec,
        },
        "hero": {
            "hero_name": save.hero_name,
            "level": save.level,
            "hp": save.hp,
            "max_hp": save.max_hp,
            "attack": save.attack,
            "defense": save.defense,
            "floor": save.floor,
            "xp": save.xp,
            "gold": save.gold,
            "monsters_slain": save.monsters_slain,
            "steps_taken": save.steps_taken,
        },
        "inventory": {
            "relic_mask": save.relic_mask,
            "relic_mask_hex": f"0x{save.relic_mask:08X}",
            "relics": [
                {"bit": bit, "name": name, "owned": bool(save.relic_mask & (1 << bit))}
                for bit, name in RELIC_CATALOG
            ],
            "bag": [
                {"slot": idx, "name": BAG_SLOT_NAMES[idx], "count": save.bag_counts[idx]}
                for idx in range(len(BAG_SLOT_NAMES))
            ],
        },
        "footer": {
            "crc32": f"0x{save.stored_crc32:08X}",
            "rolling16": f"0x{save.stored_rolling16:04X}",
            "end_magic": save.end_magic.decode("ascii", errors="replace"),
        },
    }
    if report is not None:
        data["integrity"] = report.to_dict()
    return data


def apply_dict_edits(save: SaveData, payload: Dict[str, Any]) -> SaveData:
    """Apply partial dictionary updates (from Web UI or JSON) onto SaveData."""
    header = payload.get("header", {})
    hero = payload.get("hero", {})
    inventory = payload.get("inventory", {})

    if "difficulty" in header:
        save.difficulty = _clamp_u16(header["difficulty"])
    if "playtime_sec" in header:
        save.playtime_sec = _clamp_u32(header["playtime_sec"])
    if "xor_seed" in header:
        save.xor_seed = _clamp_u32(header["xor_seed"])

    if "hero_name" in hero:
        save.hero_name = str(hero["hero_name"])[:15]
    for attr in ("level", "hp", "max_hp", "attack", "defense", "floor"):
        if attr in hero:
            setattr(save, attr, _clamp_u16(hero[attr]))
    for attr in ("xp", "gold", "monsters_slain", "steps_taken"):
        if attr in hero:
            setattr(save, attr, _clamp_u32(hero[attr]))

    if "relic_mask" in inventory:
        save.relic_mask = _clamp_u32(inventory["relic_mask"])
    if "bag_counts" in inventory and isinstance(inventory["bag_counts"], list):
        for i in range(min(8, len(inventory["bag_counts"]))):
            save.bag_counts[i] = _clamp_u8(inventory["bag_counts"][i])

    return save


def format_hex_dump(raw: bytes, *, decrypt: bool = False) -> str:
    """Render a 16-byte-per-row annotated hex dump with field labels."""
    view = decrypt_full_buffer(raw) if decrypt else raw
    lines: List[str] = []
    for row_start in range(0, len(view), 16):
        chunk = view[row_start : row_start + 16]
        hex_part = " ".join(f"{b:02X}" for b in chunk)
        ascii_part = "".join(chr(b) if 32 <= b < 127 else "." for b in chunk)
        row_fields: List[str] = []
        seen = set()
        for off in range(row_start, row_start + len(chunk)):
            meta = field_at_offset(off)
            if meta and meta.name not in seen:
                seen.add(meta.name)
                row_fields.append(meta.name)
        lines.append(f"0x{row_start:02X}: {hex_part:<47}  |{ascii_part:<16}|  [{', '.join(row_fields)}]")
    return "\n".join(lines)


def describe_schema() -> List[Dict[str, Any]]:
    """Return field metadata list for UI and documentation rendering."""
    return [
        {
            "name": f.name,
            "offset": f"0x{f.offset:02X}",
            "offset_int": f.offset,
            "size": f.size,
            "region": f.region,
            "dtype": f.dtype,
            "description": f.description,
        }
        for f in FIELD_MAP
    ]
