// UI/TUI/src/screens/Settings.tsx
// MOSS 设置中心（TUI 首版）：展示后端配置与终端偏好，并给出可执行的命令。
//
// MOSS 版的 1702 行设置编辑器绑定在插件设置分区（tuiSettings）上；MOSS 的
// 产品级配置由后端 /api/config、/api/providers 管理，TUI 只负责终端呈现偏好，
// 因此这里是一个精简的只读总览 + 快捷键说明，修改走对应的斜杠命令。
import React from 'react';
import {
  Fragment as __moss_Fragment,
  jsx as __moss_jsx,
  jsxs as __moss_jsxs,
} from 'react/jsx-runtime';

import { useTheme } from '../components/design-system/ThemeProvider';
import { t } from '../i18n';
import { getTheme } from '../theme';
import { Box, Text, useInput, useTerminalSize } from '../ui';
import type { TuiRuntime as Channel } from '../view/contracts/ui-policy';
import type { TuiStatusFieldEntry } from '../view/status';

/** 设置页 props（与 Chat 的调用面一致）。 */
interface SettingsProps {
  readonly channel: Channel;
  readonly onClose: () => void;
  readonly statusFields?: readonly TuiStatusFieldEntry[];
}

/** 一行「标签: 值」。 */
function Row({
  label,
  value,
}: {
  readonly label: string;
  readonly value: string;
}): React.ReactElement {
  return (
    <Box>
      <Box width={18}>
        <Text dimColor>{label}</Text>
      </Box>
      <Text>{value}</Text>
    </Box>
  );
}

export function Settings({ channel: channel3, onClose, statusFields }: SettingsProps) {
  const [themeName] = useTheme();
  const theme = getTheme(themeName);
  const { columns } = useTerminalSize();
  useInput((input, key) => {
    if (key.escape || input === 'q') onClose();
  });
  const fields = statusFields ?? [];
  return /* @__PURE__ */ __moss_jsxs(Box, {
    flexDirection: 'column',
    paddingX: 1,
    width: Math.max(40, Math.min(columns, 100)),
    children: [
      /* @__PURE__ */ __moss_jsx(Box, {
        marginBottom: 1,
        children: /* @__PURE__ */ __moss_jsx(Text, {
          bold: true,
          children: `${'MOSS'} | Settings`,
        }),
      }),
      /* @__PURE__ */ __moss_jsx(Text, { dimColor: true, children: 'Backend' }),
      /* @__PURE__ */ __moss_jsx(Row, {
        label: 'Session',
        value: channel3.sessionId === '' ? '(new)' : channel3.sessionId,
      }),
      /* @__PURE__ */ __moss_jsx(Row, { label: 'Title', value: channel3.sessionTitle }),
      /* @__PURE__ */ __moss_jsx(Row, {
        label: 'Model',
        value: channel3.model === '' ? '(unset)' : channel3.model,
      }),
      /* @__PURE__ */ __moss_jsx(Row, {
        label: 'Provider',
        value: channel3.provider === '' ? '(unset)' : channel3.provider,
      }),
      /* @__PURE__ */ __moss_jsx(Row, { label: 'Working dir', value: channel3.displayCwd }),
      /* @__PURE__ */ __moss_jsx(Row, { label: 'Permission', value: channel3.mode.id }),
      /* @__PURE__ */ __moss_jsx(Box, {
        marginTop: 1,
        children: /* @__PURE__ */ __moss_jsx(Text, { dimColor: true, children: 'Terminal' }),
      }),
      /* @__PURE__ */ __moss_jsx(Row, { label: 'Theme', value: themeName }),
      /* @__PURE__ */ __moss_jsx(Row, { label: 'Thinking', value: channel3.thinkingFold }),
      /* @__PURE__ */ __moss_jsx(Row, { label: 'Diff layout', value: channel3.diffLayout }),
      /* @__PURE__ */ __moss_jsx(Row, { label: 'Scroll gutter', value: channel3.scrollGutter }),
      /* @__PURE__ */ __moss_jsx(Row, {
        label: 'Minimal UI',
        value: channel3.minimalUi ? 'on' : 'off',
      }),
      /* @__PURE__ */ __moss_jsx(Row, {
        label: 'Activity frames',
        value: channel3.activityFrames ?? '(default)',
      }),
      /* @__PURE__ */ __moss_jsx(Box, {
        marginTop: 1,
        children: /* @__PURE__ */ __moss_jsx(Text, { dimColor: true, children: 'Commands' }),
      }),
      /* @__PURE__ */ __moss_jsx(Text, {
        children:
          '/model | /effort | /theme | /lang | /permission | /mcp | /skills | /memory | /rules | /hooks',
      }),
      fields.length > 0 &&
        /* @__PURE__ */ __moss_jsxs(Box, {
          marginTop: 1,
          flexDirection: 'column',
          children: [
            /* @__PURE__ */ __moss_jsx(Text, { dimColor: true, children: 'Status fields' }),
            fields.map((field) =>
              /* @__PURE__ */ __moss_jsx(Row, { label: field.key, value: field.text }, field.key),
            ),
          ],
        }),
      /* @__PURE__ */ __moss_jsx(Box, {
        marginTop: 1,
        children: /* @__PURE__ */ __moss_jsx(Text, { children: t('settings-hint-close') }),
      }),
    ],
  });
}
