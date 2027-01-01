import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_FILE = path.resolve(__dirname, '..', 'datatools-web.config.json');
export const DEFAULT_CONFIG = {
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
let cachedConfig = null;
export function loadConfig() {
    if (cachedConfig)
        return cachedConfig;
    try {
        if (fs.existsSync(CONFIG_FILE)) {
            const raw = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf-8'));
            cachedConfig = {
                ...DEFAULT_CONFIG,
                ...raw,
                scriptTheme: { ...DEFAULT_CONFIG.scriptTheme, ...(raw.scriptTheme || {}) },
            };
            return cachedConfig;
        }
    }
    catch {
        // fallback to default
    }
    cachedConfig = structuredClone(DEFAULT_CONFIG);
    saveConfig(cachedConfig);
    return cachedConfig;
}
export function saveConfig(patch) {
    const current = cachedConfig ?? structuredClone(DEFAULT_CONFIG);
    const next = {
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
