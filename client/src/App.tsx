import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Database,
  Dices,
  ExternalLink,
  FileCode2,
  FileSearch,
  Film,
  Filter,
  FolderTree,
  Image as ImageIcon,
  Languages,
  Layers,
  Map as MapIcon,
  MessageSquareText,
  Navigation,
  Package,
  RefreshCw,
  Settings,
  Shield,
  Swords,
} from 'lucide-react';
import { api, type AppConfig, type CategoryNode, type TableMeta, type TableStatus } from './api';
import { I18nProvider, useI18n } from './i18n';
import { TableWorkspace } from './components/TableWorkspace';
import { CombatSimulatorPanel, GiveItemSimulatorPanel } from './components/SimulatorsPanel';
import { DialogFormatterPanel } from './components/DialogFormatterPanel';
import { ScriptEditorPanel } from './components/ScriptEditorPanel';
import { AdvancedQueryPanel } from './components/AdvancedQueryPanel';
import { CategoryManagerPanel, DataExportPanel } from './components/ExportAndCategoryPanel';
import { GmToolsPanel, LogViewerPanel, MapInfoPanel, SettingsPanel, WarpEditorPanel } from './components/ServerToolsPanels';

type ViewId =
  | `table:${string}`
  | 'studio:graphics'
  | 'studio:animations'
  | 'studio:maps'
  | 'tool:query'
  | 'tool:export'
  | 'tool:script'
  | 'tool:dialog'
  | 'tool:combat'
  | 'tool:giveitem'
  | 'tool:categories'
  | 'tool:maps'
  | 'tool:warps'
  | 'tool:logs'
  | 'tool:gm'
  | 'tool:settings';

const TABLE_GROUPS: Array<{ key: TableMeta['group']; label: string }> = [
  { key: 'monster', label: '魔物系統' },
  { key: 'encounter', label: '遇敵與迷宮' },
  { key: 'item', label: '道具與合成' },
  { key: 'job', label: '職業系統' },
  { key: 'skill', label: '技能系統' },
  { key: 'npc', label: 'NPC 配置' },
  { key: 'msg', label: '對話訊息' },
  { key: 'title', label: '稱號系統' },
];

