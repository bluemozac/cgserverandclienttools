import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BUILTIN_PATH = fs.existsSync(path.resolve(__dirname, 'data', 'builtinSchemas.json'))
  ? path.resolve(__dirname, 'data', 'builtinSchemas.json')
  : path.resolve(__dirname, '..', 'src', 'data', 'builtinSchemas.json');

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

export interface DependencyRule {
  sourceTable: string;
  sourceCols: number[]; // 0-based
  targetTable: string;
  note: string;
}

interface BuiltinJson {
  tables: Record<string, Array<{ index: number; key: string; label: string }>>;
  techConf: Record<string, Record<string, string>>;
  scriptBase: Array<{ id: string; cmd: string; target: string; desc: string }>;
  events: Array<{ id: string; flag: string; note: string }>;
  defaultFavorite: string;
}

export const BUILTIN_DATA: BuiltinJson = JSON.parse(fs.readFileSync(BUILTIN_PATH, 'utf-8'));

// Exact dependency graph reverse-engineered from DaTaTools.exe (0x0042233e)
export const DEPENDENCY_RULES: DependencyRule[] = [
  { sourceTable: 'Enemy', sourceCols: [3], targetTable: 'EnemyBase', note: '基礎魔物' },
  { sourceTable: 'Enemy', sourceCols: [8], targetTable: 'EnemyAI', note: '戰鬥AI' },
  { sourceTable: 'Enemy', sourceCols: [13, 14, 15, 16, 17, 18, 19, 20, 21, 22], targetTable: 'ItemSet', note: '掉落道具' },
  { sourceTable: 'Enemy', sourceCols: [33, 34, 35, 36, 37], targetTable: 'ItemSet', note: '偷竊道具' },
  { sourceTable: 'Enemy', sourceCols: [45, 46], targetTable: 'Enemy', note: '召喚魔物' },
  { sourceTable: 'Enemy', sourceCols: [47], targetTable: 'EnemyTalk', note: '戰鬥對話' },
  { sourceTable: 'EnemyBase', sourceCols: [36, 37, 38, 39, 40, 41, 42, 43, 44, 45], targetTable: 'Tech', note: '初始技能' },
  { sourceTable: 'EnemyAI', sourceCols: [21, 22, 23, 24, 25, 26, 27, 28, 29, 30], targetTable: 'Tech', note: 'AI使用技能' },
  { sourceTable: 'EnemyTalk', sourceCols: [11, 12, 13, 14, 15], targetTable: 'Msg', note: '發言對話' },
  { sourceTable: 'Group', sourceCols: [3, 4], targetTable: 'ItemSet', note: '遇敵/不遇敵道具' },
  { sourceTable: 'Group', sourceCols: [5, 6, 7, 8, 9, 10, 11, 12, 13, 14], targetTable: 'Enemy', note: '隊形魔物' },
  { sourceTable: 'Encount', sourceCols: [12], targetTable: 'Encount', note: '連戰遇敵' },
  { sourceTable: 'Encount', sourceCols: [14, 15, 16, 17, 18, 19, 20, 21, 22, 23], targetTable: 'Group', note: '遇敵隊形' },
  { sourceTable: 'DungeonConf', sourceCols: [49], targetTable: 'Encount', note: '迷宮遇敵' },
  { sourceTable: 'JobsAncestry', sourceCols: [2, 3, 4, 5, 6, 7, 8], targetTable: 'Jobs', note: '所屬職業階級' },
  { sourceTable: 'Skill', sourceCols: [2], targetTable: 'Msg', note: '技能說明' },
  { sourceTable: 'Skill', sourceCols: [9], targetTable: 'SkillExp', note: '技能經驗表' },
  { sourceTable: 'Skill', sourceCols: [17], targetTable: 'JobsAncestry', note: '限定職業系' },
  { sourceTable: 'Tech', sourceCols: [4], targetTable: 'Msg', note: 'Tech說明' },
  { sourceTable: 'Tech', sourceCols: [5], targetTable: 'Skill', note: '所屬技能' },
  { sourceTable: 'Tech', sourceCols: [13, 14], targetTable: 'ItemRecipe', note: '對應配方' },
  { sourceTable: 'SkillLv', sourceCols: [1], targetTable: 'Skill', note: '技能' },
  { sourceTable: 'SkillLv', sourceCols: [2], targetTable: 'JobsAncestry', note: '職業系' },
  { sourceTable: 'TechArea', sourceCols: [2], targetTable: 'Skill', note: '採集技能' },
  { sourceTable: 'TechArea', sourceCols: [13, 14, 15, 16, 17, 18, 19, 20, 21, 22], targetTable: 'ItemSet', note: '採集產物' },
  { sourceTable: 'ItemSet', sourceCols: [84, 85], targetTable: 'ItemMaterial', note: '寶石附加屬性' },
  { sourceTable: 'ItemSet', sourceCols: [94, 95], targetTable: 'Msg', note: '物品/右鍵說明' },
  { sourceTable: 'ItemRecipe', sourceCols: [2], targetTable: 'ItemSet', note: '合成成品' },
  { sourceTable: 'ItemRecipe', sourceCols: [3], targetTable: 'Skill', note: '所需技能' },
  { sourceTable: 'ItemRecipe', sourceCols: [5, 6, 7, 8, 9], targetTable: 'ItemSet', note: '所需材料' },
  { sourceTable: 'ToBossNpc', sourceCols: [2, 6], targetTable: 'ItemSet', note: '交換道具' },
  { sourceTable: 'ToBossNpc', sourceCols: [3, 4, 5], targetTable: 'Msg', note: '交換對話' },
];

