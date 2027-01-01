/* ======================== CROSSGATE STAT & COMBAT MATH ENGINES ======================== */

export const RACES = [
  '人形系',
  '龍系',
  '不死系',
  '飛行系',
  '昆蟲系',
  '植物系',
  '野獸系',
  '特殊系',
  '金屬系',
  '邪魔系',
] as const;

/**
 * Standard CrossGate 10x10 Race Multiplier Table (in %)
 * Full advantage: +20%, Half advantage: +10%, Full disadvantage: -15%, Half disadvantage: -10%
 */
const RACE_MATRIX: Record<number, Record<number, number>> = {
  0: { 6: 20, 4: 10, 2: -15, 7: -10 }, // 人形
  1: { 3: 20, 4: 10, 8: -15, 6: -10 }, // 龍
  2: { 0: 20, 6: 10, 5: -15, 1: -10 }, // 不死
  3: { 4: 20, 5: 10, 1: -15, 8: -10 }, // 飛行
  4: { 5: 20, 7: 10, 3: -15, 0: -10 }, // 昆蟲
  5: { 7: 20, 2: 10, 4: -15, 3: -10 }, // 植物
  6: { 1: 20, 5: 10, 0: -15, 2: -10 }, // 野獸
  7: { 8: 20, 0: 10, 5: -15, 4: -10 }, // 特殊
  8: { 1: 20, 3: 10, 7: -15, 2: -10 }, // 金屬
  9: {}, // 邪魔系無克制
};

export function applyCap240(val: number, enabled: boolean): number {
  if (!enabled || val <= 240) return val;
  return 240 + (val - 240) * 0.3;
}

export interface StatSimInput {
  level: number;
  baseRate: number; // BP基礎 (usually 20 -> /100 = 0.2)
  vit: number; // 體力檔
  str: number; // 力量檔
  tgh: number; // 強度檔
  qui: number; // 速度檔
  mag: number; // 魔力檔
  isPet: boolean;
  mode: 'range' | 'full' | 'mid' | 'sys0' | 'sys1';
  cap240: boolean;
}

export interface StatValues {
  hp: number;
  mp: number;
  atk: number;
  def: number;
  agi: number;
  spr: number;
  rec: number;
}

export interface StatSimResult {
  min: StatValues;
  max: StatValues;
  totalBP: number;
}

function calcStatsFromBP(bpVit: number, bpStr: number, bpTgh: number, bpQui: number, bpMag: number, cap240: boolean): StatValues {
  const hp = Math.floor(20 + bpVit * 8 + bpStr * 2 + bpTgh * 3 + bpQui * 3 + bpMag * 1);
  const mp = Math.floor(20 + bpVit * 1 + bpStr * 2 + bpTgh * 2 + bpQui * 2 + bpMag * 10);
  const rawAtk = 20 + bpVit * 0.2 + bpStr * 2.7 + bpTgh * 0.3 + bpQui * 0.3 + bpMag * 0.2;
  const rawDef = 20 + bpVit * 0.2 + bpStr * 0.3 + bpTgh * 3.0 + bpQui * 0.3 + bpMag * 0.2;
  const agi = Math.floor(20 + bpVit * 0.1 + bpStr * 0.2 + bpTgh * 0.2 + bpQui * 2.0 + bpMag * 0.1);
  const spr = Math.floor(100 - bpVit * 0.3 - bpStr * 0.1 + bpTgh * 0.2 - bpQui * 0.1 + bpMag * 0.8);
  const rec = Math.floor(100 + bpVit * 0.8 - bpStr * 0.1 - bpTgh * 0.1 + bpQui * 0.2 - bpMag * 0.3);
  return {
    hp,
    mp,
    atk: Math.floor(applyCap240(rawAtk, cap240)),
    def: Math.floor(applyCap240(rawDef, cap240)),
    agi,
    spr,
    rec,
  };
}

