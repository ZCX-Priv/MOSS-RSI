// UI/TUI/src/ink/events/input-event.ts
import { nonAlphanumericKeys, type ParsedKey } from '../parse-keypress';
import { Event } from './event';

/**
 * 布尔标志，描述解析后的按键报告哪些具名键（方向键、
 * 修饰键、home/end 等）处于按下状态。
 */
export type Key = {
  upArrow: boolean;
  downArrow: boolean;
  leftArrow: boolean;
  rightArrow: boolean;
  pageDown: boolean;
  pageUp: boolean;
  wheelUp: boolean;
  wheelDown: boolean;
  wheelLeft: boolean;
  wheelRight: boolean;
  home: boolean;
  end: boolean;
  return: boolean;
  escape: boolean;
  ctrl: boolean;
  shift: boolean;
  fn: boolean;
  tab: boolean;
  backspace: boolean;
  delete: boolean;
  meta: boolean;
  super: boolean;
  /**
   * 当按键是滚轮事件时的指针列（0 起始）——SGR/X10
   * 序列携带该位置。非滚轮键为 undefined。
   */
  mouseCol?: number;
  /** 当按键为滚轮事件时的指针行（0 起始）。见 mouseCol。 */
  mouseRow?: number;
  /**
   * 当此输入作为括号粘贴到达（终端粘贴——Ctrl+Shift+V / 右键单击 / 拦截 Ctrl+V
   * 的终端）而非键入字符时为 true。镜像 `InputEvent.isPasted`，使模态处理程序
   * 能将粘贴块视为文本而无需访问第三个回调参数：粘贴内容——即使是全为换行符的块——
   * 永远不是 Enter/提交按键。可选是为了让手工构造的键字面量（测试、合成派发）
   * 继续编译；实时管线始终设置它。
   */
  isPasted?: boolean;
};