const AppShell: React.FC = () => {
  const { lang, setLang, t } = useI18n();
  const [loading, setLoading] = useState(true);
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [tables, setTables] = useState<TableMeta[]>([]);
  const [statusMap, setStatusMap] = useState<Record<string, TableStatus>>({});
  const [techConf, setTechConf] = useState<Record<string, Record<string, string>>>({});
  const [scriptBase, setScriptBase] = useState<Array<{ id: string; cmd: string; target: string; desc: string }>>([]);
  const [events, setEvents] = useState<Array<{ id: string; flag: string; note: string }>>([]);
  const [categories, setCategories] = useState<CategoryNode[]>([]);

  const [activeView, setActiveView] = useState<ViewId>('table:Enemy');
  const [jumpTargetId, setJumpTargetId] = useState<string | undefined>(undefined);
  const [scriptTargetFile, setScriptTargetFile] = useState<string | undefined>(undefined);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [toast, setToast] = useState<string>('');
  const [loadingAll, setLoadingAll] = useState(false);
  const [assetRevision, setAssetRevision] = useState(0);

  // Persistent CG Asset Studio iframe bridge
  const [studioMounted, setStudioMounted] = useState(false);
  const studioIframeRef = useRef<HTMLIFrameElement | null>(null);
  const studioReadyRef = useRef(false);
  const pendingStudioMsgsRef = useRef<any[]>([]);

  const isStudioView = activeView.startsWith('studio:');

  const postToStudio = useCallback((payload: any) => {
    setStudioMounted(true);
    if (studioReadyRef.current && studioIframeRef.current?.contentWindow) {
      studioIframeRef.current.contentWindow.postMessage(payload, '*');
    } else {
      pendingStudioMsgsRef.current.push(payload);
    }
  }, []);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(''), 3500);
    return () => clearTimeout(timer);
  }, [toast]);

  const refreshStatus = useCallback(async () => {
    try {
      const res = await api.getTableStatus();
      setStatusMap(Object.fromEntries(res.tables.map((s) => [s.key, s])));
    } catch {
      // ignore
    }
  }, []);

  const bootstrap = useCallback(async () => {
    setLoading(true);
    try {
      const [meta, catRes] = await Promise.all([api.getMeta(), api.getCategories()]);
      setConfig(meta.config);
      setLang(meta.config.language || 'zh-TW');
      setTables(meta.tables);
      setTechConf(meta.techConf);
      setScriptBase(meta.scriptBase);
      setEvents(meta.events);
      setStatusMap(Object.fromEntries(meta.status.map((s) => [s.key, s])));
      setCategories(catRes.categories);
    } catch (e: any) {
      showToast(`後端連線失敗: ${e.message}`);
    } finally {
      setLoading(false);
    }
  }, [setLang, showToast]);

  useEffect(() => {
    bootstrap();
  }, [bootstrap]);

  const handleSaveConfig = useCallback(async (patch: Partial<AppConfig>) => {
    const next = await api.saveConfig(patch);
    setConfig(next);
    if (patch.gifDir !== undefined || patch.dataDir !== undefined) {
      setAssetRevision((r) => r + 1);
      if (studioReadyRef.current && studioIframeRef.current?.contentWindow) {
        studioIframeRef.current.contentWindow.postMessage({ type: 'cg-studio-reload' }, '*');
      }
    }
  }, []);

  const handleSaveCategories = useCallback(async (cats: CategoryNode[]) => {
    const next = await api.saveCategories(cats);
    setCategories(next);
  }, []);

  const handleLoadAll = async (force = false) => {
    setLoadingAll(true);
    try {
      await api.loadAllTables(force);
      await refreshStatus();
      showToast(t('全部 22 類資料檔案已載入完成'));
    } catch (e: any) {
      showToast(e.message);
    } finally {
      setLoadingAll(false);
    }
  };

  const handleJumpTable = useCallback((tableKey: string, id?: string) => {
    setJumpTargetId(id);
    setActiveView(`table:${tableKey}`);
  }, []);

  const handleOpenScript = useCallback((filename: string) => {
    setScriptTargetFile(filename);
    setActiveView('tool:script');
  }, []);

  const handleOpenStudioMode = useCallback(
    (mode: 'graphics' | 'animations' | 'maps') => {
      setActiveView(`studio:${mode}`);
      postToStudio({ type: 'cg-studio-mode', mode });
    },
    [postToStudio]
  );

  const handleOpenInStudio = useCallback(
    (kind: 'anime' | 'tile', id: string) => {
      const clean = id.trim();
      if (!clean || clean === '0') return;
      if (kind === 'anime') {
        setActiveView('studio:animations');
        postToStudio({ type: 'cg-studio-jump-anime', animeId: Number(clean) });
      } else {
        setActiveView('studio:graphics');
        postToStudio({ type: 'cg-studio-jump-tile', tileId: Number(clean) });
      }
    },
    [postToStudio]
  );

  const handleOpenStudioMap = useCallback(
    (filename: string, mapId?: number) => {
      setActiveView('studio:maps');
      postToStudio({ type: 'cg-studio-open-map', filename, mapId });
    },
    [postToStudio]
  );

  // Listen to messages from embedded CG Asset Studio iframe
  useEffect(() => {
    const onMessage = (ev: MessageEvent) => {
      const msg = ev.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'cg-studio-ready') {
        studioReadyRef.current = true;
        const win = studioIframeRef.current?.contentWindow;
        if (win && pendingStudioMsgsRef.current.length > 0) {
          for (const p of pendingStudioMsgsRef.current) {
            win.postMessage(p, '*');
          }
          pendingStudioMsgsRef.current = [];
        }
      } else if (msg.type === 'cg-jump-server') {
        if (msg.table === '__warp') {
          setActiveView('tool:warps');
          showToast(t('已跳轉至地圖傳送設定 (warp.txt)'));
        } else if (msg.table) {
          handleJumpTable(msg.table, msg.id);
          showToast(t(`已跳轉至伺服端 ${msg.table} #${msg.id}`));
        }
      } else if (msg.type === 'cg-assets-changed') {
        setAssetRevision((r) => r + 1);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [handleJumpTable, showToast, t]);

  const toggleLang = async () => {
    const next = lang === 'zh-TW' ? 'zh-CN' : 'zh-TW';
    setLang(next);
    if (config) {
      await handleSaveConfig({ language: next });
    }
  };

  const activeTableMeta = useMemo(() => {
    if (!activeView.startsWith('table:')) return null;
    const key = activeView.slice(6);
    return tables.find((tb) => tb.key === key) || null;
  }, [activeView, tables]);

  const dirtyCount = useMemo(
    () => Object.values(statusMap).filter((s) => s.dirty).length,
    [statusMap]
  );

  if (loading || !config) {
    return (
      <div className="h-screen w-screen flex items-center justify-center bg-slate-950 text-slate-300 text-sm">
        <RefreshCw className="w-5 h-5 animate-spin mr-2 text-indigo-400" />
        {t('正在初始化 DaTaTools Web...')}
      </div>
    );
  }

  return (
    <div className="h-screen w-screen flex flex-col bg-slate-950 text-slate-100 overflow-hidden">
      {/* TOP HEADER BAR — Completely offline, zero updater/forum/ad links */}
      <header className="h-12 shrink-0 border-b border-slate-800 bg-slate-900/90 px-4 flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-7 h-7 rounded-lg bg-gradient-to-br from-indigo-500 to-sky-500 flex items-center justify-center font-bold text-xs text-white shadow">
            DT
          </div>
          <div className="flex items-center gap-2">
            <span className="font-bold text-sm tracking-wide">DaTaTools × CG Asset Studio</span>
            <span className="text-[11px] px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
              {t('伺服端＋客戶端整合離線版')}
            </span>
          </div>
          <span className="hidden xl:inline text-xs font-mono text-slate-400 truncate max-w-md">
            {config.dataDir}
          </span>
        </div>

        <div className="flex items-center gap-2 text-xs">
          {dirtyCount > 0 && (
            <span className="px-2 py-1 rounded-lg bg-amber-500/20 text-amber-300 border border-amber-500/30">
              {dirtyCount} {t('個檔案未儲存')}
            </span>
          )}
          <button
            onClick={() => handleLoadAll(true)}
            disabled={loadingAll}
            className="px-3 py-1.5 rounded-lg bg-indigo-600/25 hover:bg-indigo-600/35 text-indigo-200 border border-indigo-500/30 flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingAll ? 'animate-spin' : ''}`} />
            {t('載入全部資源')}
          </button>
          <button
            onClick={toggleLang}
            className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 flex items-center gap-1.5"
            title={t('切換繁體／簡體中文')}
          >
            <Languages className="w-3.5 h-3.5 text-sky-400" />
            {lang === 'zh-TW' ? '繁體中文' : '简体中文'}
          </button>
          <button
            onClick={() => setActiveView('tool:settings')}
            className={`p-1.5 rounded-lg border ${
              activeView === 'tool:settings'
                ? 'bg-indigo-600 text-white border-indigo-500'
                : 'bg-slate-800 hover:bg-slate-700 text-slate-300 border-slate-700'
            }`}
            title={t('程式設定')}
          >
            <Settings className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* BODY: Left Navigation Rail + Active Workspace */}
      <div className="flex-1 flex overflow-hidden">
        <aside className="w-60 shrink-0 border-r border-slate-800 bg-slate-900/50 overflow-y-auto p-2.5 space-y-3 select-none">
          {/* Client Asset Studio Section */}
          <div className="space-y-0.5 pb-2 border-b border-slate-800">
            <div className="px-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-sky-400 flex items-center justify-between">
              <span className="flex items-center gap-1.5">
                <Layers className="w-3 h-3" /> {t('客戶端素材與地圖')}
              </span>
              <a
                href="/studio/"
                target="_blank"
                rel="noreferrer"
                title={t('於新分頁獨立開啟 CG Asset Studio')}
                className="text-slate-500 hover:text-sky-300"
              >
                <ExternalLink className="w-3 h-3" />
              </a>
            </div>
            {(
              [
                ['studio:graphics', 'graphics', '圖片素材庫 (Graphics .bin)', ImageIcon],
                ['studio:animations', 'animations', '動畫精靈編輯 (Animations)', Film],
                ['studio:maps', 'maps', '視覺化地圖編輯器 (LS2MAP)', MapIcon],
              ] as const
            ).map(([vid, mode, lbl, Icon]) => (
              <button
                key={vid}
                onClick={() => handleOpenStudioMode(mode)}
                className={`w-full px-2.5 py-1.5 rounded-lg text-left text-xs flex items-center gap-2 transition-colors ${
                  activeView === vid
                    ? 'bg-sky-600 text-white font-medium shadow-sm'
                    : 'text-sky-100/90 hover:bg-sky-500/15'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{t(lbl)}</span>
              </button>
            ))}
          </div>

          {/* 22 Core Tables by Group */}
          <div className="space-y-1">
            <div className="px-2 text-[10px] font-semibold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
              <Database className="w-3 h-3" /> {t('伺服端資料編輯 (22 表)')}
            </div>
            {TABLE_GROUPS.map((grp) => {
              const items = tables.filter((tb) => tb.group === grp.key);
              const collapsed = collapsedGroups[grp.key];
              return (
                <div key={grp.key} className="space-y-0.5">
                  <button
                    onClick={() => setCollapsedGroups((p) => ({ ...p, [grp.key]: !p[grp.key] }))}
                    className="w-full px-2 py-1 rounded-lg hover:bg-slate-800/60 flex items-center justify-between text-xs font-medium text-slate-300"
                  >
                    <span>{t(grp.label)}</span>
                    {collapsed ? <ChevronRight className="w-3.5 h-3.5 text-slate-500" /> : <ChevronDown className="w-3.5 h-3.5 text-slate-500" />}
                  </button>
                  {!collapsed && (
                    <div className="pl-2 space-y-0.5">
                      {items.map((tb) => {
                        const vid: ViewId = `table:${tb.key}`;
                        const st = statusMap[tb.key];
                        const isAct = activeView === vid;
                        return (
                          <button
                            key={tb.key}
                            onClick={() => {
                              setJumpTargetId(undefined);
                              setActiveView(vid);
                            }}
                            className={`w-full px-2.5 py-1.5 rounded-lg text-left text-xs flex items-center justify-between transition-colors ${
                              isAct
                                ? 'bg-indigo-600 text-white font-medium'
                                : 'text-slate-300 hover:bg-slate-800/70'
                            }`}
                          >
                            <span className="truncate">{t(tb.title)}</span>
                            <span className="flex items-center gap-1 shrink-0 ml-1">
                              {st?.dirty && <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />}
                              {st?.loaded && (
                                <span className={`text-[10px] tabular-nums ${isAct ? 'text-indigo-200' : 'text-slate-500'}`}>
                                  {st.rowCount}
                                </span>
                              )}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Specialized Tools */}
          <div className="pt-2 border-t border-slate-800 space-y-0.5">
            <div className="px-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              {t('查詢 · 腳本 · 模擬工具')}
            </div>
            {(
              [
                ['tool:query', '進階查詢與批次修改', Filter],
                ['tool:export', '跨表關聯與資料匯出', Package],
                ['tool:script', 'NPC 腳本編輯器', FileCode2],
                ['tool:dialog', '對話框排版與模擬', MessageSquareText],
                ['tool:combat', '攻擊傷害模擬器', Swords],
                ['tool:giveitem', 'GiveItem 抽獎模擬', Dices],
                ['tool:categories', '樹狀分類管理', FolderTree],
              ] as const
            ).map(([vid, lbl, Icon]) => (
              <button
                key={vid}
                onClick={() => setActiveView(vid)}
                className={`w-full px-2.5 py-1.5 rounded-lg text-left text-xs flex items-center gap-2 transition-colors ${
                  activeView === vid ? 'bg-indigo-600 text-white font-medium' : 'text-slate-300 hover:bg-slate-800/70'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{t(lbl)}</span>
              </button>
            ))}
          </div>

          {/* Server Utilities */}
          <div className="pt-2 border-t border-slate-800 space-y-0.5">
            <div className="px-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              {t('地圖 · 日誌 · GM 管理')}
            </div>
            {(
              [
                ['tool:maps', '地圖資訊 (LS2MAP)', MapIcon],
                ['tool:warps', '地圖傳送設定 (warp)', Navigation],
                ['tool:logs', '伺服器日誌查詢', FileSearch],
                ['tool:gm', 'GM 帳號與指令管理', Shield],
                ['tool:settings', '程式設定', Settings],
              ] as const
            ).map(([vid, lbl, Icon]) => (
              <button
                key={vid}
                onClick={() => setActiveView(vid)}
                className={`w-full px-2.5 py-1.5 rounded-lg text-left text-xs flex items-center gap-2 transition-colors ${
                  activeView === vid ? 'bg-indigo-600 text-white font-medium' : 'text-slate-300 hover:bg-slate-800/70'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{t(lbl)}</span>
              </button>
            ))}
          </div>
        </aside>

        {/* MAIN CONTENT AREA */}
        <main className="flex-1 overflow-hidden relative">
          {/* Persistent Embedded CG Asset Studio Iframe (keeps canvas/map/zoom state alive!) */}
          {studioMounted && (
            <iframe
              ref={studioIframeRef}
              src="/studio/?embed=1"
              title="CG Asset Studio"
              className={`w-full h-full border-0 bg-[#0f1218] ${isStudioView ? 'block' : 'hidden'}`}
            />
          )}

          {!isStudioView && (
            <div className="w-full h-full overflow-hidden">
              {activeTableMeta && (
                <TableWorkspace
                  tableMeta={activeTableMeta}
                  config={config}
                  techConf={techConf}
                  categories={categories}
                  jumpTargetId={jumpTargetId}
                  assetRevision={assetRevision}
                  onSaveConfig={handleSaveConfig}
                  onSaveCategories={handleSaveCategories}
                  onJumpTable={handleJumpTable}
                  onOpenScript={handleOpenScript}
                  onOpenSettings={() => setActiveView('tool:settings')}
                  onOpenInStudio={handleOpenInStudio}
                  onOpenStudioMap={handleOpenStudioMap}
                  onToast={showToast}
                  onRefreshStatus={refreshStatus}
                />
              )}
              {activeView === 'tool:query' && (
                <AdvancedQueryPanel
                  tables={tables}
                  config={config}
                  onSaveConfig={handleSaveConfig}
                  onJumpTable={handleJumpTable}
                  onToast={showToast}
                  onRefreshStatus={refreshStatus}
                />
              )}
              {activeView === 'tool:export' && (
                <DataExportPanel tables={tables} onJumpTable={handleJumpTable} onToast={showToast} />
              )}
              {activeView === 'tool:script' && (
                <ScriptEditorPanel
                  config={config}
                  initialFile={scriptTargetFile}
                  scriptBase={scriptBase}
                  events={events}
                  onSaveConfig={handleSaveConfig}
                  onJumpTable={handleJumpTable}
                  onToast={showToast}
                />
              )}
              {activeView === 'tool:dialog' && <DialogFormatterPanel onToast={showToast} />}
              {activeView === 'tool:combat' && <CombatSimulatorPanel cap240Default={config.cap240} />}
              {activeView === 'tool:giveitem' && <GiveItemSimulatorPanel onToast={showToast} />}
              {activeView === 'tool:categories' && (
                <CategoryManagerPanel
                  categories={categories}
                  onSaveCategories={handleSaveCategories}
                  onJumpTable={handleJumpTable}
                  onToast={showToast}
                />
              )}
              {activeView === 'tool:maps' && (
                <MapInfoPanel onJumpTable={handleJumpTable} onOpenStudioMap={handleOpenStudioMap} />
              )}
              {activeView === 'tool:warps' && <WarpEditorPanel onToast={showToast} />}
              {activeView === 'tool:logs' && <LogViewerPanel config={config} onToast={showToast} />}
              {activeView === 'tool:gm' && (
                <GmToolsPanel config={config} onSaveConfig={handleSaveConfig} onToast={showToast} />
              )}
              {activeView === 'tool:settings' && (
                <SettingsPanel
                  config={config}
                  onSaveConfig={handleSaveConfig}
                  onReloadAll={() => handleLoadAll(true)}
                  onToast={showToast}
                />
              )}
            </div>
          )}
        </main>
      </div>

      {/* Toast Notification */}
      {toast && (
        <div className="fixed bottom-4 right-4 z-50 px-4 py-2.5 rounded-xl bg-slate-900 border border-indigo-500/50 text-xs text-slate-100 shadow-2xl">
          {toast}
        </div>
      )}
    </div>
  );
};

export const App: React.FC = () => (
  <I18nProvider initialLang="zh-TW">
    <AppShell />
  </I18nProvider>
);

export default App;
