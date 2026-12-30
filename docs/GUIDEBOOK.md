# SaveForge RE — User Guide Book

Welcome to **SaveForge RE**! Whether this is your very first time looking at hex bytes or you already love reverse engineering, this Guide Book walks you through every feature step-by-step.

---

## Table of Contents
1. [Quick Orientation: What Is a Binary Save File?](#1-quick-orientation-what-is-a-binary-save-file)
2. [Using the Interactive Web Editor](#2-using-the-interactive-web-editor)
3. [Hands-On Lab 1: Break & Repair a Checksum](#3-hands-on-lab-1-break--repair-a-checksum)
4. [Hands-On Lab 2: Find Gold & Stats Using Differential Analysis](#4-hands-on-lab-2-find-gold--stats-using-differential-analysis)
5. [Hands-On Lab 3: Edit & Play in ChronoCrypt](#5-hands-on-lab-3-edit--play-in-chronocrypt)
6. [CLI Cheat Sheet](#6-cli-cheat-sheet)
7. [Glossary of Reverse-Engineering Terms](#7-glossary-of-reverse-engineering-terms)

---

## 1. Quick Orientation: What Is a Binary Save File?

Instead of storing plain JSON like `{"gold": 120}`, many games write a compact **binary struct** directly to disk. Every ChronoCrypt `.sav` file is **128 bytes** long and split into 4 zones:

| Offset Range | Zone | Plaintext? | Purpose |
| :--- | :--- | :--- | :--- |
| `0x00 .. 0x07` | **Header** | Yes | Magic bytes `CSAV`, schema version, difficulty |
| `0x08 .. 0x0B` | **XOR Seed** | Yes | 32-bit seed used to scramble the payload |
| `0x0C .. 0x0F` | **Metadata** | Yes | Playtime in seconds |
| `0x10 .. 0x77` | **Payload** | **No (XORed)** | Hero name, stats, gold, XP, relics, bag items |
| `0x78 .. 0x7F` | **Footer** | Yes | `CRC-32` (`4B`), `Rolling-16` (`2B`), sentinel `OK` (`2B`) |

Why does changing a single byte break the save? Because the game checks **both** checksums in the footer before loading!

---

## 2. Using the Interactive Web Editor

Launch the Web UI anytime:

```bash
python -m saveforge web
```

Inside the browser (`http://127.0.0.1:8080`), the interface is organized into **4 easy tabs** plus a top **Hero Summary Bar**:

* **1. Hex & Inspector Tab:**
  * View all 128 bytes color-coded by region.
  * Toggle **Encrypted vs. Decrypted** to watch scrambled bytes snap into readable ASCII (`Aiden`) and clean zero padding (`00`).
  * **Click any byte** in the hex grid to highlight its entire struct field and edit that raw byte directly!
  * Use **Simulate Tamper** to flip a byte and watch the **Checksum Solver** detect the mismatch in real time.
* **2. Save Editor Tab:**
  * Edit Hero Name, Level, Floor, HP, Attack, Defense, XP, Gold, **Relic Checkboxes**, and **8 Bag Item Slots** without touching hex.
  * Click **Patch & Re-Sign** to re-encrypt the payload and recompute valid `CRC-32` and `Rolling-16` checksums.
* **3. Diff Lab Tab:**
  * Compare any two `.sav` files (for example `starter_hero.sav` vs `midgame_rogue.sav`) to see which exact offsets changed.
  * Toggle **Decrypt Before Diff** off and on to see why XOR obfuscation hides changes until you strip the keystream.
* **4. Guide Book Tab:**
  * Built-in interactive version of this guide with **1-click "Try It" buttons** that run each step live in the app.

---

## 3. Hands-On Lab 1: Break & Repair a Checksum

1. Load `starter_hero.sav` from the top bar — notice the green **`CHECKSUMS VALID`** badge.
2. Click **Simulate Tamper** (or click byte `0x30` in the Hex Map and change its hex value).
3. Watch the status flip to red **`CORRUPTED / TAMPERED`** and observe both hypotheses in the Checksum Probe fail.
4. Click **Repair Checksums** in the top toolbar.
5. SaveForge recalculates `CRC-32` (`0x78`) and `Rolling-16` (`0x7C`), turning the badge green again!

---

## 4. Hands-On Lab 2: Find Gold & Stats Using Differential Analysis

Imagine you didn't have the source code and wanted to find where `gold` lives in the binary:

1. Open the **Diff Lab** tab (or run in terminal: `python -m saveforge diff samples/starter_hero.sav samples/midgame_rogue.sav`).
2. Notice that **raw encrypted diff** shows almost every byte from `0x10` to `0x77` changed—because the XOR seed (`0x08`) changed between saves!
3. Enable **Decrypt Before Diff**. Suddenly, only the real changed fields appear (`hero_name`, `level`, `hp`, `gold @ 0x30`, `relic_mask @ 0x34`, etc.).

---

## 5. Hands-On Lab 3: Edit & Play in ChronoCrypt

1. Start the target game and create a save:
   ```bash
   python -m game.chrono_crypt
   ```
2. Explore once, press `S` to save to `saves/hero.sav`, then `Q` to quit.
3. Open `saves/hero.sav` via **Upload .sav** in the Web UI (or use CLI `edit`):
   ```bash
   python -m saveforge edit saves/hero.sav --gold 50000 --level 25 --relic-mask 0xFF
   ```
4. Re-launch `python -m game.chrono_crypt`—your hero now loads cleanly with 50,000 Gold, Level 25, and all 8 Relics!

---

## 6. CLI Cheat Sheet

| Goal | Command |
| :--- | :--- |
| Inspect a save + decrypted hex map | `python -m saveforge inspect samples/starter_hero.sav --hex --decrypt` |
| Verify integrity (exit code `0` or `2`) | `python -m saveforge verify samples/corrupted_save.sav` |
| Probe checksum algorithms | `python -m saveforge probe samples/starter_hero.sav` |
| Diff two saves (decrypted) | `python -m saveforge diff samples/starter_hero.sav samples/midgame_rogue.sav` |
| Patch stats & re-sign | `python -m saveforge edit saves/hero.sav --gold 9999 -o saves/rich.sav` |
| Repair broken checksums | `python -m saveforge repair samples/corrupted_save.sav -o saves/fixed.sav` |
| Launch Web UI on custom port | `python -m saveforge web --port 9000` |

---

## 7. Glossary of Reverse-Engineering Terms

* **Magic Bytes:** Fixed signature bytes at the start/end of a file (`CSAV` / `OK`) used to identify the file format.
* **Little-Endian (`<`):** Byte order where the least-significant byte comes first (e.g., `120` = `0x0078` stored as `78 00`).
* **XOR Keystream:** A pseudo-random byte sequence XORed with data so plaintext strings and zeros look random on disk.
* **CRC-32:** A 32-bit cyclic redundancy check that detects accidental or intentional bit changes anywhere in the protected range.
* **Bitmask:** Packing multiple boolean flags (like 8 unlocked relics) into bits `0..7` of a single integer.
