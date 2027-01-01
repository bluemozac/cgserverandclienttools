import React, { useEffect, useState } from 'react';
import {
  ArrowUpDown,
  Copy,
  FileSearch,
  Map as MapIcon,
  Plus,
  RefreshCw,
  Save,
  Settings,
  Shield,
  Terminal,
  Trash2,
} from 'lucide-react';
import { api, type AppConfig, type MapInfoItem, type WarpEntry } from '../api';
import { useI18n } from '../i18n';

/* ======================== 1. MAP INFO VIEWER (Form[25]) ======================== */

export const MapInfoPanel: React.FC<{
  onJumpTable: (tableKey: string, id?: string) => void;
  onOpenStudioMap?: (filename: string, mapId?: number) => void;
}> = ({ onJumpTable, onOpenStudioMap }) => {
  const { t } = useI18n();
  const [maps, setMaps] = useState<MapInfoItem[]>([]);
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<MapInfoItem | null>(null);
  const [related, setRelated] = useState<any | null>(null);

  const loadMaps = async (reload = false) => {
    const res = await api.listMaps(search, reload);
    setMaps(res.maps);
  };

  useEffect(() => {
    const timer = setTimeout(() => loadMaps(false), 120);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    if (!selected) return;
    api.getMapRelated(selected.mapId).then(setRelated).catch(() => {});
  }, [selected]);

  return (
    <div className="flex h-full overflow-hidden">
      <div className="w-96 shrink-0 border-r border-slate-800 flex flex-col bg-slate-900/40">
        <div className="p-3 border-b border-slate-800 space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-emerald-400 flex items-center gap-1.5">
              <MapIcon className="w-4 h-4" /> {t('地圖資訊')} ({maps.length})
            </span>
            <button onClick={() => loadMaps(true)} className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 flex items-center gap-1">
              <RefreshCw className="w-3 h-3" /> {t('重新載入')}
            </button>
          </div>
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('搜尋地圖編號、名稱或檔名...')}
            className="w-full px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs"
          />
        </div>
        <div className="flex-1 overflow-y-auto divide-y divide-slate-800/50 text-xs">
          {maps.map((m) => (
            <div
              key={m.filename}
              onClick={() => setSelected(m)}
              className={`px-3 py-2 cursor-pointer flex items-center justify-between ${
                selected?.filename === m.filename ? 'bg-indigo-600/25 border-l-2 border-indigo-400' : 'hover:bg-slate-800/40'
              }`}
            >
              <div className="truncate">
                <span className="font-mono text-indigo-300 mr-2">#{m.mapId}</span>
                <span className="text-slate-100">{m.name || m.filename}</span>
              </div>
              <span className="text-[10px] font-mono text-slate-400 shrink-0">
                {m.width}×{m.height}
              </span>
            </div>
          ))}
        </div>
      </div>

      <div className="flex-1 p-5 overflow-y-auto">
        {selected ? (
          <div className="space-y-4">
            <div className="p-4 rounded-2xl bg-slate-900/70 border border-slate-800 flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-xs font-mono text-indigo-400">
                  {selected.magic} · {selected.filename}
                </div>
                <h3 className="text-lg font-bold mt-0.5">
                  #{selected.mapId} {selected.name}
                </h3>
              </div>
              <div className="flex items-center gap-3">
                <div className="text-xs text-slate-300 tabular-nums">
                  {t('尺寸')}：<strong>{selected.width} × {selected.height}</strong> · {(selected.size / 1024).toFixed(1)} KB
                </div>
                {onOpenStudioMap && (
                  <button
                    onClick={() => onOpenStudioMap(selected.filename, selected.mapId)}
                    className="px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-medium flex items-center gap-1.5 shadow"
                  >
                    <MapIcon className="w-3.5 h-3.5" />
                    {t('在視覺化地圖編輯器開啟')}
                  </button>
                )}
              </div>
            </div>

            {related && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                <div className="p-3.5 rounded-2xl bg-slate-900/60 border border-slate-800 space-y-2">
                  <div className="font-semibold text-amber-400">{t('地圖上 NPC')} ({related.npcs.length})</div>
                  <div className="max-h-60 overflow-y-auto space-y-1">
                    {related.npcs.map((n: any) => (
                      <button
                        key={n.lineIndex}
                        onClick={() => onJumpTable('Npc', n.id)}
                        className="w-full text-left p-1.5 rounded bg-slate-950 hover:bg-slate-800 flex justify-between"
                      >
                        <span>#{n.id} {n.name} ({n.type})</span>
                        <span className="font-mono text-slate-400">({n.x},{n.y})</span>
                      </button>
                    ))}
                  </div>
                </div>
                <div className="p-3.5 rounded-2xl bg-slate-900/60 border border-slate-800 space-y-2">
                  <div className="font-semibold text-rose-400">{t('遇敵區域 (EnCount)')} ({related.encounts.length})</div>
                  <div className="max-h-60 overflow-y-auto space-y-1">
                    {related.encounts.map((e: any) => (
                      <button
                        key={e.lineIndex}
                        onClick={() => onJumpTable('Encount', e.id)}
                        className="w-full text-left p-1.5 rounded bg-slate-950 hover:bg-slate-800 flex justify-between"
                      >
                        <span>EnCount #{e.id}</span>
                        <span className="font-mono text-slate-400">
                          ({e.x1},{e.y1})→({e.x2},{e.y2})
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
                <div className="p-3.5 rounded-2xl bg-slate-900/60 border border-slate-800 space-y-2 md:col-span-2">
                  <div className="font-semibold text-sky-400">{t('相關傳送點 (warp.txt)')} ({related.warps.length})</div>
                  <div className="max-h-48 overflow-y-auto grid grid-cols-1 md:grid-cols-2 gap-1.5 font-mono text-[11px]">
                    {related.warps.map((w: WarpEntry, i: number) => (
                      <div key={i} className="p-1.5 rounded bg-slate-950 border border-slate-800">
                        #{w.id}: ({w.srcMapId}: {w.srcX},{w.srcY}) → ({w.dstMapId}: {w.dstX},{w.dstY})
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="h-full flex items-center justify-center text-slate-500 text-sm">{t('請選擇左側地圖查看詳情與關聯資料')}</div>
        )}
      </div>
    </div>
  );
};

/* ======================== 2. WARP EDITOR (Form[27]) ======================== */

export const WarpEditorPanel: React.FC<{ onToast: (m: string) => void }> = ({ onToast }) => {
  const { t } = useI18n();
  const [warps, setWarps] = useState<WarpEntry[]>([]);
  const [search, setSearch] = useState('');
  const [addReverse, setAddReverse] = useState(true);
  const [form, setForm] = useState<WarpEntry>({
    id: '',
    srcMapId: '1000',
    srcX: '100',
    srcY: '100',
    dstMapId: '1001',
    dstX: '10',
    dstY: '10',
    comment: '',
  });

  const load = async () => {
    const res = await api.getWarps();
    setWarps(res.warps);
  };
  useEffect(() => {
    load();
  }, []);

  const handleAdd = () => {
    const maxId = warps.reduce((m, w) => Math.max(m, Number(w.id) || 0), 0);
    const id1 = form.id.trim() || String(maxId + 1);
    const items: WarpEntry[] = [{ ...form, id: id1 }];
    if (addReverse) {
      items.push({
        id: String((Number(id1) || maxId + 1) + 1),
        srcMapId: form.dstMapId,
        srcX: form.dstX,
        srcY: form.dstY,
        dstMapId: form.srcMapId,
        dstX: form.srcX,
        dstY: form.srcY,
        comment: form.comment ? `${form.comment}(反)` : '',
      });
    }
    setWarps([...warps, ...items]);
    onToast(t(addReverse ? '已新增正向與反向雙向傳送點（請點擊儲存）' : '已新增傳送點（請點擊儲存）'));
  };

  const handleSave = async () => {
    const res = await api.saveWarps(warps);
    onToast(t(`已儲存 ${res.count} 筆傳送設定至 warp.txt`));
  };

  const filtered = warps.filter((w) =>
    !search.trim()
      ? true
      : `${w.id} ${w.srcMapId} ${w.dstMapId} ${w.comment || ''}`.toLowerCase().includes(search.toLowerCase())
  );

  return (
    <div className="p-5 overflow-y-auto h-full space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-bold">{t('地圖傳送設定 (warp.txt)')} ({warps.length})</h2>
        <div className="flex items-center gap-2 text-xs">
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('搜尋編號或地圖 ID...')}
            className="px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-800"
          />
          <button
            onClick={() => setWarps([...warps].sort((a, b) => (Number(a.id) || 0) - (Number(b.id) || 0)))}
            className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 flex items-center gap-1"
          >
            <ArrowUpDown className="w-3.5 h-3.5" /> {t('編號排序')}
          </button>
          <button
            onClick={handleSave}
            className="px-4 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium flex items-center gap-1"
          >
            <Save className="w-3.5 h-3.5" /> {t('儲存 warp.txt')}
          </button>
        </div>
      </div>

      {/* Add Form */}
      <div className="p-3.5 rounded-2xl bg-slate-900/70 border border-slate-800 flex flex-wrap items-end gap-2 text-xs">
        {(
          [
            ['id', '編號(留空自增)'],
            ['srcMapId', '起點地圖ID'],
            ['srcX', '起點X'],
            ['srcY', '起點Y'],
            ['dstMapId', '到達地圖ID'],
            ['dstX', '到達X'],
            ['dstY', '到達Y'],
          ] as const
        ).map(([k, lbl]) => (
          <label key={k} className="space-y-1">
            <span className="text-[11px] text-slate-400">{t(lbl)}</span>
            <input
              value={form[k] || ''}
              onChange={(e) => setForm((p) => ({ ...p, [k]: e.target.value }))}
              className="w-24 px-2 py-1 rounded bg-slate-950 border border-slate-700 tabular-nums"
            />
          </label>
        ))}
        <label className="flex items-center gap-1.5 pb-1 cursor-pointer">
          <input type="checkbox" checked={addReverse} onChange={(e) => setAddReverse(e.target.checked)} />
          {t('同時添加反向')}
        </label>
        <button
          onClick={handleAdd}
          className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-medium flex items-center gap-1"
        >
          <Plus className="w-3.5 h-3.5" /> {t('添加')}
        </button>
      </div>

      <div className="rounded-2xl bg-slate-900/70 border border-slate-800 overflow-hidden">
        <div className="max-h-[480px] overflow-y-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-950 text-slate-400 sticky top-0">
              <tr>
                <th className="px-3 py-2">{t('編號')}</th>
                <th className="px-3 py-2">{t('起點地圖')}</th>
                <th className="px-3 py-2">{t('起點座標')}</th>
                <th className="px-3 py-2">{t('目標地圖')}</th>
                <th className="px-3 py-2">{t('目標座標')}</th>
                <th className="px-3 py-2 w-12"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60 font-mono">
              {filtered.slice(0, 400).map((w, idx) => (
                <tr key={`${w.id}-${idx}`} className="hover:bg-slate-800/30">
                  <td className="px-3 py-1.5 text-indigo-300">{w.id}</td>
                  <td className="px-3 py-1.5">{w.srcMapId}</td>
                  <td className="px-3 py-1.5 text-slate-300">
                    ({w.srcX}, {w.srcY})
                  </td>
                  <td className="px-3 py-1.5">{w.dstMapId}</td>
                  <td className="px-3 py-1.5 text-emerald-300">
                    ({w.dstX}, {w.dstY})
                  </td>
                  <td className="px-3 py-1.5">
                    <button
                      onClick={() => setWarps(warps.filter((x) => x !== w))}
                      className="text-rose-400 hover:text-rose-300"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};

/* ======================== 3. SERVER LOG VIEWER (Form[34]) ======================== */

export const LogViewerPanel: React.FC<{ config: AppConfig; onToast: (m: string) => void }> = ({ config, onToast }) => {
  const { t } = useI18n();
  const [cat, setCat] = useState('all');
  const [files, setFiles] = useState<Array<{ name: string; relPath: string; size: number }>>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [keyword, setKeyword] = useState('');
  const [result, setResult] = useState<{
    totalMatched: number;
    matches: Array<{ file: string; lineNo: number; text: string; itemId?: string; mapCoord?: string }>;
    statSummary: Array<{ key: string; count: number }>;
  } | null>(null);
  const [showStats, setShowStats] = useState(false);

  const loadFiles = async () => {
    const res = await api.listLogs(cat);
    setFiles(res.files);
  };
  useEffect(() => {
    loadFiles();
  }, [cat]);

  const handleSearch = async () => {
    const list = [...selected];
    if (list.length === 0) {
      onToast(t('請先勾選左側日誌檔案'));
      return;
    }
    const res = await api.queryLogs(list, keyword);
    setResult(res);
    onToast(t(`日誌查詢完成：共命中 ${res.totalMatched} 條`));
  };

  return (
    <div className="flex h-full overflow-hidden">
      <div className="w-72 shrink-0 border-r border-slate-800 flex flex-col bg-slate-900/40">
        <div className="p-3 border-b border-slate-800 space-y-2 text-xs">
          <div className="font-semibold text-amber-400 flex items-center gap-1.5">
            <FileSearch className="w-4 h-4" /> {t('日誌檔案')} ({files.length})
          </div>
          <select
            value={cat}
            onChange={(e) => setCat(e.target.value)}
            className="w-full px-2 py-1.5 rounded-lg bg-slate-950 border border-slate-700"
          >
            <option value="all">{t('全部日誌')}</option>
            <option value="item">item</option>
            <option value="pet">pet</option>
            <option value="gold">gold</option>
            <option value="talk">talk</option>
            <option value="login">login</option>
          </select>
        </div>
        <div className="flex-1 overflow-y-auto divide-y divide-slate-800/50 text-xs">
          {files.map((f) => (
            <label key={f.relPath} className="px-3 py-2 flex items-center gap-2 hover:bg-slate-800/40 cursor-pointer">
              <input
                type="checkbox"
                checked={selected.has(f.relPath)}
                onChange={(e) => {
                  const next = new Set(selected);
                  if (e.target.checked) next.add(f.relPath);
                  else next.delete(f.relPath);
                  setSelected(next);
                }}
              />
              <span className="truncate flex-1 font-mono text-[11px]">{f.relPath}</span>
            </label>
          ))}
          {files.length === 0 && <div className="p-6 text-center text-slate-500">{t('LOG 目錄無符合檔案')}</div>}
        </div>
      </div>

      <div className="flex-1 flex flex-col p-4 overflow-hidden space-y-3">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <input
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder={t('輸入角色名、帳號、道具編號或關鍵字...')}
            className="flex-1 px-3 py-1.5 rounded-xl bg-slate-900 border border-slate-700"
          />
          <button
            onClick={handleSearch}
            className="px-4 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-medium"
          >
            {t('查詢日誌')}
          </button>
          <button
            onClick={() => setShowStats((s) => !s)}
            className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700"
          >
            {showStats ? t('檢視明細') : t('統計彙總')}
          </button>
        </div>

        <div className="flex-1 overflow-y-auto rounded-2xl bg-slate-900/70 border border-slate-800 p-3 font-mono text-xs">
          {result ? (
            showStats ? (
              <div className="space-y-1">
                {result.statSummary.map((st, i) => (
                  <div key={i} className="flex justify-between p-1.5 rounded bg-slate-950">
                    <span>{st.key}</span>
                    <span className="text-amber-300">{st.count}</span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="space-y-1">
                {result.matches.map((m, i) => (
                  <div key={i} className="p-1.5 rounded bg-slate-950/80 flex items-center gap-2 hover:bg-slate-800/50">
                    <span className="text-slate-500 shrink-0">
                      {m.file}:{m.lineNo}
                    </span>
                    <span className="flex-1 break-all text-slate-200">{m.text}</span>
                    {m.itemId && (
                      <button
                        onClick={() => {
                          navigator.clipboard.writeText(`[${config.gmPassword} additemmax ${m.itemId}]`);
                          onToast(t(`已複製 GM 製造道具指令 (${m.itemId})`));
                        }}
                        className="px-1.5 py-0.5 rounded bg-indigo-500/20 text-indigo-300 shrink-0"
                      >
                        Add
                      </button>
                    )}
                    {m.mapCoord && (
                      <button
                        onClick={() => {
                          navigator.clipboard.writeText(`[${config.gmPassword} warp ${m.mapCoord}]`);
                          onToast(t(`已複製 GM 傳送指令 (${m.mapCoord})`));
                        }}
                        className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 shrink-0"
                      >
                        Warp
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )
          ) : (
            <div className="h-full flex items-center justify-center text-slate-500 font-sans">
              {t('請勾選左側日誌檔案並點擊查詢')}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

/* ======================== 4. GM ACCOUNTS & COMMANDS (Form[26] + Form[39]) ======================== */

const GM_TEMPLATES = [
  { group: '系統', name: '公告訊息', cmd: 'announce', args: '全服公告內容' },
  { group: '系統', name: '重置 EnemyAI', cmd: 'resetenemyai', args: '' },
  { group: '玩家', name: '設定職業', cmd: 'setjob', args: '職業編號' },
  { group: '玩家', name: '設定技能', cmd: 'setskill', args: '0 技能編號' },
  { group: '玩家', name: '設定技能欄數', cmd: 'setskillslot', args: '15' },
  { group: '玩家', name: '製造道具', cmd: 'additem', args: '道具編號' },
  { group: '玩家', name: '製造一組道具', cmd: 'additemmax', args: '道具編號' },
  { group: '玩家', name: '製造寵物', cmd: 'makepet', args: 'Enemy編號' },
  { group: '玩家', name: '設定晉級標旗', cmd: 'setendflg', args: '93' },
  { group: '玩家', name: '變身形象', cmd: 'metamo', args: '圖檔編號' },
  { group: '地圖', name: '傳送至座標', cmd: 'warp', args: '地圖ID X Y' },
  { group: '戰鬥', name: '觸發遇敵', cmd: 'encount', args: 'Group編號' },
];

export const GmToolsPanel: React.FC<{
  config: AppConfig;
  onSaveConfig: (patch: Partial<AppConfig>) => Promise<void>;
  onToast: (m: string) => void;
}> = ({ config, onSaveConfig, onToast }) => {
  const { t } = useI18n();
  const [accountsText, setAccountsText] = useState('');
  const [cmdInput, setCmdInput] = useState('warp');
  const [argsInput, setArgsInput] = useState('1000 100 100');

  useEffect(() => {
    api.getGmAccounts().then((r) => setAccountsText(r.accounts.join('\n'))).catch(() => {});
  }, []);

  const composed = `[${config.gmPassword} ${cmdInput}${argsInput.trim() ? ' ' + argsInput.trim() : ''}]`;

  const copyCmd = async (c: string) => {
    await navigator.clipboard.writeText(c);
    await onSaveConfig({ gmHistory: [c, ...config.gmHistory.filter((h) => h !== c)].slice(0, 50) });
    onToast(`${t('GM 指令已複製')}: ${c}`);
  };

  return (
    <div className="p-5 overflow-y-auto h-full grid grid-cols-1 lg:grid-cols-3 gap-4">
      {/* GM Accounts */}
      <div className="p-4 rounded-2xl bg-slate-900/70 border border-slate-800 flex flex-col space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold flex items-center gap-1.5 text-emerald-400">
            <Shield className="w-4 h-4" /> {t('GM 帳號設定 (debugger.txt)')}
          </h3>
          <button
            onClick={async () => {
              const res = await api.saveGmAccounts(accountsText.split(/\r?\n/));
              onToast(t(`已儲存 ${res.count} 個 GM 帳號至 debugger.txt`));
            }}
            className="px-3 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs flex items-center gap-1"
          >
            <Save className="w-3.5 h-3.5" /> {t('儲存')}
          </button>
        </div>
        <p className="text-[11px] text-slate-400">{t('每行填寫一個擁有 GM 權限的玩家帳號')}</p>
        <textarea
          value={accountsText}
          onChange={(e) => setAccountsText(e.target.value)}
          rows={16}
          className="flex-1 p-3 rounded-xl bg-slate-950 border border-slate-800 font-mono text-xs"
        />
      </div>

      {/* GM Command Builder */}
      <div className="lg:col-span-2 p-4 rounded-2xl bg-slate-900/70 border border-slate-800 space-y-4">
        <h3 className="text-sm font-semibold flex items-center gap-1.5 text-indigo-400">
          <Terminal className="w-4 h-4" /> {t('GM 指令管理器')}
        </h3>

        <div className="grid grid-cols-2 md:grid-cols-3 gap-2 text-xs">
          {GM_TEMPLATES.map((tpl, i) => (
            <button
              key={i}
              onClick={() => {
                setCmdInput(tpl.cmd);
                setArgsInput(tpl.args);
              }}
              className="p-2 rounded-xl bg-slate-950 border border-slate-800 hover:border-indigo-500 text-left"
            >
              <div className="text-[10px] text-slate-500">{t(tpl.group)}</div>
              <div className="font-medium text-slate-200">{t(tpl.name)}</div>
              <div className="font-mono text-[11px] text-indigo-300">{tpl.cmd}</div>
            </button>
          ))}
        </div>

        <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 space-y-2.5 text-xs">
          <div className="flex flex-wrap gap-2">
            <input
              value={cmdInput}
              onChange={(e) => setCmdInput(e.target.value)}
              placeholder={t('指令名')}
              className="w-40 px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 font-mono"
            />
            <input
              value={argsInput}
              onChange={(e) => setArgsInput(e.target.value)}
              placeholder={t('參數')}
              className="flex-1 px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 font-mono"
            />
            <button
              onClick={() => copyCmd(composed)}
              className="px-4 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium flex items-center gap-1"
            >
              <Copy className="w-3.5 h-3.5" /> {t('複製合成指令')}
            </button>
          </div>
          <div className="font-mono text-emerald-300 px-1">{composed}</div>
        </div>

        <div className="space-y-1.5">
          <div className="text-xs text-slate-400">{t('最近使用歷史')} ({config.gmHistory.length})</div>
          <div className="max-h-44 overflow-y-auto space-y-1">
            {config.gmHistory.map((h, i) => (
              <div key={i} className="px-2.5 py-1.5 rounded-lg bg-slate-950 flex items-center justify-between text-xs font-mono">
                <span className="text-slate-300 truncate">{h}</span>
                <button onClick={() => copyCmd(h)} className="text-indigo-400 hover:text-indigo-300 ml-2">
                  {t('複製')}
                </button>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};

/* ======================== 5. APP SETTINGS (Form[5] — NO UPDATER/ADS) ======================== */

export const SettingsPanel: React.FC<{
  config: AppConfig;
  onSaveConfig: (patch: Partial<AppConfig>) => Promise<void>;
  onReloadAll: () => void;
  onToast: (m: string) => void;
}> = ({ config, onSaveConfig, onReloadAll, onToast }) => {
  const { t, setLang } = useI18n();
  const [draft, setDraft] = useState<AppConfig>(config);
  const [gfxStatus, setGfxStatus] = useState<{
    gifDir: string;
    exists: boolean;
    looseCount: number;
    binGraphicCount: number;
    binAnimeCount: number;
  } | null>(null);

  useEffect(() => {
    setDraft(config);
    api.getGraphicStatus().then(setGfxStatus).catch(() => {});
  }, [config]);

  const handleSave = async () => {
    await onSaveConfig(draft);
    setLang(draft.language);
    const gs = await api.reindexGraphics();
    setGfxStatus(gs);
    onToast(
      t(
        `程式設定已儲存（圖檔索引：GIF/PNG ${gs.looseCount} 張 · 客戶端 .bin 圖檔 ${gs.binGraphicCount} / 動畫 ${gs.binAnimeCount}）`
      )
    );
  };

  return (
    <div className="p-5 overflow-y-auto h-full max-w-4xl mx-auto space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-base font-bold flex items-center gap-2">
          <Settings className="w-5 h-5 text-indigo-400" /> {t('程式設定')}
        </h2>
        <div className="flex gap-2">
          <button
            onClick={onReloadAll}
            className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs"
          >
            {t('重新載入全部資料')}
          </button>
          <button
            onClick={handleSave}
            className="px-4 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium flex items-center gap-1"
          >
            <Save className="w-3.5 h-3.5" /> {t('儲存設定')}
          </button>
        </div>
      </div>

      {/* Directory Paths */}
      <div className="p-4 rounded-2xl bg-slate-900/70 border border-slate-800 space-y-3 text-xs">
        <div className="font-semibold text-sky-400">{t('目錄與路徑')}</div>
        {(
          [
            ['dataDir', 'DATA 資料目錄'],
            ['logDir', '伺服器 LOG 目錄'],
            ['gifDir', '圖檔目錄（支援 GIF/PNG 資料夾或客戶端 bin 目錄）'],
            ['gmPassword', 'GM 指令密碼前綴'],
          ] as const
        ).map(([k, lbl]) => (
          <label key={k} className="grid grid-cols-1 md:grid-cols-4 gap-2 items-center">
            <span className="text-slate-300">{t(lbl)}</span>
            <input
              value={draft[k]}
              onChange={(e) => setDraft((p) => ({ ...p, [k]: e.target.value }))}
              className="md:col-span-3 px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-700 font-mono"
            />
          </label>
        ))}
        {gfxStatus && (
          <div className="pt-1 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400 border-t border-slate-800/70">
            <span>
              {t('圖檔索引狀態')}：
              {gfxStatus.exists ? (
                <span className="text-emerald-400">
                  {t('已載入')} GIF/PNG/BMP <strong>{gfxStatus.looseCount}</strong> {t('張')} ·{' '}
                  {t('客戶端 .bin 圖檔')} <strong>{gfxStatus.binGraphicCount}</strong> / {t('動畫')}{' '}
                  <strong>{gfxStatus.binAnimeCount}</strong>
                </span>
              ) : (
                <span className="text-amber-400">
                  {t('請填入 GIF/PNG 圖檔目錄，或魔力寶貝客戶端 bin 目錄（含 GraphicInfo*.bin / Graphic*.bin / AnimeInfo*.bin / palet_*.cgp）')}
                </span>
              )}
            </span>
            <button
              onClick={async () => {
                await onSaveConfig({ gifDir: draft.gifDir, graphicOffset: draft.graphicOffset });
                const gs = await api.reindexGraphics();
                setGfxStatus(gs);
                onToast(t(`已重新掃描圖檔目錄：GIF/PNG ${gs.looseCount} 張，.bin 圖檔 ${gs.binGraphicCount} 張`));
              }}
              className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200"
            >
              {t('立即掃描圖檔')}
            </button>
          </div>
        )}
      </div>

      {/* File I/O Options */}
      <div className="p-4 rounded-2xl bg-slate-900/70 border border-slate-800 space-y-3 text-xs">
        <div className="font-semibold text-amber-400">{t('檔案讀寫與編碼')}</div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <label className="space-y-1">
            <span className="text-slate-400">{t('檔案編碼')}</span>
            <select
              value={draft.encoding}
              onChange={(e) => setDraft((p) => ({ ...p, encoding: e.target.value as any }))}
              className="w-full px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700"
            >
              <option value="auto">{t('自動偵測並保留原檔編碼（推薦）')}</option>
              <option value="big5">Big5 (CP950 繁體)</option>
              <option value="gb18030">GB18030 / GBK (簡體)</option>
              <option value="utf8">UTF-8</option>
            </select>
          </label>
          <label className="space-y-1">
            <span className="text-slate-400">{t('換行格式')}</span>
            <select
              value={draft.lineEnding}
              onChange={(e) => setDraft((p) => ({ ...p, lineEnding: e.target.value as any }))}
              className="w-full px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700"
            >
              <option value="crlf">CR/LF (Windows)</option>
              <option value="lf">LF (UNIX / Linux)</option>
              <option value="cr">CR (Mac OS)</option>
            </select>
          </label>
          <label className="space-y-1">
            <span className="text-slate-400">{t('新增記錄插入位置')}</span>
            <select
              value={draft.insertPosition}
              onChange={(e) => setDraft((p) => ({ ...p, insertPosition: e.target.value as any }))}
              className="w-full px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700"
            >
              <option value="end">{t('檔案尾（預設）')}</option>
              <option value="current">{t('目前位置之後')}</option>
              <option value="start">{t('檔案首')}</option>
            </select>
          </label>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 pt-2">
          {(
            [
              ['autoBackup', '寫入檔案前自動備份至 _datatools_bak'],
              ['commentDelete', '刪除時以「#」註解代替物理刪除'],
              ['autoIdOnInsert', '插入新資料時自動遞增編號'],
              ['autoSave', '套用修改後自動寫回硬碟檔案'],
              ['showParamExplain', '自動顯示跨表編號名稱解釋'],
              ['showGraphic', '顯示圖檔預覽'],
              ['useBaseNameForEnemy', '以 EnemyBase 名稱代替 Enemy 顯示'],
              ['cap240', '魔物能力模擬啟用攻防 240 修正'],
            ] as const
          ).map(([k, lbl]) => (
            <label key={k} className="flex items-center gap-2 cursor-pointer text-slate-200">
              <input
                type="checkbox"
                checked={draft[k]}
                onChange={(e) => setDraft((p) => ({ ...p, [k]: e.target.checked }))}
              />
              {t(lbl)}
            </label>
          ))}
        </div>
      </div>

      {/* Interface & Rules */}
      <div className="p-4 rounded-2xl bg-slate-900/70 border border-slate-800 grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
        <label className="space-y-1">
          <span className="text-slate-400">{t('介面語言')}</span>
          <select
            value={draft.language}
            onChange={(e) => setDraft((p) => ({ ...p, language: e.target.value as any }))}
            className="w-full px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700"
          >
            <option value="zh-TW">繁體中文 (預設)</option>
            <option value="zh-CN">简体中文</option>
          </select>
        </label>
        <label className="space-y-1">
          <span className="text-slate-400">{t('技能最高等級')}</span>
          <select
            value={draft.maxSkillLevel}
            onChange={(e) => setDraft((p) => ({ ...p, maxSkillLevel: Number(e.target.value) as 10 | 15 }))}
            className="w-full px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700"
          >
            <option value={10}>10 {t('級')}</option>
            <option value={15}>15 {t('級')}</option>
          </select>
        </label>
        <label className="space-y-1">
          <span className="text-slate-400">{t('圖檔編號偏移')}</span>
          <input
            type="number"
            value={draft.graphicOffset}
            onChange={(e) => setDraft((p) => ({ ...p, graphicOffset: Number(e.target.value) || 0 }))}
            className="w-full px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700 tabular-nums"
          />
        </label>
      </div>
    </div>
  );
};