function parseKey(keypress: ParsedKey): [Key, string] {
  const key: Key = {
    upArrow: keypress.name === 'up',
    downArrow: keypress.name === 'down',
    leftArrow: keypress.name === 'left',
    rightArrow: keypress.name === 'right',
    pageDown: keypress.name === 'pagedown',
    pageUp: keypress.name === 'pageup',
    wheelUp: keypress.name === 'wheelup',
    wheelDown: keypress.name === 'wheeldown',
    wheelLeft: keypress.name === 'wheelleft',
    wheelRight: keypress.name === 'wheelright',
    home: keypress.name === 'home',
    end: keypress.name === 'end',
    return: keypress.name === 'return',
    escape: keypress.name === 'escape',
    fn: keypress.fn,
    ctrl: keypress.ctrl,
    shift: keypress.shift,
    tab: keypress.name === 'tab',
    backspace: keypress.name === 'backspace',
    delete: keypress.name === 'delete',
    // `parseKeypress` 将 \u001B\u001B[A（meta + 上箭头）解析为 meta = false
    // 但 option = true，因此我们需要在此考虑这一点
    // 以避免 Ink 中的破坏性变更。
    // TODO(vadimdemedes)：考虑在下一个主版本中移除。
    meta: keypress.meta || keypress.name === 'escape' || keypress.option,
    // Super（macOS 上为 Cmd / Win 键）——仅通过 kitty 键盘
    // 协议 CSI u 序列。区别于 meta（Alt/Option），以便
    // cmd+c 之类的绑定可以与 opt+c 分开表达。
    super: keypress.super,
    isPasted: keypress.isPasted === true,
    mouseCol: keypress.mouseCol,
    mouseRow: keypress.mouseRow,
  };

  let input = keypress.ctrl ? keypress.name : keypress.sequence;

  // 处理未定义输入的情况
  if (input === undefined) {
    input = '';
  }

  // 当 ctrl 被设置时，空格的 keypress.name 是字面词 "space"。
  // 转换为实际空格字符，以与 CSI u 分支保持一致
  // （将 'space' 映射为 ' '）。没有它，ctrl+space 会泄漏字面
  // 将“space”一词转为文本输入。
  if (keypress.ctrl && input === 'space') {
    input = ' ';
  }

  // 抑制未识别的功能键和其他完整的 CSI 序列
  // 有协议码但没有映射键名的（按键）。
  // 示例：ESC[25~（Windows 上的 F13/右 Alt）、ESC[1;2;3;1A 等。
  // 否则，ESC 前缀会在下方被剥离，而剩余部分（例如
  // "[25~") 作为字面文本泄漏到输入中。
  if (keypress.code && !keypress.name) {
    input = '';
  }

  // 抑制无 ESC 的 SGR 鼠标片段。当繁重的 React commit 阻塞
  // 事件循环超过 App 的 50ms NORMAL_TIMEOUT 刷新时，被拆分的 CSI
  // stdin 块的缓冲 ESC 会被刷新为单独的 Escape 键，而
  // 后续部分会作为 name='' 的文本 token 到达——它会穿过
  // parseKeypress 所有以 ESC 为锚点的正则以及 nonAlphanumericKeys
  // 下方的清除（name 为假）。该片段随后会泄漏到提示符中，成为
  // 字面的 `[<64;74;16M`。这与 F13 守卫是相同的防御性汇聚点
  // 上面；底层的 tokenizer-flush 竞态位于此层的上游。
  if (!keypress.name && /^\[<\d+;\d+;\d+[Mm]/.test(input)) {
    input = '';
  }

  // 若 `parseKeypress` 之后仍残留 meta，则将其剥离
  // TODO(vadimdemedes)：在下一个主版本中移除。
  if (input.startsWith('\u001B')) {
    input = input.slice(1);
  }

  // 跟踪我们是否已将其作为特殊序列处理
  // 将输入转换为键名的方式（CSI u 或应用小键盘模式）。
  // 对于这些，我们不想用 nonAlphanumericKeys 检查清除输入。
  let processedAsSpecialSequence = false;

  // 处理 CSI u 序列（Kitty 键盘协议）：去掉 ESC 后，
  // 我们剩下 "[codepoint;modifieru"（例如 Alt+b 的 "[98;3u"）。
  // 改用解析后的键名进行输入处理。要求数字
  // 在 [ 之后——真正的 CSI u 总是 [<digits>…u，而裸的 startsWith('[')
  // 在第 85 行误匹配 X10 鼠标（Cy = 85+32 = 'u'），泄漏
  // 通过 processedAsSpecialSequence 将字面文本 "mouse" 放入提示。
  if (/^\[\d/.test(input) && input.endsWith('u')) {
    if (!keypress.name) {
      // 未映射的 Kitty 功能键（Caps Lock 57358、F13–F35、KP 导航键、
      // 裸修饰键等）——keycodeToName() 返回了 undefined。吞掉
      // 使原始 "[57358u" 不会泄漏到 prompt 中。参见 #38781。
      input = '';
    } else {
      // 'space' → ' '；其他所有非打印键 → ''（由标志携带：
      // return/tab/backspace/方向键/…）。processedAsSpecialSequence 会绕过
      // 下方清除 nonAlphanumericKeys，因此过滤器也必须在此运行——
      // 否则插入任何非空输入的处理程序会写入
      // 字面键名（"return"、"tab"、"up"）到其草稿中。
      input =
        keypress.name === 'space'
          ? ' '
          : nonAlphanumericKeys.includes(keypress.name)
            ? ''
            : keypress.name;
    }
    processedAsSpecialSequence = true;
  }

  // 处理 xterm modifyOtherKeys 序列：剥离 ESC 后，剩下
  // 使用 "[27;modifier;keycode~"（例如 Alt+b 对应 "[27;3;98~"）。同样
  // 提取为 CSI u——没有它，可打印字符键码（单字母
  // 名称）会跳过 nonAlphanumericKeys 清理，并把 "[27;..." 泄漏为输入。
  if (input.startsWith('[27;') && input.endsWith('~')) {
    if (!keypress.name) {
      // 未映射的 modifyOtherKeys 键码——吞掉以与
      // 上方的 CSI u 处理程序一致。如今实际上无法触发（xterm
      // modifyOtherKeys 只发送 ASCII 键码，全部已映射），但
      // 防范未来终端行为。
      input = '';
    } else {
      input =
        keypress.name === 'space'
          ? ' '
          : nonAlphanumericKeys.includes(keypress.name)
            ? ''
            : keypress.name;
    }
    processedAsSpecialSequence = true;
  }

  // 处理应用数字键盘模式序列：剥离 ESC 后，
  // 我们剩下“O<letter>”（例如数字小键盘 0 的“Op”，数字小键盘 9 的“Oy”）。
  // 使用解析后的键名（数字字符）进行输入处理。
  if (input.startsWith('O') && input.length === 2 && keypress.name && keypress.name.length === 1) {
    input = keypress.name;
    processedAsSpecialSequence = true;
  }

  // 对非字母数字键（方向键、功能键等）清空 input
  // 对 CSI u 和应用数字键盘模式序列跳过此逻辑，因为
  // 那些已被转换为正确的输入字符。
  if (!processedAsSpecialSequence && keypress.name && nonAlphanumericKeys.includes(keypress.name)) {
    input = '';
  }

  // 对大写字母（A-Z）设置 shift=true
  // 必须检查它确实是字母，而不只是任何经 toUpperCase 后保持不变的字符
  if (input.length === 1 && typeof input[0] === 'string' && input[0] >= 'A' && input[0] <= 'Z') {
    key.shift = true;
  }

  return [key, input];
}

/**
 * 从 stdin 收到每个输入块（键入的字符或粘贴内容）时触发的事件，
 * 携带解析出的按键标志及其产生的文本。
 */
export class InputEvent extends Event {
  /**
   * 构建此事件所依据的原始解析按键。
   */
  readonly keypress: ParsedKey;

  /**
   * 具名键标志，描述按键报告哪些键处于按下状态。
   */
  readonly key: Key;

  /**
   * 此次按键产生的文本输入（非打印键为 ''）。
   */
  readonly input: string;
  /** 当该输入以括号粘贴（终端粘贴——Ctrl+Shift+V / 右键）而非键入字符的
   *  形式到达时为 true。处理器用它来原样插入粘贴内容，而不是把换行当作
   *  Enter/提交。 */
  readonly isPasted: boolean;

  constructor(keypress: ParsedKey) {
    super();
    const [key, input] = parseKey(keypress);

    this.keypress = keypress;
    this.key = key;
    this.input = input;
    this.isPasted = keypress.isPasted === true;
  }
}
