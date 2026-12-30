/**
 * GameForge RE — Pure-JS Client Engine for Static / GitHub Pages Hosting
 * Bit-for-bit compatible with Python saveforge (format_spec.py, parser.py, checksum_solver.py).
 * Used automatically when the page is served from GitHub Pages without the local Python server.
 */

(function () {
  "use strict";

  const SAVE_SIZE = 128;
  const PAYLOAD_OFFSET = 0x10;
  const PAYLOAD_SIZE = 104;
  const FOOTER_OFFSET = 0x78;
  const ROLLING_XOR_MASK = 0xA55A;

  const DIFFICULTY_NAMES = { 0: "Normal", 1: "Hard", 2: "Nightmare" };

  const RELIC_CATALOG = [
    [0, "Sunblade Shard"],
    [1, "Chrono Compass"],
    [2, "Iron Aegis"],
    [3, "Shadow Cloak"],
    [4, "Crypt Lantern"],
    [5, "Runed Signet"],
    [6, "Vampiric Fang"],
    [7, "Crown of Echoes"],
  ];

  const BAG_SLOT_NAMES = [
    "HP Potions",
    "Mana Elixirs",
    "Bronze Keys",
    "Silver Keys",
    "Boss Keys",
    "Bombs",
    "Smoke Orbs",
    "Phoenix Feathers",
  ];

  const SCHEMA = [
    { name: "magic", offset: "0x00", offset_int: 0x00, size: 4, region: "header", dtype: "char[4]", description: "Magic signature ('CSAV')" },
    { name: "version", offset: "0x04", offset_int: 0x04, size: 2, region: "header", dtype: "uint16", description: "Save schema version" },
    { name: "difficulty", offset: "0x06", offset_int: 0x06, size: 2, region: "header", dtype: "uint16", description: "0=Normal, 1=Hard, 2=Nightmare" },
    { name: "xor_seed", offset: "0x08", offset_int: 0x08, size: 4, region: "key", dtype: "uint32", description: "LCG XOR keystream seed" },
    { name: "playtime_sec", offset: "0x0C", offset_int: 0x0C, size: 4, region: "header", dtype: "uint32", description: "Total elapsed playtime (seconds)" },
    { name: "hero_name", offset: "0x10", offset_int: 0x10, size: 16, region: "payload", dtype: "utf8[16]", description: "Null-padded hero name" },
    { name: "level", offset: "0x20", offset_int: 0x20, size: 2, region: "payload", dtype: "uint16", description: "Hero level (1-99)" },
    { name: "hp", offset: "0x22", offset_int: 0x22, size: 2, region: "payload", dtype: "uint16", description: "Current hit points" },
    { name: "max_hp", offset: "0x24", offset_int: 0x24, size: 2, region: "payload", dtype: "uint16", description: "Maximum hit points" },
    { name: "attack", offset: "0x26", offset_int: 0x26, size: 2, region: "payload", dtype: "uint16", description: "Attack power" },
    { name: "defense", offset: "0x28", offset_int: 0x28, size: 2, region: "payload", dtype: "uint16", description: "Defense rating" },
    { name: "floor", offset: "0x2A", offset_int: 0x2A, size: 2, region: "payload", dtype: "uint16", description: "Current dungeon floor" },
    { name: "xp", offset: "0x2C", offset_int: 0x2C, size: 4, region: "payload", dtype: "uint32", description: "Accumulated experience points" },
    { name: "gold", offset: "0x30", offset_int: 0x30, size: 4, region: "payload", dtype: "uint32", description: "Gold coins" },
    { name: "relic_mask", offset: "0x34", offset_int: 0x34, size: 4, region: "payload", dtype: "uint32", description: "Bitmask of unlocked relics" },
    { name: "bag_counts", offset: "0x38", offset_int: 0x38, size: 8, region: "payload", dtype: "uint8[8]", description: "Consumable & key item counts" },
    { name: "monsters_slain", offset: "0x40", offset_int: 0x40, size: 4, region: "payload", dtype: "uint32", description: "Total enemies defeated" },
    { name: "steps_taken", offset: "0x44", offset_int: 0x44, size: 4, region: "payload", dtype: "uint32", description: "Total dungeon steps" },
    { name: "reserved", offset: "0x48", offset_int: 0x48, size: 48, region: "payload", dtype: "uint8[48]", description: "Zero-padded reserved region" },
    { name: "crc32", offset: "0x78", offset_int: 0x78, size: 4, region: "checksum", dtype: "uint32", description: "IEEE CRC-32 over raw bytes 0x00..0x77" },
    { name: "rolling16", offset: "0x7C", offset_int: 0x7C, size: 2, region: "checksum", dtype: "uint16", description: "(sum(decrypted[0x10..0x77]) ^ 0xA55A)" },
    { name: "end_magic", offset: "0x7E", offset_int: 0x7E, size: 2, region: "footer", dtype: "char[2]", description: "Footer sentinel ('OK')" },
  ];

  // IEEE 802.3 CRC-32 lookup table
  const CRC_TABLE = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    }
    CRC_TABLE[i] = c >>> 0;
  }

  function crc32(bytes) {
    let crc = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i++) {
      crc = CRC_TABLE[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
    }
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }

  function generateKeystream(seed, length = PAYLOAD_SIZE) {
    let state = seed >>> 0;
    const out = new Uint8Array(length);
    for (let i = 0; i < length; i++) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      out[i] = (state >>> 16) & 0xFF;
    }
    return out;
  }

  function xorPayload(data, seed) {
    const stream = generateKeystream(seed, PAYLOAD_SIZE);
    const out = new Uint8Array(PAYLOAD_SIZE);
    for (let i = 0; i < PAYLOAD_SIZE; i++) out[i] = data[i] ^ stream[i];
    return out;
  }

  function computeRolling16(decPayload) {
    let sum = 0;
    for (let i = 0; i < decPayload.length; i++) sum += decPayload[i];
    return (sum ^ ROLLING_XOR_MASK) & 0xFFFF;
  }

  function hex8(n) { return "0x" + (n >>> 0).toString(16).padStart(8, "0").toUpperCase(); }
  function hex4(n) { return "0x" + (n & 0xFFFF).toString(16).padStart(4, "0").toUpperCase(); }
  function hex2(n) { return (n & 0xFF).toString(16).padStart(2, "0").toUpperCase(); }

  function bytesToB64(arr) {
    let bin = "";
    for (let i = 0; i < arr.length; i++) bin += String.fromCharCode(arr[i]);
    return btoa(bin);
  }

  function b64ToBytes(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    if (out.length !== SAVE_SIZE) throw new Error(`Save must be ${SAVE_SIZE} bytes, got ${out.length}`);
    return out;
  }

  function fieldAtOffset(off) {
    for (const f of SCHEMA) {
      if (off >= f.offset_int && off < f.offset_int + f.size) return f;
    }
    return null;
  }

  function buildBundle(raw) {
    const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    const magic = String.fromCharCode(raw[0], raw[1], raw[2], raw[3]);
    const version = dv.getUint16(0x04, true);
    const difficulty = dv.getUint16(0x06, true);
    const xorSeed = dv.getUint32(0x08, true);
    const playtimeSec = dv.getUint32(0x0C, true);

    const encPayload = raw.slice(PAYLOAD_OFFSET, FOOTER_OFFSET);
    const decPayload = xorPayload(encPayload, xorSeed);
    const decDv = new DataView(decPayload.buffer);

    let nameEnd = 16;
    for (let i = 0; i < 16; i++) {
      if (decPayload[i] === 0) { nameEnd = i; break; }
    }
    const heroName = new TextDecoder().decode(decPayload.slice(0, nameEnd));
    const level = decDv.getUint16(0x10, true);
    const hp = decDv.getUint16(0x12, true);
    const maxHp = decDv.getUint16(0x14, true);
    const attack = decDv.getUint16(0x16, true);
    const defense = decDv.getUint16(0x18, true);
    const floor = decDv.getUint16(0x1A, true);
    const xp = decDv.getUint32(0x1C, true);
    const gold = decDv.getUint32(0x20, true);
    const relicMask = decDv.getUint32(0x24, true);
    const bagCounts = Array.from(decPayload.slice(0x28, 0x30));
    const monstersSlain = decDv.getUint32(0x30, true);
    const stepsTaken = decDv.getUint32(0x34, true);

    const storedCrc = dv.getUint32(0x78, true);
    const storedRoll = dv.getUint16(0x7C, true);
    const endMagic = String.fromCharCode(raw[0x7E], raw[0x7F]);

    const calcCrc = crc32(raw.slice(0, FOOTER_OFFSET));
    const calcRoll = computeRolling16(decPayload);
    const validHeader = magic === "CSAV";
    const validFooter = endMagic === "OK";
    const crcMatch = storedCrc === calcCrc;
    const rollMatch = storedRoll === calcRoll;
    const isValid = validHeader && validFooter && crcMatch && rollMatch;

    const fullDec = new Uint8Array(SAVE_SIZE);
    fullDec.set(raw.slice(0, PAYLOAD_OFFSET), 0);
    fullDec.set(decPayload, PAYLOAD_OFFSET);
    fullDec.set(raw.slice(FOOTER_OFFSET), FOOTER_OFFSET);

    const crcPayloadOnly = crc32(encPayload);
    const crcDecPayload = crc32(decPayload);
    let sumPlain = 0;
    for (let i = 0; i < decPayload.length; i++) sumPlain += decPayload[i];
    let sumRaw = 0;
    for (let i = 0; i < FOOTER_OFFSET; i++) sumRaw += raw[i];

    const hypotheses = [
      { name: "CRC-32 IEEE (raw 0x00..0x77)", target_field: "crc32 @ 0x78", stored: hex8(storedCrc), computed: hex8(calcCrc), matched: storedCrc === calcCrc },
      { name: "CRC-32 IEEE (encrypted payload 0x10..0x77)", target_field: "crc32 @ 0x78", stored: hex8(storedCrc), computed: hex8(crcPayloadOnly), matched: storedCrc === crcPayloadOnly },
      { name: "CRC-32 IEEE (decrypted payload 0x10..0x77)", target_field: "crc32 @ 0x78", stored: hex8(storedCrc), computed: hex8(crcDecPayload), matched: storedCrc === crcDecPayload },
      { name: "Rolling Sum16 ^ 0xA55A (decrypted payload)", target_field: "rolling16 @ 0x7C", stored: hex8(storedRoll), computed: hex8(calcRoll), matched: storedRoll === calcRoll },
      { name: "Rolling Sum16 unmasked (decrypted payload)", target_field: "rolling16 @ 0x7C", stored: hex8(storedRoll), computed: hex8(sumPlain & 0xFFFF), matched: storedRoll === (sumPlain & 0xFFFF) },
      { name: "Rolling Sum16 unmasked (raw 0x00..0x77)", target_field: "rolling16 @ 0x7C", stored: hex8(storedRoll), computed: hex8(sumRaw & 0xFFFF), matched: storedRoll === (sumRaw & 0xFFFF) },
    ];

    return {
      parsed: {
        header: {
          magic,
          version,
          difficulty,
          difficulty_name: DIFFICULTY_NAMES[difficulty] || "Unknown",
          xor_seed: xorSeed,
          xor_seed_hex: hex8(xorSeed),
          playtime_sec: playtimeSec,
        },
        hero: {
          hero_name: heroName,
          level,
          hp,
          max_hp: maxHp,
          attack,
          defense,
          floor,
          xp,
          gold,
          monsters_slain: monstersSlain,
          steps_taken: stepsTaken,
        },
        inventory: {
          relic_mask: relicMask,
          relic_mask_hex: hex8(relicMask),
          relics: RELIC_CATALOG.map(([bit, name]) => ({ bit, name, owned: Boolean(relicMask & (1 << bit)) })),
          bag: BAG_SLOT_NAMES.map((name, slot) => ({ slot, name, count: bagCounts[slot] || 0 })),
        },
        footer: {
          crc32: hex8(storedCrc),
          rolling16: hex4(storedRoll),
          end_magic: endMagic,
        },
        integrity: {
          is_valid: isValid,
          valid_size: true,
          valid_header_magic: validHeader,
          valid_footer_magic: validFooter,
          stored_crc32: hex8(storedCrc),
          computed_crc32: hex8(calcCrc),
          crc32_match: crcMatch,
          stored_rolling16: hex4(storedRoll),
          computed_rolling16: hex4(calcRoll),
          rolling16_match: rollMatch,
        },
      },
      raw_b64: bytesToB64(raw),
      raw_bytes: Array.from(raw),
      decrypted_bytes: Array.from(fullDec),
      hypotheses,
      schema: SCHEMA,
    };
  }

  function applyEditsAndSerialize(raw, edits) {
    const bundle = buildBundle(raw);
    const h = bundle.parsed.header;
    const hero = bundle.parsed.hero;
    const inv = bundle.parsed.inventory;

    const eh = edits.header || {};
    const ehero = edits.hero || {};
    const einv = edits.inventory || {};

    const difficulty = (eh.difficulty !== undefined ? eh.difficulty : h.difficulty) & 0xFFFF;
    const xorSeed = (eh.xor_seed !== undefined ? eh.xor_seed : h.xor_seed) >>> 0;
    const playtimeSec = (eh.playtime_sec !== undefined ? eh.playtime_sec : h.playtime_sec) >>> 0;

    const out = new Uint8Array(SAVE_SIZE);
    const dv = new DataView(out.buffer);
    out.set([0x43, 0x53, 0x41, 0x56], 0); // CSAV
    dv.setUint16(0x04, h.version & 0xFFFF, true);
    dv.setUint16(0x06, difficulty, true);
    dv.setUint32(0x08, xorSeed, true);
    dv.setUint32(0x0C, playtimeSec, true);

    const dec = new Uint8Array(PAYLOAD_SIZE);
    const decDv = new DataView(dec.buffer);
    const nameStr = String(ehero.hero_name !== undefined ? ehero.hero_name : hero.hero_name).slice(0, 15);
    const nameBytes = new TextEncoder().encode(nameStr);
    dec.set(nameBytes.slice(0, 15), 0);

    decDv.setUint16(0x10, (ehero.level !== undefined ? ehero.level : hero.level) & 0xFFFF, true);
    decDv.setUint16(0x12, (ehero.hp !== undefined ? ehero.hp : hero.hp) & 0xFFFF, true);
    decDv.setUint16(0x14, (ehero.max_hp !== undefined ? ehero.max_hp : hero.max_hp) & 0xFFFF, true);
    decDv.setUint16(0x16, (ehero.attack !== undefined ? ehero.attack : hero.attack) & 0xFFFF, true);
    decDv.setUint16(0x18, (ehero.defense !== undefined ? ehero.defense : hero.defense) & 0xFFFF, true);
    decDv.setUint16(0x1A, (ehero.floor !== undefined ? ehero.floor : hero.floor) & 0xFFFF, true);
    decDv.setUint32(0x1C, (ehero.xp !== undefined ? ehero.xp : hero.xp) >>> 0, true);
    decDv.setUint32(0x20, (ehero.gold !== undefined ? ehero.gold : hero.gold) >>> 0, true);
    decDv.setUint32(0x24, (einv.relic_mask !== undefined ? einv.relic_mask : inv.relic_mask) >>> 0, true);

    const bagIn = Array.isArray(einv.bag_counts) ? einv.bag_counts : inv.bag.map(b => b.count);
    for (let i = 0; i < 8; i++) dec[0x28 + i] = (bagIn[i] || 0) & 0xFF;

    decDv.setUint32(0x30, (ehero.monsters_slain !== undefined ? ehero.monsters_slain : hero.monsters_slain) >>> 0, true);
    decDv.setUint32(0x34, (ehero.steps_taken !== undefined ? ehero.steps_taken : hero.steps_taken) >>> 0, true);

    const enc = xorPayload(dec, xorSeed);
    out.set(enc, PAYLOAD_OFFSET);
    dv.setUint32(0x78, crc32(out.slice(0, FOOTER_OFFSET)), true);
    dv.setUint16(0x7C, computeRolling16(dec), true);
    out.set([0x4F, 0x4B], 0x7E); // OK
    return buildBundle(out);
  }

  function repairRaw(raw) {
    const buf = new Uint8Array(raw);
    buf.set([0x43, 0x53, 0x41, 0x56], 0);
    buf.set([0x4F, 0x4B], 0x7E);
    const dv = new DataView(buf.buffer);
    const xorSeed = dv.getUint32(0x08, true);
    const dec = xorPayload(buf.slice(PAYLOAD_OFFSET, FOOTER_OFFSET), xorSeed);
    dv.setUint32(0x78, crc32(buf.slice(0, FOOTER_OFFSET)), true);
    dv.setUint16(0x7C, computeRolling16(dec), true);
    return buildBundle(buf);
  }

  function diffSaves(rawA, rawB, decrypt = true) {
    const bufA = decrypt ? Uint8Array.from(buildBundle(rawA).decrypted_bytes) : rawA;
    const bufB = decrypt ? Uint8Array.from(buildBundle(rawB).decrypted_bytes) : rawB;
    const hunks = [];
    let i = 0;
    while (i < SAVE_SIZE) {
      if (bufA[i] === bufB[i]) { i++; continue; }
      const start = i;
      const fields = [];
      const seen = new Set();
      while (i < SAVE_SIZE && bufA[i] !== bufB[i]) {
        const meta = fieldAtOffset(i);
        if (meta && !seen.has(meta.name)) {
          seen.add(meta.name);
          fields.push(meta.name);
        }
        i++;
      }
      const bytesA = Array.from(bufA.slice(start, i)).map(hex2).join(" ");
      const bytesB = Array.from(bufB.slice(start, i)).map(hex2).join(" ");
      hunks.push({
        offset: "0x" + hex2(start),
        offset_int: start,
        length: i - start,
        bytes_a: bytesA,
        bytes_b: bytesB,
        fields,
      });
    }
    return { decrypt, hunks };
  }

  window.GameForgeClient = {
    samples: ["starter_hero.sav", "midgame_rogue.sav", "corrupted_save.sav"],
    schema: SCHEMA,
    inspectB64: (b64) => buildBundle(b64ToBytes(b64)),
    editB64: (b64, edits) => applyEditsAndSerialize(b64ToBytes(b64), edits),
    repairB64: (b64) => repairRaw(b64ToBytes(b64)),
    diffB64: (b64A, b64B, decrypt) => diffSaves(b64ToBytes(b64A), b64ToBytes(b64B), decrypt),
    inspectBytes: (arr) => buildBundle(Uint8Array.from(arr)),
  };
})();
