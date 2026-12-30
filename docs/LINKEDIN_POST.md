# LinkedIn Post Template

Copy and customize this draft when publishing your repo on LinkedIn:

---

🔍 **Built GameForge RE: A 3D Binary Game Save Reverse-Engineering Suite from Scratch**

To sharpen my binary analysis and reverse-engineering skills, I built an end-to-end educational RE workbench—complete with a target binary RPG (**ChronoCrypt**), a differential analyzer, an automated checksum solver, a CLI, and an interactive **WebGL 3D Byte Dragon** studio.

**What the project tackles:**
- 📦 **128-Byte Binary Save Format:** Fixed-offset little-endian struct (`CSAV` magic header, stats, bitmask inventory, `OK` footer).
- 🔐 **Payload Obfuscation:** Seeded 32-bit LCG XOR keystream (`0x08` seed → `0x10..0x77` payload).
- 🧮 **Dual Integrity Verification:** Outer IEEE **CRC-32** (`0x78`) + inner **Rolling-16** masked checksum (`0x7C`).
- 🔎 **Differential Byte Analyzer:** Compares two saves across rotating seeds to pinpoint changed fields automatically.
- 🐉 **WebGL 3D Byte Dragon & Hex Workbench:** Zero-dependency 3D serpent model driven by live byte buffers and checksum state (coil/uncoil helix, tamper thrash, crystal repair beam), plus an interactive 128-byte hex map and struct editor.

Built in pure **Python 3** and **native WebGL** (zero external dependencies) with unit tests and GitHub Actions CI.

🔗 **Live 3D Demo:** https://taruncodes45.github.io/gameforge-re/
🔗 **GitHub Repo:** https://github.com/Taruncodes45/gameforge-re

#ReverseEngineering #BinaryAnalysis #CyberSecurity #Python #GameDev #InfoSec #OpenSource
