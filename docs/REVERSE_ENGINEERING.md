# Step-by-Step Reverse Engineering Walkthrough

This document explains how an analyst reverse engineers an unknown `.sav` binary like ChronoCrypt's format from scratch using **SaveForge RE** concepts.

---

## Phase 1: Black-Box Triage & Magic Signatures
1. **Check file size:** Every save produced by ChronoCrypt is strictly **128 bytes** (`0x80`). Fixed-size saves typically indicate a direct C `struct` dump or fixed binary schema.
2. **Inspect ASCII strings & endpoints:**
   - Bytes `0x00..0x03` read `CSAV` (`43 53 41 56`) — a classic 4-byte magic header.
   - Bytes `0x7E..0x7F` read `OK` (`4F 4B`) — a 2-byte end sentinel.
3. **Spot entropy boundaries:**
   - Saving twice without moving in-game reveals that `0x00..0x07` stays constant, `0x08..0x0B` changes every save, and `0x10..0x77` changes *completely* even when only 1 HP changed.
   - **Conclusion:** `0x08..0x0B` is likely a 32-bit key/seed or IV, and `0x10..0x77` is obfuscated/encrypted!

---

## Phase 2: Identifying the XOR Keystream
Comparing two consecutive saves with zero gameplay changes reveals:
- Regions `0x48..0x77` look random on disk, yet when XORed against the LCG stream seeded by `0x08..0x0B`, bytes `0x48..0x77` collapse to all `0x00` (classic zero-padding signature!).
- Once decoded, `0x10..0x1F` immediately reveals ASCII text (`Aiden\x00...`).

Run this yourself:
```bash
python -m saveforge inspect samples/starter_hero.sav --hex
python -m saveforge inspect samples/starter_hero.sav --hex --decrypt
```

---

## Phase 3: Differential Byte Analysis
With obfuscation removed, compare two saves where known stats changed (`starter_hero.sav` vs `midgame_rogue.sav`):
```bash
python -m saveforge diff samples/starter_hero.sav samples/midgame_rogue.sav
```
This isolates exact field offsets (`gold` at `0x30`, `xp` at `0x2C`, `level` at `0x20`, `relic_mask` bitfield at `0x34`) and confirms **little-endian** integer encoding.

---

## Phase 4: Solving the Dual Checksums
If you modify `gold` in a hex editor and boot `game/chrono_crypt.py`, the game rejects the file with `[TAMPER DETECTED!]`. Why? Look at `0x78..0x7D`:
- `0x78..0x7B` (4 bytes): Changing *any* byte in `0x00..0x77` causes a wide avalanche in these 4 bytes → strong indicator of **CRC-32**.
- `0x7C..0x7D` (2 bytes): Adding `1` to a single decrypted byte increases or toggles this 16-bit value predictably → indicator of a **16-bit additive rolling sum** (masked with `0xA55A`).

Verify automatically with the hypothesis prober:
```bash
python -m saveforge probe samples/starter_hero.sav
```
And repair a tampered file:
```bash
python -m saveforge repair samples/corrupted_save.sav -o saves/fixed.sav
```
