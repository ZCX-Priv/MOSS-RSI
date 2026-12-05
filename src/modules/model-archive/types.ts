// src/modules/model-archive/types.ts
// 模型档案与自动选模的共享类型。
// 档案是纯 Markdown（无 front-matter），存放于 ~/.moss/config/model-archieves/<modelId>.md。
// 自动选模不再做规则粗筛：所有已建档候选的正文交给选模 AI，由其选择模型与推理挡位。

/** 完整模型档案（落盘结构） */
export interface ModelArchive {
  version: 2;
  /** 模型实例 id（api.json 中的 model.id） */
  modelId: string;
  providerId: string;
  /** 发送给 API 的模型名 */
  apiModel: string;
  /** 展示名 */
  modelName: string;
  /** 纯 Markdown 正文（无 front-matter） */
  markdown: string;
  generatedAt: string;
  updatedAt: string;
  source: 'ai' | 'manual' | 'agent';
}

/** 档案列表摘要（GET /api/model-archives） */
export interface ModelArchiveSummary {
  modelId: string;
  modelName: string;
  apiModel: string;
  providerId: string;
  /** 是否已建档（markdown 非空） */
  built: boolean;
  updatedAt: string;
  source: ModelArchive['source'];
}

/** 会话级自动选模状态（SessionState / task.updated 透传） */
export interface AutoModelState {
  enabled: boolean;
  modelId?: string;
  modelName?: string;
  /** 自动选择的推理挡位 effort（如 off/low/medium/high/xhigh） */
  reasoningEffort?: string;
  /** 挡位显示名（来自模型 thinkingLevels） */
  reasoningLabel?: string;
  reason?: string;
  fallback?: boolean;
}

/** set 工具 / HTTP 保存时的档案补丁（纯 Markdown 模型） */
export interface ArchivePatch {
  modelId?: string;
  /** API 模型名（modelId 缺失时按唯一 model 匹配） */
  model?: string;
  /** 完整 Markdown 正文 */
  markdown?: string;
  /** 追加到正文末尾的备注 */
  note?: string;
}

/** 建档智能体输入 */
export interface ArchiveGenerateInput {
  providerId: string;
  /** 当前填写的 API 模型名（可尚未保存到 api.json） */
  apiModel: string;
  modelName?: string;
  /** 编辑已有模型时传入 */
  modelId?: string;
  /** 用户补充说明 */
  userNote?: string;
  /** 模型声明的上下文窗口（第一页 inputTokens），用于史料预算 */
  contextWindowTokens?: number;
  /** 模型声明的输出窗口（第一页 outputTokens），作为 max_tokens */
  maxOutputTokens?: number;
}

/** 建档过程事件（WS 推送到设置弹窗） */
export type ArchiveGenEvent =
  | { type: 'status'; text: string }
  | { type: 'thinking'; text: string }
  | { type: 'text'; text: string }
  | { type: 'tool-start'; tool: string; args?: string }
  | { type: 'tool-result'; tool: string; text: string; isError?: boolean };

/** 自动选模结果（模型 + 挡位） */
export interface ModelSelectionResult {
  modelId: string;
  reasoningEffort: string;
  reasoningLabel?: string;
  reason: string;
  /** true = 结果含默认回退（非法输出/失败/无候选） */
  fallback: boolean;
  /** true = AI 调用失败或锁定模型无可用档案（用于锁定模式沿用会话上次挡位） */
  failed?: boolean;
}

/** 档案服务（ServiceNames.MODEL_ARCHIVE） */
export interface ModelArchiveService {
  list(): ModelArchive[];
  listSummaries(): ModelArchiveSummary[];
  get(modelId: string): ModelArchive | null;
  upsert(archive: ModelArchive): void;
  remove(modelId: string): void;
  /** set 工具批量更新（按 modelId 优先、model 唯一匹配）；返回成功/缺失列表 */
  applyPatches(patches: ArchivePatch[]): { updated: string[]; missing: string[] };
  /** 自动选模 + 挡位（lockedModelId 存在时只在该模型挡位中选择） */
  selectForTask(input: { taskText: string; lockedModelId?: string }): Promise<ModelSelectionResult>;
  /** 建档智能体（WS 调用） */
  generate(
    input: ArchiveGenerateInput,
    onEvent: (event: ArchiveGenEvent) => void,
    signal: AbortSignal,
  ): Promise<ModelArchive>;
}

/** 有效档案：是否参与自动选模（纯 Markdown 有正文即可） */
export function isValidArchive(archive: ModelArchive): boolean {
  return archive.markdown.trim().length > 0;
}