export function simulateMonsterStats(input: StatSimInput): StatSimResult {
  const lv = Math.max(1, input.level);
  const coeff = (input.baseRate || 20) / 100;
  // Growth rate per level: standard CGMSV growth factor (~0.045 for 0系, ~0.044 for 1系, or ~0.0435 standard)
  const lvGrowth = input.mode === 'sys0' ? 0.045 : input.mode === 'sys1' ? 0.044 : 0.0435;
  const lvFactor = 1 + (lv - 1) * lvGrowth;
  const petBonus = input.isPet ? 0 : 0.08;

  const evalOffset = (dropPerStat: number) => {
    const v = Math.max(1, input.vit - dropPerStat) * coeff * (lvFactor + petBonus);
    const s = Math.max(1, input.str - dropPerStat) * coeff * (lvFactor + petBonus);
    const t = Math.max(1, input.tgh - dropPerStat) * coeff * (lvFactor + petBonus);
    const q = Math.max(1, input.qui - dropPerStat) * coeff * (lvFactor + petBonus);
    const m = Math.max(1, input.mag - dropPerStat) * coeff * (lvFactor + petBonus);
    return calcStatsFromBP(v, s, t, q, m, input.cap240);
  };

  const full = evalOffset(0);
  const mid = evalOffset(2); // -10 total BP (-2 avg per stat)
  const worst = evalOffset(4); // -20 total BP (-4 per stat)

  if (input.mode === 'full' || input.mode === 'sys0' || input.mode === 'sys1') {
    return { min: full, max: full, totalBP: input.vit + input.str + input.tgh + input.qui + input.mag };
  }
  if (input.mode === 'mid') {
    return { min: mid, max: mid, totalBP: input.vit + input.str + input.tgh + input.qui + input.mag - 10 };
  }
  return { min: worst, max: full, totalBP: input.vit + input.str + input.tgh + input.qui + input.mag };
}

/**
 * Reverse-solve 5D BP (體/力/強/速/魔) from target HP, MP, ATK, DEF, AGI (Form[1] 能力反算檔次)
 */
export function reverseSolveBP(target: {
  level: number;
  baseRate: number;
  hp: number;
  mp: number;
  atk: number;
  def: number;
  agi: number;
  isPet: boolean;
}) {
  const lv = Math.max(1, target.level);
  const coeff = (target.baseRate || 20) / 100;
  const lvFactor = 1 + (lv - 1) * 0.0435 + (target.isPet ? 0 : 0.08);
  const scale = coeff * lvFactor;

  // Approximate linear system inversion from CGMSV BP->Stat equations
  const strBP = Math.max(1, (target.atk - 20) / 2.7);
  const tghBP = Math.max(1, (target.def - 20) / 3.0);
  const quiBP = Math.max(1, (target.agi - 20) / 2.0);
  const vitBP = Math.max(1, (target.hp - 20 - strBP * 2 - tghBP * 3 - quiBP * 3) / 8.0);
  const magBP = Math.max(1, (target.mp - 20 - vitBP * 1 - strBP * 2 - tghBP * 2 - quiBP * 2) / 10.0);

  return {
    vit: Math.max(1, Math.round(vitBP / scale)),
    str: Math.max(1, Math.round(strBP / scale)),
    tgh: Math.max(1, Math.round(tghBP / scale)),
    qui: Math.max(1, Math.round(quiBP / scale)),
    mag: Math.max(1, Math.round(magBP / scale)),
  };
}

/* ======================== COMBAT DAMAGE SIMULATOR (Form[42]) ======================== */

export interface CombatUnit {
  id: string;
  name: string;
  unitType: '人物' | '寵物' | '魔物';
  level: number;
  race: number; // 0..9
  atk: number;
  def: number;
  spr: number; // 精神
  magAtk: number; // 魔攻
  earth: number;
  water: number;
  fire: number;
  wind: number;
  weapon: '一般武器' | '空手' | '格鬥空手';
}

export interface CombatSimOptions {
  mode: 'PVE' | 'PVP';
  cap240: boolean;
  crit: boolean;
  magicType: 'none' | 'earth' | 'water' | 'fire' | 'wind';
  magicLevel: number;
  magicBasePower: number;
}

