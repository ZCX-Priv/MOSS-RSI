// UI/WebUI/src/components/shared/ArchiveProcessView.tsx
// 模型建档过程：思考折叠 / 工具折叠，视觉语言与主智能体一致。
// 生成完成后由调用方清空 blocks；失败时保留用于诊断。

import { Atom, ChevronRight, CircleAlert, Code2, Globe, Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { formatThinkingSeconds, thinkingPreview } from '../../lib/thinking-preview';
import { cn } from '../../lib/utils';
import { ThinkingPreview } from './ThinkingPreview';

export type ArchiveProcessBlock =
  | {
      kind: 'thinking';
      text: string;
      startedAt: number;
      endedAt?: number;
    }
  | {
      kind: 'tool';
      tool: string;
      args: string;
      result?: string;
      isError?: boolean;
      state: 'running' | 'done' | 'error';
    }
  | {
      kind: 'text';
      text: string;
    };

export type ArchiveGenEventLike =
  | { type: 'status'; text: string }
  | { type: 'thinking'; text: string }
  | { type: 'text'; text: string }
  | { type: 'tool-start'; tool: string; args?: string }
  | { type: 'tool-result'; tool: string; text: string; isError?: boolean };

/** 关闭当前正在进行的思考块 */
function closeThinking(blocks: ArchiveProcessBlock[]): ArchiveProcessBlock[] {
  const last = blocks[blocks.length - 1];
  if (last?.kind === 'thinking' && last.endedAt === undefined) {
    return [...blocks.slice(0, -1), { ...last, endedAt: Date.now() }];
  }
  return blocks;
}

/** 将一条后端事件合并进过程块（纯函数，供 setState 使用） */
export function mergeArchiveProcessBlocks(
  blocks: ArchiveProcessBlock[],
  event: ArchiveGenEventLike,
): ArchiveProcessBlock[] {
  switch (event.type) {
    case 'thinking': {
      if (!event.text) return blocks;
      const last = blocks[blocks.length - 1];
      if (last?.kind === 'thinking' && last.endedAt === undefined) {
        return [...blocks.slice(0, -1), { ...last, text: last.text + event.text }];
      }
      return [...blocks, { kind: 'thinking', text: event.text, startedAt: Date.now() }];
    }
    case 'text': {
      if (!event.text) return blocks;
      const next = closeThinking(blocks);
      const last = next[next.length - 1];
      if (last?.kind === 'text') {
        return [...next.slice(0, -1), { ...last, text: last.text + event.text }];
      }
      return [...next, { kind: 'text', text: event.text }];
    }
    case 'tool-start': {
      const next = closeThinking(blocks);
      return [
        ...next,
        {
          kind: 'tool',
          tool: event.tool,
          args: event.args ?? '',
          state: 'running',
        },
      ];
    }
    case 'tool-result': {
      const next = closeThinking(blocks);
      for (let index = next.length - 1; index >= 0; index--) {
        const block = next[index];
        if (block.kind === 'tool' && block.tool === event.tool && block.state === 'running') {
          const updated: ArchiveProcessBlock = {
            ...block,
            result: event.text,
            ...(event.isError ? { isError: true } : {}),
            state: event.isError ? 'error' : 'done',
          };
          return [...next.slice(0, index), updated, ...next.slice(index + 1)];
        }
      }
      return [
        ...next,
        {
          kind: 'tool',
          tool: event.tool,
          args: '',
          result: event.text,
          ...(event.isError ? { isError: true } : {}),
          state: event.isError ? 'error' : 'done',
        },
      ];
    }
    case 'status':
    default:
      return blocks;
  }
}

/** 工具动作文案（不展示原始参数，只在展开后展示） */
function toolActionLabel(
  t: (key: string, options?: Record<string, unknown>) => string,
  tool: string,
  argsText: string,
): string {
  let args: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(argsText || '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      args = parsed as Record<string, unknown>;
    }
  } catch {
    // 参数不是 JSON：使用通用文案
  }
  if (tool === 'web') {
    const url = typeof args.url === 'string' ? args.url : '';
    const query = typeof args.query === 'string' ? args.query : '';
    if (url) return t('settings.provider.archiveToolFetch', { url });
    if (query) return t('settings.provider.archiveToolSearch', { query });
    return t('settings.provider.archiveToolWeb');
  }
  if (tool === 'run_code') return t('settings.provider.archiveToolCode');
  return tool;
}

