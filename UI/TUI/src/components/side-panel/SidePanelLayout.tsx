// UI/TUI/src/components/side-panel/SidePanelLayout.tsx
/**
 * SidePanelLayout：拥有双列行——左侧聊天界面、分隔条、右侧侧面板界面
 * （设计文档 §4.1）。useSidePanel 拥有宽度状态；本组件排布盒子、重新提供
 * 上下文，并把分隔条拖动转发为以单元格计的聊天列宽度。
 *
 * 每个列子树获得什么（PageMargin 技巧，下沉一层）：
 * - TerminalSizeContext 收窄到列宽，使每个读取 useTerminalSize() 的现有
 *   组件（MessageList、PromptInput、工具卡片、Markdown 表格……）自动按列
 *   布局；
 * - 每列重新提供 SurfaceEdgesContext：聊天向左溢出到页边距但在分隔条处
 *   停止，面板向右溢出；
 * - 一个数值宽度的盒子并设置 overflow="hidden"（绝不用 "%"：ink 按包含
 *   内边距的父容器解析百分比）。
 *
 * PageInsetContext 刻意不被覆盖：聊天列的原点仍是内容区原点，因此屏幕
 * 坐标叠加层（工具提示）保持其数学计算。
 *
 * 结构稳定性（2026-10-02 崩溃修复）。折叠状态过去直接渲染裸 `children`，
 * 这使 split↔collapsed 成为树形变化：每次 Ctrl+B / 打开编辑器 / 跨阈值
 * 缩放时，React 都卸载整个聊天列并挂载一个新列。代价不止一次重绘——删除
 * 提交会运行 ScrollBox 的 useImperativeHandle 清理，其 ref 是 Chat 的
 * `setHandle` 状态设置器，于是分离的 ref 在提交内部调度了一次状态更新；
 * 再加上全屏编辑器从插入 effect 发布其节点（一个在同一提交内同步渲染的
 * store 通知），嵌套更新计数器一路累积越过 React 上限，进程以 Minified
 * React error #185 死亡。让聊天列保持在稳定的树位置后，每次几何变化都
 * 变成 prop 更新，于是没有东西被删除，没有 ref 在提交中途分离，聊天侧
 * 状态（滚动位置、草稿、转录测量缓存）也能在切换后存活。
 *
 * 折叠时各包装层在构造上不可见：上下文重新提供父级自身的值（引用相同），
 * 聊天盒子没有宽度 / 没有 overflow / 没有点击处理，外层行也不裁剪——因此
 * 折叠帧与无布局渲染逐字节相同（由 verify-side-panel-layout 锁定）。
 */
import React from 'react';

import { TerminalSizeContext } from '../../ink/components/TerminalSizeContext';
import type { DragEvent } from '../../ink/events/drag-event';
import { useTerminalSize } from '../../ink/hooks/useTerminalSize';
import { Box, Text } from '../../ui';
import { SurfaceEdgesContext, useSurfaceEdges } from '../SurfaceEdges';
import type { SidePanelSplit } from './dimensions';
import { PanelErrorBoundary } from './PanelErrorBoundary';
import type { SidePanelFocus } from './useSidePanel';

interface SidePanelLayoutProps {
  readonly geometry: SidePanelSplit | null;
  readonly focus: SidePanelFocus;
  /** 右列内容（PanelBar + PanelHost + hint）。 */
  readonly side: React.ReactNode;
  readonly onActivateChat?: () => void;
  readonly onActivatePanel?: () => void;
  /** 以单元格为单位调整聊天列宽；控制器会钳制两列。 */
  readonly onResize?: (chatColumns: number) => void;
  readonly children: React.ReactNode;
}

/**
 * 1 列宽的接缝。渲染为显式的字形块（而非边框），以便与面板列的
 * 水平分隔线衔接：与分隔线对齐的行绘制 '├'，其余行绘制 '│'——
 * 接缝与分隔线读作一个完整的框面，而不是两条交叉的线。
 */