export function calcElementBonus(a: CombatUnit, d: CombatUnit): number {
  // 地克水, 水克火, 火克風, 風克地 -> max ±30% (0.3 * 0.01)
  const adv =
    (a.earth * d.water + a.water * d.fire + a.fire * d.wind + a.wind * d.earth) -
    (d.earth * a.water + d.water * a.fire + d.fire * a.wind + d.wind * a.earth);
  return Math.max(-30, Math.min(30, Math.round(adv * 0.3)));
}

export function calcRaceBonus(aRace: number, dRace: number): number {
  return RACE_MATRIX[aRace]?.[dRace] ?? 0;
}

export function simulateCombatDamage(attacker: CombatUnit, defender: CombatUnit, opts: CombatSimOptions) {
  const raceBonus = calcRaceBonus(attacker.race, defender.race);
  const elemBonus = calcElementBonus(attacker, defender);

  // Object bonus (Form 42 0x004b7d7e): PVE Player vs Monster +20%
  let objectBonus = 0;
  if (opts.mode === 'PVE' && attacker.unitType === '人物' && defender.unitType === '魔物') {
    objectBonus = 20;
  }

  // Weapon bonus (Form 42 0x004b8200)
  const weaponBonus = attacker.weapon === '空手' ? -20 : attacker.weapon === '格鬥空手' ? 10 : 0;

  // Physical damage
  const effAtk = applyCap240(attacker.atk, opts.cap240);
  const effDef = applyCap240(defender.def, opts.cap240);
  const basePhys = Math.max(1, (effAtk * effAtk * 3) / (effAtk + effDef * 3));
  const totalMult =
    (1 + raceBonus * 0.01) *
    (1 + elemBonus * 0.01) *
    (1 + objectBonus * 0.01) *
    (1 + weaponBonus * 0.01);

  let physMin = Math.max(1, Math.floor(basePhys * totalMult * 0.9));
  let physMax = Math.max(1, Math.floor(basePhys * totalMult * 1.1));

  if (opts.crit) {
    // Critical hit adds defense-penetration bonus scaled by level difference
    const lvRatio = Math.max(0.5, attacker.level / Math.max(1, defender.level));
    const critBonus = Math.floor(defender.def * 0.5 * lvRatio + basePhys * 0.5);
    physMin += critBonus;
    physMax += critBonus;
  }

  // Magic damage (Form 42 0x004e7c2e: 精神壓制 0.8 / 0.005, 魔法屬性 0.35, ±5% 0.95~1.05)
  let magicResult: {
    spiritSuppressPct: number;
    magicElemPct: number;
    min: number;
    max: number;
  } | null = null;

  if (opts.magicType !== 'none') {
    const sprRatio = attacker.spr / Math.max(1, defender.spr);
    let suppress = 100;
    if (sprRatio >= 1.2) suppress = 100;
    else if (sprRatio >= 1.14) suppress = 90;
    else if (sprRatio >= 1.05) suppress = 80;
    else if (sprRatio >= 0.98) suppress = 70;
    else if (sprRatio >= 0.9) suppress = 60;
    else if (sprRatio >= 0.8) suppress = 50;
    else suppress = Math.max(25, Math.round(sprRatio * 55));

    // Magic element advantage (0.35 coeff from 0x004e8ebf)
    let mElem = 0;
    if (opts.magicType === 'earth') mElem = Math.round((defender.water - defender.wind) * 3.5);
    if (opts.magicType === 'water') mElem = Math.round((defender.fire - defender.earth) * 3.5);
    if (opts.magicType === 'fire') mElem = Math.round((defender.wind - defender.water) * 3.5);
    if (opts.magicType === 'wind') mElem = Math.round((defender.earth - defender.fire) * 3.5);

    const effectiveSpr = Math.min(303, attacker.spr);
    const power = opts.magicBasePower || opts.magicLevel * 55 + 30;
    const rawMag =
      (power + attacker.magAtk * 0.8 + effectiveSpr * 0.5) *
      (suppress * 0.01) *
      (1 + raceBonus * 0.01) *
      (1 + mElem * 0.01);

    magicResult = {
      spiritSuppressPct: suppress,
      magicElemPct: mElem,
      min: Math.max(1, Math.floor(rawMag * 0.95)),
      max: Math.max(1, Math.floor(rawMag * 1.05)),
    };
  }

  return {
    raceBonus,
    elemBonus,
    objectBonus,
    weaponBonus,
    physMin,
    physMax,
    magic: magicResult,
  };
}

