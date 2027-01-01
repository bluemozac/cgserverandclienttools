import React, { useEffect, useState } from 'react';
import { Download, FolderPlus, FolderTree, GitFork, Package, Trash2 } from 'lucide-react';
import { api, type CategoryNode, type DependencyNode, type TableMeta, type TableRow } from '../api';
import { useI18n } from '../i18n';

function triggerDownload(filename: string, content: string) {
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

/* ======================== 1. DATA EXPORT & DEPENDENCY TRACER (Form[35]) ======================== */

export const DataExportPanel: React.FC<{
  tables: TableMeta[];
  onJumpTable: (tableKey: string, id?: string) => void;
  onToast: (m: string) => void;
}> = ({ tables, onJumpTable, onToast }) => {
  const { t } = useI18n();
  const [tableKey, setTableKey] = useState('Enemy');
  const [search, setSearch] = useState('');
  const [rows, setRows] = useState<TableRow[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [deps, setDeps] = useState<{ forward: DependencyNode[]; reverse: DependencyNode[] }>({
    forward: [],
    reverse: [],
  });
  const [recursive, setRecursive] = useState(true);
  const [exportMode, setExportMode] = useState<'single' | 'multi'>('single');
  const [previewText, setPreviewText] = useState('');

  useEffect(() => {
    api
      .queryRows(tableKey, { search, limit: 200 })
      .then((res) => setRows(res.rows))
      .catch(() => {});
  }, [tableKey, search]);

  const refreshDeps = async (ids: string[]) => {
    if (ids.length === 0) {
      setDeps({ forward: [], reverse: [] });
      return;
    }
    const res = await api.getDependencies(tableKey, ids);
    setDeps(res);
  };

  const toggleId = (id: string) => {
    const next = new Set(selectedIds);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelectedIds(next);
    refreshDeps([...next]);
  };

  const handleExport = async () => {
    if (selectedIds.size === 0) {
      onToast(t('請先勾選至少一筆欲匯出的資料'));
      return;
    }
    const items = [...selectedIds].map((id) => ({ table: tableKey, id }));
    const res = await api.exportBundle(items, recursive, exportMode);
    setPreviewText(res.singleContent);
    if (exportMode === 'single') {
      triggerDownload(`DaTaTools_Export_${tableKey}.txt`, res.singleContent);
      onToast(t(`已匯出合併檔案（共 ${res.totalRecords} 筆記錄、涵蓋 ${res.fileCount} 個資料表）`));
    } else {
      for (const [fn, content] of Object.entries(res.files)) {
        triggerDownload(fn, content);
      }
      onToast(t(`已依檔名分別下載 ${res.fileCount} 個檔案`));
    }
  };

  return (
    <div className="p-5 overflow-y-auto h-full space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-bold flex items-center gap-2">
          <Package className="w-5 h-5 text-sky-400" /> {t('跨表關聯追蹤與資料匯出')}
        </h2>
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <label className="flex items-center gap-1.5 cursor-pointer">
            <input type="checkbox" checked={recursive} onChange={(e) => setRecursive(e.target.checked)} />
            {t('遞迴包含所有正向關聯依賴')}
          </label>
          <select
            value={exportMode}
            onChange={(e) => setExportMode(e.target.value as any)}
            className="px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-700"
          >
            <option value="single">{t('單檔案（全部合併於一份 TXT）')}</option>
            <option value="multi">{t('多檔案（依原檔名分開下載）')}</option>
          </select>
          <button
            onClick={handleExport}
            className="px-4 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium flex items-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5" /> {t('執行關聯提取匯出')} ({selectedIds.size})
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Source Picker */}
        <div className="rounded-2xl bg-slate-900/70 border border-slate-800 flex flex-col h-[520px]">
          <div className="p-3 border-b border-slate-800 space-y-2">
            <select
              value={tableKey}
              onChange={(e) => {
                setTableKey(e.target.value);
                setSelectedIds(new Set());
                setDeps({ forward: [], reverse: [] });
              }}
              className="w-full px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-xs"
            >
              {tables.map((tb) => (
                <option key={tb.key} value={tb.key}>
                  {t(tb.title)}
                </option>
              ))}
            </select>
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t('篩選編號或名稱...')}
              className="w-full px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs"
            />
          </div>
          <div className="flex-1 overflow-y-auto divide-y divide-slate-800/50 text-xs">
            {rows.map((r) => (
              <label key={r.lineIndex} className="px-3 py-1.5 flex items-center gap-2 hover:bg-slate-800/40 cursor-pointer">
                <input type="checkbox" checked={selectedIds.has(r.id)} onChange={() => toggleId(r.id)} />
                <span className="font-mono text-indigo-300 w-14 shrink-0">{r.id}</span>
                <span className="truncate">{r.name}</span>
              </label>
            ))}
          </div>
        </div>

        {/* Forward Dependencies */}
        <div className="rounded-2xl bg-slate-900/70 border border-slate-800 flex flex-col h-[520px]">
          <div className="p-3 border-b border-slate-800 text-xs font-semibold text-sky-400 flex items-center gap-1.5">
            <GitFork className="w-3.5 h-3.5" /> {t('正向關聯（匯出將攜帶）')} ({deps.forward.length})
          </div>
          <div className="flex-1 overflow-y-auto p-2.5 space-y-1.5 text-xs">
            {deps.forward.map((d, i) => (
              <button
                key={i}
                onClick={() => onJumpTable(d.table, d.id)}
                className="w-full text-left p-2 rounded-lg bg-slate-950 border border-slate-800 hover:border-sky-500 flex items-center justify-between"
              >
                <span className="truncate">
                  <span className="font-mono text-sky-300">{d.table}</span> #{d.id} {d.name}
                </span>
                <span className="text-[10px] text-slate-400 shrink-0 ml-2">{t(d.relation)}</span>
              </button>
            ))}
            {deps.forward.length === 0 && <div className="p-6 text-center text-slate-500">{t('請勾選左側項目以檢視關聯')}</div>}
          </div>
        </div>

        {/* Reverse Back-References */}
        <div className="rounded-2xl bg-slate-900/70 border border-slate-800 flex flex-col h-[520px]">
          <div className="p-3 border-b border-slate-800 text-xs font-semibold text-amber-400 flex items-center gap-1.5">
            <GitFork className="w-3.5 h-3.5 rotate-180" /> {t('反向被關聯（哪些表引用了它）')} ({deps.reverse.length})
          </div>
          <div className="flex-1 overflow-y-auto p-2.5 space-y-1.5 text-xs">
            {deps.reverse.map((d, i) => (
              <button
                key={i}
                onClick={() => onJumpTable(d.table, d.id)}
                className="w-full text-left p-2 rounded-lg bg-slate-950 border border-slate-800 hover:border-amber-500 flex items-center justify-between"
              >
                <span className="truncate">
                  <span className="font-mono text-amber-300">{d.table}</span> #{d.id} {d.name}
                </span>
                <span className="text-[10px] text-slate-400 shrink-0 ml-2">{t(d.relation)}</span>
              </button>
            ))}
            {deps.reverse.length === 0 && <div className="p-6 text-center text-slate-500">{t('無外部表引用')}</div>}
          </div>
        </div>
      </div>

      {previewText && (
        <div className="p-3 rounded-2xl bg-slate-900 border border-slate-800 space-y-1">
          <div className="text-xs text-slate-400">{t('最近匯出預覽')}</div>
          <pre className="max-h-48 overflow-auto text-[11px] font-mono text-emerald-300 bg-slate-950 p-3 rounded-xl">
            {previewText}
          </pre>
        </div>
      )}
    </div>
  );
};

