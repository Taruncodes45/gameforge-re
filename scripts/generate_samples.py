"""Generate deterministic sample .sav files for testing and demos."""

from __future__ import annotations

from pathlib import Path

from saveforge.format_spec import SaveData
from saveforge.parser import serialize_save


def main() -> None:
    out_dir = Path(__file__).resolve().parent.parent / "samples"
    out_dir.mkdir(parents=True, exist_ok=True)

    starter = SaveData(
        version=1,
        difficulty=0,
        xor_seed=0x1337CAFE,
        playtime_sec=142,
        hero_name="Aiden",
        level=2,
        hp=95,
        max_hp=120,
        attack=16,
        defense=10,
        floor=2,
        xp=45,
        gold=120,
        relic_mask=0b00000101,
        bag_counts=[3, 1, 2, 0, 0, 1, 0, 0],
        monsters_slain=7,
        steps_taken=38,
    )
    (out_dir / "starter_hero.sav").write_bytes(serialize_save(starter))

    midgame = SaveData(
        version=1,
        difficulty=1,
        xor_seed=0xDEADBEEF,
        playtime_sec=4280,
        hero_name="Lyra",
        level=18,
        hp=380,
        max_hp=440,
        attack=78,
        defense=46,
        floor=11,
        xp=1240,
        gold=8450,
        relic_mask=0b10101111,
        bag_counts=[9, 5, 4, 2, 1, 6, 3, 2],
        monsters_slain=164,
        steps_taken=912,
    )
    (out_dir / "midgame_rogue.sav").write_bytes(serialize_save(midgame))

    # Intentionally tamper 2 bytes without updating footer checksums
    corrupted = bytearray(serialize_save(starter))
    corrupted[0x30] ^= 0xFF
    corrupted[0x31] ^= 0x55
    (out_dir / "corrupted_save.sav").write_bytes(bytes(corrupted))

    print(f"Generated sample saves in {out_dir}")


if __name__ == "__main__":
    main()
