// UI/TUI/src/stack-utils.d.ts
// stack-utils 最小环境声明：仅覆盖 ErrorOverview 使用的构造、nodeInternals 与 parseLine。
declare module 'stack-utils' {
  interface StackUtilsOptions {
    cwd?: string;
    internals?: RegExp[];
  }

  interface StackFrame {
    file?: string;
    line?: number;
    column?: number;
    methodName?: string;
    function?: string;
  }

  export default class StackUtils {
    constructor(options?: StackUtilsOptions);
    static nodeInternals(): RegExp[];
    parseLine(line: string): StackFrame | undefined;
  }
}
