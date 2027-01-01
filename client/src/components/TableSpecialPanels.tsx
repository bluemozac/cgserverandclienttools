import React, { useEffect, useMemo, useState } from 'react';
import {
  Copy,
  Dices,
  FileCode2,
  GitBranch,
  Plus,
  RefreshCw,
  Sparkles,
  Wand2,
} from 'lucide-react';
import { api, type AppConfig } from '../api';
import { useI18n } from '../i18n';
import { RACES, reverseSolveBP, simulateMonsterStats } from '../utils/cgMath';
import { GraphicPreviewCard } from './GraphicPreviewCard';
import { GroupFormationPanel } from './GroupFormationPanel';

interface Props {
  tableKey: string;
  cols: string[];
  lineIndex: number;
  rowId: string;
  config: AppConfig;
  techConf: Record<string, Record<string, string>>;
  assetRevision?: number;
  onUpdateCols: (next: string[]) => void;
  onCopyGm: (cmd: string) => void;
  onToast: (msg: string) => void;
  onJumpTable: (tableKey: string, id?: string) => void;
  onOpenScript: (filename: string) => void;
  onOpenSettings: () => void;
  onOpenInStudio?: (kind: 'anime' | 'tile', id: string) => void;
  onOpenStudioMap?: (filename: string, mapId?: number) => void;
}

const AI_CONDITIONS = [
  '0: 100%隨機觸發',
  '1: 75%隨機觸發',
  '2: 50%隨機觸發',
  '3: 25%隨機觸發',
  '4: 自身HP=100%',
  '5: 自身HP>=75%',
  '6: 自身HP>=50%',
  '7: 自身HP<=50%',
  '8: 自身HP<=25%',
  '9: 自身MP>=50%',
  '10: 自身MP<=25%',
  '11: 我方有人HP<=50%',
  '12: 我方有人異常狀態',
  '13: 敵方有人HP<=50%',
];

const AI_TARGETS = [
  '0: 怪物自身',
  '1: 敵方隨機',
  '2: 我方隨機',
  '3: 敵方血多者',
  '4: 我方血多者',
  '5: 敵方血少者',
  '6: 我方血少者',
  '7: 敵方魔多者',
  '8: 敵方全體',
  '9: 我方全體',
];

const NPC_DIRECTIONS = ['0: ↖', '1: ↑', '2: ↗', '3: →', '4: ↘', '5: ↓', '6: ↙', '7: ←'];

