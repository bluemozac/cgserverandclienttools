import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_FILE = path.resolve(__dirname, '..', 'datatools-web.config.json');

export type EncodingMode = 'auto' | 'big5' | 'gb18030' | 'utf8';
export type LineEndingMode = 'crlf' | 'lf' | 'cr';
export type InsertPositionMode = 'start' | 'current' | 'end';
export type UiLanguage = 'zh-TW' | 'zh-CN';

export interface SavedQuery {
  id: string;
  name: string;
  table: string;
  logic: 'and' | 'or';
  conditions: Array<{
    enabled: boolean;
    colIndex: number;
    operator: string;
    value: string;
  }>;
}

export interface ScriptThemeConfig {
  background: string;
  text: string;
  chinese: string;
  comment: string;
  kw1: string;
  kw2: string;
  kw3: string;
  kw4: string;
  kw5: string;
  fontFamily: string;
  fontSize: number;
  bold: boolean;
  italic: boolean;
  highlightEnabled: boolean;
}

export interface AppConfig {
  dataDir: string;
  logDir: string;
  gifDir: string;
  gmPassword: string;
  encoding: EncodingMode;
  lineEnding: LineEndingMode;
  commentDelete: boolean;
  autoBackup: boolean;
  autoLoad: boolean;
  autoSave: boolean;
  autoIdOnInsert: boolean;
  insertPosition: InsertPositionMode;
  showParamExplain: boolean;
  showGraphic: boolean;
  graphicOffset: number;
  useBaseNameForEnemy: boolean;
  maxSkillLevel: 10 | 15;
  cap240: boolean;
  ignoreBlankLinesInScript: boolean;
  ignoreCommentLinesInScript: boolean;
  skipCommentAnalysisInScript: boolean;
  language: UiLanguage;
  theme: 'dark' | 'light';
  visibleColumns: Record<string, number[]>;
  savedQueries: SavedQuery[];
  gmHistory: string[];
  scriptTheme: ScriptThemeConfig;
}

export const DEFAULT_CONFIG: AppConfig = {
  dataDir: 'D:\\cgmsv243c\\gmsv\\data',
  logDir: 'D:\\cgmsv243c\\gmsv\\log',
  gifDir: '',
  gmPassword: 'nr',
  encoding: 'auto',
  lineEnding: 'crlf',
  commentDelete: true,
  autoBackup: true,
  autoLoad: true,
  autoSave: false,
  autoIdOnInsert: true,
  insertPosition: 'end',
  showParamExplain: true,
  showGraphic: true,
  graphicOffset: 0,
  useBaseNameForEnemy: false,
  maxSkillLevel: 10,
  cap240: true,
  ignoreBlankLinesInScript: false,
  ignoreCommentLinesInScript: false,
  skipCommentAnalysisInScript: true,
  language: 'zh-TW',
  theme: 'dark',
  visibleColumns: {},
  savedQueries: [],
  gmHistory: [],
  scriptTheme: {
    background: '#0f172a',
    text: '#e2e8f0',
    chinese: '#fbbf24',
    comment: '#64748b',
    kw1: '#38bdf8',
    kw2: '#a78bfa',
    kw3: '#34d399',
    kw4: '#fb7185',
    kw5: '#f97316',
    fontFamily: 'Consolas, "Microsoft JhengHei Mono", monospace',
    fontSize: 13,
    bold: false,
    italic: false,
    highlightEnabled: true,
  },
};

let cachedConfig: AppConfig | null = null;

export function loadConfig(): AppConfig {
  if (cachedConfig) return cachedConfig;
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      const raw = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf-8'));
      cachedConfig = {
        ...DEFAULT_CONFIG,
        ...raw,
        scriptTheme: { ...DEFAULT_CONFIG.scriptTheme, ...(raw.scriptTheme || {}) },
      };
      return cachedConfig!;
    }
  } catch {
    // fallback to default
  }
  cachedConfig = structuredClone(DEFAULT_CONFIG);
  saveConfig(cachedConfig);
  return cachedConfig;
}

export function saveConfig(patch: Partial<AppConfig>): AppConfig {
  const current = cachedConfig ?? structuredClone(DEFAULT_CONFIG);
  const next: AppConfig = {
    ...current,
    ...patch,
    scriptTheme: {
      ...current.scriptTheme,
      ...(patch.scriptTheme || {}),
    },
  };
  cachedConfig = next;
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(next, null, 2), 'utf-8');
  return next;
}
