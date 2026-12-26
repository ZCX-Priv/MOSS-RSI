// UI/WebUI/src/render/music/MusicXmlViewer.tsx
// 侧边栏文件预览专用：乐谱预览 / 源码切换。
// 源码复用 CodeFileViewer（XML 高亮）；.mxl 展示解包后的 MusicXML 文本。

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { CodeFileViewer } from '../code/CodeFileViewer';
import { type PreviewMode, PreviewModeToggle } from '../core/PreviewModeToggle';
import { MusicXmlScore } from './MusicXmlScore';

interface MusicXmlViewerProps {
  xml: string;
  fileName: string;
  /** 后端文本被截断：默认进入源码模式并提示 */
  truncated?: boolean;
}

export function MusicXmlViewer({ xml, fileName, truncated = false }: MusicXmlViewerProps) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<PreviewMode>(truncated ? 'code' : 'preview');
  // 切换到被截断的文件时强制源码视图，避免用残缺 XML 排版
  useEffect(() => {
    if (truncated) setMode('code');
  }, [truncated]);
  // .mxl 的源码是解包后的 XML，用 .musicxml 让 Shiki 走 XML 高亮
  const sourcePath = /\.mxl$/i.test(fileName) ? fileName.replace(/\.mxl$/i, '.musicxml') : fileName;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/60 px-2 py-1.5">
        <span className="min-w-0 truncate font-mono text-[11px] text-muted-foreground">
          {fileName}
        </span>
        <PreviewModeToggle compact mode={mode} onChange={setMode} />
      </div>
      {truncated && (
        <div className="shrink-0 border-b border-border/60 bg-muted/40 px-2 py-1 text-[11px] text-muted-foreground">
          {t('preview.musicTruncated')}
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-hidden">
        {mode === 'preview' ? (
          <MusicXmlScore xml={xml} fill />
        ) : (
          <CodeFileViewer text={xml} path={sourcePath} />
        )}
      </div>
    </div>
  );
}
