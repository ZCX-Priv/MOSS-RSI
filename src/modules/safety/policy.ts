// src/modules/safety/policy.ts
// 统一权限决策管线（对齐 Claude Code：规则在所有模式生效，auto 档交由审查模型裁决）。
//
// 决策流水线（短路返回）：
//   1. 工具 disabled            → DENY  {disabled}
//   1.5 终端命令 .moss 越界   → DENY  {mossAccess}（全局硬规则，skip 也拦）
//   2. deny 规则命中(会话>项目>全局) → DENY {rule}（所有模式，含 skip）
//   3. ask 规则命中(会话>项目>全局)  → ASK  {rule}（所有模式，含 skip）
//   4. 智能拦截（终端）：
//      a. BLOCK 级危险命令 → DENY {dangerousCommand}（所有模式，含 skip）
//      b. CAUTION 级       → skip 放行 / 配 deny 直接拒绝 / 其余 ASK
//   5. 写类工具保护路径：~/.moss/config 硬保护 → DENY（所有模式）；
//      用户配置 protectedPaths → 非 skip 模式 DENY，skip 放行
//   6. mode === 'skip'          → 允许 {mode}
//   7. allow 规则命中(会话>项目>全局) → ALLOW {rule}
//   8. mode === 'auto'          → L0/L1 ? ALLOW : REVIEW {review}（交审查模型裁决）
//   9. mode === 'ask'(默认)     → L0/L1 ? ALLOW : ASK {default}（fail-closed：未知工具归 L3）

import { SYSTEM_SCOPE } from '../filesys/roots';
import {
  isHardProtectedPath,
  matchDangerousCommand,
  matchMossTerminalAccess,
  matchProtectedPath,
} from './patterns';
import { matchRule } from './rules';
import type {
  PermissionMode,
  RiskClass,
  SafetyDecision,
  SafetyRequest,
  SafetyRules,
} from './types';

/** 内置工具风险分类表（按操作可恢复性；fail-closed：未知工具归 L3） */
const READONLY_TOOLS = new Set(['read', 'glob', 'grep']);
const STATE_TOOLS = new Set(['ask', 'todo']);
const RECOVERABLE_WRITE_TOOLS = new Set(['write', 'edit', 'delete']);
const UNSAFE_TOOLS = new Set(['terminal']);

/**
 * computer 观察类动作：只读屏幕/UIA/窗口列表，不产生外部副作用 → L0。
 * 其余动作（点击/输入/启动/剪贴板写/批量）一律 L3（fail-closed）。
 */
const COMPUTER_OBSERVE_ACTIONS = new Set([
  'status',
  'list_apps',
  'list_windows',
  'get_window_state',
  'get_desktop_state',
  'get_screen_size',
  'get_cursor_position',
  'zoom',
  'focus',
  'wait',
]);

/**
 * browser 观察类动作：只读桥接状态/AI 标签页列表/页面快照/截图/console → L0。
 * setup 打开扩展目录记为 L1；其余（建页/导航/点击/输入/执行 JS 等）一律 L3。
 */
const BROWSER_OBSERVE_ACTIONS = new Set([
  'status',
  'tabs',
  'snapshot',
  'screenshot',
  'console',
  'wait',
]);

/**
 * 风险分级：按工具名 + 注解综合判定。
 * 合并工具（memory/mcp/skill/set）按 params.action 分级，保持合并前的风险语义：
 *   memory: save|update|delete|pin=L3 / search|list_rooms=L0
 *   mcp:    list=L0 / call=L3（未标注 MCP 工具 fail-closed，保持合并前调用工具的风险等级）
 *   skill:  list|use|search=L0 / create|update|delete|install=L3
 *   set:    list=L0 / create|update|delete|set=L3
 */