function ThinkingBlock({ block }: { block: Extract<ArchiveProcessBlock, { kind: 'thinking' }> }) {
  const { t } = useTranslation();
  const running = block.endedAt === undefined;
  const endedAt = block.endedAt ?? Date.now();
  const elapsed = endedAt - block.startedAt;
  return (
    <details className="group min-w-0 overflow-hidden">
      <summary className="flex min-w-0 cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
        <ChevronRight className="size-3.5 shrink-0 transition-transform group-open:rotate-90" />
        {running ? (
          <Loader2 className="size-3.5 shrink-0 animate-spin" />
        ) : (
          <Atom className="size-3.5 shrink-0" />
        )}
        <span className="shrink-0">
          {running
            ? t('settings.provider.archiveThinking')
            : t('settings.provider.archiveThinkingDone')}
        </span>
        <span className="shrink-0 tabular-nums">· {formatThinkingSeconds(elapsed)}s</span>
        <ThinkingPreview text={thinkingPreview(block.text)} />
      </summary>
      <div className="mt-1 max-h-60 overflow-auto whitespace-pre-wrap break-words text-xs leading-relaxed text-muted-foreground">
        {block.text}
      </div>
    </details>
  );
}

function ToolBlock({ block }: { block: Extract<ArchiveProcessBlock, { kind: 'tool' }> }) {
  const { t } = useTranslation();
  const running = block.state === 'running';
  const label = toolActionLabel(t, block.tool, block.args);
  const Icon = block.tool === 'run_code' ? Code2 : Globe;
  return (
    <details className="group min-w-0 overflow-hidden">
      <summary className="flex min-w-0 cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
        <ChevronRight className="size-3.5 shrink-0 transition-transform group-open:rotate-90" />
        {running ? (
          <Loader2 className="size-3.5 shrink-0 animate-spin" />
        ) : block.isError ? (
          <CircleAlert className="size-3.5 shrink-0 text-destructive" />
        ) : (
          <Icon className="size-3.5 shrink-0" />
        )}
        <span className="min-w-0 truncate">{label}</span>
        {running && <span className="shrink-0">· {t('settings.provider.archiveToolRunning')}</span>}
        {!running && block.isError && (
          <span className="shrink-0 text-destructive">
            · {t('settings.provider.archiveToolFailed')}
          </span>
        )}
      </summary>
      <div className="ml-5 mt-1 flex flex-col gap-2 rounded-lg border border-border bg-card p-2">
        {block.args && (
          <div>
            <div className="text-[11px] text-muted-foreground">
              {t('settings.provider.archiveToolArgs')}
            </div>
            <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all text-[11px] text-foreground">
              {block.args}
            </pre>
          </div>
        )}
        {block.result && (
          <div>
            <div className="text-[11px] text-muted-foreground">
              {t('settings.provider.archiveToolResult')}
            </div>
            <pre
              className={cn(
                'max-h-60 overflow-auto whitespace-pre-wrap break-all text-[11px]',
                block.isError ? 'text-destructive' : 'text-foreground',
              )}
            >
              {block.result}
            </pre>
          </div>
        )}
      </div>
    </details>
  );
}

export function ArchiveProcessView({
  blocks,
  className,
}: {
  blocks: ArchiveProcessBlock[];
  className?: string;
}) {
  if (blocks.length === 0) return null;
  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      {blocks.map((block, index) => {
        if (block.kind === 'thinking') return <ThinkingBlock key={`t-${index}`} block={block} />;
        if (block.kind === 'tool') return <ToolBlock key={`tool-${index}`} block={block} />;
        return (
          <div
            key={`text-${index}`}
            className="whitespace-pre-wrap break-words text-xs leading-relaxed text-muted-foreground"
          >
            {block.text}
          </div>
        );
      })}
    </div>
  );
}