function DividerColumn({
  focused,
  rows,
  junctionRows,
  chatColumns,
  onResize,
}: {
  readonly focused: boolean;
  readonly rows: number;
  readonly junctionRows: readonly number[];
  readonly chatColumns: number;
  readonly onResize?: (chatColumns: number) => void;
}): React.ReactNode {
  const [hovered, setHovered] = React.useState(false);
  const [dragging, setDragging] = React.useState(false);
  const startChatColumns = React.useRef<number | null>(null);
  const resizeHandler = React.useRef(onResize);
  // Ink 在移除后仍保留捕获的节点。在……时撤回其回调
  // 卸载，使场景切换无法调整隐藏侧边栏的大小。
  React.useLayoutEffect(() => {
    resizeHandler.current = onResize;
    return () => {
      resizeHandler.current = undefined;
    };
  }, [onResize]);
  const resize = (event: DragEvent): void => {
    event.stopImmediatePropagation();
    if (startChatColumns.current !== null) {
      resizeHandler.current?.(startChatColumns.current + event.col - event.startCol);
    }
  };
  const junctions = new Set(junctionRows);
  const glyphs: string[] = [];
  for (let y = 0; y < Math.max(1, rows); y += 1) {
    glyphs.push(junctions.has(y) ? '├' : '│');
  }
  return (
    <Box
      width={1}
      flexShrink={0}
      overflow="hidden"
      noSelect
      onMouseEnter={onResize === undefined ? undefined : () => setHovered(true)}
      onMouseLeave={onResize === undefined ? undefined : () => setHovered(false)}
      onDragStart={
        onResize === undefined
          ? undefined
          : (event) => {
              // 在整个捕获的手势期间保留按压几何：
              // 分隔符每帧移动，localCol 随之移动。
              startChatColumns.current = chatColumns;
              setDragging(true);
              resize(event);
            }
      }
      onDragMove={onResize === undefined ? undefined : resize}
      onDragEnd={
        onResize === undefined
          ? undefined
          : (event) => {
              resize(event);
              startChatColumns.current = null;
              setDragging(false);
            }
      }
    >
      <Text color={focused || hovered || dragging ? 'accent' : 'inactive'}>
        {glyphs.join('\n')}
      </Text>
    </Box>
  );
}

export function SidePanelLayout({
  geometry,
  focus,
  side,
  onActivateChat,
  onActivatePanel,
  onResize,
  children,
}: SidePanelLayoutProps): React.ReactNode {
  const paneId = React.useId();
  const outerEdges = useSurfaceEdges();
  const parentSize = useTerminalSize();
  const rows = parentSize.rows;
  const screenRows = parentSize.screenRows ?? parentSize.rows;
  const split = geometry !== null;
  const panelColumns = geometry?.panel ?? 0;
  const chatEdges = React.useMemo(() => ({ left: outerEdges.left, right: 0 }), [outerEdges.left]);
  const panelEdges = React.useMemo(
    () => ({ left: 0, right: outerEdges.right }),
    [outerEdges.right],
  );
  // 折叠：直接回传父级自己的对象，以便消费者看到
  // 字节完全相同的上下文值（并保持其记忆化）。
  const chatSize = React.useMemo(
    () => (geometry === null ? parentSize : { columns: geometry.chat, rows, screenRows }),
    // 几何标识随分割而变化
    [parentSize, geometry, rows, screenRows],
  );
  const panelSize = React.useMemo(
    () => ({ columns: panelColumns, rows, screenRows }),
    [panelColumns, rows, screenRows],
  );
  return (
    <Box flexDirection="row" flexGrow={1} flexShrink={1} overflow={split ? 'hidden' : undefined}>
      <SurfaceEdgesContext.Provider value={split ? chatEdges : outerEdges}>
        <TerminalSizeContext.Provider value={chatSize}>
          <Box
            flexDirection="column"
            flexGrow={split ? 0 : 1}
            width={geometry === null ? undefined : geometry.chat}
            flexShrink={0}
            overflow={split ? 'hidden' : undefined}
            selectionPane={split ? paneId + '-chat' : undefined}
            selectionPaneViewport
            onClick={split ? onActivateChat : undefined}
          >
            {children}
          </Box>
        </TerminalSizeContext.Provider>
      </SurfaceEdgesContext.Provider>
      {split && (
        <>
          {/* Junction contract: SidePanelColumn keeps its PanelBar on row 0,
              a rule on row 1, and the hint + its rule as the last two rows, so
              the seam tees at exactly 1 and rows-2. */}
          <DividerColumn
            focused={focus === 'panel'}
            rows={rows}
            junctionRows={[1, Math.max(1, rows - 2)]}
            chatColumns={geometry.chat}
            onResize={onResize}
          />
          <SurfaceEdgesContext.Provider value={panelEdges}>
            <TerminalSizeContext.Provider value={panelSize}>
              <Box
                flexDirection="column"
                width={panelColumns}
                flexShrink={0}
                overflow="hidden"
                onClick={onActivatePanel}
                /* 所有权在两个方向都设围栏；嵌套的 noSelect 边槽
                   和 copyRegion 源保持其现有语义。 */
                selectionPane={paneId + '-panel'}
                selectionPaneViewport
              >
                <PanelErrorBoundary panelId="side-panel">{side}</PanelErrorBoundary>
              </Box>
            </TerminalSizeContext.Provider>
          </SurfaceEdgesContext.Provider>
        </>
      )}
    </Box>
  );
}