export const TableSpecialPanels: React.FC<Props> = ({
  tableKey,
  cols,
  lineIndex,
  rowId,
  config,
  techConf,
  assetRevision = 0,
  onUpdateCols,
  onCopyGm,
  onToast,
  onJumpTable,
  onOpenScript,
  onOpenSettings,
  onOpenInStudio,
  onOpenStudioMap,
}) => {
  const { t } = useI18n();

  /* ---------- ENEMY / ENEMYBASE STAT SIMULATOR ---------- */
  const [simLv, setSimLv] = useState(1);
  const [simIsPet, setSimIsPet] = useState(false);
  const [simMode, setSimMode] = useState<'range' | 'full' | 'mid' | 'sys0' | 'sys1'>('range');
  const [enemyBaseRow, setEnemyBaseRow] = useState<{ lineIndex: number; cols: string[] } | null>(null);
  const [revTarget, setRevTarget] = useState({ hp: 120, mp: 80, atk: 55, def: 45, agi: 40 });
  const [dropOpts, setDropOpts] = useState({
    magicStone: true,
    card: true,
    sealCard: true,
    shard: false,
    overwrite: false,
  });

  // Load linked EnemyBase when viewing Enemy
  const baseId = tableKey === 'Enemy' ? (cols[3] || '').trim() : '';
  useEffect(() => {
    if (tableKey !== 'Enemy' || !baseId) {
      setEnemyBaseRow(null);
      return;
    }
    let cancelled = false;
    api
      .queryRows('EnemyBase', { ids: [baseId], limit: 1 })
      .then((res) => {
        if (!cancelled && res.rows[0]) {
          setEnemyBaseRow({ lineIndex: res.rows[0].lineIndex, cols: res.rows[0].cols });
        } else if (!cancelled) {
          setEnemyBaseRow(null);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [tableKey, baseId]);

  const activeBaseCols = tableKey === 'EnemyBase' ? cols : enemyBaseRow?.cols || [];
  const statSim = useMemo(() => {
    if (tableKey !== 'Enemy' && tableKey !== 'EnemyBase') return null;
    if (activeBaseCols.length < 10) return null;
    return simulateMonsterStats({
      level: simLv,
      baseRate: Number(activeBaseCols[2]) || 20,
      vit: Number(activeBaseCols[5]) || 15,
      str: Number(activeBaseCols[6]) || 15,
      tgh: Number(activeBaseCols[7]) || 15,
      qui: Number(activeBaseCols[8]) || 15,
      mag: Number(activeBaseCols[9]) || 15,
      isPet: simIsPet,
      mode: simMode,
      cap240: config.cap240,
    });
  }, [tableKey, activeBaseCols, simLv, simIsPet, simMode, config.cap240]);

  /* ---------- NPC QUEST EXTRACTOR ---------- */
  const [questData, setQuestData] = useState<any | null>(null);
  const [loadingQuest, setLoadingQuest] = useState(false);
  useEffect(() => {
    setQuestData(null);
  }, [tableKey, lineIndex]);

  /* ---------- ENEMY AI ROLL SIMULATION ---------- */
  const [aiRollResult, setAiRollResult] = useState<string>('');

  /* ---------- RENDER PER TABLE ---------- */
  if (tableKey === 'Enemy') {
    const minLv = Number(cols[4]) || 1;
    const handleOneClickDrops = () => {
      const next = [...cols];
      while (next.length < 48) next.push('');
      const lv = Math.max(1, minLv);
      // Magic stone ID heuristic by monster level (CGMSV standard 18001..18010 / 18068)
      const stoneTier = Math.min(10, Math.max(1, Math.ceil(lv / 10)));
      const stoneId = String(18000 + stoneTier);
      const sealLevel = Math.min(10, Math.max(1, Math.ceil(lv / 10)));
      const sealCardId = String(18300 + sealLevel);
      const cardId = activeBaseCols[33] ? String(18500 + (Number(activeBaseCols[33]) || 1)) : '18501';

      const toInsertDrops: Array<[string, string]> = [];
      if (dropOpts.magicStone) toInsertDrops.push([stoneId, '40']);
      if (dropOpts.card) toInsertDrops.push([cardId, '15']);
      if (dropOpts.shard) toInsertDrops.push(['18601', '20']);

      const toInsertSteals: Array<[string, string]> = [];
      if (dropOpts.sealCard) toInsertSteals.push([sealCardId, '30']);
      if (dropOpts.card) toInsertSteals.push([cardId, '20']);

      if (dropOpts.overwrite) {
        for (let i = 0; i < 10; i++) {
          next[13 + i] = '';
          next[23 + i] = '';
        }
        for (let i = 0; i < 5; i++) {
          next[33 + i] = '';
          next[38 + i] = '';
        }
      }
      for (const [id, rate] of toInsertDrops) {
        for (let i = 0; i < 10; i++) {
          if (!next[13 + i] || next[13 + i] === '0') {
            next[13 + i] = id;
            next[23 + i] = rate;
            break;
          }
        }
      }
      for (const [id, rate] of toInsertSteals) {
        for (let i = 0; i < 5; i++) {
          if (!next[33 + i] || next[33 + i] === '0') {
            next[33 + i] = id;
            next[38 + i] = rate;
            break;
          }
        }
      }
      onUpdateCols(next);
      onToast(t(`已一鍵設定掉落與偷竊（等級 ${lv} → 魔石 ${stoneId} / 封印卡 Lv.${sealLevel}）`));
    };

    const handleReverseBP = async () => {
      if (!enemyBaseRow) {
        onToast(t('找不到對應的 EnemyBase 記錄'));
        return;
      }
      const solved = reverseSolveBP({
        level: simLv,
        baseRate: Number(enemyBaseRow.cols[2]) || 20,
        ...revTarget,
        isPet: simIsPet,
      });
      const updatedBase = [...enemyBaseRow.cols];
      updatedBase[5] = String(solved.vit);
      updatedBase[6] = String(solved.str);
      updatedBase[7] = String(solved.tgh);
      updatedBase[8] = String(solved.qui);
      updatedBase[9] = String(solved.mag);
      await api.updateRow('EnemyBase', enemyBaseRow.lineIndex, updatedBase);
      setEnemyBaseRow({ ...enemyBaseRow, cols: updatedBase });
      onToast(
        t(
          `反算檔次完成並寫入 EnemyBase：體${solved.vit} / 力${solved.str} / 強${solved.tgh} / 速${solved.qui} / 魔${solved.mag}`
        )
      );
    };

    const handleXiChong = async (saveToFile: boolean) => {
      const itemId = window.prompt(t('請輸入洗寵道具編號（預設 220115）'), '220115');
      if (!itemId) return;
      const res = await api.generateXiChong([rowId], itemId, saveToFile);
      if (saveToFile) {
        onToast(t(`已生成並儲存洗寵腳本：${res.savedPath}`));
      } else {
        await navigator.clipboard.writeText(res.code);
        onToast(t('洗寵腳本程式碼已複製到剪貼簿'));
      }
    };

    const handleCreateGroup = async () => {
      const gCols = Array(35).fill('');
      gCols[0] = `${cols[0] || rowId}_隊形`;
      gCols[2] = '0';
      gCols[3] = '-1';
      gCols[4] = '-1';
      gCols[5] = rowId;
      gCols[15] = '1';
      await api.insertRow('Group', gCols, { autoId: true });
      onToast(t('已將此魔物建立為新的 Group 隊形'));
    };

    return (
      <div className="space-y-3 mb-4">
        {/* Quick action bar */}
        <div className="flex flex-wrap items-center gap-2 p-3 rounded-xl bg-slate-900/70 border border-slate-800">
          <span className="text-xs font-semibold text-indigo-400 mr-1">{t('Enemy 快捷工具')}</span>
          <button
            onClick={handleCreateGroup}
            className="px-2.5 py-1 text-xs rounded-lg bg-indigo-500/20 hover:bg-indigo-500/30 text-indigo-300 border border-indigo-500/30"
          >
            {t('至單個 Group')}
          </button>
          <button
            onClick={() => handleXiChong(false)}
            className="px-2.5 py-1 text-xs rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 border border-emerald-500/30"
          >
            {t('複製洗寵代碼')}
          </button>
          <button
            onClick={() => handleXiChong(true)}
            className="px-2.5 py-1 text-xs rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-200 border border-emerald-500/30"
          >
            {t('儲存 XiChong.txt')}
          </button>
          <button
            onClick={async () => {
              const r = await api.syncEnemyBaseNames();
              onToast(t(`已批次同步 ${r.updated} 筆魔物名稱為 EnemyBase 名稱`));
            }}
            className="px-2.5 py-1 text-xs rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/30"
          >
            {t('批次更新為 Base 名字')}
          </button>
          <button
            onClick={() => onCopyGm(`[${config.gmPassword} makepet ${rowId}]`)}
            className="px-2.5 py-1 text-xs rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700"
          >
            {t('GM 製造寵物')}
          </button>
          <button
            onClick={() => onCopyGm(`[${config.gmPassword} petexp 0 999999]`)}
            className="px-2.5 py-1 text-xs rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700"
          >
            {t('GM 設定寵物經驗')}
          </button>
        </div>

        {/* Monster Graphic Card + Stat Simulator + Reverse BP + One-click Drop */}
        <div className="flex flex-col xl:flex-row gap-3">
          <GraphicPreviewCard
            graphicId={activeBaseCols[30] || ''}
            kind="anime"
            label="魔物圖檔"
            gifDir={config.gifDir}
            assetRevision={assetRevision}
            onConfigureGifDir={onOpenSettings}
            onOpenInStudio={onOpenInStudio}
            size="lg"
            monsterInfo={
              activeBaseCols.length >= 16
                ? {
                    raceIndex: Number(activeBaseCols[4]) || 0,
                    totalBP:
                      (Number(activeBaseCols[5]) || 0) +
                      (Number(activeBaseCols[6]) || 0) +
                      (Number(activeBaseCols[7]) || 0) +
                      (Number(activeBaseCols[8]) || 0) +
                      (Number(activeBaseCols[9]) || 0),
                    earth: Number(activeBaseCols[12]) || 0,
                    water: Number(activeBaseCols[13]) || 0,
                    fire: Number(activeBaseCols[14]) || 0,
                    wind: Number(activeBaseCols[15]) || 0,
                  }
                : undefined
            }
          />
          <div className="flex-1 grid grid-cols-1 2xl:grid-cols-2 gap-3">
          <div className="p-3.5 rounded-xl bg-slate-900/70 border border-slate-800 space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="text-xs font-semibold text-sky-400 flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5" />
                {t('能力模擬與檔次反算')}
                {enemyBaseRow && (
                  <button
                    onClick={() => onJumpTable('EnemyBase', baseId)}
                    className="ml-2 text-[11px] text-indigo-300 underline"
                  >
                    Base #{baseId} ({enemyBaseRow.cols[0]})
                  </button>
                )}
              </div>
              <div className="flex items-center gap-2 text-xs">
                <label className="flex items-center gap-1">
                  Lv
                  <input
                    type="number"
                    min={1}
                    max={200}
                    value={simLv}
                    onChange={(e) => setSimLv(Number(e.target.value) || 1)}
                    className="w-14 px-1.5 py-0.5 rounded bg-slate-950 border border-slate-700 text-center tabular-nums"
                  />
                </label>
                <select
                  value={simMode}
                  onChange={(e) => setSimMode(e.target.value as any)}
                  className="px-2 py-0.5 rounded bg-slate-950 border border-slate-700 text-xs"
                >
                  <option value="range">{t('能力範圍')}</option>
                  <option value="full">{t('滿檔能力')}</option>
                  <option value="mid">{t('中值能力(-10檔)')}</option>
                  <option value="sys0">{t('0系(0.45)')}</option>
                  <option value="sys1">{t('1系(0.44)')}</option>
                </select>
                <label className="flex items-center gap-1 cursor-pointer">
                  <input type="checkbox" checked={simIsPet} onChange={(e) => setSimIsPet(e.target.checked)} />
                  {t('寵物')}
                </label>
              </div>
            </div>

            {statSim ? (
              <div className="grid grid-cols-4 sm:grid-cols-7 gap-1.5 text-center text-xs tabular-nums">
                {(
                  [
                    ['生命', statSim.min.hp, statSim.max.hp, 'text-rose-400'],
                    ['魔力', statSim.min.mp, statSim.max.mp, 'text-sky-400'],
                    ['攻擊', statSim.min.atk, statSim.max.atk, 'text-amber-400'],
                    ['防禦', statSim.min.def, statSim.max.def, 'text-emerald-400'],
                    ['敏捷', statSim.min.agi, statSim.max.agi, 'text-violet-400'],
                    ['精神', statSim.min.spr, statSim.max.spr, 'text-cyan-400'],
                    ['回復', statSim.min.rec, statSim.max.rec, 'text-lime-400'],
                  ] as const
                ).map(([lbl, mn, mx, cls]) => (
                  <div key={lbl} className="p-1.5 rounded-lg bg-slate-950/80 border border-slate-800">
                    <div className="text-[10px] text-slate-400">{t(lbl)}</div>
                    <div className={`font-semibold ${cls}`}>{mn === mx ? mn : `${mn}~${mx}`}</div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="text-xs text-slate-500">{t('未找到對應 EnemyBase 基礎檔次')}</div>
            )}

            {/* Reverse BP solver */}
            <div className="pt-2 border-t border-slate-800/80 flex flex-wrap items-center gap-1.5 text-xs">
              <span className="text-slate-400">{t('反算目標')}：</span>
              {(['hp', 'mp', 'atk', 'def', 'agi'] as const).map((k) => (
                <label key={k} className="flex items-center gap-1">
                  <span className="uppercase text-[10px] text-slate-400">{k}</span>
                  <input
                    type="number"
                    value={revTarget[k]}
                    onChange={(e) => setRevTarget((p) => ({ ...p, [k]: Number(e.target.value) || 0 }))}
                    className="w-14 px-1 py-0.5 rounded bg-slate-950 border border-slate-700 tabular-nums"
                  />
                </label>
              ))}
              <button
                onClick={handleReverseBP}
                className="ml-auto px-2.5 py-1 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 text-sky-300 border border-sky-500/30"
              >
                {t('反算檔次並寫入 Base')}
              </button>
            </div>
          </div>

          {/* One-click Drop & Steal */}
          <div className="p-3.5 rounded-xl bg-slate-900/70 border border-slate-800 space-y-2.5">
            <div className="text-xs font-semibold text-amber-400 flex items-center gap-1.5">
              <Wand2 className="w-3.5 h-3.5" />
              {t('一鍵設定掉落與偷竊道具')}
            </div>
            <div className="flex flex-wrap gap-3 text-xs text-slate-300">
              {(
                [
                  ['magicStone', '自動魔石(按等級)'],
                  ['card', '圖鑑卡'],
                  ['sealCard', '偷竊封印卡(自動等級)'],
                  ['shard', '水晶碎片'],
                  ['overwrite', '覆蓋原掉落/偷竊'],
                ] as const
              ).map(([k, lbl]) => (
                <label key={k} className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={dropOpts[k]}
                    onChange={(e) => setDropOpts((p) => ({ ...p, [k]: e.target.checked }))}
                  />
                  {t(lbl)}
                </label>
              ))}
            </div>
            <div className="flex flex-wrap gap-2 pt-1">
              <button
                onClick={handleOneClickDrops}
                className="px-3 py-1.5 text-xs rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/30 font-medium"
              >
                {t('一鍵套用設定')}
              </button>
              <button
                onClick={() => {
                  const next = [...cols];
                  for (let i = 13; i < 33; i++) next[i] = '';
                  onUpdateCols(next);
                  onToast(t('已清空全部掉落槽位'));
                }}
                className="px-2.5 py-1.5 text-xs rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/30"
              >
                {t('掉落全清')}
              </button>
              <button
                onClick={() => {
                  const next = [...cols];
                  for (let i = 33; i < 43; i++) next[i] = '';
                  onUpdateCols(next);
                  onToast(t('已清空全部偷竊槽位'));
                }}
                className="px-2.5 py-1.5 text-xs rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/30"
              >
                {t('偷竊全清')}
              </button>
            </div>
          </div>
          </div>
        </div>
      </div>
    );
  }

  if (tableKey === 'EnemyBase') {
    const setElem = (e: number, w: number, f: number, wi: number) => {
      const next = [...cols];
      next[12] = String(e);
      next[13] = String(w);
      next[14] = String(f);
      next[15] = String(wi);
      onUpdateCols(next);
    };
    const setResAll = (v: string) => {
      const next = [...cols];
      for (let i = 16; i <= 21; i++) next[i] = v;
      onUpdateCols(next);
    };
    const stepBaseGfx = (delta: number) => {
      const next = [...cols];
      while (next.length <= 30) next.push('');
      next[30] = String(Math.max(1, (Number(next[30]) || 101000) + delta));
      onUpdateCols(next);
    };
    return (
      <div className="flex flex-col lg:flex-row gap-3 mb-4">
        <GraphicPreviewCard
          graphicId={cols[30] || ''}
          kind="anime"
          label="圖檔"
          gifDir={config.gifDir}
          assetRevision={assetRevision}
          onStepGraphic={stepBaseGfx}
          onConfigureGifDir={onOpenSettings}
          onOpenInStudio={onOpenInStudio}
          size="lg"
          monsterInfo={{
            raceIndex: Number(cols[4]) || 0,
            totalBP:
              (Number(cols[5]) || 0) +
              (Number(cols[6]) || 0) +
              (Number(cols[7]) || 0) +
              (Number(cols[8]) || 0) +
              (Number(cols[9]) || 0),
            earth: Number(cols[12]) || 0,
            water: Number(cols[13]) || 0,
            fire: Number(cols[14]) || 0,
            wind: Number(cols[15]) || 0,
          }}
        />
        <div className="flex-1 p-3.5 rounded-xl bg-slate-900/70 border border-slate-800 space-y-2.5">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="font-semibold text-indigo-400">{t('EnemyBase 快捷工具')}</span>
          <button onClick={() => setElem(50, 50, 0, 0)} className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700">
            {t('地50水50')}
          </button>
          <button onClick={() => setElem(0, 50, 50, 0)} className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700">
            {t('水50火50')}
          </button>
          <button onClick={() => setElem(0, 0, 50, 50)} className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700">
            {t('火50風50')}
          </button>
          <button onClick={() => setElem(30, 0, 0, 70)} className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700">
            {t('地30風70')}
          </button>
          <button onClick={() => setResAll('100')} className="px-2 py-1 rounded bg-emerald-500/20 text-emerald-300">
            {t('六抗全 100')}
          </button>
          <button onClick={() => setResAll('0')} className="px-2 py-1 rounded bg-rose-500/20 text-rose-300">
            {t('六抗全 0')}
          </button>
          <button
            onClick={async () => {
              const eCols = Array(48).fill('');
              eCols[0] = cols[0] || '';
              eCols[1] = 'at:10;1;1|gu:1|es:1|wa:0;0;0;0;0;0;0;';
              eCols[3] = rowId;
              eCols[4] = '1';
              eCols[5] = '1';
              await api.insertRow('Enemy', eCols, { autoId: true });
              onToast(t(`已依據 Base #${rowId} 新建 Enemy 記錄`));
            }}
            className="px-2.5 py-1 rounded bg-indigo-500/20 text-indigo-300 border border-indigo-500/30"
          >
            {t('新建 Enemy')}
          </button>
          <button
            onClick={() => onCopyGm(`[${config.gmPassword} setalbum ${cols[33] || rowId} 1]`)}
            className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700"
          >
            {t('GM 登錄魔物圖鑑')}
          </button>
          <button
            onClick={() => onCopyGm(`[${config.gmPassword} metamo ${cols[30] || ''}]`)}
            className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700"
          >
            {t('GM 變身此形象')}
          </button>
        </div>
        {statSim && (
          <div className="flex flex-wrap items-center gap-3 text-xs pt-1 border-t border-slate-800">
            <span className="text-slate-400">
              {t('總檔次')} <strong className="text-amber-300">{statSim.totalBP}</strong> ·{' '}
              {t(RACES[Number(cols[4]) || 0] || '未知種族')}
            </span>
            <label className="flex items-center gap-1">
              Lv
              <input
                type="number"
                min={1}
                max={200}
                value={simLv}
                onChange={(e) => setSimLv(Number(e.target.value) || 1)}
                className="w-14 px-1.5 py-0.5 rounded bg-slate-950 border border-slate-700 tabular-nums"
              />
            </label>
            <span className="tabular-nums text-slate-300">
              HP {statSim.min.hp}~{statSim.max.hp} · MP {statSim.min.mp}~{statSim.max.mp} · ATK {statSim.min.atk}~
              {statSim.max.atk} · DEF {statSim.min.def}~{statSim.max.def} · AGI {statSim.min.agi}~{statSim.max.agi}
            </span>
          </div>
        )}
        </div>
      </div>
    );
  }

  if (tableKey === 'EnemyAI') {
    // 10 active AI slots: conds 1..10, targets 11..20, techs 21..30, weights 31..40
    const slots = Array.from({ length: 10 }, (_, i) => ({
      i,
      cond: cols[1 + i] || '',
      target: cols[11 + i] || '',
      tech: cols[21 + i] || '',
      weight: Number(cols[31 + i]) || 0,
    }));
    const totalW = slots.reduce((a, b) => a + (b.tech ? b.weight : 0), 0);

    const handleEqualize = () => {
      const next = [...cols];
      while (next.length < 41) next.push('');
      const activeIdxs = slots.filter((s) => s.tech.trim()).map((s) => s.i);
      if (activeIdxs.length === 0) return;
      const each = Math.floor(100 / activeIdxs.length);
      activeIdxs.forEach((idx, k) => {
        next[31 + idx] = String(k === 0 ? 100 - each * (activeIdxs.length - 1) : each);
      });
      onUpdateCols(next);
      onToast(t('已均分所有啟用技能槽位的觸發機率'));
    };

    const handleRoll = () => {
      const active = slots.filter((s) => s.tech.trim() && s.weight > 0);
      if (active.length === 0) {
        setAiRollResult(t('沒有啟用的技能槽位'));
        return;
      }
      const sum = active.reduce((a, b) => a + b.weight, 0);
      let r = Math.random() * sum;
      for (const s of active) {
        r -= s.weight;
        if (r <= 0) {
          setAiRollResult(
            t(`🎲 觸發槽位 #${s.i + 1}：技能 Tech=${s.tech}（權重 ${s.weight}/${sum} = ${((s.weight / sum) * 100).toFixed(1)}%）`)
          );
          return;
        }
      }
    };

    return (
      <div className="p-3.5 rounded-xl bg-slate-900/70 border border-slate-800 mb-4 space-y-2.5">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="font-semibold text-violet-400">{t('EnemyAI 權重與觸發面板')}</span>
          <span className="text-slate-400 tabular-nums">
            {t('總權重')}: <strong className="text-slate-100">{totalW}</strong>
          </span>
          <button onClick={handleEqualize} className="px-2.5 py-1 rounded bg-indigo-500/20 text-indigo-300">
            {t('均分機率')}
          </button>
          <button onClick={handleRoll} className="px-2.5 py-1 rounded bg-emerald-500/20 text-emerald-300 flex items-center gap-1">
            <Dices className="w-3.5 h-3.5" /> {t('試試手氣')}
          </button>
          <button
            onClick={() => onCopyGm(`[${config.gmPassword} resetenemyai]`)}
            className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700"
          >
            {t('GM 重置 EnemyAI')}
          </button>
          {aiRollResult && <span className="text-emerald-300 ml-2">{aiRollResult}</span>}
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
          {slots.map((s) => {
            const pct = totalW > 0 && s.tech ? ((s.weight / totalW) * 100).toFixed(1) : '0.0';
            return (
              <div
                key={s.i}
                className="flex flex-wrap items-center gap-1.5 p-2 rounded-lg bg-slate-950/70 border border-slate-800 text-xs"
              >
                <span className="w-6 text-slate-500 font-mono">#{s.i + 1}</span>
                <select
                  value={s.cond}
                  onChange={(e) => {
                    const next = [...cols];
                    while (next.length < 41) next.push('');
                    next[1 + s.i] = e.target.value;
                    onUpdateCols(next);
                  }}
                  className="w-32 px-1 py-0.5 rounded bg-slate-900 border border-slate-700 text-[11px]"
                >
                  <option value="">{t('條件')}</option>
                  {AI_CONDITIONS.map((c) => {
                    const code = c.split(':')[0];
                    return (
                      <option key={code} value={code}>
                        {t(c)}
                      </option>
                    );
                  })}
                </select>
                <select
                  value={s.target}
                  onChange={(e) => {
                    const next = [...cols];
                    while (next.length < 41) next.push('');
                    next[11 + s.i] = e.target.value;
                    onUpdateCols(next);
                  }}
                  className="w-28 px-1 py-0.5 rounded bg-slate-900 border border-slate-700 text-[11px]"
                >
                  <option value="">{t('範圍')}</option>
                  {AI_TARGETS.map((c) => {
                    const code = c.split(':')[0];
                    return (
                      <option key={code} value={code}>
                        {t(c)}
                      </option>
                    );
                  })}
                </select>
                <input
                  placeholder="TechID"
                  value={s.tech}
                  onChange={(e) => {
                    const next = [...cols];
                    while (next.length < 41) next.push('');
                    next[21 + s.i] = e.target.value;
                    onUpdateCols(next);
                  }}
                  className="w-20 px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 tabular-nums"
                />
                <input
                  type="number"
                  placeholder="權重"
                  value={cols[31 + s.i] || ''}
                  onChange={(e) => {
                    const next = [...cols];
                    while (next.length < 41) next.push('');
                    next[31 + s.i] = e.target.value;
                    onUpdateCols(next);
                  }}
                  className="w-14 px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 tabular-nums"
                />
                <span className="text-[11px] text-sky-400 tabular-nums ml-auto">{pct}%</span>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  if (tableKey === 'Npc') {
    const paramsStr = (cols[24] || '').trim();
    const scriptMatch = paramsStr.match(/([\w\-]+\.txt)/i);
    const scriptFile = scriptMatch ? scriptMatch[1] : null;

    const handleExtractQuest = async () => {
      setLoadingQuest(true);
      try {
        const res = await api.extractQuestChain(lineIndex);
        setQuestData(res);
      } catch (e: any) {
        onToast(e.message);
      } finally {
        setLoadingQuest(false);
      }
    };

    const insertNpcTemplate = async (kind: 'warp' | 'script' | 'boss') => {
      const nCols = Array(25).fill('0');
      if (kind === 'warp') {
        nCols[0] = 'Warp';
        nCols[1] = '傳送石';
        nCols[24] = '0|1000|100|100|3||0|0|';
      } else if (kind === 'script') {
        nCols[0] = 'Event';
        nCols[1] = '事件NPC';
        nCols[24] = 'new_event.txt';
      } else {
        nCols[0] = 'StandEnemy';
        nCols[1] = '地圖BOSS';
        nCols[24] = '1|0|0|0';
      }
      nCols[8] = '1000';
      nCols[9] = '100';
      nCols[10] = '100';
      await api.insertRow('Npc', nCols, { autoId: true });
      onToast(t(`已建立 ${nCols[1]} 模板記錄`));
    };

    const stepNpcGfx = (delta: number) => {
      const next = [...cols];
      while (next.length <= 20) next.push('');
      next[20] = String(Math.max(1, (Number(next[20]) || 100000) + delta));
      onUpdateCols(next);
    };

    return (
      <div className="flex flex-col lg:flex-row gap-3 mb-4">
        <GraphicPreviewCard
          graphicId={cols[20] || ''}
          kind="anime"
          label="NPC圖檔"
          gifDir={config.gifDir}
          assetRevision={assetRevision}
          onStepGraphic={stepNpcGfx}
          onConfigureGifDir={onOpenSettings}
          onOpenInStudio={onOpenInStudio}
          size="md"
        />
        <div className="flex-1 p-3.5 rounded-xl bg-slate-900/70 border border-slate-800 space-y-2.5">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="font-semibold text-emerald-400">{t('NPC 專用工具')}</span>
          <select
            value={cols[17] || '0'}
            onChange={(e) => {
              const next = [...cols];
              next[17] = e.target.value;
              onUpdateCols(next);
            }}
            className="px-2 py-1 rounded bg-slate-950 border border-slate-700"
          >
            {NPC_DIRECTIONS.map((d, idx) => (
              <option key={idx} value={String(idx)}>
                {t('朝向')} {d}
              </option>
            ))}
          </select>
          {scriptFile && (
            <button
              onClick={() => onOpenScript(scriptFile)}
              className="px-2.5 py-1 rounded bg-indigo-500/20 hover:bg-indigo-500/30 text-indigo-300 border border-indigo-500/30 flex items-center gap-1"
            >
              <FileCode2 className="w-3.5 h-3.5" /> {t('編輯腳本')}: {scriptFile}
            </button>
          )}
          <button
            onClick={handleExtractQuest}
            disabled={loadingQuest}
            className="px-2.5 py-1 rounded bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/30 flex items-center gap-1"
          >
            <GitBranch className="w-3.5 h-3.5" /> {t('任務提取')}
          </button>
          <button
            onClick={() => insertNpcTemplate('warp')}
            className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700"
          >
            {t('+ 模板[傳送石]')}
          </button>
          <button
            onClick={() => insertNpcTemplate('script')}
            className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700"
          >
            {t('+ 模板[帶腳本]')}
          </button>
          <button
            onClick={() => insertNpcTemplate('boss')}
            className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700"
          >
            {t('+ 模板[地圖Boss]')}
          </button>
          <button
            onClick={() => onCopyGm(`[${config.gmPassword} warp ${cols[8] || 1000} ${cols[9] || 0} ${cols[10] || 0}]`)}
            className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700"
          >
            {t('GM 傳送至此 NPC')}
          </button>
          {onOpenStudioMap && cols[8] && (
            <button
              onClick={() => onOpenStudioMap('', Number(cols[8]))}
              className="px-2.5 py-1 rounded bg-sky-500/20 hover:bg-sky-500/30 text-sky-300 border border-sky-500/30"
            >
              {t(`在地圖編輯器開啟 Map #${cols[8]}`)}
            </button>
          )}
        </div>

        {questData && (
          <div className="p-3 rounded-lg bg-slate-950/90 border border-amber-500/30 text-xs space-y-2">
            <div className="font-semibold text-amber-300">
              {t('任務鏈解析結果')} — {questData.npc.name} ({questData.scriptFile || t('無獨立腳本')})
            </div>
            <div className="grid grid-cols-1 md:grid-cols-4 gap-2">
              <div>
                <div className="text-slate-400 mb-1">{t('關聯標旗')} ({questData.flags.length})</div>
                <div className="flex flex-wrap gap-1">
                  {questData.flags.map((f: string) => (
                    <span key={f} className="px-1.5 py-0.5 rounded bg-violet-500/20 text-violet-300">
                      {f}
                    </span>
                  ))}
                </div>
              </div>
              <div>
                <div className="text-slate-400 mb-1">{t('關聯道具')} ({questData.items.length})</div>
                <div className="space-y-0.5 max-h-24 overflow-y-auto">
                  {questData.items.map((it: any) => (
                    <button
                      key={it.id}
                      onClick={() => onJumpTable('ItemSet', it.id)}
                      className="block text-left text-sky-300 hover:underline"
                    >
                      #{it.id} {it.name}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <div className="text-slate-400 mb-1">{t('關聯魔物')} ({questData.enemies.length})</div>
                <div className="space-y-0.5 max-h-24 overflow-y-auto">
                  {questData.enemies.map((en: any) => (
                    <button
                      key={en.id}
                      onClick={() => onJumpTable('Enemy', en.id)}
                      className="block text-left text-rose-300 hover:underline"
                    >
                      #{en.id} {en.name}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <div className="text-slate-400 mb-1">{t('關聯地圖')} ({questData.maps.length})</div>
                <div className="flex flex-wrap gap-1">
                  {questData.maps.map((m: string) => (
                    <span key={m} className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300">
                      Map {m}
                    </span>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}
        </div>
      </div>
    );
  }

  if (tableKey === 'ItemSet') {
    const flags: Array<[number, string]> = [
      [18, '可雙擊使用'],
      [19, '雙手裝備'],
      [20, '登出/登回城消失'],
      [21, '丟地消失'],
      [22, '可交易/寵郵'],
      [24, '普通寶箱可得'],
      [25, '黑白寶箱可得'],
      [26, '可生產合成'],
    ];

    const copyMissionEdit = async () => {
      const summary = `#工具箱生成ItemSet# ${rowId} ${cols[1] || cols[0]} Lv.${cols[23] || 1} 圖檔:${cols[12] || 0}`;
      await navigator.clipboard.writeText(summary);
      onToast(t('已複製 MissionEdit 道具資訊'));
    };

    const stepItemGfx = (delta: number) => {
      const next = [...cols];
      while (next.length <= 12) next.push('');
      next[12] = String(Math.max(1, (Number(next[12]) || 20000) + delta));
      onUpdateCols(next);
    };

    return (
      <div className="flex flex-col lg:flex-row gap-3 mb-4">
        <GraphicPreviewCard
          graphicId={cols[12] || ''}
          kind="item"
          label="道具圖檔"
          gifDir={config.gifDir}
          assetRevision={assetRevision}
          onStepGraphic={stepItemGfx}
          onConfigureGifDir={onOpenSettings}
          onOpenInStudio={onOpenInStudio}
          size="md"
        />
        <div className="flex-1 p-3.5 rounded-xl bg-slate-900/70 border border-slate-800 space-y-2.5">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="font-semibold text-amber-400">{t('ItemSet 道具工具')}</span>
          <button
            onClick={() => onCopyGm(`[${config.gmPassword} additem ${rowId}]`)}
            className="px-2.5 py-1 rounded bg-indigo-500/20 text-indigo-300"
          >
            {t('GM 製造道具')}
          </button>
          <button
            onClick={() => onCopyGm(`[${config.gmPassword} additemmax ${rowId}]`)}
            className="px-2.5 py-1 rounded bg-indigo-500/15 text-indigo-200"
          >
            {t('GM 製造一組道具')}
          </button>
          <button onClick={copyMissionEdit} className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700">
            {t('生成 MissionEdit 資訊')}
          </button>
          <button
            onClick={() => {
              navigator.clipboard.writeText(rowId);
              onToast(t(`已複製道具編號 ${rowId}，可於 Enemy / 配方 / 採集區貼上使用`));
            }}
            className="px-2.5 py-1 rounded bg-emerald-500/20 text-emerald-300"
          >
            {t('傳遞編號')} ({rowId})
          </button>
        </div>
        <div className="flex flex-wrap gap-3 text-xs text-slate-300">
          {flags.map(([idx, lbl]) => (
            <label key={idx} className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={cols[idx] === '1'}
                onChange={(e) => {
                  const next = [...cols];
                  while (next.length <= idx) next.push('');
                  next[idx] = e.target.checked ? '1' : '0';
                  onUpdateCols(next);
                }}
              />
              {t(lbl)}
            </label>
          ))}
        </div>
        </div>
      </div>
    );
  }

  if (tableKey === 'ToBossNpc') {
    const stepBossGfx = (delta: number) => {
      const next = [...cols];
      while (next.length <= 1) next.push('');
      next[1] = String(Math.max(1, (Number(next[1]) || 100000) + delta));
      onUpdateCols(next);
    };
    return (
      <div className="flex gap-3 mb-4">
        <GraphicPreviewCard
          graphicId={cols[1] || ''}
          kind="anime"
          label="NPC圖檔"
          gifDir={config.gifDir}
          onStepGraphic={stepBossGfx}
          onConfigureGifDir={onOpenSettings}
          size="md"
        />
      </div>
    );
  }

  if (tableKey === 'Tech') {
    const techType = (cols[1] || '').trim();
    const paramStr = (cols[2] || '').trim();
    const paramDict = techConf[techType] || techConf['TECH_Parameter'] || {};
    const pairs = paramStr
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((item) => {
        const [k, v] = item.split(':');
        return { key: (k || '').trim(), val: (v || '').trim() };
      });

    const updatePair = (idx: number, nextVal: string) => {
      const updated = pairs.map((p, i) => (i === idx ? { ...p, val: nextVal } : p));
      const next = [...cols];
      next[2] = updated.map((p) => `${p.key}:${p.val}`).join(',') + (updated.length ? ',' : '');
      onUpdateCols(next);
    };

    return (
      <div className="p-3.5 rounded-xl bg-slate-900/70 border border-slate-800 mb-4 space-y-2">
        <div className="text-xs font-semibold text-cyan-400">
          {t('Tech 技能參數解析')} — <span className="font-mono text-slate-300">{techType || '(未定義)'}</span>
        </div>
        <div className="flex flex-wrap gap-2">
          {pairs.map((p, i) => (
            <div
              key={`${p.key}-${i}`}
              className="flex items-center gap-1.5 px-2 py-1 rounded-lg bg-slate-950 border border-slate-800 text-xs"
            >
              <span className="font-mono text-cyan-300">{p.key}</span>
              {paramDict[p.key] && <span className="text-slate-400">({t(paramDict[p.key])})</span>}
              <input
                value={p.val}
                onChange={(e) => updatePair(i, e.target.value)}
                className="w-16 px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 tabular-nums"
              />
            </div>
          ))}
          {pairs.length === 0 && <span className="text-xs text-slate-500">{t('此 Tech 無額外鍵值參數')}</span>}
        </div>
      </div>
    );
  }

  if (tableKey === 'Group') {
    return (
      <GroupFormationPanel
        cols={cols}
        rowId={rowId}
        config={config}
        assetRevision={assetRevision}
        onUpdateCols={onUpdateCols}
        onCopyGm={onCopyGm}
        onJumpTable={onJumpTable}
        onOpenInStudio={onOpenInStudio}
        onToast={onToast}
      />
    );
  }

  if (tableKey === 'Encount') {
    const genRandom777 = () => {
      const x = Math.floor(Math.random() * 80) + 10;
      const y = Math.floor(Math.random() * 80) + 10;
      const next = [...cols];
      while (next.length < 10) next.push('');
      next[3] = '777';
      next[4] = String(x);
      next[5] = String(y);
      next[6] = String(x);
      next[7] = String(y);
      onUpdateCols(next);
      onToast(t(`已於 777 地圖隨機產生遇敵座標 (${x}, ${y})`));
    };
    return (
      <div className="flex flex-wrap items-center gap-2 p-3 rounded-xl bg-slate-900/70 border border-slate-800 mb-4 text-xs">
        <span className="font-semibold text-indigo-400">{t('EnCount 快捷工具')}</span>
        <button onClick={genRandom777} className="px-2.5 py-1 rounded bg-emerald-500/20 text-emerald-300">
          {t('在 777 地圖隨機產生遇敵點')}
        </button>
        <button
          onClick={() => onCopyGm(`[${config.gmPassword} warp ${cols[3] || 777} ${cols[4] || 0} ${cols[5] || 0}]`)}
          className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700"
        >
          {t('GM 傳送到遇敵座標')}
        </button>
        {onOpenStudioMap && cols[3] && (
          <button
            onClick={() => onOpenStudioMap('', Number(cols[3]))}
            className="px-2.5 py-1 rounded bg-sky-500/20 hover:bg-sky-500/30 text-sky-300 border border-sky-500/30"
          >
            {t(`在地圖編輯器開啟 Map #${cols[3]}`)}
          </button>
        )}
      </div>
    );
  }

  if (tableKey === 'Skill' || tableKey === 'Jobs' || tableKey === 'ItemRecipe') {
    return (
      <div className="flex flex-wrap items-center gap-2 p-3 rounded-xl bg-slate-900/70 border border-slate-800 mb-4 text-xs">
        <span className="font-semibold text-indigo-400">{t(`${tableKey} GM 快捷指令`)}</span>
        {tableKey === 'Skill' && (
          <>
            <button
              onClick={() => onCopyGm(`[${config.gmPassword} setskill 0 ${rowId}]`)}
              className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700"
            >
              {t('GM 設定人物技能')}
            </button>
            <button
              onClick={() => onCopyGm(`[${config.gmPassword} setskillslot ${config.maxSkillLevel}]`)}
              className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700"
            >
              {t('GM 設定技能欄數量')}
            </button>
          </>
        )}
        {tableKey === 'Jobs' && (
          <>
            <button
              onClick={() => onCopyGm(`[${config.gmPassword} setjob ${rowId}]`)}
              className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700"
            >
              {t('GM 設定職業')}
            </button>
            <button
              onClick={() => onCopyGm(`[${config.gmPassword} setendflg 93]`)}
              className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700"
            >
              {t('GM 設定晉級標旗 (93/92/91/90)')}
            </button>
          </>
        )}
        {tableKey === 'ItemRecipe' && (
          <button
            onClick={() => onCopyGm(`[${config.gmPassword} addrecipeitem ${rowId}]`)}
            className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700"
          >
            {t('GM 獲取當前配方材料')}
          </button>
        )}
      </div>
    );
  }

  if (tableKey === 'Msg') {
    const rawMsg = cols[1] || '';
    const previewText = rawMsg.replace(/\\n/g, '\n').replace(/@n/g, '『勇者』').replace(/@c/g, '');
    const insertToken = (tok: string) => {
      const next = [...cols];
      next[1] = (next[1] || '') + tok;
      onUpdateCols(next);
    };
    return (
      <div className="p-3.5 rounded-xl bg-slate-900/70 border border-slate-800 mb-4 space-y-2.5">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="font-semibold text-amber-400">{t('魔力對話框即時預覽')}</span>
          <button onClick={() => insertToken('@n')} className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700">
            + @n ({t('玩家名')})
          </button>
          <button onClick={() => insertToken('@c')} className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700">
            + @c ({t('置中')})
          </button>
          <button onClick={() => insertToken('\\n')} className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700">
            + \n ({t('換行')})
          </button>
          <button onClick={() => insertToken('　')} className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700">
            + {t('全形空格')}
          </button>
        </div>
        <div className="max-w-lg p-4 rounded-xl bg-[#1a2744] border-2 border-[#7b9cd6] shadow-inner text-[#f1f5f9] text-sm whitespace-pre-wrap leading-relaxed font-medium">
          {previewText || <span className="text-slate-400 italic">{t('（空對話內容）')}</span>}
        </div>
      </div>
    );
  }

  if (tableKey === 'ToBossNpc') {
    const stepBossGfx = (delta: number) => {
      const next = [...cols];
      while (next.length <= 1) next.push('');
      next[1] = String(Math.max(1, (Number(next[1]) || 100000) + delta));
      onUpdateCols(next);
    };
    return (
      <div className="flex flex-col lg:flex-row gap-3 mb-4">
        <GraphicPreviewCard
          graphicId={cols[1] || ''}
          kind="anime"
          label="Boss NPC圖檔"
          gifDir={config.gifDir}
          assetRevision={assetRevision}
          onStepGraphic={stepBossGfx}
          onConfigureGifDir={onOpenSettings}
          onOpenInStudio={onOpenInStudio}
          size="md"
        />
        <div className="flex-1 p-3.5 rounded-xl bg-slate-900/70 border border-slate-800 flex items-center text-xs text-slate-300">
          {t('迷宮交換 NPC 外觀預覽 — 可直接點擊左側按鈕跳轉至 CG Asset Studio 編輯動畫圖檔')}
        </div>
      </div>
    );
  }

  return null;
};
