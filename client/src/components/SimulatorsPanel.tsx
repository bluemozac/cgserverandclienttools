import React, { useEffect, useMemo, useState } from 'react';
import { ArrowLeftRight, Copy, Dices, Plus, Swords, Trash2 } from 'lucide-react';
import { api } from '../api';
import { useI18n } from '../i18n';
import {
  formatGiveItemParam,
  parseGiveItemParam,
  RACES,
  simulateCombatDamage,
  simulateGiveItemDraws,
  type CombatUnit,
  type GiveItemEntry,
} from '../utils/cgMath';

/* ======================== 1. COMBAT DAMAGE SIMULATOR (Form[42]) ======================== */

const DEFAULT_ATTACKER: CombatUnit = {
  id: 'atk-1',
  name: '滿級劍士',
  unitType: '人物',
  level: 100,
  race: 0,
  atk: 550,
  def: 320,
  spr: 180,
  magAtk: 100,
  earth: 5,
  water: 5,
  fire: 0,
  wind: 0,
  weapon: '一般武器',
};

const DEFAULT_DEFENDER: CombatUnit = {
  id: 'def-1',
  name: '王級魔物',
  unitType: '魔物',
  level: 95,
  race: 6,
  atk: 420,
  def: 350,
  spr: 220,
  magAtk: 200,
  earth: 0,
  water: 5,
  fire: 5,
  wind: 0,
  weapon: '一般武器',
};

