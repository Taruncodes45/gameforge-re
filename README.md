# GameForge RE (SaveForge) — 3D Binary Game Save Reverse-Engineering Suite

[![Python 3.10+](https://img.shields.io/badge/Python-3.10%2B-3776AB?logo=python&logoColor=white)](https://www.python.org/)
[![Live 3D Demo](https://img.shields.io/badge/Live%20Website-GitHub%20Pages-e59a3c?logo=githubpages&logoColor=white)](https://taruncodes45.github.io/gameforge-re/)
[![Zero Dependencies](https://img.shields.io/badge/Dependencies-Zero%20External-10B981)](#quickstart)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

> **Live 3D Website (Always Online):** **[https://taruncodes45.github.io/gameforge-re/](https://taruncodes45.github.io/gameforge-re/)**  
> Runs directly in your browser using native WebGL + a bit-exact client-side binary/checksum engine, or locally via `python -m saveforge web`.

**GameForge RE** (`saveforge`) is a self-contained, educational binary reverse-engineering project built around an original terminal RPG (**ChronoCrypt**) that persists player progress in an obfuscated, dual-checksummed `128-byte` `.sav` binary format.

It demonstrates the full reverse-engineering workflow end to end:
1. **Target Binary Generation** (`game/chrono_crypt.py`) — playable RPG producing real `.sav` files with tamper detection.
2. **Differential Binary Analysis** (`saveforge diff`) — isolates changed byte offsets across two saves even when XOR seeds rotate.
3. **Automated Checksum Solver** (`saveforge probe` / `repair`) — tests candidate CRC-32 & rolling sum hypotheses and re-signs edited buffers.
4. **Interactive CLI & Zero-Dependency 3D Web Workbench** (`saveforge web`) — native WebGL **Byte Dragon** visualizer (104 byte-shaded armor plates, `CSAV` crest, cursor-tracking eyes, crystal beam repair, hex map, direct byte patcher, Diff Lab, and User Guide Book).

---

## Binary Format Architecture (`128 Bytes`, Little-Endian)

```text
Offset   Size  Region     Field           Notes
───────────────────────────────────────────────────────────────────────────────
0x00     4B    Header     magic           "CSAV" (43 53 41 56)
0x04     2B    Header     version         uint16 schema version
0x06     2B    Header     difficulty      uint16 (0=Normal, 1=Hard, 2=Nightmare)
0x08     4B    Key        xor_seed        uint32 LCG seed for payload stream
0x0C     4B    Header     playtime_sec    uint32 elapsed playtime (seconds)
───────────────────────────────────────────────────────────────────────────────
0x10     16B   Payload*   hero_name       UTF-8 null-padded hero name
0x20     12B   Payload*   stats           6 x uint16 (level, hp, max_hp, atk, def, floor)
0x2C     12B   Payload*   progress/flags  3 x uint32 (xp, gold, relic_mask)
0x38     8B    Payload*   bag_counts      8 x uint8 (potions, keys, bombs, etc.)
0x40     8B    Payload*   counters        2 x uint32 (monsters_slain, steps_taken)
0x48     48B   Payload*   reserved        Zero-padded padding before XOR
───────────────────────────────────────────────────────────────────────────────
0x78     4B    Checksum   crc32           IEEE 802.3 CRC-32 over raw 0x00..0x77
0x7C     2B    Checksum   rolling16       (sum(decrypted[0x10..0x77]) ^ 0xA55A) & 0xFFFF
0x7E     2B    Footer     end_magic       "OK" (4F 4B)
```
> `*` Payload bytes (`0x10..0x77`, 104 bytes) are XOR-obfuscated using a 32-bit LCG keystream seeded by `xor_seed` (`0x08..0x0B`).

---

## Entity-Relationship Diagram (`.sav` Binary Model)

```mermaid
erDiagram
    SAVE_FILE ||--|| HEADER_BLOCK : "contains (0x00..0x0F)"
    SAVE_FILE ||--|| PAYLOAD_BLOCK : "XOR-encrypts (0x10..0x77)"
    SAVE_FILE ||--|| INTEGRITY_FOOTER : "verifies (0x78..0x7F)"
    PAYLOAD_BLOCK ||--|| HERO_STATS : "stores hero"
    PAYLOAD_BLOCK ||--|{ RELIC_CATALOG : "bitmask (0x34)"
    PAYLOAD_BLOCK ||--|{ BAG_SLOT : "8 slots (0x38..0x3F)"

    SAVE_FILE {
        bytes raw_buffer "128 bytes total"
        bool is_valid "CRC32 + Roll16 verified"
    }
    HEADER_BLOCK {
        string magic "CSAV (4B)"
        uint16 version "Schema version"
        uint16 difficulty "0=Normal, 1=Hard, 2=Nightmare"
        uint32 xor_seed "32-bit LCG keystream seed"
        uint32 playtime_sec "Elapsed playtime"
    }
    PAYLOAD_BLOCK {
        string hero_name "UTF-8 null-padded (16B)"
        uint32 xp "Experience points"
        uint32 gold "Gold coins"
        uint32 relic_mask "8-bit relic flags"
        uint32 monsters_slain "Kill counter"
        uint32 steps_taken "Step counter"
    }
    HERO_STATS {
        uint16 level "1..99"
        uint16 hp "Current HP"
        uint16 max_hp "Maximum HP"
        uint16 attack "Attack power"
        uint16 defense "Defense rating"
        uint16 floor "Dungeon floor"
    }
    RELIC_CATALOG {
        uint8 bit_index "Bit 0..7"
        string relic_name "Sunblade..Crown of Echoes"
    }
    BAG_SLOT {
        uint8 slot_index "Slot 0..7"
        uint8 count "0..255 items"
    }
    INTEGRITY_FOOTER {
        uint32 crc32 "IEEE CRC-32 (0x00..0x77)"
        uint16 rolling16 "Sum16 ^ 0xA55A (decrypted)"
        string end_magic "OK sentinel (2B)"
    }
```

---

## Core Data Models & Solver Architecture

```mermaid
classDiagram
    class SaveData {
        +int version
        +int difficulty
        +int xor_seed
        +int playtime_sec
        +str hero_name
        +int level
        +int hp
        +int max_hp
        +int attack
        +int defense
        +int floor
        +int xp
        +int gold
        +int relic_mask
        +List~int~ bag_counts
        +int stored_crc32
        +int stored_rolling16
        +unlocked_relics() List~str~
    }

    class FieldMeta {
        +str name
        +int offset
        +int size
        +str region
        +str dtype
        +str description
    }

    class IntegrityReport {
        +bool valid_size
        +bool valid_header_magic
        +bool valid_footer_magic
        +int stored_crc32
        +int computed_crc32
        +bool crc32_match
        +int stored_rolling16
        +int computed_rolling16
        +bool rolling16_match
        +is_valid() bool
    }

    class DiffHunk {
        +int offset
        +int length
        +bytes bytes_a
        +bytes bytes_b
        +List~str~ fields
    }

    class SolverHypothesis {
        +str name
        +str target_field
        +int stored_value
        +int computed_value
        +bool matched
    }

    SaveData "1" --> "1" IntegrityReport : verified by
    SaveData "1" --> "*" FieldMeta : mapped by FIELD_MAP
    IntegrityReport ..> SolverHypothesis : diagnosed by probe
    SaveData ..> DiffHunk : compared via diff_saves
```

---

## Reverse-Engineering Pipeline & Byte Dragon 3D States

```mermaid
flowchart LR
    A["Raw .sav (128B)"] --> B["Header & Seed (0x00..0x0F)"]
    B --> C["LCG-32 XOR Keystream"]
    C --> D["Decrypted Payload (0x10..0x77)"]
    D --> E["Diff Analyzer & Struct Editor"]
    E --> F["Re-Encrypt + CRC-32 & Roll-16"]
    F --> G["Valid Patched .sav"]
```

```mermaid
stateDiagram-v2
    [*] --> TightCoilLocked
    TightCoilLocked --> RisingHelixUnlocked : "Unlock XOR Shield (2s Roar + Red-to-Teal Wave)"
    RisingHelixUnlocked --> TightCoilLocked : "Lock XOR Shield (1.5s Head Snap + Shield Dome)"
    TightCoilLocked --> TamperedCracked : "Simulate Tamper (Plate Glitch + Thrash + Cracked Seal)"
    RisingHelixUnlocked --> TamperedCracked : "Simulate Tamper (Damage persists until repaired)"
    TamperedCracked --> TightCoilLocked : "Repair Checksums (2s Crystal Beam + Sparks + Victory Spin)"
    TamperedCracked --> RisingHelixUnlocked : "Repair Checksums (Restores valid helix state)"
```

---

## Project Structure

```text
saveforge-re/
├── .github/workflows/ci.yml      # GitHub Actions CI matrix (Python 3.10–3.12)
├── docs/
│   ├── GUIDEBOOK.md              # Beginner-friendly User Guide Book & hands-on labs
│   ├── REVERSE_ENGINEERING.md    # Step-by-step binary RE methodology & walkthrough
│   └── LINKEDIN_POST.md          # Ready-to-share LinkedIn project post template
├── game/
│   └── chrono_crypt.py           # Playable mini-RPG target enforcing save checksums
├── samples/
│   ├── starter_hero.sav          # Valid early-game binary save
│   ├── midgame_rogue.sav         # Valid mid-game binary save (different seed)
│   └── corrupted_save.sav        # Intentionally tampered save for solver demos
├── saveforge/
│   ├── format_spec.py            # Binary layout, LCG XOR stream, CRC-32 & Rolling-16
│   ├── parser.py                 # Struct parser, serializer, annotated hex dumper
│   ├── checksum_solver.py        # Differential analyzer, hypothesis prober & repairer
│   ├── cli.py                    # CLI commands (inspect, diff, probe, edit, repair, web)
│   ├── web_server.py             # Local HTTP API server (stdlib only)
│   └── static/
│       ├── index.html            # GameForge 3D Studio, Hex Map & User Guide Book
│       ├── styles.css            # Studio typography, tilt cards & scroll animations
│       ├── engine3d.js           # Native WebGL Byte Dragon & 3D backdrop engine
│       └── client_engine.js      # Pure-JS binary/checksum fallback for GitHub Pages
├── scripts/
│   └── generate_samples.py       # Reproducible sample generator
└── tests/
    └── test_saveforge.py         # Unit & HTTP API integration tests
```

---

## Quickstart

Requires **Python 3.10+** with **zero external packages**.

### 1. Launch the GameForge 3D Website & Studio
```bash
python -m saveforge web
```
Open `http://127.0.0.1:8080` to explore the full-page **GameForge** 3D WebGL experience:
1. **Overview & Relic Emblem** — scroll-reactive WebGL 3D backdrop paired with a spinning **3D Relic Blade** and live hero status.
2. **Byte Dragon 3D Studio** — procedural mechanical serpent with **104 byte-shaded armor plates**, `CSAV` crest, cursor-tracking eyes, orange seed crystal, and purple tail seal (`Lock/Unlock XOR Shield`, `Explode Layers`, `Simulate Tamper`, `Repair Checksums`), plus **Save Editor**, **Hex & Checksums**, and **Diff Analyzer**.
3. **Binary Format & User Guide Book** — interactive 3D-tilt region cards and 1-click guided reverse-engineering exercises (also in [docs/GUIDEBOOK.md](docs/GUIDEBOOK.md)).

### 2. Run CLI Reverse-Engineering Tools
```bash
# Inspect parsed fields + color-annotated decrypted hex dump
python -m saveforge inspect samples/starter_hero.sav --hex --decrypt

# Probe checksum algorithms against a save footer
python -m saveforge probe samples/starter_hero.sav

# Run differential analysis between two saves with different XOR seeds
python -m saveforge diff samples/starter_hero.sav samples/midgame_rogue.sav

# Edit fields, re-obfuscate payload, and re-sign both checksums
python -m saveforge edit samples/starter_hero.sav --gold 99999 --level 50 -o saves/godmode.sav

# Repair a hex-edited/corrupted save file
python -m saveforge repair samples/corrupted_save.sav -o saves/fixed.sav
```

### 3. Play the Target Mini-RPG (`ChronoCrypt`)
```bash
python -m game.chrono_crypt
```
Try editing `saves/hero.sav` in a hex editor without fixing the checksums—the game detects tampering on launch until repaired with `saveforge repair`!

### 4. Run Tests
```bash
python -m unittest discover -s tests -v
```

---

## Educational & Ethical Scope
All targets, file formats, and sample binaries in this repository are **100% original** and created solely for educational reverse-engineering practice, binary format analysis, and portfolio demonstration.
