export interface ColumnDef {
  index: number;
  key: string;
  label: string;
  refTable?: string;
}

export interface TableMeta {
  key: string;
  filename: string;
  group: 'monster' | 'encounter' | 'item' | 'job' | 'skill' | 'npc' | 'msg' | 'title';
  groupLabel: string;
  title: string;
  idCol: number;
  nameCol: number;
  fallbackNameCol?: number;
  graphicCol?: number;
  columns: ColumnDef[];
}

export interface TableStatus {
  key: string;
  filename: string;
  title: string;
  group: string;
  loaded: boolean;
  exists: boolean;
  rowCount: number;
  encoding: string;
  dirty: boolean;
}

export interface AppConfig {
  dataDir: string;
  logDir: string;
  gifDir: string;
  gmPassword: string;
  encoding: 'auto' | 'big5' | 'gb18030' | 'utf8';
  lineEnding: 'crlf' | 'lf' | 'cr';
  commentDelete: boolean;
  autoBackup: boolean;
  autoLoad: boolean;
  autoSave: boolean;
  autoIdOnInsert: boolean;
  insertPosition: 'start' | 'current' | 'end';
  showParamExplain: boolean;
  showGraphic: boolean;
  graphicOffset: number;
  useBaseNameForEnemy: boolean;
  maxSkillLevel: 10 | 15;
  cap240: boolean;
  ignoreBlankLinesInScript: boolean;
  ignoreCommentLinesInScript: boolean;
  skipCommentAnalysisInScript: boolean;
  language: 'zh-TW' | 'zh-CN';
  theme: 'dark' | 'light';
  visibleColumns: Record<string, number[]>;
  savedQueries: Array<{
    id: string;
    name: string;
    table: string;
    logic: 'and' | 'or';
    conditions: Array<{ enabled: boolean; colIndex: number; operator: string; value: string }>;
  }>;
  gmHistory: string[];
  scriptTheme: {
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
  };
}

export interface CategoryNode {
  id: string;
  parentId: string | null;
  name: string;
  order: number;
  items: Record<string, string[]>;
}

export interface TableRow {
  lineIndex: number;
  kind: string;
  id: string;
  name: string;
  cols: string[];
}

export interface DependencyNode {
  table: string;
  id: string;
  name: string;
  lineIndex: number;
  relation: string;
}

export interface ScriptJumpItem {
  lineNo: number;
  command: string;
  targetTable: string;
  targetId: string;
  resolvedName: string;
  probability?: string;
  rawLine: string;
}

export interface MapInfoItem {
  filename: string;
  mapId: number;
  name: string;
  width: number;
  height: number;
  magic: string;
  size: number;
}

export interface WarpEntry {
  id: string;
  srcMapId: string;
  srcX: string;
  srcY: string;
  dstMapId: string;
  dstX: string;
  dstY: string;
  comment?: string;
}

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...init,
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error || `HTTP ${res.status}`);
  }
  return data;
}

