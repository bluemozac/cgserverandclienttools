import React, { useMemo, useState } from 'react';
import { Copy, Filter, Play, Plus, Save, Trash2, Wand2 } from 'lucide-react';
import { api, type AppConfig, type TableMeta, type TableRow } from '../api';
import { useI18n } from '../i18n';

interface Props {
  tables: TableMeta[];
  config: AppConfig;
  onSaveConfig: (patch: Partial<AppConfig>) => Promise<void>;
  onJumpTable: (tableKey: string, id?: string) => void;
  onToast: (msg: string) => void;
  onRefreshStatus: () => void;
}

const OPERATORS = [
  ['contains', '包含'],
  ['not_contains', '不包含'],
  ['eq', '等於 (=)'],
  ['neq', '不等於 (!=)'],
  ['starts_with', '開頭為'],
  ['gt', '大於 (>)'],
  ['gte', '大於等於 (>=)'],
  ['lt', '小於 (<)'],
  ['lte', '小於等於 (<=)'],
  ['empty', '為空'],
  ['not_empty', '非空'],
] as const;

export const AdvancedQueryPanel: React.FC<Props> = ({
  tables,
  config,
  onSaveConfig,
  onJumpTable,
  onToast,
  onRefreshStatus,
}) => {
  const { t } = useI18n();
  const [tableKey, setTableKey] = useState(tables[0]?.key || 'Enemy');
  const [logic, setLogic] = useState<'and' | 'or'>('and');
  const [conditions, setConditions] = useState([
    { enabled: true, colIndex: 0, operator: 'contains', value: '' },
    { enabled: false, colIndex: 0, operator: 'eq', value: '' },
    { enabled: false, colIndex: 0, operator: 'gt', value: '' },
  ]);

  const [results, setResults] = useState<TableRow[]>([]);
  const [selectedLines, setSelectedLines] = useState<Set<number>>(new Set());
  const [batchCol, setBatchCol] = useState(0);
  const [batchMode, setBatchMode] = useState<'set' | 'inc' | 'dec' | 'replace'>('set');
  const [batchVal, setBatchVal] = useState('');
  const [batchExtra, setBatchExtra] = useState('1');

  const curMeta = useMemo(() => tables.find((x) => x.key === tableKey) || tables[0], [tables, tableKey]);

  const handleRun = async () => {
    try {
      const res = await api.runAdvancedQuery(tableKey, logic, conditions);
      setResults(res.results);
      setSelectedLines(new Set(res.results.map((r) => r.lineIndex)));
      onToast(t(`查詢完成：共命中 ${res.total} 筆記錄`));
    } catch (e: any) {
      onToast(e.message);
    }
  };

  const handleBatch = async () => {
    const targets = [...selectedLines];
    if (targets.length === 0) {
      onToast(t('請先勾選欲批次修改的查詢結果'));
      return;
    }
    try {
      const res = await api.batchModify({
        table: tableKey,
        lineIndices: targets,
        colIndex: batchCol,
        mode: batchMode,
        value: batchVal,
        stepOrReplaceWith: batchExtra,
      });
      onToast(t(`批次修改完成：共更新 ${res.modified} 筆（請記得儲存該資料表檔案）`));
      handleRun();
      onRefreshStatus();
    } catch (e: any) {
      onToast(e.message);
    }
  };

  const handleSavePreset = async () => {
    const name = window.prompt(t('請輸入查詢方案名稱'));
    if (!name) return;
    const next = [
      ...config.savedQueries,
      { id: `q-${Date.now()}`, name, table: tableKey, logic, conditions },
    ];
    await onSaveConfig({ savedQueries: next });
    onToast(t(`已儲存自訂查詢方案「${name}」`));
  };

  return (
    <div className="p-5 overflow-y-auto h-full space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-bold flex items-center gap-2">
          <Filter className="w-5 h-5 text-indigo-400" /> {t('進階查詢與批次修改')}
        </h2>
        <div className="flex items-center gap-2 text-xs">
          <select
            value={tableKey}
            onChange={(e) => {
              setTableKey(e.target.value);
              setResults([]);
              setSelectedLines(new Set());
              setBatchCol(0);
            }}
            className="px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-700"
          >
            {tables.map((tb) => (
              <option key={tb.key} value={tb.key}>
                {t(tb.title)}
              </option>
            ))}
          </select>
          <div className="flex rounded-lg bg-slate-900 border border-slate-800 p-0.5">
            <button
              onClick={() => setLogic('and')}
              className={`px-2.5 py-1 rounded ${logic === 'and' ? 'bg-indigo-600 text-white' : 'text-slate-400'}`}
            >
              {t('合併條件 (且)')}
            </button>
            <button
              onClick={() => setLogic('or')}
              className={`px-2.5 py-1 rounded ${logic === 'or' ? 'bg-indigo-600 text-white' : 'text-slate-400'}`}
            >
              {t('分離條件 (或)')}
            </button>
          </div>
          <button
            onClick={handleSavePreset}
            className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 flex items-center gap-1"
          >
            <Save className="w-3.5 h-3.5" /> {t('儲存查詢')}
          </button>
          <button
            onClick={handleRun}
            className="px-4 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium flex items-center gap-1"
          >
            <Play className="w-3.5 h-3.5" /> {t('開始查詢')}
          </button>
        </div>
      </div>

      {/* Saved Queries */}
      {config.savedQueries.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-slate-400">{t('已存方案')}：</span>
          {config.savedQueries.map((sq) => (
            <span
              key={sq.id}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-slate-900 border border-slate-700"
            >
              <button
                onClick={() => {
                  setTableKey(sq.table);
                  setLogic(sq.logic);
                  setConditions(sq.conditions);
                }}
                className="text-indigo-300 hover:underline"
              >
                {sq.name} ({sq.table})
              </button>
              <button
                onClick={() =>
                  onSaveConfig({ savedQueries: config.savedQueries.filter((x) => x.id !== sq.id) })
                }
                className="text-slate-500 hover:text-rose-400"
              >
                ✕
              </button>
            </span>
          ))}
        </div>
      )}

      {/* Conditions Builder */}
      <div className="p-4 rounded-2xl bg-slate-900/70 border border-slate-800 space-y-2">
        {conditions.map((c, idx) => (
          <div key={idx} className="flex flex-wrap items-center gap-2 text-xs">
            <input
              type="checkbox"
              checked={c.enabled}
              onChange={(e) =>
                setConditions((prev) => prev.map((x, i) => (i === idx ? { ...x, enabled: e.target.checked } : x)))
              }
            />
            <span className="w-12 text-slate-400">{t('條件')} {idx + 1}</span>
            <select
              value={c.colIndex}
              onChange={(e) =>
                setConditions((prev) => prev.map((x, i) => (i === idx ? { ...x, colIndex: Number(e.target.value) } : x)))
              }
              className="w-52 px-2 py-1 rounded-lg bg-slate-950 border border-slate-800"
            >
              {curMeta.columns.map((col) => (
                <option key={col.index} value={col.index}>
                  [{col.index + 1}] {t(col.label)}
                </option>
              ))}
            </select>
            <select
              value={c.operator}
              onChange={(e) =>
                setConditions((prev) => prev.map((x, i) => (i === idx ? { ...x, operator: e.target.value } : x)))
              }
              className="w-36 px-2 py-1 rounded-lg bg-slate-950 border border-slate-800"
            >
              {OPERATORS.map(([val, lbl]) => (
                <option key={val} value={val}>
                  {t(lbl)}
                </option>
              ))}
            </select>
            <input
              value={c.value}
              onChange={(e) =>
                setConditions((prev) => prev.map((x, i) => (i === idx ? { ...x, value: e.target.value } : x)))
              }
              placeholder={t('比較內容...')}
              className="flex-1 min-w-40 px-2.5 py-1 rounded-lg bg-slate-950 border border-slate-800"
            />
            {conditions.length > 1 && (
              <button
                onClick={() => setConditions((prev) => prev.filter((_, i) => i !== idx))}
                className="p-1 text-rose-400 hover:bg-slate-800 rounded"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        ))}
        {conditions.length < 15 && (
          <button
            onClick={() =>
              setConditions((prev) => [...prev, { enabled: true, colIndex: 0, operator: 'contains', value: '' }])
            }
            className="mt-2 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs flex items-center gap-1"
          >
            <Plus className="w-3.5 h-3.5" /> {t('新增條件 (最多 15 條)')}
          </button>
        )}
      </div>

      {/* Batch Modify Bar */}
      <div className="p-3.5 rounded-2xl bg-slate-900/70 border border-amber-500/20 flex flex-wrap items-center gap-2 text-xs">
        <span className="font-semibold text-amber-400 flex items-center gap-1">
          <Wand2 className="w-4 h-4" /> {t('對勾選結果批次處理')} ({selectedLines.size})
        </span>
        <select
          value={batchCol}
          onChange={(e) => setBatchCol(Number(e.target.value))}
          className="px-2 py-1 rounded-lg bg-slate-950 border border-slate-700"
        >
          {curMeta.columns.map((col) => (
            <option key={col.index} value={col.index}>
              [{col.index + 1}] {t(col.label)}
            </option>
          ))}
        </select>
        <select
          value={batchMode}
          onChange={(e) => setBatchMode(e.target.value as any)}
          className="px-2 py-1 rounded-lg bg-slate-950 border border-slate-700"
        >
          <option value="set">{t('統一修改為')}</option>
          <option value="inc">{t('起始值遞增')}</option>
          <option value="dec">{t('起始值遞減')}</option>
          <option value="replace">{t('查找並替換')}</option>
        </select>
        <input
          value={batchVal}
          onChange={(e) => setBatchVal(e.target.value)}
          placeholder={batchMode === 'replace' ? t('查找文字') : t('新值 / 起始值')}
          className="w-36 px-2.5 py-1 rounded-lg bg-slate-950 border border-slate-700"
        />
        {(batchMode === 'inc' || batchMode === 'dec' || batchMode === 'replace') && (
          <input
            value={batchExtra}
            onChange={(e) => setBatchExtra(e.target.value)}
            placeholder={batchMode === 'replace' ? t('替換為') : t('步長 (預設 1)')}
            className="w-28 px-2.5 py-1 rounded-lg bg-slate-950 border border-slate-700"
          />
        )}
        <button
          onClick={handleBatch}
          className="px-3 py-1 rounded-lg bg-amber-600 hover:bg-amber-500 text-white font-medium"
        >
          {t('確認批次執行')}
        </button>
        <button
          onClick={async () => {
            const picked = results.filter((r) => selectedLines.has(r.lineIndex));
            await navigator.clipboard.writeText(picked.map((r) => r.cols.join('\t')).join('\r\n'));
            onToast(t(`已複製 ${picked.length} 筆原始資料到剪貼簿`));
          }}
          className="ml-auto px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 flex items-center gap-1"
        >
          <Copy className="w-3.5 h-3.5" /> {t('複製選中行')}
        </button>
      </div>

      {/* Results Table */}
      <div className="rounded-2xl bg-slate-900/70 border border-slate-800 overflow-hidden">
        <div className="px-4 py-2 border-b border-slate-800 flex items-center gap-2 text-xs">
          <span>
            {t('查詢結果')}：{results.length} {t('筆')}
          </span>
          <button
            onClick={() => setSelectedLines(new Set(results.map((r) => r.lineIndex)))}
            className="px-2 py-0.5 rounded bg-slate-800"
          >
            {t('全選')}
          </button>
          <button
            onClick={() => {
              const next = new Set<number>();
              for (const r of results) if (!selectedLines.has(r.lineIndex)) next.add(r.lineIndex);
              setSelectedLines(next);
            }}
            className="px-2 py-0.5 rounded bg-slate-800"
          >
            {t('反選')}
          </button>
          <button onClick={() => setSelectedLines(new Set())} className="px-2 py-0.5 rounded bg-slate-800">
            {t('取消選擇')}
          </button>
        </div>
        <div className="max-h-96 overflow-y-auto divide-y divide-slate-800/60 text-xs">
          {results.slice(0, 500).map((r) => (
            <div key={r.lineIndex} className="px-3 py-2 flex items-center gap-3 hover:bg-slate-800/40">
              <input
                type="checkbox"
                checked={selectedLines.has(r.lineIndex)}
                onChange={(e) => {
                  const next = new Set(selectedLines);
                  if (e.target.checked) next.add(r.lineIndex);
                  else next.delete(r.lineIndex);
                  setSelectedLines(next);
                }}
              />
              <span className="font-mono text-indigo-300 w-16 shrink-0">#{r.id}</span>
              <span className="text-slate-100 w-44 shrink-0 truncate">{r.name}</span>
              <span className="text-slate-400 truncate flex-1 font-mono text-[11px]">{r.cols.slice(0, 10).join(' | ')}</span>
              <button
                onClick={() => onJumpTable(tableKey, r.id)}
                className="px-2 py-0.5 rounded bg-indigo-500/20 text-indigo-300 hover:bg-indigo-500/30 shrink-0"
              >
                {t('編輯')}
              </button>
            </div>
          ))}
          {results.length === 0 && <div className="p-8 text-center text-slate-500">{t('尚無查詢結果')}</div>}
        </div>
      </div>
    </div>
  );
};