export function classifyRisk(
  req: Pick<SafetyRequest, 'toolName' | 'params' | 'annotations' | 'mcpAnnotations'>,
): RiskClass {
  const { toolName } = req;
  if (READONLY_TOOLS.has(toolName)) return 'L0';

  // 合并工具：按 action 分级（单工具单份 annotations 无法表达混合语义）
  const action = (req.params as { action?: string } | null | undefined)?.action;
  // documents：list/search/read 只读 → L0；write/patch/append/delete 写文件 → L3
  if (toolName === 'documents') {
    return action === 'list' || action === 'search' || action === 'read' || action === undefined
      ? 'L0'
      : 'L3';
  }
  if (toolName === 'computer') {
    return COMPUTER_OBSERVE_ACTIONS.has(action ?? '') ? 'L0' : 'L3';
  }
  if (toolName === 'browser') {
    if (BROWSER_OBSERVE_ACTIONS.has(action ?? '')) return 'L0';
    if (action === 'setup') return 'L1';
    return 'L3';
  }
  // memory：save/update/delete/pin 写文件（含破坏性的删除）→ L3；search/list_rooms 只读 → L0
  if (toolName === 'memory') {
    return action === 'save' || action === 'update' || action === 'delete' || action === 'pin'
      ? 'L3'
      : 'L0';
  }
  if (toolName === 'mcp') {
    // list/search/info 只读（市场检索与详情）→ L0；call/install 调用或写盘安装 → L3
    return action === 'list' || action === 'search' || action === 'info' ? 'L0' : 'L3';
  }
  // skill：list/use/search 只读（渐进式披露 / 市场检索）→ L0；create/update/delete/install
  // 写文件或下载安装 → L3。
  if (toolName === 'skill') {
    return action === 'list' || action === 'use' || action === 'search' ? 'L0' : 'L3';
  }
  // set：资源管理合并工具。list 只读（L0）；create/update/delete 写文件、mode 的 set 切权限（L3）。
  if (toolName === 'set') {
    return action === 'list' ? 'L0' : 'L3';
  }
  // agent：统一多智能体工具，按 action 分级：
  //   manage（创建/修改/删除 Agent 定义 → 写文件）L3；status/message（会话协作）L1；
  //   delegate（内部委派，本身无直接文件/外部副作用）L2 —— auto 模式下嵌套派发不会弹确认而白等超时。
  if (toolName === 'agent') {
    if (action === 'manage') return 'L3';
    if (action === 'status' || action === 'message') return 'L1';
    return 'L2';
  }
  // context：会话级状态操作（压缩/历史检索），无文件或外部副作用 → L1（ask 模式放行）
  if (toolName === 'context') return 'L1';

  if (STATE_TOOLS.has(toolName)) return 'L1';
  if (RECOVERABLE_WRITE_TOOLS.has(toolName)) return 'L2';
  if (UNSAFE_TOOLS.has(toolName)) return 'L3';
  // MCP 直调工具（mcp__ 前缀）：按 MCP 注解
  const mcpAnno = req.mcpAnnotations;
  if (toolName.startsWith('mcp__')) {
    if (mcpAnno?.readOnlyHint === true && mcpAnno.destructiveHint !== true) return 'L0';
    if (mcpAnno?.destructiveHint === true) return 'L3';
    return 'L3'; // 未标注的 MCP 工具 fail-closed
  }
  // 其他工具（含 custom）：按注解兜底，未标注归 L3（fail-closed）
  const anno = req.annotations;
  if (anno?.readOnlyHint === true && anno.destructiveHint !== true) return 'L0';
  if (anno?.destructiveHint === true) return 'L3';
  return 'L3';
}

/** 空规则表（默认值） */
const EMPTY_RULES: SafetyRules = { allow: [], deny: [], ask: [] };

export interface PolicyEnv {
  /** 会话级规则（可 undefined） */
  sessionRules?: SafetyRules;
  /** 项目级规则（{cwd}/.moss/permissions.json，可 undefined） */
  projectRules?: SafetyRules;
  /** 全局规则（config.safety.rules） */
  globalRules?: SafetyRules;
  /** 危险命令拦截开关 */
  blockDangerousCommands: boolean;
  /** CAUTION 级策略 */
  cautionPolicy: 'ask' | 'deny';
  /** 可配置保护路径（已展开 ~ 前缀的绝对路径列表） */
  protectedPaths: string[];
  /** 用户主目录 */
  home: string;
  /** 系统作用域（本机模式）的相对路径基准：Windows 为系统盘根（C:\），POSIX 为 / */
  systemRoot: string;
  /** MOSS 配置目录（~/.moss/config 硬保护） */
  configDir: string;
  /** MOSS 数据目录（~/.moss；终端命令 .moss 访问检测用） */
  dataDir: string;
}

/**
 * 统一决策入口（纯函数）。
 * 规则求值顺序：会话层 > 项目层 > 全局层。
 */