function buildColumns(tableKey: string): ColumnDef[] {
  let raw = BUILTIN_DATA.tables[tableKey] || [];
  if (tableKey === 'SkillExp' && raw.length === 0) {
    raw = [
      { index: 0, key: 'ID1', label: '编号' },
      ...Array.from({ length: 15 }, (_, i) => ({
        index: i + 1,
        key: `ID${i + 2}`,
        label: `Lv${i + 1}经验`,
      })),
    ];
  }
  const refMap = new Map<number, string>();
  for (const r of DEPENDENCY_RULES) {
    if (r.sourceTable === tableKey) {
      for (const col of r.sourceCols) {
        refMap.set(col, r.targetTable);
      }
    }
  }
  return raw.map((c) => ({
    ...c,
    refTable: refMap.get(c.index),
  }));
}

export const TABLE_LIST: TableMeta[] = [
  { key: 'Enemy', filename: 'enemy.txt', group: 'monster', groupLabel: '魔物', title: 'Enemy（魔物）', idCol: 2, nameCol: 0, columns: buildColumns('Enemy') },
  { key: 'EnemyBase', filename: 'enemybase.txt', group: 'monster', groupLabel: '魔物', title: 'EnemyBase（基礎設定）', idCol: 1, nameCol: 0, graphicCol: 30, columns: buildColumns('EnemyBase') },
  { key: 'EnemyAI', filename: 'enemyai.txt', group: 'monster', groupLabel: '魔物', title: 'EnemyAI（戰鬥AI）', idCol: 0, nameCol: 0, columns: buildColumns('EnemyAI') },
  { key: 'EnemyTalk', filename: 'enemytalk.txt', group: 'monster', groupLabel: '魔物', title: 'EnemyTalk（戰鬥對話）', idCol: 0, nameCol: 0, columns: buildColumns('EnemyTalk') },
  { key: 'Group', filename: 'group.txt', group: 'encounter', groupLabel: '遇敵', title: 'Group（戰鬥隊形）', idCol: 2, nameCol: 0, columns: buildColumns('Group') },
  { key: 'Encount', filename: 'encount.txt', group: 'encounter', groupLabel: '遇敵', title: 'Encount（遇敵區域）', idCol: 0, nameCol: 0, columns: buildColumns('Encount') },
  { key: 'DungeonConf', filename: 'dungeonconf.txt', group: 'encounter', groupLabel: '遇敵', title: 'DungeonConf（迷宮）', idCol: 3, nameCol: 0, columns: buildColumns('DungeonConf') },
  { key: 'ItemSet', filename: 'itemset.txt', group: 'item', groupLabel: '道具', title: 'ItemSet（道具）', idCol: 11, nameCol: 1, fallbackNameCol: 0, graphicCol: 12, columns: buildColumns('ItemSet') },
  { key: 'ItemRecipe', filename: 'itemrecipe.txt', group: 'item', groupLabel: '道具', title: 'ItemRecipe（配方）', idCol: 1, nameCol: 0, columns: buildColumns('ItemRecipe') },
  { key: 'ItemMaterial', filename: 'itemmaterial.txt', group: 'item', groupLabel: '道具', title: 'ItemMaterial（寶石）', idCol: 1, nameCol: 0, columns: buildColumns('ItemMaterial') },
  { key: 'Jobs', filename: 'jobs.txt', group: 'job', groupLabel: '職業', title: 'Jobs（職業分支）', idCol: 2, nameCol: 0, columns: buildColumns('Jobs') },
  { key: 'JobsAncestry', filename: 'jobsancestry.txt', group: 'job', groupLabel: '職業', title: 'JobsAncestry（職業系）', idCol: 1, nameCol: 0, columns: buildColumns('JobsAncestry') },
  { key: 'Skill', filename: 'skill.txt', group: 'skill', groupLabel: '技能', title: 'Skill（技能）', idCol: 1, nameCol: 0, columns: buildColumns('Skill') },
  { key: 'Tech', filename: 'tech.txt', group: 'skill', groupLabel: '技能', title: 'Tech（技能樹）', idCol: 3, nameCol: 0, columns: buildColumns('Tech') },
  { key: 'SkillExp', filename: 'skillexp.txt', group: 'skill', groupLabel: '技能', title: 'SkillExp（技能經驗）', idCol: 0, nameCol: 0, columns: buildColumns('SkillExp') },
  { key: 'SkillLv', filename: 'skilllv.txt', group: 'skill', groupLabel: '技能', title: 'SkillLv（職業技能上限）', idCol: 0, nameCol: 0, columns: buildColumns('SkillLv') },
  { key: 'TechArea', filename: 'techarea.txt', group: 'skill', groupLabel: '技能', title: 'TechArea（採集區域）', idCol: 1, nameCol: 0, columns: buildColumns('TechArea') },
  { key: 'Npc', filename: 'npc.txt', group: 'npc', groupLabel: 'NPC', title: 'Npc（NPC配置）', idCol: 3, nameCol: 1, graphicCol: 20, columns: buildColumns('Npc') },
  { key: 'ToBossNpc', filename: 'tobossnpc.txt', group: 'npc', groupLabel: 'NPC', title: 'ToBossNpc（迷宮交換）', idCol: 0, nameCol: 8, fallbackNameCol: 0, graphicCol: 1, columns: buildColumns('ToBossNpc') },
  { key: 'Msg', filename: 'msg.txt', group: 'msg', groupLabel: 'MSG', title: 'Msg（對話說明）', idCol: 0, nameCol: 1, columns: buildColumns('Msg') },
  { key: 'TitleName', filename: 'titlename.txt', group: 'title', groupLabel: '稱號', title: 'TitleName（稱號名稱）', idCol: 0, nameCol: 1, columns: buildColumns('TitleName') },
  { key: 'TitleConfig', filename: 'titleconfig.txt', group: 'title', groupLabel: '稱號', title: 'TitleConfig（稱號設定）', idCol: -1, nameCol: 0, columns: buildColumns('TitleConfig') },
];

export const TABLE_MAP: Record<string, TableMeta> = Object.fromEntries(
  TABLE_LIST.map((t) => [t.key, t])
);
