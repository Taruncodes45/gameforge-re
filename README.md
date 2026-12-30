# SaveForge RE — Binary Game Save Reverse Engineering Suite

[![Python 3.10+](https://img.shields.io/badge/Python-3.10%2B-3776AB?logo=python&logoColor=white)](https://www.python.org/)
[![Zero Dependencies](https://img.shields.io/badge/Dependencies-Zero%20External-10B981)](#quickstart)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

**SaveForge RE** is a self-contained, educational binary reverse-engineering project built around an original terminal RPG (**ChronoCrypt**) that persists player progress in an obfuscated, dual-checksummed `128-byte` `.sav` binary format.

It demonstrates the full reverse-engineering workflow end to end:
1. **Target Binary Generation** (`game/chrono_crypt.py`) — playable RPG producing real `.sav` files with tamper detection.
2. **Differential Binary Analysis** (`saveforge diff`) — isolates changed byte offsets across two saves even when XOR seeds rotate.
3. **Automated Checksum Solver** (`saveforge probe` / `repair`) — tests candidate CRC-32 & rolling sum hypotheses and re-signs edited buffers.
4. **Interactive CLI & Zero-Dependency Web Hex Editor** (`saveforge web`) — 4-tab UI with live hero banner, color-coded 128-byte hex map, direct byte patcher, tamper simulator, struct/bag editor, Diff Lab, and built-in interactive Guide Book.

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
│   └── static/index.html         # Dark-mode interactive Hex Map & Save Editor UI
├── scripts/
│   └── generate_samples.py       # Reproducible sample generator
└── tests/
    └── test_saveforge.py         # Unit & HTTP API integration tests
```

---

## Quickstart

Requires **Python 3.10+** with **zero external packages**.

### 1. Launch the GameForge RE 3D Website & Studio
```bash
python -m saveforge web
```
Open `http://127.0.0.1:8080` to explore the full-page **GameForge RE** 3D WebGL experience:
1. **3D Hero & Telemetry** — scroll-reactive WebGL 3D cyber-forge backdrop paired with a spinning **3D Relic Blade** and live hero status.
2. **GameForge 3D Studio** — drag-to-rotate **3D Forged Cartridge & Anvil Core** (`Explode Layers`, `Unlock XOR Shield`, `Break Checksum`, `Repair Checksums`), **Save Editor** (presets, relics & 8 bag slots), **Hex & Checksum Lab** (128B hex map + direct byte patcher), and **Diff Analyzer**.
3. **Binary Architecture** — interactive 3D-tilt cards mapping all 128 bytes (`0x00..0x7F`).
4. **User Guide Book** — 1-click hands-on RE labs inside the site (also in [docs/GUIDEBOOK.md](docs/GUIDEBOOK.md)).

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