/* ======================== 2. CATEGORY MANAGER (Form[31]) ======================== */

export const CategoryManagerPanel: React.FC<{
  categories: CategoryNode[];
  onSaveCategories: (cats: CategoryNode[]) => Promise<void>;
  onJumpTable: (tableKey: string, id?: string) => void;
  onToast: (m: string) => void;
}> = ({ categories, onSaveCategories, onJumpTable, onToast }) => {
  const { t } = useI18n();
  const [selectedId, setSelectedId] = useState<string>(categories[0]?.id || '');

  const activeCat = categories.find((c) => c.id === selectedId) || categories[0];

  const addCategory = async (parentId: string | null) => {
    const name = window.prompt(t('請輸入新分類名稱'));
    if (!name?.trim()) return;
    const node: CategoryNode = {
      id: `cat-${Date.now()}`,
      parentId,
      name: name.trim(),
      order: categories.length + 1,
      items: {},
    };
    const next = [...categories, node];
    await onSaveCategories(next);
    setSelectedId(node.id);
    onToast(t(`已建立分類「${node.name}」`));
  };

  const renameCategory = async (cat: CategoryNode) => {
    const name = window.prompt(t('修改分類名稱'), cat.name);
    if (!name?.trim()) return;
    await onSaveCategories(categories.map((c) => (c.id === cat.id ? { ...c, name: name.trim() } : c)));
    onToast(t('分類名稱已更新'));
  };

  const deleteCategory = async (cat: CategoryNode) => {
    if (!window.confirm(t(`確定刪除分類「${cat.name}」？`))) return;
    const next = categories.filter((c) => c.id !== cat.id && c.parentId !== cat.id);
    await onSaveCategories(next);
    setSelectedId(next[0]?.id || '');
  };

  const removeItem = async (tableKey: string, id: string) => {
    if (!activeCat) return;
    const next = categories.map((c) => {
      if (c.id !== activeCat.id) return c;
      return {
        ...c,
        items: {
          ...c.items,
          [tableKey]: (c.items[tableKey] || []).filter((x) => x !== id),
        },
      };
    });
    await onSaveCategories(next);
  };

  return (
    <div className="p-5 overflow-y-auto h-full space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-base font-bold flex items-center gap-2">
          <FolderTree className="w-5 h-5 text-emerald-400" /> {t('樹狀分類管理')}
        </h2>
        <button
          onClick={() => addCategory(null)}
          className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs flex items-center gap-1"
        >
          <FolderPlus className="w-3.5 h-3.5" /> {t('新增頂層分類')}
        </button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="p-3 rounded-2xl bg-slate-900/70 border border-slate-800 space-y-1.5">
          {categories.map((c) => {
            const totalItems = Object.values(c.items || {}).reduce((a, b) => a + b.length, 0);
            return (
              <div
                key={c.id}
                onClick={() => setSelectedId(c.id)}
                className={`p-2 rounded-lg cursor-pointer flex items-center justify-between text-xs ${
                  c.parentId ? 'ml-5' : ''
                } ${activeCat?.id === c.id ? 'bg-indigo-600/25 border border-indigo-500/40' : 'hover:bg-slate-800/60'}`}
              >
                <span className="truncate">
                  {t(c.name)} <span className="text-slate-400">({totalItems})</span>
                </span>
                <div className="flex gap-1">
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      addCategory(c.id);
                    }}
                    title={t('新增子項')}
                    className="px-1.5 py-0.5 rounded bg-slate-800 text-emerald-400"
                  >
                    +
                  </button>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      renameCategory(c);
                    }}
                    className="px-1.5 py-0.5 rounded bg-slate-800 text-sky-300"
                  >
                    {t('改名')}
                  </button>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      deleteCategory(c);
                    }}
                    className="px-1.5 py-0.5 rounded bg-slate-800 text-rose-400"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>

        <div className="md:col-span-2 p-4 rounded-2xl bg-slate-900/70 border border-slate-800 space-y-3">
          {activeCat ? (
            <>
              <div className="flex items-center justify-between">
                <h3 className="font-semibold text-sm">{t('分類內容')}：{t(activeCat.name)}</h3>
              </div>
              {Object.entries(activeCat.items || {}).filter(([, arr]) => arr.length > 0).length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-500">
                  {t('此分類尚無標記資料，可於各資料表編輯頁右上角「標記至分類」加入。')}
                </div>
              ) : (
                <div className="space-y-3">
                  {Object.entries(activeCat.items).map(([tKey, ids]) =>
                    ids.length === 0 ? null : (
                      <div key={tKey} className="p-3 rounded-xl bg-slate-950 border border-slate-800 space-y-2">
                        <div className="text-xs font-semibold text-indigo-300">
                          {tKey} ({ids.length})
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {ids.map((id) => (
                            <span
                              key={id}
                              className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg bg-slate-900 border border-slate-800 text-xs font-mono"
                            >
                              <button onClick={() => onJumpTable(tKey, id)} className="text-sky-300 hover:underline">
                                #{id}
                              </button>
                              <button onClick={() => removeItem(tKey, id)} className="text-slate-500 hover:text-rose-400">
                                ✕
                              </button>
                            </span>
                          ))}
                        </div>
                      </div>
                    )
                  )}
                </div>
              )}
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
};
