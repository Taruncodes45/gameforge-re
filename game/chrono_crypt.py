"""ChronoCrypt: Relic of the Vault — Target Mini-RPG for Binary Save RE.

Run with:
    python -m game.chrono_crypt
"""

from __future__ import annotations

import random
import time
from pathlib import Path

from saveforge.format_spec import RELIC_CATALOG, SaveData
from saveforge.parser import parse_save, serialize_save

DEFAULT_SAVE_PATH = Path("saves") / "hero.sav"

MONSTERS = (
    ("Crypt Slime", 24, 7, 15, 18),
    ("Bone Sentinel", 42, 12, 28, 35),
    ("Ash Wraith", 58, 16, 45, 55),
    ("Obsidian Golem", 90, 22, 80, 110),
)


def load_or_create_save(path: Path) -> SaveData:
    """Load an existing binary save (enforcing checksums) or start a new hero."""
    if path.exists():
        raw = path.read_bytes()
        try:
            save, report = parse_save(raw, strict=True)
            print(f"\n[SAVE LOADED] Welcome back, {save.hero_name}! (CRC-32 & Roll-16 verified)")
            return save
        except ValueError as exc:
            print(f"\n[TAMPER DETECTED!] Save verification failed:\n  {exc}")
            print("Starting a fresh save instead. Use `saveforge repair` to fix modified saves!")
    name = input("Enter your Hero's name [Aiden]: ").strip() or "Aiden"
    return SaveData(
        hero_name=name[:15],
        xor_seed=random.randint(0x10000000, 0xFFFFFFFF),
    )


def write_save(save: SaveData, path: Path, start_time: float) -> None:
    """Persist binary save to disk with a refreshed XOR seed and checksums."""
    save.playtime_sec += int(time.time() - start_time)
    save.xor_seed = random.randint(0x10000000, 0xFFFFFFFF)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(serialize_save(save))
    print(f"[SAVED] Wrote 128-byte binary save -> {path} (CRC32=0x{save.stored_crc32:08X})")


def _level_up_check(save: SaveData) -> None:
    threshold = save.level * 100
    while save.xp >= threshold and save.level < 99:
        save.xp -= threshold
        save.level += 1
        save.max_hp += 20
        save.hp = save.max_hp
        save.attack += 4
        save.defense += 2
        print(f"*** LEVEL UP! You reached Level {save.level}! (HP {save.max_hp}, ATK {save.attack}, DEF {save.defense}) ***")
        threshold = save.level * 100


def explore_step(save: SaveData) -> None:
    """Advance one dungeon step with combat, treasure, or floor descent."""
    save.steps_taken += 1
    roll = random.random()

    if roll < 0.55:
        tier = min(len(MONSTERS) - 1, (save.floor - 1) // 2)
        name, m_hp, m_atk, xp_gain, gold_gain = MONSTERS[random.randint(0, tier)]
        print(f"\nA {name} (HP {m_hp}, ATK {m_atk}) ambushes you!")
        while m_hp > 0 and save.hp > 0:
            dmg_to_mob = max(1, save.attack + random.randint(-2, 3))
            m_hp -= dmg_to_mob
            if m_hp <= 0:
                break
            dmg_to_hero = max(1, m_atk - save.defense // 2)
            save.hp = max(0, save.hp - dmg_to_hero)
        if save.hp <= 0:
            print("You collapsed! A Phoenix Feather or Inn revives you with 50% HP (lost 15 Gold).")
            save.hp = max(1, save.max_hp // 2)
            save.gold = max(0, save.gold - 15)
            return
        save.monsters_slain += 1
        save.xp += xp_gain
        save.gold += gold_gain
        print(f"Victory! +{xp_gain} XP, +{gold_gain} Gold (HP: {save.hp}/{save.max_hp})")
        _level_up_check(save)
    elif roll < 0.85:
        found_gold = random.randint(15, 45) * save.floor
        save.gold += found_gold
        print(f"\nYou discovered a hidden chest containing {found_gold} Gold!")
        if random.random() < 0.35:
            bit, relic_name = random.choice(RELIC_CATALOG)
            if not (save.relic_mask & (1 << bit)):
                save.relic_mask |= 1 << bit
                print(f"Relic unlocked: [{relic_name}]!")
    else:
        save.floor += 1
        save.bag_counts[0] = min(255, save.bag_counts[0] + 1)
        print(f"\nYou descended to Dungeon Floor {save.floor} and found +1 HP Potion!")


def main() -> None:
    print("=== ChronoCrypt: Relic of the Vault (Target Binary RPG) ===")
    save = load_or_create_save(DEFAULT_SAVE_PATH)
    session_start = time.time()

    while True:
        print(
            f"\n[{save.hero_name}] Lv.{save.level} | Floor {save.floor} | "
            f"HP {save.hp}/{save.max_hp} | Gold {save.gold} | Potions {save.bag_counts[0]}"
        )
        choice = input("(E)xplore  (H)eal  (S)ave  (Q)uit: ").strip().lower()
        if choice == "e":
            explore_step(save)
        elif choice == "h":
            if save.bag_counts[0] > 0:
                save.bag_counts[0] -= 1
                save.hp = min(save.max_hp, save.hp + 45)
                print(f"Drank HP Potion! HP is now {save.hp}/{save.max_hp}.")
            else:
                print("No HP Potions left!")
        elif choice == "s":
            write_save(save, DEFAULT_SAVE_PATH, session_start)
            session_start = time.time()
        elif choice == "q":
            write_save(save, DEFAULT_SAVE_PATH, session_start)
            print("Goodbye, adventurer!")
            break
        else:
            print("Choose E, H, S, or Q.")


if __name__ == "__main__":
    main()
