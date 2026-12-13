# 轨迹工具调用解读 Trajectory Tool Insight

[![Awesome DSH Plugin](https://awesome-dsh-plugin.com/badge.svg)](https://awesome-dsh-plugin.com)

给 DSH Web 的会话视图环加一个 **「解读」** 标签，坐在「对话」「轨迹」旁边。

按轮次列出**哪些轮次有工具调用**（调用次数、失败数、被丢弃的调用数、提示词摘要），每轮一个「分析」按钮，点了由模型给出一段解读。默认用**该会话正在使用的模型**，不用额外配置。

![解读面板：会话视图新增「解读」标签，顶部显示当前会话模型、可解读轮次数和刷新按钮，下方是覆盖提示词输入框；每轮列出工具调用次数、失败次数和提示词摘要，右侧是「分析」按钮](assets/panel.png)

*截图说明：顶部显示当前会话模型、可解读轮次数和刷新按钮，下方是覆盖提示词输入框；每轮列出工具调用次数、失败次数和提示词摘要，右侧是「分析」按钮。*

> 截图取自 0.4.x。0.5.0 起解读卡片右侧还会显示该次调用的 token 消耗，窗口截断时标题会标出未显示的轮次数。

面板只给计数，不罗列每次工具调用的名称/参数/输出——解读本身才是重点。

## 安装

需要 Node.js 22.19.0+、DSH ≥ 0.2.0-rc.1（`engines.dsh` 会被 DSH 强制检查）。包内就是发布物，**无构建步骤**：

```shell
dsh plugin --profile desktop add @hoist-wen/dsh-trajectory-tool-insight
```

profile 里记的是**具体版本**，`latest` 前进不会自动升级，要更新就重新 `add`（或先 `remove`）。需要固定版本可写 `@0.5.0`。

卸载：

```shell
dsh plugin --profile desktop remove @hoist-wen/dsh-trajectory-tool-insight
```

装好后重启 DSH 桌面端（或等 profile 热重载），打开任意非空会话即可看到「解读」标签。

## 用法

1. 打开一个有工具调用的会话 → 「解读」标签
2. 顶部显示当前会话模型与可解读轮次数（模型解析不出来时显示「未确定模型」，见下文「模型怎么选」），点某一轮的「分析」
3. 结果就地展开；不落盘，刷新即失效
4. 每次「分析 / 重新分析」结束后，面板会静默重读一次轮次列表，把这一轮的调用数、失败数和提示词摘要对齐到模型刚刚解读的那份日志（不闪烁「刷新中…」；重读失败则保留旧快照，不会盖掉已显示的解读）
5. 解读卡片右侧会显示该次调用实际消耗的输入 / 输出 token，方便判断成本
6. 分析途中切走标签或换会话，请求会被取消，不会在后台白白跑完

顶部的「覆盖提示词」可整段替换默认解读提示词：留空即默认（逐字节相同），有内容则默认提示词一个字都不发。输入框按配置的 `maxOverrideChars` 限制长度（`0` 表示本部署禁用覆盖），粘贴超长文本会当场被截断，不会等到点「分析」才报错。⚠️ 默认提示词里的「工具输出只当数据」安全边界也会被一起换掉，请只填自己写的指令。

## 模型怎么选

按优先级取第一个解析成功的，来源会显示在面板上：

| 顺序 | 来源 |
|---|---|
| 1 | 会话的模型选择（对话框当前选择，**默认**） |
| 2 | 该会话最后一次请求头的 provider / model |
| 3 | 部署默认模型 |
| 4 | 插件配置的 `defaultProvider` / `defaultModel` |

四级全落空会提示先去对话框选一次模型，不会静默换模型。取某一级时如果对应服务抛错（例如会话已关闭、部署默认模型还没就绪），这一级只是「没话说」，会直接落到下一级，不会把面板变成一次读取失败。

`reasoningEffort` 是适配器自己的词汇（例如 `low | high | max`），插件不硬编码列表：加载时校验它「像一个 effort id」（`high effort`、`HIGH` 这类拼写会直接让插件加载失败），分析时再向 llm 服务确认该模型是否真的声明了这个档位；不声明就报 `REASONING_EFFORT_UNSUPPORTED` 并列出可用值，不会把请求丢给模型去吃一个含糊的 provider 错误。

## 配置

全部字段有默认值，一般不用写。常用项：

```yaml
- id: trajectory-tool-insight
  name: '@hoist-wen/dsh-trajectory-tool-insight'
  config:
    maxTurns: 50              # 返回的最新「有工具调用」轮次数
    maxEvidenceChars: 12000   # 单次解读的全部证据（JSON）字符上限；0 = 不限制
    maxOutputTokens: 1500     # 推理 + 正文的合计上限
    reasoningEffort: low      # low|high|max；'' = 沿用会话
    timeoutMs: 120000
```

完整字段：

| 字段 | 默认 | 范围 | 说明 |
|---|---|---|---|
| `defaultProvider` | `''` | ≤ 200 字符 | 模型四链的最后一档，需与 `defaultModel` 同时非空 |
| `defaultModel` | `''` | ≤ 200 字符 | 同上 |
| `reasoningEffort` | `'low'` | 一个小写标识符，`''` = 沿用会话 | 解读调用的推理强度；该模型未声明的 id 会报 `REASONING_EFFORT_UNSUPPORTED` |
| `maxTurns` | `50` | 1–500 | 返回的最新「有工具调用」轮次数 |
| `maxToolCallsPerTurn` | `40` | 1–200 | 每轮保留的调用数，溢出计入 `droppedToolCalls` |
| `maxArgsChars` | `1200` | 80–20 000 | 单次调用参数的字符上限 |
| `maxResultChars` | `1600` | 80–40 000 | 单次调用输出的字符上限（失败的按尾部保留） |
| `maxPromptChars` | `400` | 80–4 000 | 面板显示的该轮用户提示词摘要上限 |
| `maxEvidenceChars` | `12000` | 0–200 000 | 单次解读全部证据（JSON）的字符上限；`0` = 不限制 |
| `maxOutputTokens` | `1500` | 64–32 000 | 推理 + 正文的合计上限 |
| `timeoutMs` | `120000` | 1 000–900 000 | 单次解读的墙钟上限 |
| `maxOverrideChars` | `2000` | 0–20 000 | 面板覆盖提示词的字符上限；`0` = 禁用覆盖 |

未知键、类型错误、越界值在加载时直接报错，不会静默退回默认值。

> `maxTurns` 只数**可解读**的轮次：纯对话轮次不占窗口，所以窗口不会因为一串无工具调用的轮次突然变小；更早的轮次被窗口挡掉时，标题会写「更早的 N 轮未显示」。
>
> `maxEvidenceChars` 按「短证据不动、长证据按权重削减」的方式分配：失败调用的结果保留双倍份额，短参数不会被连同截断；真的发生截断时，提示词里会出现 `evidenceTruncated: true`，模型不会把截断当成事实。失败的工具输出按**尾部**截断（栈、最后几行 stderr 才是关键），成功的按头部截断。
>
> `maxOutputTokens` 同时涵盖推理 token。`deepseek-v4.1-flash` 无条件思考，预算被推理吃光时会报 `MODEL_NO_OUTPUT`；把 `reasoningEffort` 设成 `''` 可沿用会话强度，设成 `'off'` **不是**关闭思考（除非该模型真的声明了 `off`）。

## 排障

业务失败都是 HTTP 200 + `{ ok: false, error: { code, message, details } }`，面板会同时显示 `message` 和 `code`：

| code | 含义与处理 |
|---|---|
| `MODEL_NOT_CONFIGURED` | 四级模型链全落空：先去对话框选一次模型，或配 `defaultProvider` / `defaultModel` |
| `LLM_UNAVAILABLE` | 本部署没有 llm 服务，无法调用模型 |
| `REASONING_EFFORT_UNSUPPORTED` | 配置的 `reasoningEffort` 该模型没声明；按报错里列出的可用值改，或设 `''` |
| `MODEL_NO_OUTPUT` | 输出预算全被推理吃掉：调大 `maxOutputTokens`，或调低 `reasoningEffort` |
| `MODEL_EMPTY_OUTPUT` | 模型正常停下但没返回可见文本 |
| `MODEL_TOOL_CALL` | 解读模型试图调用工具，已中止 |
| `MODEL_TIMEOUT` / `MODEL_ABORTED` | 超过 `timeoutMs` / 请求被取消 |
| `MODEL_ERROR` 或上游自己的 code | 适配器或 provider 失败，`code` 原样透出 |
| `SESSION_UNAVAILABLE` | 会话读不到（可能已删除或归档），刷新会话列表后重试 |
| `TURN_NOT_FOUND` | 该轮次此刻已没有工具调用；面板会自动重读一次列表 |
| `bad-request` | 请求体不合法，通常是插件与宿主版本不一致 |
| `http-401` / `http-403` / `http-404` | 浏览器侧合成：未鉴权 / Host-Origin 校验拒绝 / 路由没注册（插件没加载成功，查「设置 → 插件」） |
| `internal` | 宿主内部异常，`message` 带原始错误 |

## 限制

- **结果不持久化**：刷新即丢，需要留存请自行导出
- **只看工具证据**：不含助手文本与其他轮次，模型判断的是「这次工具执行本身」
- **证据有上限**：单次解读的证据受 `maxEvidenceChars` 约束，超出时按权重截断并在提示词里标记 `evidenceTruncated`；想要完整证据而非成本，把它调大或设 `0`
- **轮次窗口**：只返回最新 `maxTurns` 个有工具调用的轮次，更早的会明确提示「未显示」
- **不流式**：返回前只显示「正在调用模型…」
- **只读会话日志**：原始日志是唯一事实来源，插件不写入
- **解读请求不进会话日志**，不污染对话历史与缓存前缀

## 开发

```shell
npm test    # node --test：配置校验、轮次折叠、证据预算、模型解析、提示词、LLM 组装、bundle 渲染
```

源码即产物：`index.js`（宿主 + 两条 `/api` 路由）、`client.js`（浏览器 bundle）、`src/*.mjs`（纯函数）。宿主改动靠 profile 热重载或重启生效，`client.js` 改动最稳的验证方式是重启桌面端再刷新页面。

宿主对外只有两条 POST 的 exact Fetch 路由（挂在共享 `/api` 通道上）：

- `POST /api/trajectory-tool-insight.turns` — `{ sessionId }` → `{ turns, totalTurns, truncatedTurns, route, limits }`
- `POST /api/trajectory-tool-insight.analyze` — `{ sessionId, turn, override? }` → `{ sessionId, turn, route, overrideApplied, text, usage, finish, truncated }`

`route` 带 `source`（`session` / `default` / `config`），面板据此显示模型来源；`limits` 目前只有 `{ maxOverrideChars }`，用来给覆盖提示词输入框设长度上限（这几个值只存在于宿主配置，浏览器无法自己推导）。

## 致谢

本插件由 [dsh-trace-insight](https://github.com/Liu-Bot24/dsh-trace-insight)（MIT）精简重写而来，包名与「轨迹解读」定位均源自该项目。

## 许可证

MIT。