export const CombatSimulatorPanel: React.FC<{ cap240Default: boolean }> = ({ cap240Default }) => {
  const { t } = useI18n();
  const [attackers, setAttackers] = useState<CombatUnit[]>([DEFAULT_ATTACKER]);
  const [defenders, setDefenders] = useState<CombatUnit[]>([DEFAULT_DEFENDER]);
  const [selAtk, setSelAtk] = useState(0);
  const [selDef, setSelDef] = useState(0);

  const [mode, setMode] = useState<'PVE' | 'PVP'>('PVE');
  const [cap240, setCap240] = useState(cap240Default);
  const [crit, setCrit] = useState(false);
  const [magicType, setMagicType] = useState<'none' | 'earth' | 'water' | 'fire' | 'wind'>('earth');
  const [magicLevel, setMagicLevel] = useState(10);
  const [magicBasePower, setMagicBasePower] = useState(0);

  const atkUnit = attackers[selAtk] || attackers[0];
  const defUnit = defenders[selDef] || defenders[0];

  const updateUnit = (side: 'atk' | 'def', patch: Partial<CombatUnit>) => {
    if (side === 'atk') {
      setAttackers((prev) => prev.map((u, i) => (i === selAtk ? { ...u, ...patch } : u)));
    } else {
      setDefenders((prev) => prev.map((u, i) => (i === selDef ? { ...u, ...patch } : u)));
    }
  };

  const result = useMemo(
    () =>
      simulateCombatDamage(atkUnit, defUnit, {
        mode,
        cap240,
        crit,
        magicType,
        magicLevel,
        magicBasePower,
      }),
    [atkUnit, defUnit, mode, cap240, crit, magicType, magicLevel, magicBasePower]
  );

  const renderUnitCard = (side: 'atk' | 'def', list: CombatUnit[], idx: number, setIdx: (n: number) => void, unit: CombatUnit) => (
    <div className="p-4 rounded-2xl bg-slate-900/70 border border-slate-800 space-y-3">
      <div className="flex items-center justify-between">
        <span className={`text-sm font-semibold ${side === 'atk' ? 'text-rose-400' : 'text-sky-400'}`}>
          {side === 'atk' ? t('攻擊方單位') : t('防禦方單位')}
        </span>
        <div className="flex items-center gap-1.5">
          <select
            value={idx}
            onChange={(e) => setIdx(Number(e.target.value))}
            className="px-2 py-1 rounded-lg bg-slate-950 border border-slate-700 text-xs"
          >
            {list.map((u, i) => (
              <option key={u.id} value={i}>
                {u.name} (Lv.{u.level})
              </option>
            ))}
          </select>
          <button
            onClick={() => {
              const copy = { ...unit, id: `${side}-${Date.now()}`, name: `${unit.name}_複製` };
              if (side === 'atk') {
                setAttackers([...attackers, copy]);
                setSelAtk(attackers.length);
              } else {
                setDefenders([...defenders, copy]);
                setSelDef(defenders.length);
              }
            }}
            className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-emerald-400"
            title={t('新建單位')}
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
          {list.length > 1 && (
            <button
              onClick={() => {
                if (side === 'atk') {
                  setAttackers(attackers.filter((_, i) => i !== idx));
                  setSelAtk(0);
                } else {
                  setDefenders(defenders.filter((_, i) => i !== idx));
                  setSelDef(0);
                }
              }}
              className="p-1.5 rounded-lg bg-slate-800 hover:bg-rose-900/50 text-rose-400"
              title={t('移除單位')}
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-xs">
        <label className="space-y-1">
          <span className="text-slate-400">{t('名稱')}</span>
          <input
            value={unit.name}
            onChange={(e) => updateUnit(side, { name: e.target.value })}
            className="w-full px-2 py-1 rounded bg-slate-950 border border-slate-800"
          />
        </label>
        <label className="space-y-1">
          <span className="text-slate-400">{t('類型')}</span>
          <select
            value={unit.unitType}
            onChange={(e) => updateUnit(side, { unitType: e.target.value as any })}
            className="w-full px-2 py-1 rounded bg-slate-950 border border-slate-800"
          >
            <option value="人物">{t('人物')}</option>
            <option value="寵物">{t('寵物')}</option>
            <option value="魔物">{t('魔物')}</option>
          </select>
        </label>
        <label className="space-y-1">
          <span className="text-slate-400">{t('種族')}</span>
          <select
            value={unit.race}
            onChange={(e) => updateUnit(side, { race: Number(e.target.value) })}
            className="w-full px-2 py-1 rounded bg-slate-950 border border-slate-800"
          >
            {RACES.map((r, i) => (
              <option key={i} value={i}>
                {t(r)}
              </option>
            ))}
          </select>
        </label>
        {(
          [
            ['level', '等級'],
            ['atk', '攻擊力'],
            ['def', '防禦力'],
            ['spr', '精神'],
            ['magAtk', '魔攻'],
          ] as const
        ).map(([k, lbl]) => (
          <label key={k} className="space-y-1">
            <span className="text-slate-400">{t(lbl)}</span>
            <input
              type="number"
              value={unit[k]}
              onChange={(e) => updateUnit(side, { [k]: Number(e.target.value) || 0 } as any)}
              className="w-full px-2 py-1 rounded bg-slate-950 border border-slate-800 tabular-nums"
            />
          </label>
        ))}
        {side === 'atk' && (
          <label className="space-y-1">
            <span className="text-slate-400">{t('武器模式')}</span>
            <select
              value={unit.weapon}
              onChange={(e) => updateUnit(side, { weapon: e.target.value as any })}
              className="w-full px-2 py-1 rounded bg-slate-950 border border-slate-800"
            >
              <option value="一般武器">{t('一般武器')}</option>
              <option value="空手">{t('空手 (-20%)')}</option>
              <option value="格鬥空手">{t('格鬥空手 (+10%)')}</option>
            </select>
          </label>
        )}
      </div>

      {/* Elements 地水火風 */}
      <div className="grid grid-cols-4 gap-2 text-xs pt-1">
        {(
          [
            ['earth', '地', 'text-emerald-400'],
            ['water', '水', 'text-sky-400'],
            ['fire', '火', 'text-rose-400'],
            ['wind', '風', 'text-amber-300'],
          ] as const
        ).map(([k, lbl, cls]) => (
          <label key={k} className="space-y-1">
            <span className={cls}>{t(lbl)} (0–10)</span>
            <input
              type="number"
              min={0}
              max={10}
              value={unit[k]}
              onChange={(e) => updateUnit(side, { [k]: Number(e.target.value) || 0 } as any)}
              className="w-full px-2 py-1 rounded bg-slate-950 border border-slate-800 tabular-nums"
            />
          </label>
        ))}
      </div>
    </div>
  );

  return (
    <div className="p-5 overflow-y-auto h-full space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-bold flex items-center gap-2">
          <Swords className="w-5 h-5 text-rose-400" /> {t('攻擊傷害模擬器')}
        </h2>
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <button
            onClick={() => {
              const a = { ...atkUnit };
              const d = { ...defUnit };
              updateUnit('atk', d);
              updateUnit('def', a);
            }}
            className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 flex items-center gap-1.5"
          >
            <ArrowLeftRight className="w-3.5 h-3.5" /> {t('攻防互換')}
          </button>
          <div className="flex rounded-lg bg-slate-900 border border-slate-800 p-0.5">
            {(['PVE', 'PVP'] as const).map((m) => (
              <button
                key={m}
                onClick={() => setMode(m)}
                className={`px-3 py-1 rounded-md ${mode === m ? 'bg-indigo-600 text-white' : 'text-slate-400'}`}
              >
                {m}
              </button>
            ))}
          </div>
          <label className="flex items-center gap-1.5 cursor-pointer">
            <input type="checkbox" checked={cap240} onChange={(e) => setCap240(e.target.checked)} />
            {t('攻防 240/241 修正')}
          </label>
          <label className="flex items-center gap-1.5 cursor-pointer">
            <input type="checkbox" checked={crit} onChange={(e) => setCrit(e.target.checked)} />
            {t('計算必殺傷害')}
          </label>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {renderUnitCard('atk', attackers, selAtk, setSelAtk, atkUnit)}
        {renderUnitCard('def', defenders, selDef, setSelDef, defUnit)}
      </div>

      {/* Magic Options & Output */}
      <div className="p-4 rounded-2xl bg-slate-900/80 border border-slate-800 space-y-4">
        <div className="flex flex-wrap items-center gap-4 text-xs">
          <span className="font-semibold text-indigo-400">{t('魔法傷害設定')}</span>
          <select
            value={magicType}
            onChange={(e) => setMagicType(e.target.value as any)}
            className="px-2.5 py-1 rounded-lg bg-slate-950 border border-slate-700"
          >
            <option value="none">{t('不計算魔法')}</option>
            <option value="earth">{t('隕石魔法 (地)')}</option>
            <option value="water">{t('冰凍魔法 (水)')}</option>
            <option value="fire">{t('火焰魔法 (火)')}</option>
            <option value="wind">{t('風刃魔法 (風)')}</option>
          </select>
          <label className="flex items-center gap-1.5">
            {t('魔法等級')}
            <input
              type="number"
              min={1}
              max={15}
              value={magicLevel}
              onChange={(e) => setMagicLevel(Number(e.target.value) || 1)}
              className="w-16 px-2 py-1 rounded bg-slate-950 border border-slate-700 tabular-nums"
            />
          </label>
          <label className="flex items-center gap-1.5">
            {t('自訂基礎威力 (0=按等級)')}
            <input
              type="number"
              min={0}
              value={magicBasePower}
              onChange={(e) => setMagicBasePower(Number(e.target.value) || 0)}
              className="w-20 px-2 py-1 rounded bg-slate-950 border border-slate-700 tabular-nums"
            />
          </label>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-center">
          <div className="p-3 rounded-xl bg-slate-950 border border-slate-800">
            <div className="text-xs text-slate-400">{t('物理傷害區間')}</div>
            <div className="text-xl font-bold text-rose-400 tabular-nums mt-1">
              {result.physMin} ~ {result.physMax}
            </div>
          </div>
          <div className="p-3 rounded-xl bg-slate-950 border border-slate-800">
            <div className="text-xs text-slate-400">{t('魔法傷害區間 (±5%)')}</div>
            <div className="text-xl font-bold text-sky-400 tabular-nums mt-1">
              {result.magic ? `${result.magic.min} ~ ${result.magic.max}` : '—'}
            </div>
          </div>
          <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 text-xs space-y-1 text-left">
            <div>
              {t('種族加成')}：<strong className="text-amber-300">{result.raceBonus > 0 ? `+${result.raceBonus}%` : `${result.raceBonus}%`}</strong>
            </div>
            <div>
              {t('屬性加成')}：<strong className="text-emerald-300">{result.elemBonus > 0 ? `+${result.elemBonus}%` : `${result.elemBonus}%`}</strong>
            </div>
            <div>
              {t('對象 / 武器')}：<strong className="text-slate-200">{result.objectBonus}% / {result.weaponBonus}%</strong>
            </div>
          </div>
          <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 text-xs space-y-1 text-left">
            <div>
              {t('精神壓制係數')}：<strong className="text-cyan-300">{result.magic ? `${result.magic.spiritSuppressPct}%` : '—'}</strong>
            </div>
            <div>
              {t('魔法屬性加成')}：<strong className="text-violet-300">{result.magic ? `${result.magic.magicElemPct}%` : '—'}</strong>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

/* ======================== 2. GIVEITEM RNG SIMULATOR (Form[32]) ======================== */

export const GiveItemSimulatorPanel: React.FC<{ onToast: (m: string) => void }> = ({ onToast }) => {
  const { t } = useI18n();
  const [rawParam, setRawParam] = useState('18001$1%40,18002$2%30,18003%20,18004%10');
  const [entries, setEntries] = useState<GiveItemEntry[]>([]);
  const [lookup, setLookup] = useState<Record<string, string>>({});
  const [mode, setMode] = useState<1 | 2 | 3>(1);
  const [trials, setTrials] = useState(10000);
  const [simResult, setSimResult] = useState<{ totalWeight: number; hits: Record<string, number>; missed: number } | null>(null);

  useEffect(() => {
    api
      .getLookup('ItemSet')
      .then((res) => {
        setLookup(res.lookup);
        setEntries(parseGiveItemParam(rawParam, res.lookup));
      })
      .catch(() => {
        setEntries(parseGiveItemParam(rawParam, {}));
      });
  }, []);

  const handleAnalyze = () => {
    setEntries(parseGiveItemParam(rawParam, lookup));
    setSimResult(null);
    onToast(t('已解析 GiveItem 參數並反查道具名稱'));
  };

  const handleSimulate = () => {
    const res = simulateGiveItemDraws(entries, mode, trials);
    setSimResult(res);
  };

  const handleCopy = async () => {
    const out = formatGiveItemParam(entries);
    setRawParam(out);
    await navigator.clipboard.writeText(out);
    onToast(t('已複製 GiveItem 參數到剪貼簿'));
  };

  const totalWeight = entries.reduce((a, b) => a + (Number(b.weight) || 0), 0);

  return (
    <div className="p-5 overflow-y-auto h-full space-y-4">
      <h2 className="text-base font-bold flex items-center gap-2">
        <Dices className="w-5 h-5 text-emerald-400" /> {t('GiveItem 隨機抽獎模擬')}
      </h2>

      <div className="p-4 rounded-2xl bg-slate-900/70 border border-slate-800 space-y-3">
        <label className="block text-xs text-slate-400">{t('貼上 GiveItem 隨機道具參數（支援 道具ID$數量%機率，逗號分隔）')}</label>
        <div className="flex gap-2">
          <input
            value={rawParam}
            onChange={(e) => setRawParam(e.target.value)}
            className="flex-1 px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 font-mono text-xs"
          />
          <button
            onClick={handleAnalyze}
            className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium"
          >
            {t('解析參數')}
          </button>
          <button
            onClick={handleCopy}
            className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs flex items-center gap-1"
          >
            <Copy className="w-3.5 h-3.5" /> {t('複製參數')}
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-4 text-xs pt-1">
          <div className="flex items-center gap-2">
            <span className="text-slate-400">{t('模擬模式')}：</span>
            {([1, 2, 3] as const).map((m) => (
              <label key={m} className="flex items-center gap-1 cursor-pointer">
                <input type="radio" checked={mode === m} onChange={() => setMode(m)} />
                {m === 1 ? t('模式一（權重必中）') : m === 2 ? t('模式二（百分池可空抽）') : t('模式三（各項獨立判定）')}
              </label>
            ))}
          </div>
          <label className="flex items-center gap-1.5">
            {t('模擬次數')}
            <input
              type="number"
              min={10}
              max={1000000}
              value={trials}
              onChange={(e) => setTrials(Number(e.target.value) || 1000)}
              className="w-24 px-2 py-1 rounded bg-slate-950 border border-slate-700 tabular-nums"
            />
          </label>
          <button
            onClick={handleSimulate}
            className="ml-auto px-4 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-medium"
          >
            {t('開始模擬抽獎')}
          </button>
        </div>
      </div>

      {/* Items Table */}
      <div className="rounded-2xl bg-slate-900/70 border border-slate-800 overflow-hidden">
        <div className="px-4 py-2.5 border-b border-slate-800 flex items-center justify-between text-xs">
          <span>
            {t('項目數')}：{entries.length} · {t('總權重/機率')}：<strong className="text-amber-300 tabular-nums">{totalWeight}</strong>
          </span>
          <button
            onClick={() => setEntries([...entries, { itemId: '', count: 1, weight: 10, name: '未知道具' }])}
            className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 flex items-center gap-1"
          >
            <Plus className="w-3.5 h-3.5" /> {t('新增項目')}
          </button>
        </div>
        <table className="w-full text-xs text-left">
          <thead className="bg-slate-950/70 text-slate-400">
            <tr>
              <th className="px-3 py-2">{t('道具編號')}</th>
              <th className="px-3 py-2">{t('道具名稱 (ItemSet)')}</th>
              <th className="px-3 py-2 w-24">{t('數量 ($)')}</th>
              <th className="px-3 py-2 w-28">{t('權重/機率 (%)')}</th>
              <th className="px-3 py-2">{t('模擬命中統計')}</th>
              <th className="px-3 py-2 w-12"></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/70">
            {entries.map((e, idx) => {
              const hitCount = simResult ? simResult.hits[e.itemId] || 0 : null;
              const hitPct = hitCount !== null ? ((hitCount / trials) * 100).toFixed(2) : null;
              return (
                <tr key={idx} className="hover:bg-slate-800/30">
                  <td className="px-3 py-1.5">
                    <input
                      value={e.itemId}
                      onChange={(ev) => {
                        const val = ev.target.value;
                        setEntries((prev) =>
                          prev.map((x, i) => (i === idx ? { ...x, itemId: val, name: lookup[val] || '未知道具' } : x))
                        );
                      }}
                      className="w-24 px-2 py-1 rounded bg-slate-950 border border-slate-800 font-mono"
                    />
                  </td>
                  <td className="px-3 py-1.5 text-slate-200">{e.name}</td>
                  <td className="px-3 py-1.5">
                    <input
                      type="number"
                      min={1}
                      value={e.count}
                      onChange={(ev) =>
                        setEntries((prev) => prev.map((x, i) => (i === idx ? { ...x, count: Number(ev.target.value) || 1 } : x)))
                      }
                      className="w-16 px-2 py-1 rounded bg-slate-950 border border-slate-800 tabular-nums"
                    />
                  </td>
                  <td className="px-3 py-1.5">
                    <input
                      type="number"
                      min={0}
                      value={e.weight}
                      onChange={(ev) =>
                        setEntries((prev) => prev.map((x, i) => (i === idx ? { ...x, weight: Number(ev.target.value) || 0 } : x)))
                      }
                      className="w-20 px-2 py-1 rounded bg-slate-950 border border-slate-800 tabular-nums"
                    />
                  </td>
                  <td className="px-3 py-1.5 tabular-nums">
                    {hitCount !== null ? (
                      <div className="flex items-center gap-2">
                        <div className="w-32 h-2 rounded-full bg-slate-800 overflow-hidden">
                          <div className="h-full bg-emerald-500" style={{ width: `${Math.min(100, Number(hitPct))}%` }} />
                        </div>
                        <span className="text-emerald-300">
                          {hitCount} ({hitPct}%)
                        </span>
                      </div>
                    ) : (
                      <span className="text-slate-500">—</span>
                    )}
                  </td>
                  <td className="px-3 py-1.5">
                    <button
                      onClick={() => setEntries((prev) => prev.filter((_, i) => i !== idx))}
                      className="text-rose-400 hover:text-rose-300"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {simResult && simResult.missed > 0 && (
          <div className="px-4 py-2 border-t border-slate-800 text-xs text-amber-300">
            {t('未抽中（銘謝惠顧）')}：{simResult.missed} / {trials} ({((simResult.missed / trials) * 100).toFixed(2)}%)
          </div>
        )}
      </div>
    </div>
  );
};