export const api = {
  getMeta: () =>
    req<{
      config: AppConfig;
      tables: TableMeta[];
      dependencies: Array<{ sourceTable: string; sourceCols: number[]; targetTable: string; note: string }>;
      techConf: Record<string, Record<string, string>>;
      scriptBase: Array<{ id: string; cmd: string; target: string; desc: string }>;
      events: Array<{ id: string; flag: string; note: string }>;
      status: TableStatus[];
    }>('/api/meta'),

  saveConfig: (patch: Partial<AppConfig>) =>
    req<AppConfig>('/api/config', { method: 'PUT', body: JSON.stringify(patch) }),

  loadAllTables: (force = false) =>
    req<{ tables: any[] }>('/api/tables/load-all', { method: 'POST', body: JSON.stringify({ force }) }),

  getTableStatus: () => req<{ tables: TableStatus[] }>('/api/tables/status'),

  queryRows: (
    table: string,
    params: { search?: string; offset?: number; limit?: number; ids?: string[]; includeComments?: boolean }
  ) => {
    const qs = new URLSearchParams();
    if (params.search) qs.set('search', params.search);
    if (params.offset) qs.set('offset', String(params.offset));
    if (params.limit) qs.set('limit', String(params.limit));
    if (params.ids && params.ids.length > 0) qs.set('ids', params.ids.join(','));
    if (params.includeComments) qs.set('includeComments', '1');
    return req<{
      table: string;
      total: number;
      totalRows: number;
      encoding: string;
      dirty: boolean;
      conflict: boolean;
      rows: TableRow[];
      meta: TableMeta;
    }>(`/api/tables/${encodeURIComponent(table)}/rows?${qs.toString()}`);
  },

  getRow: (table: string, lineIndex: number) =>
    req<{
      lineIndex: number;
      kind: string;
      id: string;
      name: string;
      cols: string[];
      raw: string;
      explanations: Record<number, { targetTable: string; name: string | null }>;
    }>(`/api/tables/${encodeURIComponent(table)}/row/${lineIndex}`),

  getLookup: (table: string) =>
    req<{ lookup: Record<string, string> }>(`/api/tables/${encodeURIComponent(table)}/lookup`),

  updateRow: (table: string, lineIndex: number, cols: string[]) =>
    req<{ row: TableRow }>(`/api/tables/${encodeURIComponent(table)}/row/${lineIndex}`, {
      method: 'PUT',
      body: JSON.stringify({ cols }),
    }),

  insertRow: (
    table: string,
    cols: string[],
    opts?: { position?: 'start' | 'current' | 'end'; currentLineIndex?: number; autoId?: boolean }
  ) =>
    req<{ row: TableRow }>(`/api/tables/${encodeURIComponent(table)}/row`, {
      method: 'POST',
      body: JSON.stringify({ cols, ...opts }),
    }),

  deleteRows: (table: string, lineIndices: number[], forcePhysical = false) =>
    req<{ deleted: number; commentMode: boolean }>(`/api/tables/${encodeURIComponent(table)}/delete`, {
      method: 'POST',
      body: JSON.stringify({ lineIndices, forcePhysical }),
    }),

  moveRow: (table: string, lineIndex: number, direction: 'up' | 'down') =>
    req<{ newLineIndex: number }>(`/api/tables/${encodeURIComponent(table)}/move`, {
      method: 'POST',
      body: JSON.stringify({ lineIndex, direction }),
    }),

  saveTable: (table: string, encoding?: string) =>
    req<{ savedPath: string; backupPath?: string; encoding: string }>(
      `/api/tables/${encodeURIComponent(table)}/save`,
      { method: 'POST', body: JSON.stringify({ encoding }) }
    ),

  reloadTable: (table: string) =>
    req<{ key: string; rowCount: number; encoding: string }>(
      `/api/tables/${encodeURIComponent(table)}/reload`,
      { method: 'POST' }
    ),

  runAdvancedQuery: (table: string, logic: 'and' | 'or', conditions: any[]) =>
    req<{ table: string; total: number; results: TableRow[] }>('/api/query/run', {
      method: 'POST',
      body: JSON.stringify({ table, logic, conditions }),
    }),

  batchModify: (payload: {
    table: string;
    lineIndices: number[];
    colIndex: number;
    mode: 'set' | 'inc' | 'dec' | 'replace';
    value: string;
    stepOrReplaceWith?: string;
  }) => req<{ modified: number }>('/api/query/batch-modify', { method: 'POST', body: JSON.stringify(payload) }),

  checkDuplicates: (table: string, candidateIds?: string[]) =>
    req<{ duplicates: any[] }>('/api/renumber/check', {
      method: 'POST',
      body: JSON.stringify({ table, candidateIds }),
    }),

  renumber: (payload: {
    table: string;
    lineIndices: number[];
    startId: number;
    decrement: boolean;
    cascadeReferences: boolean;
  }) =>
    req<{ renamedCount: number; cascadedTables: Array<{ table: string; updatedCells: number }> }>(
      '/api/renumber/apply',
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  getDependencies: (table: string, ids: string[]) =>
    req<{ forward: DependencyNode[]; reverse: DependencyNode[] }>('/api/dependencies', {
      method: 'POST',
      body: JSON.stringify({ table, ids }),
    }),

  exportBundle: (items: Array<{ table: string; id: string }>, includeRecursiveForward: boolean, mode: 'single' | 'multi') =>
    req<{ mode: string; fileCount: number; totalRecords: number; files: Record<string, string>; singleContent: string }>(
      '/api/export',
      { method: 'POST', body: JSON.stringify({ items, includeRecursiveForward, mode }) }
    ),

  generateXiChong: (enemyIds: string[], itemId: string, saveToFile: boolean) =>
    req<{ code: string; savedPath?: string }>('/api/enemy/xichong', {
      method: 'POST',
      body: JSON.stringify({ enemyIds, itemId, saveToFile }),
    }),

  syncEnemyBaseNames: () => req<{ updated: number }>('/api/enemy/sync-base-names', { method: 'POST' }),

  resolveEnemyBatch: (enemyIds: string[]) =>
    req<{
      enemies: Record<
        string,
        { enemyId: string; name: string; baseId: string; baseName: string; minLv: string; maxLv: string; graphicId: string }
      >;
    }>('/api/enemy/resolve-batch', {
      method: 'POST',
      body: JSON.stringify({ enemyIds }),
    }),

  listScripts: () =>
    req<{ scripts: Array<{ filename: string; size: number; mtimeMs: number; refs: Array<{ source: string; id: string; name: string }> }> }>('/api/scripts'),

  readScript: (filename: string) =>
    req<{ filename: string; exists: boolean; content: string; encoding: string }>(
      `/api/scripts/${encodeURIComponent(filename)}`
    ),

  saveScript: (filename: string, content: string, encoding?: string) =>
    req<{ savedPath: string; encoding: string }>(`/api/scripts/${encodeURIComponent(filename)}`, {
      method: 'PUT',
      body: JSON.stringify({ content, encoding }),
    }),

  analyzeScript: (content: string) =>
    req<{ jumps: ScriptJumpItem[]; flags: string[]; messages: string[] }>('/api/scripts/analyze', {
      method: 'POST',
      body: JSON.stringify({ content }),
    }),

  cleanUnusedScripts: (dryRun: boolean) =>
    req<{ dryRun: boolean; unusedCount?: number; moved?: number; backupDir?: string; unused: string[] }>(
      '/api/scripts/clean-unused',
      { method: 'POST', body: JSON.stringify({ dryRun }) }
    ),

  extractQuestChain: (npcLineIndex: number) =>
    req<{
      npc: any;
      scriptFile: string | null;
      scriptContent: string;
      flags: string[];
      items: Array<{ id: string; name: string }>;
      enemies: Array<{ id: string; name: string }>;
      msgs: Array<{ id: string; name: string }>;
      maps: string[];
      jumps: ScriptJumpItem[];
    }>(`/api/npc/${npcLineIndex}/quest-chain`),

  listFavorites: () => req<{ tree: any[] }>('/api/favorites'),
  readFavorite: (relPath: string) =>
    req<{ content: string }>(`/api/favorites/content?path=${encodeURIComponent(relPath)}`),

  listMaps: (search = '', reload = false) =>
    req<{ total: number; maps: MapInfoItem[] }>(
      `/api/maps?search=${encodeURIComponent(search)}&reload=${reload ? '1' : '0'}`
    ),

  getMapRelated: (mapId: number) =>
    req<{ encounts: any[]; npcs: any[]; techAreas: any[]; warps: WarpEntry[] }>(`/api/maps/${mapId}/related`),

  getWarps: () => req<{ warps: WarpEntry[] }>('/api/warps'),
  saveWarps: (warps: WarpEntry[]) =>
    req<{ savedPath: string; count: number }>('/api/warps', { method: 'PUT', body: JSON.stringify({ warps }) }),

  getGmAccounts: () => req<{ accounts: string[] }>('/api/gm-accounts'),
  saveGmAccounts: (accounts: string[]) =>
    req<{ savedPath: string; count: number }>('/api/gm-accounts', {
      method: 'PUT',
      body: JSON.stringify({ accounts }),
    }),

  listLogs: (category: string) =>
    req<{ files: Array<{ name: string; relPath: string; size: number; mtimeMs: number }> }>(
      `/api/logs?category=${encodeURIComponent(category)}`
    ),

  queryLogs: (files: string[], keyword: string, limit = 500) =>
    req<{
      totalMatched: number;
      matches: Array<{ file: string; lineNo: number; text: string; itemId?: string; mapCoord?: string }>;
      statSummary: Array<{ key: string; count: number }>;
    }>('/api/logs/query', { method: 'POST', body: JSON.stringify({ files, keyword, limit }) }),

  getCategories: () => req<{ categories: CategoryNode[] }>('/api/categories'),
  saveCategories: (categories: CategoryNode[]) =>
    req<CategoryNode[]>('/api/categories', { method: 'PUT', body: JSON.stringify({ categories }) }),

  getGraphicStatus: () =>
    req<{
      gifDir: string;
      exists: boolean;
      looseCount: number;
      binGraphicCount: number;
      binAnimeCount: number;
    }>('/api/graphics-status'),

  reindexGraphics: () =>
    req<{
      gifDir: string;
      exists: boolean;
      looseCount: number;
      binGraphicCount: number;
      binAnimeCount: number;
    }>('/api/graphics/reindex', { method: 'POST' }),
};
