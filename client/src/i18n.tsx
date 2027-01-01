import React, { createContext, useContext, useMemo, useState } from 'react';
import * as OpenCC from 'opencc-js';

export type UiLang = 'zh-TW' | 'zh-CN';

const toTW = OpenCC.Converter({ from: 'cn', to: 'tw' });
const toCN = OpenCC.Converter({ from: 'tw', to: 'cn' });

const cacheTW = new Map<string, string>();
const cacheCN = new Map<string, string>();

// Terminology overrides for crisp Traditional / Simplified game-tool phrasing
const TW_OVERRIDES: Record<string, string> = {
  程序配置: '程式設定',
  程序说明: '程式說明',
  数据导出: '資料匯出',
  高级查询: '進階查詢',
  日志查询: '日誌查詢',
  脚本编辑器: '腳本編輯器',
  对话框排版: '對話框排版',
  攻击伤害模拟: '攻擊傷害模擬',
  地图信息: '地圖資訊',
  地图传送设置: '地圖傳送設定',
  分类管理: '分類管理',
  数据列表: '資料列表',
  分类列表: '分類列表',
  保存到文件: '儲存到檔案',
  加载资源: '載入資源',
  重新加载资源: '重新載入資源',
};

const CN_OVERRIDES: Record<string, string> = Object.fromEntries(
  Object.entries(TW_OVERRIDES).map(([cn, tw]) => [tw, cn])
);

export function convertText(text: string, lang: UiLang): string {
  if (!text) return '';
  if (lang === 'zh-TW') {
    if (TW_OVERRIDES[text]) return TW_OVERRIDES[text];
    const hit = cacheTW.get(text);
    if (hit !== undefined) return hit;
    const out = toTW(text);
    if (cacheTW.size < 10000) cacheTW.set(text, out);
    return out;
  } else {
    if (CN_OVERRIDES[text]) return CN_OVERRIDES[text];
    const hit = cacheCN.get(text);
    if (hit !== undefined) return hit;
    const out = toCN(text);
    if (cacheCN.size < 10000) cacheCN.set(text, out);
    return out;
  }
}

interface I18nCtxValue {
  lang: UiLang;
  setLang: (l: UiLang) => void;
  t: (text: string) => string;
}

const I18nCtx = createContext<I18nCtxValue>({
  lang: 'zh-TW',
  setLang: () => {},
  t: (s) => s,
});

export const I18nProvider: React.FC<{ initialLang?: UiLang; children: React.ReactNode }> = ({
  initialLang = 'zh-TW',
  children,
}) => {
  const [lang, setLang] = useState<UiLang>(initialLang);

  const value = useMemo<I18nCtxValue>(
    () => ({
      lang,
      setLang,
      t: (text: string) => convertText(text, lang),
    }),
    [lang]
  );

  return <I18nCtx.Provider value={value}>{children}</I18nCtx.Provider>;
};

export function useI18n() {
  return useContext(I18nCtx);
}
