import React, { useEffect, useState } from 'react';
import { FolderOpen, ImageOff, Minus, Palette, Plus, RefreshCw } from 'lucide-react';
import { api } from '../api';
import { useI18n } from '../i18n';
import { RACES } from '../utils/cgMath';

export interface MonsterElementInfo {
  raceIndex: number;
  totalBP: number;
  earth: number;
  water: number;
  fire: number;
  wind: number;
}

interface Props {
  graphicId: string;
  kind?: 'auto' | 'anime' | 'item';
  label?: string;
  gifDir: string;
  assetRevision?: number;
  onStepGraphic?: (delta: number) => void;
  onConfigureGifDir?: () => void;
  onOpenInStudio?: (kind: 'anime' | 'tile', id: string) => void;
  monsterInfo?: MonsterElementInfo;
  size?: 'md' | 'lg';
}

export const GraphicPreviewCard: React.FC<Props> = ({
  graphicId,
  kind = 'auto',
  label,
  gifDir,
  assetRevision = 0,
  onStepGraphic,
  onConfigureGifDir,
  onOpenInStudio,
  monsterInfo,
  size = 'md',
}) => {
  const { t } = useI18n();
  const [imgState, setImgState] = useState<'loading' | 'ok' | 'missing'>('loading');
  const [bust, setBust] = useState(0);

  const cleanId = (graphicId || '').trim();
  const hasId = Boolean(cleanId && cleanId !== '0');

  useEffect(() => {
    setImgState(hasId ? 'loading' : 'missing');
  }, [cleanId, gifDir, bust, assetRevision, hasId]);

  const studioKind: 'anime' | 'tile' =
    kind === 'item'
      ? 'tile'
      : kind === 'anime'
      ? 'anime'
      : Number(cleanId) >= 100000
      ? 'anime'
      : 'tile';

  const handleReindex = async () => {
    await api.reindexGraphics();
    setBust((b) => b + 1);
  };

  const boxClass = size === 'lg' ? 'w-40 h-40' : 'w-28 h-28';

  return (
    <div className="p-3 rounded-xl bg-slate-900/80 border border-slate-800 flex flex-col items-center gap-2 shrink-0 min-w-44">
      <div className="w-full flex items-center justify-between text-[11px] text-slate-400">
        <span className="font-mono text-indigo-300">
          {label ? `${t(label)} ` : ''}#{cleanId || '—'}
        </span>
        <div className="flex items-center gap-1">
          {onStepGraphic && (
            <>
              <button
                onClick={() => onStepGraphic(-1)}
                title={t('圖檔編號 -1')}
                className="p-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300"
              >
                <Minus className="w-3 h-3" />
              </button>
              <button
                onClick={() => onStepGraphic(1)}
                title={t('圖檔編號 +1')}
                className="p-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300"
              >
                <Plus className="w-3 h-3" />
              </button>
            </>
          )}
          <button
            onClick={handleReindex}
            title={t('重新掃描圖檔')}
            className="p-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300"
          >
            <RefreshCw className="w-3 h-3" />
          </button>
        </div>
      </div>

      {/* Sprite Frame (subtle light checkerboard so dark/light sprites both pop cleanly like DaTaTools.exe) */}
      <div
        className={`${boxClass} rounded-xl border border-slate-700 flex items-center justify-center overflow-hidden relative`}
        style={{
          backgroundColor: '#f1f5f9',
          backgroundImage:
            'linear-gradient(45deg, #e2e8f0 25%, transparent 25%), linear-gradient(-45deg, #e2e8f0 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #e2e8f0 75%), linear-gradient(-45deg, transparent 75%, #e2e8f0 75%)',
          backgroundSize: '14px 14px',
          backgroundPosition: '0 0, 0 7px, 7px -7px, -7px 0',
        }}
      >
        {hasId && imgState !== 'missing' && (
          <img
            src={`/api/graphics/${encodeURIComponent(cleanId)}?kind=${kind}&v=${bust}&rev=${assetRevision}&d=${encodeURIComponent(gifDir)}`}
            alt={`GFX ${cleanId}`}
            onLoad={() => setImgState('ok')}
            onError={() => setImgState('missing')}
            className="max-w-[92%] max-h-[92%] object-contain"
            style={{ imageRendering: 'pixelated' }}
          />
        )}

        {(!hasId || imgState === 'missing') && (
          <div className="p-2 text-center flex flex-col items-center gap-1.5 text-slate-600">
            <ImageOff className="w-6 h-6 text-slate-400" />
            <div className="text-[10px] leading-tight font-medium">
              {!gifDir
                ? t('尚未設定圖檔目錄')
                : !hasId
                ? t('無圖檔編號')
                : t(`找不到圖檔 #${cleanId}`)}
            </div>
            {onConfigureGifDir && (
              <button
                onClick={onConfigureGifDir}
                className="px-2 py-0.5 rounded bg-indigo-600 hover:bg-indigo-500 text-white text-[10px] flex items-center gap-1"
              >
                <FolderOpen className="w-2.5 h-2.5" />
                {!gifDir ? t('設定圖檔路徑') : t('變更路徑')}
              </button>
            )}
          </div>
        )}
      </div>

      {hasId && onOpenInStudio && (
        <button
          onClick={() => onOpenInStudio(studioKind, cleanId)}
          className="w-full px-2.5 py-1 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/30 text-sky-300 text-[11px] font-medium flex items-center justify-center gap-1.5 transition-colors"
          title={t('跳轉至客戶端 Asset Studio 檢視或編輯此素材')}
        >
          <Palette className="w-3 h-3" />
          {t('在 Studio 編輯圖檔')}
        </button>
      )}

      {/* Monster Race + Total BP + 4-Element Bars (matches DaTaTools.exe Enemy window!) */}
      {monsterInfo && (
        <div className="w-full space-y-1.5 pt-1">
          <div className="text-center text-xs font-semibold text-rose-400">
            {t(RACES[monsterInfo.raceIndex] || '未知種族')} | {monsterInfo.totalBP} {t('檔')}
          </div>
          <div className="space-y-1 text-[11px] tabular-nums">
            {(
              [
                ['地', monsterInfo.earth, 'bg-emerald-500', 'text-emerald-400'],
                ['水', monsterInfo.water, 'bg-sky-500', 'text-sky-400'],
                ['火', monsterInfo.fire, 'bg-rose-500', 'text-rose-400'],
                ['風', monsterInfo.wind, 'bg-amber-400', 'text-amber-300'],
              ] as const
            ).map(([lbl, val, barCls, txtCls]) => (
              <div key={lbl} className="flex items-center gap-1.5">
                <span className={`w-4 font-semibold ${txtCls}`}>{t(lbl)}</span>
                <div className="flex-1 h-2.5 rounded bg-slate-950 border border-slate-800 overflow-hidden">
                  <div
                    className={`h-full ${barCls} transition-all`}
                    style={{ width: `${Math.min(100, Math.max(0, val))}%` }}
                  />
                </div>
                <span className="w-6 text-right text-slate-300">{val}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
