import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Columns3,
  Copy,
  ExternalLink,
  FolderTree,
  GitFork,
  Hash,
  Plus,
  RefreshCw,
  Save,
  Search,
  Trash2,
} from 'lucide-react';
import {
  api,
  type AppConfig,
  type CategoryNode,
  type DependencyNode,
  type TableMeta,
  type TableRow,
} from '../api';
import { useI18n } from '../i18n';
import { TableSpecialPanels } from './TableSpecialPanels';

interface Props {
  tableMeta: TableMeta;
  config: AppConfig;
  techConf: Record<string, Record<string, string>>;
  categories: CategoryNode[];
  jumpTargetId?: string;
  assetRevision?: number;
  onSaveConfig: (patch: Partial<AppConfig>) => Promise<void>;
  onSaveCategories: (cats: CategoryNode[]) => Promise<void>;
  onJumpTable: (tableKey: string, id?: string) => void;
  onOpenScript: (filename: string) => void;
  onOpenSettings: () => void;
  onOpenInStudio?: (kind: 'anime' | 'tile', id: string) => void;
  onOpenStudioMap?: (filename: string, mapId?: number) => void;
  onToast: (msg: string) => void;
  onRefreshStatus: () => void;
}

export const TableWorkspace: React.FC<Props> = ({
  tableMeta,
  config,
  techConf,
  categories,
  jumpTargetId,
  assetRevision = 0,
  onSaveConfig,
  onSaveCategories,
  onJumpTable,
  onOpenScript,
  onOpenSettings,
  onOpenInStudio,
  onOpenStudioMap,
  onToast,
  onRefreshStatus,
}) => {
  const { t } = useI18n();
  const [listMode, setListMode] = useState<'all' | 'category'>('all');
  const [selectedCatId, setSelectedCatId] = useState<string>('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const pageSize = 200;

  const [rows, setRows] = useState<TableRow[]>([]);
  const [total, setTotal] = useState(0);
  const [encoding, setEncoding] = useState('auto');
  const [dirty, setDirty] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [loading, setLoading] = useState(false);

  const [selectedLine, setSelectedLine] = useState<number | null>(null);
  const [checkedLines, setCheckedLines] = useState<Set<number>>(new Set());
  const [editCols, setEditCols] = useState<string[]>([]);
  const [explanations, setExplanations] = useState<Record<number, { targetTable: string; name: string | null }>>({});
  const [fieldFilter, setFieldFilter] = useState('');
  const [rowDirty, setRowDirty] = useState(false);

  // Modals
  const [showColsModal, setShowColsModal] = useState(false);
  const [showRenumberModal, setShowRenumberModal] = useState(false);
  const [renumberStart, setRenumberStart] = useState(1);
  const [renumberDec, setRenumberDec] = useState(false);
  const [renumberCascade, setRenumberCascade] = useState(true);
  const [showDepsModal, setShowDepsModal] = useState(false);
  const [depsData, setDepsData] = useState<{ forward: DependencyNode[]; reverse: DependencyNode[] } | null>(null);

  const categoryIds = useMemo(() => {
    if (listMode !== 'category' || !selectedCatId) return undefined;
    const cat = categories.find((c) => c.id === selectedCatId);
    return cat?.items?.[tableMeta.key] || ['__EMPTY__'];
  }, [listMode, selectedCatId, categories, tableMeta.key]);

  const fetchRows = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.queryRows(tableMeta.key, {
        search,
        offset: page * pageSize,
        limit: pageSize,
        ids: categoryIds,
      });
      setRows(res.rows);
      setTotal(res.total);
      setEncoding(res.encoding);
      setDirty(res.dirty);
      setConflict(res.conflict);
      if (res.rows.length > 0 && (selectedLine === null || !res.rows.some((r) => r.lineIndex === selectedLine))) {
        setSelectedLine(res.rows[0].lineIndex);
      }
    } catch (e: any) {
      onToast(e.message);
    } finally {
      setLoading(false);
    }
  }, [tableMeta.key, search, page, categoryIds, onToast]);

  useEffect(() => {
    setPage(0);
    setSelectedLine(null);
    setCheckedLines(new Set());
    if (jumpTargetId) {
      setSearch(jumpTargetId);
    } else {
      setSearch('');
    }
  }, [tableMeta.key, jumpTargetId]);

  useEffect(() => {
    const timer = setTimeout(() => {
      fetchRows();
    }, 120);
    return () => clearTimeout(timer);
  }, [fetchRows]);

  useEffect(() => {
    if (selectedLine === null) {
      setEditCols([]);
      setExplanations({});
      setRowDirty(false);
      return;
    }
    let cancelled = false;
    api
      .getRow(tableMeta.key, selectedLine)
      .then((res) => {
        if (!cancelled) {
          const padLen = Math.max(tableMeta.columns.length, res.cols.length);
          const padded = Array.from({ length: padLen }, (_, i) => res.cols[i] ?? '');
          setEditCols(padded);
          setExplanations(res.explanations || {});
          setRowDirty(false);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [tableMeta.key, selectedLine, tableMeta.columns.length]);

  const handleApplyRow = async () => {
    if (selectedLine === null) return;
    try {
      await api.updateRow(tableMeta.key, selectedLine, editCols);
      setRowDirty(false);
      setDirty(true);
      onToast(t('已套用修改至記憶體（請點擊「儲存到檔案」寫回硬碟）'));
      fetchRows();
      onRefreshStatus();
    } catch (e: any) {
      onToast(e.message);
    }
  };

  const handleSaveFile = async () => {
    try {
      if (rowDirty && selectedLine !== null) {
        await api.updateRow(tableMeta.key, selectedLine, editCols);
        setRowDirty(false);
      }
      const res = await api.saveTable(tableMeta.key);
      setDirty(false);
      onToast(t(`已儲存 ${tableMeta.filename} (${res.encoding})${res.backupPath ? '，已自動備份' : ''}`));
      fetchRows();
      onRefreshStatus();
    } catch (e: any) {
      onToast(e.message);
    }
  };

  const handleReloadFile = async () => {
    if (dirty && !window.confirm(t('檔案尚有未儲存修改，確定重新載入並捨棄變更嗎？'))) return;
    try {
      await api.reloadTable(tableMeta.key);
      onToast(t(`已重新載入 ${tableMeta.filename}`));
      fetchRows();
      onRefreshStatus();
    } catch (e: any) {
      onToast(e.message);
    }
  };

  const handleInsert = async (cloneCurrent: boolean) => {
    const baseCols = cloneCurrent && editCols.length > 0 ? [...editCols] : Array(tableMeta.columns.length).fill('');
    try {
      const res = await api.insertRow(tableMeta.key, baseCols, {
        currentLineIndex: selectedLine ?? undefined,
      });
      setSelectedLine(res.row.lineIndex);
      onToast(t(`已新增記錄 #${res.row.id}`));
      fetchRows();
      onRefreshStatus();
    } catch (e: any) {
      onToast(e.message);
    }
  };

  const handleDelete = async () => {
    const targets = checkedLines.size > 0 ? [...checkedLines] : selectedLine !== null ? [selectedLine] : [];
    if (targets.length === 0) return;
    if (!window.confirm(t(`確定刪除選中的 ${targets.length} 筆資料？${config.commentDelete ? '（將以 # 註解保留原行）' : ''}`))) return;
    try {
      const res = await api.deleteRows(tableMeta.key, targets);
      setCheckedLines(new Set());
      setSelectedLine(null);
      onToast(t(`已移除 ${res.deleted} 筆資料`));
      fetchRows();
      onRefreshStatus();
    } catch (e: any) {
      onToast(e.message);
    }
  };

  const handleMove = async (dir: 'up' | 'down') => {
    if (selectedLine === null) return;
    const res = await api.moveRow(tableMeta.key, selectedLine, dir);
    setSelectedLine(res.newLineIndex);
    fetchRows();
  };

  const handleCopyGm = async (cmd: string) => {
    await navigator.clipboard.writeText(cmd);
    const nextHist = [cmd, ...config.gmHistory.filter((h) => h !== cmd)].slice(0, 50);
    onSaveConfig({ gmHistory: nextHist });
    onToast(`${t('GM 指令已複製')}: ${cmd}`);
  };

  const handleOpenDeps = async () => {
    const row = rows.find((r) => r.lineIndex === selectedLine);
    if (!row) return;
    const data = await api.getDependencies(tableMeta.key, [row.id]);
    setDepsData(data);
    setShowDepsModal(true);
  };

  const handleApplyRenumber = async () => {
    const targets = checkedLines.size > 0 ? [...checkedLines] : selectedLine !== null ? [selectedLine] : [];
    if (targets.length === 0) return;
    try {
      const res = await api.renumber({
        table: tableMeta.key,
        lineIndices: targets,
        startId: renumberStart,
        decrement: renumberDec,
        cascadeReferences: renumberCascade,
      });
      setShowRenumberModal(false);
      const casMsg =
        res.cascadedTables.length > 0
          ? `，並級聯更新 ${res.cascadedTables.map((c) => `${c.table}(${c.updatedCells})`).join(', ')}`
          : '';
      onToast(t(`已完成 ${res.renamedCount} 筆重編號${casMsg}`));
      fetchRows();
      onRefreshStatus();
    } catch (e: any) {
      onToast(e.message);
    }
  };

  const handleAddToCategory = async (catId: string) => {
    const row = rows.find((r) => r.lineIndex === selectedLine);
    if (!row || !catId) return;
    const next = categories.map((c) => {
      if (c.id !== catId) return c;
      const curIds = c.items[tableMeta.key] || [];
      if (curIds.includes(row.id)) return c;
      return { ...c, items: { ...c.items, [tableMeta.key]: [...curIds, row.id] } };
    });
    await onSaveCategories(next);
    onToast(t(`已將 #${row.id} 標記至分類`));
  };

  const visibleExtraCols = config.visibleColumns[tableMeta.key] || [];
  const currentRow = rows.find((r) => r.lineIndex === selectedLine);
  const graphicId =
    tableMeta.graphicCol !== undefined ? (editCols[tableMeta.graphicCol] || '').trim() : '';

  const filteredColumns = useMemo(() => {
    const q = fieldFilter.trim().toLowerCase();
    return tableMeta.columns.filter((c) => {
      if (!q) return true;
      const lbl = t(c.label).toLowerCase();
      return lbl.includes(q) || c.label.toLowerCase().includes(q) || String(c.index + 1) === q;
    });
  }, [tableMeta.columns, fieldFilter, t]);

  return (
    <div className="flex h-full overflow-hidden">
      {/* LEFT PANEL: Row List / Category Tree */}
      <div className="w-80 shrink-0 border-r border-slate-800 flex flex-col bg-slate-900/40">
        <div className="p-2.5 border-b border-slate-800 space-y-2">
          <div className="flex items-center justify-between">
            <div className="flex rounded-lg bg-slate-950 p-0.5 border border-slate-800 text-xs">
              <button
                onClick={() => setListMode('all')}
                className={`px-2.5 py-1 rounded-md ${listMode === 'all' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-slate-200'}`}
              >
                {t('資料列表')} ({total})
              </button>
              <button
                onClick={() => setListMode('category')}
                className={`px-2.5 py-1 rounded-md flex items-center gap-1 ${listMode === 'category' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-slate-200'}`}
              >
                <FolderTree className="w-3 h-3" /> {t('分類列表')}
              </button>
            </div>
            <button
              onClick={() => setShowColsModal(true)}
              title={t('參數顯示項選擇')}
              className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-slate-100"
            >
              <Columns3 className="w-4 h-4" />
            </button>
          </div>

          {listMode === 'category' && (
            <select
              value={selectedCatId}
              onChange={(e) => {
                setSelectedCatId(e.target.value);
                setPage(0);
              }}
              className="w-full px-2 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-xs"
            >
              <option value="">{t('-- 選擇分類 --')}</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {t(c.name)} ({(c.items[tableMeta.key] || []).length})
                </option>
              ))}
            </select>
          )}

          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-2.5" />
            <input
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(0);
              }}
              placeholder={t('搜尋編號、名稱或任意欄位...')}
              className="w-full pl-8 pr-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs focus:outline-none focus:border-indigo-500"
            />
          </div>

          {/* Row action toolbar */}
          <div className="flex items-center gap-1">
            <button
              onClick={() => handleInsert(false)}
              title={t('新增空白列')}
              className="p-1.5 rounded bg-slate-800 hover:bg-slate-700 text-emerald-400"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => handleInsert(true)}
              title={t('複製目前列')}
              className="p-1.5 rounded bg-slate-800 hover:bg-slate-700 text-sky-400"
            >
              <Copy className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => handleMove('up')}
              title={t('上移')}
              className="p-1.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300"
            >
              <ArrowUp className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => handleMove('down')}
              title={t('下移')}
              className="p-1.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300"
            >
              <ArrowDown className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => setShowRenumberModal(true)}
              title={t('重新編號與查重')}
              className="p-1.5 rounded bg-slate-800 hover:bg-slate-700 text-amber-400"
            >
              <Hash className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={handleDelete}
              title={t('刪除選中列')}
              className="p-1.5 rounded bg-slate-800 hover:bg-rose-900/60 text-rose-400"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
            <div className="ml-auto flex items-center gap-1">
              <button
                onClick={handleReloadFile}
                title={t('重新載入檔案')}
                className="p-1.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              </button>
              <button
                onClick={handleSaveFile}
                title={t('儲存到檔案')}
                className={`px-2 py-1 rounded text-xs font-medium flex items-center gap-1 ${
                  dirty || rowDirty
                    ? 'bg-indigo-600 hover:bg-indigo-500 text-white'
                    : 'bg-slate-800 hover:bg-slate-700 text-slate-300'
                }`}
              >
                <Save className="w-3.5 h-3.5" /> {t('儲存')}
              </button>
            </div>
          </div>
        </div>

        {/* Rows List */}
        <div className="flex-1 overflow-y-auto divide-y divide-slate-800/60">
          {rows.map((r) => {
            const isSel = r.lineIndex === selectedLine;
            const isChk = checkedLines.has(r.lineIndex);
            return (
              <div
                key={r.lineIndex}
                onClick={() => setSelectedLine(r.lineIndex)}
                className={`px-2.5 py-2 cursor-pointer flex items-center gap-2 text-xs transition-colors ${
                  isSel ? 'bg-indigo-600/25 border-l-2 border-indigo-400' : 'hover:bg-slate-800/50'
                }`}
              >
                <input
                  type="checkbox"
                  checked={isChk}
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) => {
                    const next = new Set(checkedLines);
                    if (e.target.checked) next.add(r.lineIndex);
                    else next.delete(r.lineIndex);
                    setCheckedLines(next);
                  }}
                />
                <span className="font-mono text-indigo-300 w-14 shrink-0 tabular-nums truncate">{r.id}</span>
                <span className="truncate text-slate-200 flex-1">{r.name || '(無名稱)'}</span>
                {visibleExtraCols.length > 0 && (
                  <span className="text-[10px] text-slate-400 truncate max-w-20">
                    {visibleExtraCols.map((ci) => r.cols[ci] ?? '').join('|')}
                  </span>
                )}
              </div>
            );
          })}
          {rows.length === 0 && !loading && (
            <div className="p-6 text-center text-xs text-slate-500">{t('查無符合條件的資料')}</div>
          )}
        </div>

        {/* Pagination */}
        <div className="px-2.5 py-1.5 border-t border-slate-800 flex items-center justify-between text-[11px] text-slate-400">
          <span className="tabular-nums">
            {total > 0 ? `${page * pageSize + 1}–${Math.min(total, (page + 1) * pageSize)} / ${total}` : '0'}
          </span>
          <div className="flex gap-1">
            <button
              disabled={page === 0}
              onClick={() => setPage((p) => Math.max(0, p - 1))}
              className="px-2 py-0.5 rounded bg-slate-800 disabled:opacity-40"
            >
              {t('上一頁')}
            </button>
            <button
              disabled={(page + 1) * pageSize >= total}
              onClick={() => setPage((p) => p + 1)}
              className="px-2 py-0.5 rounded bg-slate-800 disabled:opacity-40"
            >
              {t('下一頁')}
            </button>
          </div>
        </div>
      </div>

      {/* RIGHT PANEL: Editor Detail */}
      <div className="flex-1 flex flex-col overflow-hidden bg-slate-950">
        {selectedLine !== null && currentRow ? (
          <>
            {/* Record Header */}
            <div className="px-4 py-2.5 border-b border-slate-800 flex flex-wrap items-center gap-3 bg-slate-900/50">
              <div className="flex items-center gap-2">
                <span className="px-2 py-0.5 rounded bg-indigo-500/20 text-indigo-300 font-mono text-xs">
                  #{currentRow.id}
                </span>
                <h2 className="font-semibold text-sm text-slate-100">{currentRow.name || t(tableMeta.title)}</h2>
                <span className="text-[11px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-400 uppercase">
                  {encoding}
                </span>
                {conflict && (
                  <span className="text-[11px] px-2 py-0.5 rounded bg-rose-500/20 text-rose-300">
                    {t('偵測到外部修改！')}
                  </span>
                )}
              </div>

              {config.showGraphic && graphicId && graphicId !== '0' && (
                <div className="flex items-center gap-1.5 px-2 py-1 rounded bg-slate-950 border border-slate-800">
                  <img
                    src={`/api/graphics/${encodeURIComponent(graphicId)}`}
                    alt=""
                    onError={(e) => {
                      (e.currentTarget as HTMLImageElement).style.display = 'none';
                    }}
                    className="h-8 w-8 object-contain"
                  />
                  <span className="text-[11px] font-mono text-slate-400">GFX:{graphicId}</span>
                </div>
              )}

              <div className="ml-auto flex items-center gap-2">
                <select
                  defaultValue=""
                  onChange={(e) => {
                    if (e.target.value) handleAddToCategory(e.target.value);
                    e.target.value = '';
                  }}
                  className="px-2 py-1 rounded-lg bg-slate-800 border border-slate-700 text-xs"
                >
                  <option value="">{t('標記至分類...')}</option>
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {t(c.name)}
                    </option>
                  ))}
                </select>
                <button
                  onClick={handleOpenDeps}
                  className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 flex items-center gap-1"
                >
                  <GitFork className="w-3.5 h-3.5 text-sky-400" /> {t('關聯追蹤')}
                </button>
                <button
                  onClick={handleApplyRow}
                  className={`px-3 py-1 rounded-lg text-xs font-medium ${
                    rowDirty ? 'bg-emerald-600 hover:bg-emerald-500 text-white' : 'bg-slate-800 text-slate-300'
                  }`}
                >
                  {t('套用修改')}
                </button>
              </div>
            </div>

            {/* Scrollable Body */}
            <div className="flex-1 overflow-y-auto p-4">
              <TableSpecialPanels
                tableKey={tableMeta.key}
                cols={editCols}
                lineIndex={selectedLine}
                rowId={currentRow.id}
                config={config}
                techConf={techConf}
                assetRevision={assetRevision}
                onUpdateCols={(next) => {
                  setEditCols(next);
                  setRowDirty(true);
                }}
                onCopyGm={handleCopyGm}
                onToast={onToast}
                onJumpTable={onJumpTable}
                onOpenScript={onOpenScript}
                onOpenSettings={onOpenSettings}
                onOpenInStudio={onOpenInStudio}
                onOpenStudioMap={onOpenStudioMap}
              />

              {/* Field Filter */}
              <div className="flex items-center justify-between mb-3">
                <div className="text-xs font-semibold text-slate-400">
                  {t('全部欄位參數')} ({tableMeta.columns.length})
                </div>
                <div className="flex items-center gap-2">
                  <input
                    value={fieldFilter}
                    onChange={(e) => setFieldFilter(e.target.value)}
                    placeholder={t('篩選欄位名稱或欄號...')}
                    className="w-52 px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-800 text-xs focus:outline-none focus:border-indigo-500"
                  />
                  <button
                    onClick={async () => {
                      await navigator.clipboard.writeText(editCols.join('\t'));
                      onToast(t('已複製整列原始 Tab 資料'));
                    }}
                    className="px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-800 hover:bg-slate-800 text-xs text-slate-300"
                  >
                    {t('複製原始列')}
                  </button>
                </div>
              </div>

              {/* All Columns Grid */}
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5">
                {filteredColumns.map((col) => {
                  const val = editCols[col.index] ?? '';
                  const exp = config.showParamExplain ? explanations[col.index] : undefined;
                  return (
                    <div
                      key={col.index}
                      className="p-2 rounded-lg bg-slate-900/60 border border-slate-800/90 flex flex-col gap-1"
                    >
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-slate-400">
                          <span className="font-mono text-slate-500 mr-1">[{col.index + 1}]</span>
                          {t(col.label)}
                        </span>
                        {col.refTable && (
                          <button
                            onClick={() => onJumpTable(col.refTable!, val)}
                            className="text-[10px] text-indigo-400 hover:text-indigo-300 flex items-center gap-0.5"
                          >
                            {col.refTable}
                            <ExternalLink className="w-2.5 h-2.5" />
                          </button>
                        )}
                      </div>
                      <input
                        value={val}
                        onChange={(e) => {
                          const next = [...editCols];
                          next[col.index] = e.target.value;
                          setEditCols(next);
                          setRowDirty(true);
                        }}
                        className="w-full px-2 py-1 rounded bg-slate-950 border border-slate-800 text-xs text-slate-100 focus:outline-none focus:border-indigo-500 tabular-nums"
                      />
                      {exp && (
                        <div className="text-[11px] text-emerald-400 truncate">
                          → {exp.name ?? t('(無對應記錄)')}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </>
        ) : (
          <div className="flex-1 flex items-center justify-center text-slate-500 text-sm">
            {t('請從左側選取一筆資料進行檢視與編輯')}
          </div>
        )}
      </div>

      {/* Modal: Display Columns Selector (Form[3]) */}
      {showColsModal && (
        <div className="fixed inset-0 bg-black/70 z-50 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl w-full max-w-lg max-h-[80vh] flex flex-col">
            <div className="p-4 border-b border-slate-800 flex items-center justify-between">
              <h3 className="font-semibold text-sm">{t('參數顯示項選擇')} — {tableMeta.key}</h3>
              <button onClick={() => setShowColsModal(false)} className="text-slate-400 hover:text-white text-xs">
                ✕
              </button>
            </div>
            <div className="p-4 overflow-y-auto grid grid-cols-2 gap-2 text-xs">
              {tableMeta.columns.map((c) => {
                const checked = visibleExtraCols.includes(c.index);
                return (
                  <label key={c.index} className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) => {
                        const next = e.target.checked
                          ? [...visibleExtraCols, c.index]
                          : visibleExtraCols.filter((x) => x !== c.index);
                        onSaveConfig({
                          visibleColumns: { ...config.visibleColumns, [tableMeta.key]: next },
                        });
                      }}
                    />
                    <span className="font-mono text-slate-500">[{c.index + 1}]</span> {t(c.label)}
                  </label>
                );
              })}
            </div>
            <div className="p-3 border-t border-slate-800 flex justify-end gap-2">
              <button
                onClick={() =>
                  onSaveConfig({ visibleColumns: { ...config.visibleColumns, [tableMeta.key]: [] } })
                }
                className="px-3 py-1 rounded-lg bg-slate-800 text-xs"
              >
                {t('重置')}
              </button>
              <button
                onClick={() => setShowColsModal(false)}
                className="px-3 py-1 rounded-lg bg-indigo-600 text-white text-xs"
              >
                {t('完成')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Renumber & Cascade (Form[38]) */}
      {showRenumberModal && (
        <div className="fixed inset-0 bg-black/70 z-50 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl w-full max-w-md p-5 space-y-4">
            <h3 className="font-semibold text-sm">{t('重新編號與查重')} ({tableMeta.key})</h3>
            <div className="text-xs text-slate-400">
              {t('已選取筆數')}：{checkedLines.size > 0 ? checkedLines.size : selectedLine !== null ? 1 : 0}
            </div>
            <div className="space-y-3 text-xs">
              <label className="block space-y-1">
                <span>{t('起始編號')}</span>
                <input
                  type="number"
                  min={1}
                  value={renumberStart}
                  onChange={(e) => setRenumberStart(Number(e.target.value) || 1)}
                  className="w-full px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-700 tabular-nums"
                />
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input type="checkbox" checked={renumberDec} onChange={(e) => setRenumberDec(e.target.checked)} />
                {t('遞減編號')}
              </label>
              <label className="flex items-center gap-2 cursor-pointer text-amber-300">
                <input
                  type="checkbox"
                  checked={renumberCascade}
                  onChange={(e) => setRenumberCascade(e.target.checked)}
                />
                {t('修改關聯檔案（同步更新所有引用此 ID 的資料表）')}
              </label>
            </div>
            <div className="flex items-center justify-between pt-2">
              <button
                onClick={async () => {
                  const res = await api.checkDuplicates(tableMeta.key);
                  onToast(
                    res.duplicates.length === 0
                      ? t('全表無重複編號！')
                      : t(`發現 ${res.duplicates.length} 組重複編號：${res.duplicates.slice(0, 5).map((d: any) => d.id).join(', ')}`)
                  );
                }}
                className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs"
              >
                {t('全表查重')}
              </button>
              <div className="flex gap-2">
                <button
                  onClick={() => setShowRenumberModal(false)}
                  className="px-3 py-1.5 rounded-lg bg-slate-800 text-xs"
                >
                  {t('取消')}
                </button>
                <button
                  onClick={handleApplyRenumber}
                  className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs"
                >
                  {t('確認執行')}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Dependencies Viewer */}
      {showDepsModal && depsData && (
        <div className="fixed inset-0 bg-black/70 z-50 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl w-full max-w-2xl max-h-[80vh] flex flex-col">
            <div className="p-4 border-b border-slate-800 flex items-center justify-between">
              <h3 className="font-semibold text-sm">
                {t('跨表關聯追蹤')} — {tableMeta.key} #{currentRow?.id}
              </h3>
              <button onClick={() => setShowDepsModal(false)} className="text-slate-400 hover:text-white text-xs">
                ✕
              </button>
            </div>
            <div className="p-4 overflow-y-auto grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <div>
                <div className="font-semibold text-sky-400 mb-2">
                  {t('正向關聯（本筆引用）')} ({depsData.forward.length})
                </div>
                <div className="space-y-1.5">
                  {depsData.forward.map((d, i) => (
                    <button
                      key={i}
                      onClick={() => {
                        setShowDepsModal(false);
                        onJumpTable(d.table, d.id);
                      }}
                      className="w-full text-left p-2 rounded-lg bg-slate-950 border border-slate-800 hover:border-indigo-500 flex items-center justify-between"
                    >
                      <span>
                        <span className="text-indigo-300 font-mono">{d.table}</span> #{d.id} {d.name}
                      </span>
                      <span className="text-[10px] text-slate-400">{t(d.relation)}</span>
                    </button>
                  ))}
                  {depsData.forward.length === 0 && <div className="text-slate-500">{t('無')}</div>}
                </div>
              </div>
              <div>
                <div className="font-semibold text-amber-400 mb-2">
                  {t('反向被關聯（被其他表引用）')} ({depsData.reverse.length})
                </div>
                <div className="space-y-1.5">
                  {depsData.reverse.map((d, i) => (
                    <button
                      key={i}
                      onClick={() => {
                        setShowDepsModal(false);
                        onJumpTable(d.table, d.id);
                      }}
                      className="w-full text-left p-2 rounded-lg bg-slate-950 border border-slate-800 hover:border-amber-500 flex items-center justify-between"
                    >
                      <span>
                        <span className="text-amber-300 font-mono">{d.table}</span> #{d.id} {d.name}
                      </span>
                      <span className="text-[10px] text-slate-400">{t(d.relation)}</span>
                    </button>
                  ))}
                  {depsData.reverse.length === 0 && <div className="text-slate-500">{t('無')}</div>}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