export function evaluate(req: SafetyRequest, env: PolicyEnv): SafetyDecision {
  // 1. 工具禁用
  if (!req.enabled) {
    return { action: 'deny', reason: { type: 'disabled' } };
  }

  // 1.5 终端命令 .moss 访问检测（全局硬规则，skip 模式也拦——用户明确要求；
  // 防止终端命令绕过 filesys 层 isMossAccessAllowed 读写 AI 自身配置/存储）
  if (req.toolName === 'terminal') {
    const cmd = (req.params as { command?: unknown } | null)?.command;
    if (typeof cmd === 'string' && cmd.trim()) {
      const hit = matchMossTerminalAccess(cmd, env.home, env.dataDir);
      if (hit) {
        return { action: 'deny', reason: { type: 'mossAccess', pattern: hit } };
      }
    }
  }

  const sessionRules = env.sessionRules ?? EMPTY_RULES;
  const projectRules = env.projectRules ?? EMPTY_RULES;
  const globalRules = env.globalRules ?? EMPTY_RULES;
  const isTerminal = req.toolName === 'terminal';
  // System 作用域（含空 cwd）下规则路径匹配以系统盘根为基准（与 filesys 相对路径解析一致）
  const ruleCwd = !req.cwd || req.cwd === SYSTEM_SCOPE ? env.systemRoot : req.cwd;

  // 2. deny 规则（会话 > 项目 > 全局；所有模式生效，含 skip）
  for (const rule of [...sessionRules.deny, ...projectRules.deny, ...globalRules.deny]) {
    if (matchRule(rule, req.toolName, req.params, ruleCwd, 'restrictive')) {
      return { action: 'deny', reason: { type: 'rule', rule } };
    }
  }

  // 3. ask 规则（会话 > 项目 > 全局；所有模式生效，含 skip）
  for (const rule of [...sessionRules.ask, ...projectRules.ask, ...globalRules.ask]) {
    if (matchRule(rule, req.toolName, req.params, ruleCwd, 'restrictive')) {
      return { action: 'ask', reason: { type: 'rule', rule } };
    }
  }

  // 4a/4b. 危险命令智能拦截（仅 terminal）
  if (isTerminal && env.blockDangerousCommands) {
    const cmd = (req.params as { command?: unknown } | null)?.command;
    if (typeof cmd === 'string' && cmd.trim()) {
      const hit = matchDangerousCommand(cmd);
      if (hit) {
        if (hit.level === 'block') {
          // BLOCK 级：所有模式拒绝（含 skip；对齐 Claude Code 对 critical rm 的处理）
          return { action: 'deny', reason: { type: 'dangerousCommand', pattern: hit.label } };
        }
        // CAUTION 级：skip 放行；配 deny 直接拒绝；其余确认
        if (env.cautionPolicy === 'deny') {
          return { action: 'deny', reason: { type: 'cautionCommand', pattern: hit.label } };
        }
        if (req.mode !== 'skip') {
          return { action: 'ask', reason: { type: 'cautionCommand', pattern: hit.label } };
        }
      }
    }
  }

  // 5. 保护路径（写类工具；含 ~/.moss/config 硬保护）
  const risk = classifyRisk(req);
  if (risk === 'L2') {
    if (isHardProtectedPath(req.params, env.home, env.configDir)) {
      return { action: 'deny', reason: { type: 'protectedPath', pattern: env.configDir } };
    }
    // 用户配置的保护路径：非 skip 模式拒绝；skip 视为完全访问放行
    if (req.mode !== 'skip') {
      const hitPath = matchProtectedPath(req.params, env.protectedPaths, env.home);
      if (hitPath) {
        return { action: 'deny', reason: { type: 'protectedPath', pattern: hitPath } };
      }
    }
  }

  // 5.5 工具级「执行前确认」：skip 模式视为完全访问不拦截；其余模式强制人工确认
  if (req.requireConfirmation === true && req.mode !== 'skip') {
    return { action: 'ask', reason: { type: 'toolConfig' } };
  }

  // 6. skip：其余全放行（deny/ask 规则、BLOCK 命令、硬保护已在前置步骤拦截）
  if (req.mode === 'skip') {
    return { action: 'allow', reason: { type: 'mode', mode: 'skip' } };
  }

  // 7. allow 规则（会话 > 项目 > 全局）
  for (const rule of [...sessionRules.allow, ...projectRules.allow, ...globalRules.allow]) {
    if (matchRule(rule, req.toolName, req.params, ruleCwd, 'permissive')) {
      return { action: 'allow', reason: { type: 'rule', rule } };
    }
  }

  // 8/9. 模式语义（按风险分级决策矩阵）
  if (req.mode === 'auto') {
    // 自动审查：只读/会话内直接放行；写操作/命令/外部操作交给审查模型裁决
    if (risk === 'L0' || risk === 'L1') {
      return { action: 'allow', reason: { type: 'mode', mode: 'auto' } };
    }
    return { action: 'review', reason: { type: 'review', mode: 'auto' } };
  }

  // ask（默认）：L0/L1 放行，其余确认（fail-closed）
  if (risk === 'L0' || risk === 'L1') {
    return { action: 'allow', reason: { type: 'default', mode: 'ask' } };
  }
  return { action: 'ask', reason: { type: 'default', mode: 'ask' } };
}

/** 模式合法性收窄（'ask'|'auto'|'skip'；非法值回退 'ask'） */
export function normalizeMode(mode: unknown): PermissionMode {
  return mode === 'auto' || mode === 'skip' ? mode : 'ask';
}
