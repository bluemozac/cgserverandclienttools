import React, { useEffect, useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, ExternalLink, ImageOff, Palette, Sparkles, X } from 'lucide-react';
import { api, type AppConfig } from '../api';
import { useI18n } from '../i18n';

interface ResolvedEnemy {
  enemyId: string;
  name: string;
  baseId: string;
  baseName: string;
  minLv: string;
  maxLv: string;
  graphicId: string;
}

interface Props {
  cols: string[];
  rowId: string;
  config: AppConfig;
  assetRevision?: number;
  onUpdateCols: (next: string[]) => void;
  onCopyGm: (cmd: string) => void;
  onJumpTable: (tableKey: string, id?: string) => void;
  onOpenInStudio?: (kind: 'anime' | 'tile', id: string) => void;
  onToast: (msg: string) => void;
}

// CrossGate standard 2-row x 5-column enemy battle formation layout (matches DaTaTools.exe Group window)
const BACK_ROW_POS = [4, 2, 0, 1, 3];
const FRONT_ROW_POS = [9, 7, 5, 6, 8];

export const GroupFormationPanel: React.FC<Props> = ({
  cols,
  rowId,
  config,
  assetRevision = 0,
  onUpdateCols,
  onCopyGm,
  onJumpTable,
  onOpenInStudio,
  onToast,
}) => {
  const { t } = useI18n();
  const [resolved, setResolved] = useState<Record<string, ResolvedEnemy>>({});
  const [imgErrors, setImgErrors] = useState<Record<string, boolean>>({});

  // Extract 10 Enemy IDs from cols[5..14]
  const enemyIds = useMemo(
    () => Array.from({ length: 10 }, (_, i) => (cols[5 + i] ?? '').trim()),
    [cols]
  );

  // Parse formation string cols[1] (e.g. "0,1,2,3,4,5,6,7,8,9") -> slot i occupies position posArr[i]
  const slotPositions = useMemo(() => {
    const raw = (cols[1] ?? '').trim();
    const parts = raw ? raw.split(',').map((s) => s.trim()) : [];
    return Array.from({ length: 10 }, (_, i) => {
      const p = parts[i] !== undefined && parts[i] !== '' ? parseInt(parts[i], 10) : i;
      return !Number.isNaN(p) && p >= 0 && p <= 9 ? p : i;
    });
  }, [cols]);

  // Resolve all 10 Enemy IDs in a single batch call
  const idsKey = enemyIds.join(',');
  useEffect(() => {
    const nonEmpty = enemyIds.filter((id) => id && id !== '0' && id !== '-1');
    if (nonEmpty.length === 0) {
      setResolved({});
      return;
    }
    let cancelled = false;
    api
      .resolveEnemyBatch(nonEmpty)
      .then((res) => {
        if (!cancelled) {
          setResolved(res.enemies || {});
          setImgErrors({});
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [idsKey]);

  useEffect(() => {
    setImgErrors({});
  }, [assetRevision]);

  // Map battle position (0..9) -> slot info(s) placed at that position
  const posToSlot = useMemo(() => {
    const map = new Map<number, { slotIndex: number; enemyId: string; info?: ResolvedEnemy }>();
    for (let i = 0; i < 10; i++) {
      const eid = enemyIds[i];
      if (!eid || eid === '0' || eid === '-1') continue;
      const pos = slotPositions[i];
      if (!map.has(pos)) {
        map.set(pos, { slotIndex: i, enemyId: eid, info: resolved[eid] });
      }
    }
    return map;
  }, [enemyIds, slotPositions, resolved]);

  const updatePositionForSlot = (slotIdx: number, newPos: number) => {
    const nextPositions = [...slotPositions];
    nextPositions[slotIdx] = newPos;
    const next = [...cols];
    while (next.length < 35) next.push('');
    next[1] = nextPositions.join(',');
    onUpdateCols(next);
  };

  const swapSlots = (a: number, b: number) => {
    if (a < 0 || a > 9 || b < 0 || b > 9) return;
    const next = [...cols];
    while (next.length < 35) next.push('');
    for (const base of [5, 15, 25]) {
      const tmp = next[base + a];
      next[base + a] = next[base + b];
      next[base + b] = tmp;
    }
    onUpdateCols(next);
  };

  const clearSlot = (i: number) => {
    const next = [...cols];
    while (next.length < 35) next.push('');
    next[5 + i] = '0';
    next[15 + i] = '0';
    next[25 + i] = '0';
    onUpdateCols(next);
  };

  const handleCreateEncount = async () => {
    const enc = Array(34).fill('');
    enc[0] = '0';
    enc[2] = '0';
    enc[3] = '777';
    enc[4] = '10';
    enc[5] = '10';
    enc[6] = '10';
    enc[7] = '10';
    enc[8] = '1';
    enc[9] = '1';
    enc[10] = '10';
    enc[11] = '10';
    enc[14] = rowId;
    enc[24] = '10';
    await api.insertRow('Encount', enc, { autoId: true });
    onToast(t(`已將 Group #${rowId} 建立為新的 EnCount 遇敵設定`));
  };

  const renderPositionCard = (pos: number) => {
    const entry = posToSlot.get(pos);
    const gfxId = entry?.info?.graphicId || '';
    const hasGfx = Boolean(gfxId && gfxId !== '0' && !imgErrors[gfxId]);

    return (
      <div
        key={pos}
        onClick={() => {
          if (entry) onJumpTable('Enemy', entry.enemyId);
        }}
        className={`rounded-xl border flex flex-col items-center p-2 transition-all ${
          entry
            ? 'bg-slate-900/90 border-slate-700 hover:border-indigo-400 cursor-pointer'
            : 'bg-slate-950/60 border-slate-800/70 opacity-65'
        }`}
      >
        <div className="w-full flex items-center justify-between text-[11px] mb-1">
          <span className="font-mono text-slate-400">
            {t('位置')}[{pos}]
          </span>
          {entry && (
            <div className="flex items-center gap-1">
              <span className="text-[10px] font-mono text-indigo-300">#{entry.enemyId}</span>
              {gfxId && gfxId !== '0' && onOpenInStudio && (
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenInStudio('anime', gfxId);
                  }}
                  title={t(`在 Studio 編輯動畫 #${gfxId}`)}
                  className="p-0.5 rounded bg-sky-500/20 hover:bg-sky-500/35 text-sky-300"
                >
                  <Palette className="w-2.5 h-2.5" />
                </button>
              )}
            </div>
          )}
        </div>

        <div
          className="w-full h-24 rounded-lg border border-slate-700/80 flex items-center justify-center overflow-hidden"
          style={{
            backgroundColor: entry ? '#f1f5f9' : '#0f172a',
            backgroundImage: entry
              ? 'linear-gradient(45deg, #e2e8f0 25%, transparent 25%), linear-gradient(-45deg, #e2e8f0 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #e2e8f0 75%), linear-gradient(-45deg, transparent 75%, #e2e8f0 75%)'
              : undefined,
            backgroundSize: '12px 12px',
            backgroundPosition: '0 0, 0 6px, 6px -6px, -6px 0',
          }}
        >
          {entry ? (
            hasGfx ? (
              <img
                src={`/api/graphics/${encodeURIComponent(gfxId)}?kind=anime&rev=${assetRevision}&d=${encodeURIComponent(config.gifDir)}`}
                alt={entry.info?.name || entry.enemyId}
                onError={() => setImgErrors((p) => ({ ...p, [gfxId]: true }))}
                className="max-w-[90%] max-h-[90%] object-contain"
                style={{ imageRendering: 'pixelated' }}
              />
            ) : (
              <div className="flex flex-col items-center text-[10px] text-slate-500">
                <ImageOff className="w-4 h-4 mb-0.5" />
                <span>{gfxId ? `#${gfxId}` : t('無圖檔')}</span>
              </div>
            )
          ) : (
            <span className="text-[11px] text-slate-600">{t('空位')}</span>
          )}
        </div>

        <div className="mt-1.5 text-center w-full leading-tight">
          {entry ? (
            <>
              <div className="text-xs font-medium text-pink-300 truncate">
                {entry.info?.name || `Enemy #${entry.enemyId}`}
              </div>
              <div className="text-[10px] font-mono text-rose-400">
                Lv: {entry.info?.minLv || '?'}-{entry.info?.maxLv || '?'}
              </div>
            </>
          ) : (
            <div className="text-[10px] text-slate-600 py-1">—</div>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-3 mb-4">
      {/* Top Toolbar */}
      <div className="flex flex-wrap items-center gap-2 p-3 rounded-xl bg-slate-900/70 border border-slate-800 text-xs">
        <span className="font-semibold text-indigo-400 flex items-center gap-1.5">
          <Sparkles className="w-3.5 h-3.5" /> {t('Group 戰鬥隊形視覺預覽')}
        </span>
        <div className="flex items-center gap-1.5 ml-2">
          <span className="text-slate-400">{t('隊形')}：</span>
          <input
            value={cols[1] ?? ''}
            onChange={(e) => {
              const next = [...cols];
              while (next.length < 35) next.push('');
              next[1] = e.target.value;
              onUpdateCols(next);
            }}
            placeholder="0,1,2,3,4,5,6,7,8,9"
            className="w-44 px-2 py-1 rounded bg-slate-950 border border-slate-700 font-mono text-xs"
          />
          <button
            onClick={() => {
              const next = [...cols];
              while (next.length < 35) next.push('');
              next[1] = '0,1,2,3,4,5,6,7,8,9';
              onUpdateCols(next);
            }}
            className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-[11px]"
          >
            {t('標準 0~9')}
          </button>
          <button
            onClick={() => {
              const next = [...cols];
              while (next.length < 35) next.push('');
              next[1] = '0,5,2,6,3,7,4,8,1,9';
              onUpdateCols(next);
            }}
            className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-[11px]"
          >
            {t('前後交錯')}
          </button>
        </div>

        <div className="ml-auto flex items-center gap-1.5">
          <button
            onClick={handleCreateEncount}
            className="px-2.5 py-1 rounded-lg bg-indigo-500/20 hover:bg-indigo-500/30 text-indigo-300 border border-indigo-500/30"
          >
            {t('至單個 EnCount')}
          </button>
          <button
            onClick={() => onCopyGm(`[${config.gmPassword} encount ${rowId}]`)}
            className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700"
          >
            {t('GM 觸發遇敵')}
          </button>
        </div>
      </div>

      {/* 2x5 Battle Formation Visual Grid */}
      <div className="p-3.5 rounded-2xl bg-slate-900/60 border border-slate-800 space-y-2.5">
        <div className="flex items-center justify-between text-[11px] text-slate-400 px-1">
          <span>{t('後排站位（位置 4 · 2 · 0 · 1 · 3）')}</span>
          <span className="text-slate-500">{t('點擊任意魔物卡片可跳轉編輯該 Enemy')}</span>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
          {BACK_ROW_POS.map((p) => renderPositionCard(p))}
        </div>
        <div className="text-[11px] text-slate-400 px-1 pt-1">
          {t('前排站位（位置 9 · 7 · 5 · 6 · 8）')}
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
          {FRONT_ROW_POS.map((p) => renderPositionCard(p))}
        </div>
      </div>

      {/* 10-Slot Compact Formation Table (matches DaTaTools.exe bottom table) */}
      <div className="rounded-xl bg-slate-900/70 border border-slate-800 overflow-hidden">
        <div className="grid grid-cols-12 gap-2 px-3 py-1.5 bg-amber-600/25 border-b border-slate-800 text-[11px] font-semibold text-amber-200">
          <div className="col-span-2">{t('槽位 / 排序')}</div>
          <div className="col-span-2">{t('Enemy編號')}</div>
          <div className="col-span-3">{t('魔物名稱與等級')}</div>
          <div className="col-span-1">{t('出現率1')}</div>
          <div className="col-span-2">{t('出現率2')}</div>
          <div className="col-span-2">{t('出現位置')}</div>
        </div>
        <div className="divide-y divide-slate-800/60 text-xs">
          {Array.from({ length: 10 }, (_, i) => {
            const eid = enemyIds[i];
            const info = resolved[eid];
            const active = Boolean(eid && eid !== '0' && eid !== '-1');
            return (
              <div key={i} className="grid grid-cols-12 gap-2 px-3 py-1.5 items-center hover:bg-slate-800/30">
                <div className="col-span-2 flex items-center gap-1">
                  <button
                    onClick={() => clearSlot(i)}
                    title={t('清空槽位')}
                    className="p-0.5 rounded bg-slate-800 hover:bg-rose-900/60 text-rose-400"
                  >
                    <X className="w-3 h-3" />
                  </button>
                  <button
                    onClick={() => swapSlots(i, i - 1)}
                    disabled={i === 0}
                    className="p-0.5 rounded bg-slate-800 hover:bg-slate-700 disabled:opacity-30"
                  >
                    <ArrowUp className="w-3 h-3" />
                  </button>
                  <button
                    onClick={() => swapSlots(i, i + 1)}
                    disabled={i === 9}
                    className="p-0.5 rounded bg-slate-800 hover:bg-slate-700 disabled:opacity-30"
                  >
                    <ArrowDown className="w-3 h-3" />
                  </button>
                  <span className="font-mono text-slate-400 ml-1">[{i + 1}]</span>
                </div>
                <div className="col-span-2">
                  <input
                    value={cols[5 + i] ?? ''}
                    onChange={(e) => {
                      const next = [...cols];
                      while (next.length < 35) next.push('');
                      next[5 + i] = e.target.value;
                      onUpdateCols(next);
                    }}
                    className={`w-full px-2 py-0.5 rounded border font-mono text-xs tabular-nums ${
                      active
                        ? 'bg-emerald-950/60 border-emerald-600/60 text-emerald-200'
                        : 'bg-slate-950 border-slate-800 text-slate-400'
                    }`}
                  />
                </div>
                <div className="col-span-3 truncate">
                  {active ? (
                    <button
                      onClick={() => onJumpTable('Enemy', eid)}
                      className="text-pink-300 hover:underline inline-flex items-center gap-1 truncate max-w-full"
                    >
                      <span className="truncate">{info ? `${info.name} (Lv.${info.minLv}-${info.maxLv})` : `#${eid}`}</span>
                      <ExternalLink className="w-2.5 h-2.5 shrink-0" />
                    </button>
                  ) : (
                    <span className="text-slate-600">—</span>
                  )}
                </div>
                <div className="col-span-1">
                  <input
                    type="number"
                    value={cols[15 + i] ?? ''}
                    onChange={(e) => {
                      const next = [...cols];
                      while (next.length < 35) next.push('');
                      next[15 + i] = e.target.value;
                      onUpdateCols(next);
                    }}
                    className="w-full px-1.5 py-0.5 rounded bg-slate-950 border border-slate-800 tabular-nums"
                  />
                </div>
                <div className="col-span-2">
                  <input
                    type="number"
                    value={cols[25 + i] ?? ''}
                    onChange={(e) => {
                      const next = [...cols];
                      while (next.length < 35) next.push('');
                      next[25 + i] = e.target.value;
                      onUpdateCols(next);
                    }}
                    className="w-full px-1.5 py-0.5 rounded bg-slate-950 border border-slate-800 tabular-nums"
                  />
                </div>
                <div className="col-span-2">
                  <select
                    value={slotPositions[i]}
                    onChange={(e) => updatePositionForSlot(i, Number(e.target.value))}
                    className="w-full px-1.5 py-0.5 rounded bg-slate-950 border border-slate-700 font-mono text-xs"
                  >
                    {Array.from({ length: 10 }, (_, p) => (
                      <option key={p} value={p}>
                        {t('位置')}[{p}]
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
