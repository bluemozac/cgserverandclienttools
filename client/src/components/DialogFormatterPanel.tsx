import React, { useMemo, useState } from 'react';
import { Copy, MessageSquareText, Trash2 } from 'lucide-react';
import { useI18n } from '../i18n';

export const DialogFormatterPanel: React.FC<{ onToast: (m: string) => void }> = ({ onToast }) => {
  const { t } = useI18n();
  const [tab, setTab] = useState<'cg' | 'item' | 'stone' | 'scratch'>('cg');
  const [text, setText] = useState('歡迎來到法蘭城！\n@n，今天想要接取哪個任務呢？');
  const [scratch, setScratch] = useState('');
  const [center, setCenter] = useState(false);
  const [cmdType, setCmdType] = useState<'Window' | 'EndWindow'>('Window');
  const [btns, setBtns] = useState({
    OK: false,
    YES: true,
    NO: true,
    CANCEL: false,
    NEXT: false,
    PREV: false,
  });

  const formattedCode = useMemo(() => {
    const escaped = (center ? '@c' : '') + text.replace(/\r?\n/g, '\\n');
    if (tab === 'item') return escaped;
    const activeBtns = Object.entries(btns)
      .filter(([, v]) => v)
      .map(([k]) => k);
    const suffix = activeBtns.length > 0 ? `,${activeBtns.join(',')}` : '';
    return `${cmdType} "${escaped}"${suffix}`;
  }, [text, center, cmdType, btns, tab]);

  const previewLines = useMemo(() => {
    return text.replace(/@n/g, '『勇者』').replace(/@c/g, '').split(/\r?\n/);
  }, [text]);

  const copyCode = async () => {
    await navigator.clipboard.writeText(formattedCode);
    onToast(t('已複製排版後對話框程式碼'));
  };

  return (
    <div className="p-5 overflow-y-auto h-full space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-bold flex items-center gap-2">
          <MessageSquareText className="w-5 h-5 text-amber-400" /> {t('對話框排版與模擬器')}
        </h2>
        <div className="flex rounded-xl bg-slate-900 border border-slate-800 p-0.5 text-xs">
          {(
            [
              ['cg', '魔力對話框'],
              ['item', '魔力道具說明'],
              ['stone', '石器對話框'],
              ['scratch', '程式碼臨時存放處'],
            ] as const
          ).map(([k, lbl]) => (
            <button
              key={k}
              onClick={() => setTab(k)}
              className={`px-3 py-1.5 rounded-lg ${tab === k ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-slate-200'}`}
            >
              {t(lbl)}
            </button>
          ))}
        </div>
      </div>

      {tab === 'scratch' ? (
        <div className="space-y-2">
          <textarea
            value={scratch}
            onChange={(e) => setScratch(e.target.value)}
            rows={18}
            placeholder={t('可在此臨時存放多段轉換後的對話框腳本程式碼...')}
            className="w-full p-3 rounded-xl bg-slate-900 border border-slate-800 font-mono text-xs"
          />
          <div className="flex gap-2">
            <button
              onClick={async () => {
                await navigator.clipboard.writeText(scratch);
                onToast(t('已複製暫存區全部內容'));
              }}
              className="px-3 py-1.5 rounded-lg bg-indigo-600 text-white text-xs"
            >
              {t('複製全部')}
            </button>
            <button
              onClick={() => setScratch('')}
              className="px-3 py-1.5 rounded-lg bg-slate-800 text-rose-300 text-xs"
            >
              {t('清空')}
            </button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Left: Editor & Options */}
          <div className="p-4 rounded-2xl bg-slate-900/70 border border-slate-800 space-y-3">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <button
                onClick={() => setText((s) => s + '@n')}
                className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700"
              >
                + {t('插入玩家名 @n')}
              </button>
              <button
                onClick={() => setText((s) => s + '　')}
                className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700"
              >
                + {t('全形空格')}
              </button>
              <button
                onClick={() => setText('')}
                className="px-2.5 py-1 rounded bg-slate-800 hover:bg-rose-900/50 text-rose-300 ml-auto flex items-center gap-1"
              >
                <Trash2 className="w-3.5 h-3.5" /> {t('清空')}
              </button>
            </div>

            <textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={8}
              className="w-full p-3 rounded-xl bg-slate-950 border border-slate-800 text-sm focus:outline-none focus:border-indigo-500"
            />

            <div className="flex flex-wrap gap-3 text-xs pt-1">
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input type="checkbox" checked={center} onChange={(e) => setCenter(e.target.checked)} />
                {t('置中顯示 (@c)')}
              </label>
              {tab !== 'item' && (
                <>
                  <label className="flex items-center gap-1 cursor-pointer">
                    <input type="radio" checked={cmdType === 'Window'} onChange={() => setCmdType('Window')} />
                    Window
                  </label>
                  <label className="flex items-center gap-1 cursor-pointer">
                    <input type="radio" checked={cmdType === 'EndWindow'} onChange={() => setCmdType('EndWindow')} />
                    EndWindow
                  </label>
                </>
              )}
            </div>

            {tab !== 'item' && (
              <div className="flex flex-wrap gap-3 text-xs pt-1 border-t border-slate-800">
                {(Object.keys(btns) as Array<keyof typeof btns>).map((k) => (
                  <label key={k} className="flex items-center gap-1 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={btns[k]}
                      onChange={(e) => setBtns((p) => ({ ...p, [k]: e.target.checked }))}
                    />
                    {k}
                  </label>
                ))}
              </div>
            )}

            <div className="pt-2 border-t border-slate-800 space-y-2">
              <div className="text-xs text-slate-400">{t('轉換結果')}：</div>
              <pre className="p-2.5 rounded-xl bg-slate-950 border border-slate-800 text-xs font-mono text-emerald-300 whitespace-pre-wrap break-all">
                {formattedCode}
              </pre>
              <div className="flex gap-2">
                <button
                  onClick={copyCode}
                  className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs flex items-center gap-1"
                >
                  <Copy className="w-3.5 h-3.5" /> {t('複製結果')}
                </button>
                <button
                  onClick={() => {
                    setScratch((s) => (s ? `${s}\n${formattedCode}` : formattedCode));
                    onToast(t('已加入臨時存放處'));
                  }}
                  className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs"
                >
                  {t('臨時存放')}
                </button>
              </div>
            </div>
          </div>

          {/* Right: Live Game Dialog Mockup */}
          <div className="p-4 rounded-2xl bg-slate-900/70 border border-slate-800 flex flex-col items-center justify-center">
            <div
              className={`w-full max-w-md rounded-2xl p-5 shadow-2xl border-2 ${
                tab === 'stone'
                  ? 'bg-[#2a1f16] border-[#c89f65] text-[#f9ebd2]'
                  : tab === 'item'
                  ? 'bg-[#121c2d] border-[#5274a8] text-[#e2ecff]'
                  : 'bg-gradient-to-b from-[#1e3159] to-[#13203d] border-[#8bb0eb] text-[#f1f5f9]'
              }`}
            >
              <div className="text-[11px] uppercase tracking-wider opacity-60 mb-3 pb-1 border-b border-white/10">
                {tab === 'item' ? t('道具說明預覽') : tab === 'stone' ? t('石器時代對話框') : t('魔力寶貝 NPC 對話框')}
              </div>
              <div className={`min-h-32 text-sm leading-7 ${center ? 'text-center' : 'text-left'}`}>
                {previewLines.map((ln, i) => (
                  <div key={i}>{ln || '\u00A0'}</div>
                ))}
              </div>
              {tab !== 'item' && (
                <div className="mt-5 pt-3 border-t border-white/10 flex flex-wrap justify-center gap-2">
                  {btns.PREV && (
                    <span className="px-4 py-1 rounded-full bg-amber-600/80 border border-amber-300/60 text-xs font-semibold">
                      {t('上一頁')}
                    </span>
                  )}
                  {btns.YES && (
                    <span className="px-5 py-1 rounded-full bg-emerald-600/80 border border-emerald-300/60 text-xs font-semibold">
                      {t('是')}
                    </span>
                  )}
                  {btns.NO && (
                    <span className="px-5 py-1 rounded-full bg-rose-600/80 border border-rose-300/60 text-xs font-semibold">
                      {t('否')}
                    </span>
                  )}
                  {btns.OK && (
                    <span className="px-5 py-1 rounded-full bg-sky-600/80 border border-sky-300/60 text-xs font-semibold">
                      {t('確定')}
                    </span>
                  )}
                  {btns.NEXT && (
                    <span className="px-4 py-1 rounded-full bg-indigo-600/80 border border-indigo-300/60 text-xs font-semibold">
                      {t('下一步')}
                    </span>
                  )}
                  {btns.CANCEL && (
                    <span className="px-5 py-1 rounded-full bg-slate-600/80 border border-slate-300/60 text-xs font-semibold">
                      {t('離開')}
                    </span>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