/* ======================== GIVEITEM RNG SIMULATOR (Form[32]) ======================== */

export interface GiveItemEntry {
  itemId: string;
  count: number;
  weight: number;
  name?: string;
}

export function parseGiveItemParam(param: string, lookup: Record<string, string>): GiveItemEntry[] {
  const clean = param.replace(/^GiveItem\s+/i, '').trim();
  if (!clean) return [];
  return clean
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((token) => {
      // Syntax variants: 18001$1%50 or 18001%50 or 18001$2 or 18001
      const m = token.match(/^(\d+)(?:\$(\d+))?(?:%(\d+(?:\.\d+)?))?/);
      if (!m) return null;
      const itemId = m[1];
      return {
        itemId,
        count: m[2] ? parseInt(m[2], 10) : 1,
        weight: m[3] ? parseFloat(m[3]) : 100,
        name: lookup[itemId] || '未知道具',
      };
    })
    .filter(Boolean) as GiveItemEntry[];
}

export function formatGiveItemParam(entries: GiveItemEntry[]): string {
  return entries
    .filter((e) => e.itemId.trim())
    .map((e) => {
      let s = e.itemId.trim();
      if (e.count > 1) s += `$${e.count}`;
      if (e.weight > 0) s += `%${e.weight}`;
      return s;
    })
    .join(',');
}

export function simulateGiveItemDraws(
  entries: GiveItemEntry[],
  mode: 1 | 2 | 3,
  trials: number
): { totalWeight: number; hits: Record<string, number>; missed: number } {
  const totalWeight = entries.reduce((acc, e) => acc + Math.max(0, e.weight), 0);
  const hits: Record<string, number> = {};
  let missed = 0;

  for (let t = 0; t < trials; t++) {
    if (mode === 1) {
      // Mode 1: Weighted roulette across total weight (guaranteed 1 drop if totalWeight > 0)
      let r = Math.random() * Math.max(totalWeight, 1);
      let picked = false;
      for (const e of entries) {
        r -= Math.max(0, e.weight);
        if (r <= 0) {
          hits[e.itemId] = (hits[e.itemId] || 0) + 1;
          picked = true;
          break;
        }
      }
      if (!picked) missed++;
    } else if (mode === 2) {
      // Mode 2: Percentage pool out of 100 (or max(100, totalWeight)) — allows miss
      const pool = Math.max(100, totalWeight);
      let r = Math.random() * pool;
      let picked = false;
      for (const e of entries) {
        r -= Math.max(0, e.weight);
        if (r <= 0) {
          hits[e.itemId] = (hits[e.itemId] || 0) + 1;
          picked = true;
          break;
        }
      }
      if (!picked) missed++;
    } else {
      // Mode 3: Independent roll per item (each item rolls 0..100 against its weight)
      let anyHit = false;
      for (const e of entries) {
        if (Math.random() * 100 < e.weight) {
          hits[e.itemId] = (hits[e.itemId] || 0) + 1;
          anyHit = true;
        }
      }
      if (!anyHit) missed++;
    }
  }

  return { totalWeight, hits, missed };
}

/* ======================== SCRIPT FULL-WIDTH CLEANER (Form[40]) ======================== */

export function cleanFullWidthSymbols(text: string): string {
  return text
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .replace(/——/g, '_')
    .replace(/[“”]/g, '"')
    .replace(/，/g, ',')
    .replace(/、n/g, '\\n');
}
