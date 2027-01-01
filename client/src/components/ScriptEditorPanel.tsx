import React, { useEffect, useMemo, useState } from 'react';
import {
  BookMarked,
  Eraser,
  FileCode2,
  FolderArchive,
  Play,
  RefreshCw,
  Save,
  Search,
  Sparkles,
} from 'lucide-react';
import { api, type AppConfig, type ScriptJumpItem } from '../api';
import { useI18n } from '../i18n';
import { cleanFullWidthSymbols } from '../utils/cgMath';

interface Props {
  config: AppConfig;
  initialFile?: string;
  scriptBase: Array<{ id: string; cmd: string; target: string; desc: string }>;
  events: Array<{ id: string; flag: string; note: string }>;
  onSaveConfig: (patch: Partial<AppConfig>) => Promise<void>;
  onJumpTable: (tableKey: string, id?: string) => void;
  onToast: (msg: string) => void;
}

export const ScriptEditorPanel: React.FC<Props> = ({
  config,
  initialFile,
  scriptBase,
  events,
  onSaveConfig,
  onJumpTable,
  onToast,
}) => {
  const { t } = useI18n();
  const [scripts, setScripts] = useState<Array<{ filename: string; size: number; refs: Array<{ source: string; id: string; name: string }> }>>([]);
  const [filterMode, setFilterMode] = useState<'all' | 'Npc' | 'ItemSet' | 'unused'>('all');
  const [search, setSearch] = useState('');
  const [activeFile, setActiveFile] = useState<string>(initialFile || '');
  const [content, setContent] = useState('');
  const [fileEnc, setFileEnc] = useState('big5');
  const [dirty, setDirty] = useState(false);

  const [rightTab, setRightTab] = useState<'analyze' | 'favorites' | 'flags' | 'style'>('analyze');
  const [jumps, setJumps] = useState<ScriptJumpItem[]>([]);
  const [detectedFlags, setDetectedFlags] = useState<string[]>([]);
  const [favTree, setFavTree] = useState<any[]>([]);

  const loadList = async () => {
    const res = await api.listScripts();
    setScripts(res.scripts);
  };

  useEffect(() => {
    loadList();
    api.listFavorites().then((r) => setFavTree(r.tree)).catch(() => {});
  }, []);

  useEffect(() => {
    if (initialFile) {
      openScript(initialFile);
    }
  }, [initialFile]);

  const openScript = async (fn: string) => {
    setActiveFile(fn);
    const res = await api.readScript(fn);
    setContent(res.content);
    setFileEnc(res.encoding);
    setDirty(false);
    const ana = await api.analyzeScript(res.content);
    setJumps(ana.jumps);
    setDetectedFlags(ana.flags);
  };

  const handleSave = async () => {
    if (!activeFile) {
      const name = window.prompt(t('請輸入新腳本檔名（例如 my_quest.txt）'), 'new_script.txt');
      if (!name) return;
      setActiveFile(name);
      await api.saveScript(name, content);
      setDirty(false);
      onToast(t(`已儲存腳本 ${name}`));
      loadList();
      return;
    }
    const res = await api.saveScript(activeFile, content);
    setDirty(false);
    onToast(t(`已儲存 ${activeFile} (${res.encoding})`));
  };

  const handleAnalyze = async () => {
    const ana = await api.analyzeScript(content);
    setJumps(ana.jumps);
    setDetectedFlags(ana.flags);
    setRightTab('analyze');
    onToast(t(`解析完成：共發現 ${ana.jumps.length} 個跳轉/命令與 ${ana.flags.length} 個標旗`));
  };

  const handleCleanUnused = async () => {
    const preview = await api.cleanUnusedScripts(true);
    if (!preview.unusedCount) {
      onToast(t('太棒了！目前沒有未被引用的無用腳本。'));
      return;
    }
    if (
      !window.confirm(
        t(
          `共掃描到 ${preview.unusedCount} 個未被 Npc.txt / ItemSet.txt 引用的腳本檔案。\n是否將它們安全搬移至 npc_sh_bak 備份資料夾？`
        )
      )
    ) {
      return;
    }
    const done = await api.cleanUnusedScripts(false);
    onToast(t(`已將 ${done.moved} 個無用腳本移至 npc_sh_bak`));
    loadList();
  };

  const filteredScripts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return scripts.filter((s) => {
      if (filterMode === 'Npc' && !s.refs.some((r) => r.source === 'Npc')) return false;
      if (filterMode === 'ItemSet' && !s.refs.some((r) => r.source === 'ItemSet')) return false;
      if (filterMode === 'unused' && s.refs.length > 0) return false;
      if (!q) return true;
      return (
        s.filename.toLowerCase().includes(q) ||
        s.refs.some((r) => r.name.toLowerCase().includes(q) || r.id.includes(q))
      );
    });
  }, [scripts, filterMode, search]);

  const insertSnippet = (txt: string) => {
    setContent((prev) => prev + txt);
    setDirty(true);
  };

  const st = config.scriptTheme;

  return (
    <div className="flex h-full overflow-hidden">
      {/* Left: Script File Explorer */}
      <div className="w-72 shrink-0 border-r border-slate-800 flex flex-col bg-slate-900/40">
        <div className="p-2.5 border-b border-slate-800 space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-indigo-400 flex items-center gap-1.5">
              <FileCode2 className="w-4 h-4" /> {t('NPC 腳本庫')} ({filteredScripts.length})
            </span>
            <button onClick={loadList} className="p-1 rounded hover:bg-slate-800 text-slate-400">
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="grid grid-cols-4 gap-1 text-[11px]">
            {(
              [
                ['all', '全部'],
                ['Npc', 'Npc'],
                ['ItemSet', '道具'],
                ['unused', '未用'],
              ] as const
            ).map(([k, lbl]) => (
              <button
                key={k}
                onClick={() => setFilterMode(k)}
                className={`py-1 rounded ${filterMode === k ? 'bg-indigo-600 text-white' : 'bg-slate-950 text-slate-400'}`}
              >
                {t(lbl)}
              </button>
            ))}
          </div>
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-2" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t('搜尋檔名或關聯 NPC...')}
              className="w-full pl-8 pr-2 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs"
            />
          </div>
        </div>
        <div className="flex-1 overflow-y-auto divide-y divide-slate-800/50">
          {filteredScripts.map((s) => (
            <div
              key={s.filename}
              onClick={() => openScript(s.filename)}
              className={`px-2.5 py-2 cursor-pointer text-xs ${
                activeFile === s.filename ? 'bg-indigo-600/25 border-l-2 border-indigo-400' : 'hover:bg-slate-800/40'
              }`}
            >
              <div className="font-mono text-slate-200 truncate">{s.filename}</div>
              {s.refs.length > 0 ? (
                <div className="text-[10px] text-emerald-400 truncate mt-0.5">
                  {s.refs.slice(0, 2).map((r) => `${r.source}:${r.name}`).join(' · ')}
                </div>
              ) : (
                <div className="text-[10px] text-slate-500 mt-0.5">{t('未引用')}</div>
              )}
            </div>
          ))}
        </div>
      </div>

      {/* Center: Script Editor */}
      <div className="flex-1 flex flex-col overflow-hidden">
        {/* Toolbar */}
        <div className="px-3 py-2 border-b border-slate-800 flex flex-wrap items-center gap-1.5 bg-slate-900/60 text-xs">
          <span className="font-mono font-semibold text-slate-200 mr-2">
            {activeFile || t('(未選取腳本)')} {dirty ? '*' : ''}
          </span>
          <button
            onClick={handleSave}
            className="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white flex items-center gap-1"
          >
            <Save className="w-3.5 h-3.5" /> {t('儲存')}
          </button>
          <button
            onClick={handleAnalyze}
            className="px-2.5 py-1 rounded-lg bg-emerald-600/25 hover:bg-emerald-600/35 text-emerald-300 flex items-center gap-1"
          >
            <Play className="w-3.5 h-3.5" /> {t('解析腳本')}
          </button>
          <button
            onClick={() => {
              setContent((c) => cleanFullWidthSymbols(c));
              setDirty(true);
              onToast(t('已將全形括號/引號/逗號/換行一鍵替換為半角符號'));
            }}
            className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 flex items-center gap-1"
          >
            <Sparkles className="w-3.5 h-3.5 text-amber-400" /> {t('符號替換')}
          </button>
          <button
            onClick={() => {
              setContent((c) => c.split(/\r?\n/).filter((l) => !l.trim().startsWith('#')).join('\n'));
              setDirty(true);
            }}
            className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700"
          >
            {t('刪註解行')}
          </button>
          <button
            onClick={() => {
              setContent((c) => c.split(/\r?\n/).filter((l) => l.trim().length > 0).join('\n'));
              setDirty(true);
            }}
            className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 flex items-center gap-1"
          >
            <Eraser className="w-3.5 h-3.5" /> {t('刪空行')}
          </button>
          <button
            onClick={handleCleanUnused}
            className="ml-auto px-2.5 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/30 flex items-center gap-1"
          >
            <FolderArchive className="w-3.5 h-3.5" /> {t('整理無用腳本')}
          </button>
        </div>

        {/* Quick Symbol Keypad */}
        <div className="px-3 py-1.5 border-b border-slate-800/80 bg-slate-950 flex flex-wrap gap-1.5 text-[11px]">
          {[
            ['@n', '@n'],
            ['@c', '@c'],
            ['\\n', '\\n'],
            [t('全形空格'), '　'],
            ['TAB', '\t'],
            ['Block', '\nBlock\n\tWindow "對話內容",YES,NO\n\tWindow_YES\n\t\tEndWindow "完成"\n\tWindow_NO\n\t\tEndWindow "取消"\n'],
          ].map(([lbl, val]) => (
            <button
              key={lbl}
              onClick={() => insertSnippet(val)}
              className="px-2 py-0.5 rounded bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-300 font-mono"
            >
              {lbl}
            </button>
          ))}
          <span className="ml-auto text-slate-500 uppercase">{fileEnc}</span>
        </div>

        {/* Code Textarea */}
        <textarea
          value={content}
          onChange={(e) => {
            setContent(e.target.value);
            setDirty(true);
          }}
          spellCheck={false}
          style={{
            backgroundColor: st.background,
            color: st.text,
            fontFamily: st.fontFamily,
            fontSize: `${st.fontSize}px`,
            fontWeight: st.bold ? 700 : 400,
            fontStyle: st.italic ? 'italic' : 'normal',
          }}
          className="flex-1 w-full p-4 focus:outline-none resize-none leading-6"
          placeholder={t('請從左側選取腳本檔案，或直接輸入並另存為新腳本...')}
        />
      </div>

      {/* Right Panel: Analysis / Favorites / Flags / Style */}
      <div className="w-80 shrink-0 border-l border-slate-800 flex flex-col bg-slate-900/40">
        <div className="grid grid-cols-4 border-b border-slate-800 text-[11px]">
          {(
            [
              ['analyze', '跳轉分析'],
              ['favorites', '腳本收藏'],
              ['flags', '標旗記錄'],
              ['style', '風格設定'],
            ] as const
          ).map(([k, lbl]) => (
            <button
              key={k}
              onClick={() => setRightTab(k)}
              className={`py-2 font-medium ${rightTab === k ? 'bg-indigo-600/20 text-indigo-300 border-b-2 border-indigo-400' : 'text-slate-400 hover:text-slate-200'}`}
            >
              {t(lbl)}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto p-3 text-xs space-y-2">
          {rightTab === 'analyze' && (
            <>
              <div className="text-slate-400">
                {t('命令跳轉列表')} ({jumps.length})
              </div>
              {jumps.map((j, idx) => (
                <div
                  key={idx}
                  onClick={() => {
                    if (j.targetTable !== 'Map') onJumpTable(j.targetTable, j.targetId);
                  }}
                  className="p-2 rounded-lg bg-slate-950 border border-slate-800 hover:border-indigo-500 cursor-pointer space-y-0.5"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-sky-400">
                      L{j.lineNo} · {j.command}
                    </span>
                    <span className="font-mono text-amber-300">
                      {j.targetTable} #{j.targetId}
                    </span>
                  </div>
                  <div className="text-slate-300 truncate">{j.resolvedName}</div>
                </div>
              ))}
              {jumps.length === 0 && <div className="text-slate-500">{t('尚無解析結果，請點擊「解析腳本」')}</div>}
            </>
          )}

          {rightTab === 'favorites' && (
            <div className="space-y-1.5">
              <div className="text-slate-400 flex items-center gap-1">
                <BookMarked className="w-3.5 h-3.5" /> {t('點擊模板插入至腳本')}
              </div>
              {favTree.map((node, i) => (
                <div key={i} className="space-y-1">
                  {node.isDir ? (
                    <div className="pl-2 border-l border-slate-700 space-y-1">
                      <div className="font-semibold text-amber-300">{node.name}</div>
                      {(node.children || []).map((ch: any, j: number) => (
                        <button
                          key={j}
                          onClick={async () => {
                            const r = await api.readFavorite(ch.relPath);
                            insertSnippet('\n' + r.content);
                            onToast(t(`已插入模板 ${ch.name}`));
                          }}
                          className="block w-full text-left px-2 py-1 rounded bg-slate-950 hover:bg-slate-800 text-slate-200"
                        >
                          {ch.name}
                        </button>
                      ))}
                    </div>
                  ) : (
                    <button
                      onClick={async () => {
                        const r = await api.readFavorite(node.relPath);
                        insertSnippet('\n' + r.content);
                        onToast(t(`已插入模板 ${node.name}`));
                      }}
                      className="block w-full text-left px-2 py-1.5 rounded bg-slate-950 hover:bg-slate-800 border border-slate-800 text-slate-200"
                    >
                      {node.name}
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}

          {rightTab === 'flags' && (
            <div className="space-y-2">
              {detectedFlags.length > 0 && (
                <div className="p-2 rounded-lg bg-violet-500/10 border border-violet-500/30">
                  <div className="text-violet-300 font-semibold mb-1">{t('本腳本使用標旗')}</div>
                  <div className="flex flex-wrap gap-1">
                    {detectedFlags.map((f) => (
                      <span key={f} className="px-1.5 py-0.5 rounded bg-violet-600/30 text-violet-200 font-mono">
                        {f}
                      </span>
                    ))}
                  </div>
                </div>
              )}
              <div className="text-slate-400">Event.txt ({events.length})</div>
              <div className="max-h-96 overflow-y-auto divide-y divide-slate-800/60">
                {events.slice(0, 120).map((ev) => (
                  <div key={ev.id} className="py-1 flex items-center justify-between font-mono text-[11px]">
                    <span className="text-slate-400">#{ev.id}</span>
                    <span className="text-slate-200">{ev.flag || '—'}</span>
                    <span className="text-slate-500">{ev.note}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {rightTab === 'style' && (
            <div className="space-y-3">
              <label className="flex items-center justify-between">
                <span>{t('背景色')}</span>
                <input
                  type="color"
                  value={st.background}
                  onChange={(e) => onSaveConfig({ scriptTheme: { ...st, background: e.target.value } })}
                />
              </label>
              <label className="flex items-center justify-between">
                <span>{t('預設字色')}</span>
                <input
                  type="color"
                  value={st.text}
                  onChange={(e) => onSaveConfig({ scriptTheme: { ...st, text: e.target.value } })}
                />
              </label>
              <label className="flex items-center justify-between">
                <span>{t('字體大小')}</span>
                <input
                  type="number"
                  min={10}
                  max={24}
                  value={st.fontSize}
                  onChange={(e) => onSaveConfig({ scriptTheme: { ...st, fontSize: Number(e.target.value) || 13 } })}
                  className="w-16 px-2 py-0.5 rounded bg-slate-950 border border-slate-700"
                />
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={st.bold}
                  onChange={(e) => onSaveConfig({ scriptTheme: { ...st, bold: e.target.checked } })}
                />
                {t('粗體')}
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={st.italic}
                  onChange={(e) => onSaveConfig({ scriptTheme: { ...st, italic: e.target.checked } })}
                />
                {t('斜體')}
              </label>
              <div className="pt-2 border-t border-slate-800 text-[11px] text-slate-400">
                {t('支援指令字典')}：ScriptBase.txt ({scriptBase.length} {t('條')})
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
