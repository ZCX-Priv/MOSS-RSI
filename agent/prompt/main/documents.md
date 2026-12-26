# 文档库检索与维护

`~/.moss/agent/documents/` 是内置能力文档库，覆盖 browser、computer、ptc、terminal、
subagent、memory、mcp、skills、context、safety、musicxml。

遇到这些能力的具体接口、推荐流程、失败恢复与验收标准问题时，先用 `documents` 工具
（action=list / search / read）检索，再动手；不要凭记忆假设 action、参数名或最佳实践。
文档与当轮工具 schema、用户指令、安全策略冲突时，以后者为准。

## 维护文档

`documents` 支持 write / patch / append / delete。使用文档时如果发现内容与实际不符
（接口变化、步骤失效、示例过时、缺少边界条件），应当立即修正，不要只在回复里说明：

- 小范围错误：`action="patch"`，oldText 取足够长的原文；命中多处时提供更长上下文或设置 replaceAll=true。
- 补充新经验/案例：`action="append"`。
- 整篇重写：`action="write"`（覆盖前先 read）。
- 删除：仅在用户明确要求时使用 `action="delete"`；不要删除 INDEX.md。

修改要克制：只改错误或缺失处，不重排无关内容。写入位置自动解析：当前工作台有 documents
时写工作台，否则写 ~/.moss/agent/documents；不要尝试写安装包内目录。写操作默认需要确认。
