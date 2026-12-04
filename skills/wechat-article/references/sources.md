# 热点、时间戳与配图约定（BANG）

## 目标

选题用**最新、可核实的事实**；用**时间戳自检**证明时效；配图用生成或取源，最终上传本软件；**封面必填**。

## 推荐热榜（线索，不是事实）

| 优先级 | 平台 | 用途 |
| --- | --- | --- |
| **主源（必看）** | **微博热搜** | 中文舆论当日升温；选题首选入口 |
| **主源（必看）** | **抖音热搜 / 热榜** | 短视频侧正在传什么；与微博交叉 |
| 辅源 | 百度热搜 | 判断大众是否听过；主源空白或需补证时再用 |
| 辅源 | 其他公开热榜 / Web 搜索 | 主源不够、或追一手稿时 |

约定：

- **每次选题先拉微博 + 抖音**；两者至少扫一遍再决定有没有 P0  
- 辅源不替代主源：不能只看百度或其他榜就开写  
- MCP 未暴露热搜；用 Web 搜索 / 抓取公开页  
- 热搜词必须追到一手事件后再写  

抖音侧噪音与营销标签较多：入选前更要过滤娱乐虚火，并完成时间戳自检。

## 检索提示词

- `（关键词） 刚刚 OR 今日 OR 官方 OR 发布`
- `（产品） release notes OR changelog OR 更新`
- `（公司） 公告 site:官方域名`

## 核实顺序

1. 官方一手  
2. 两家以上主流媒体互证  
3. 仅热搜 / 自媒体二手 → 不够  

## 时效与时间戳（Asia/Shanghai）

| 级 | 标准 |
| --- | --- |
| P0 | 时差 **≤ 30 分钟** |
| P1 | 时差 **≤ 24 小时** |
| 不合格 | >24h 且无新的 30 分钟级增量 |

自检模板（抄进 rationale）：

```text
- 抓取时刻：
- 事件披露/发生时刻：
- 时差：__ 分钟
- 时效级别：P0 / P1 / 不合格
- 判定依据：URL + 时间戳位置
```

无精确时间 → 不得标 P0。

无 P0 时：列 3 条 P1 请用户点选，禁止硬写（见 `SKILL.md` §2.4 / §8）。

## BANG 边界速查

- 写：AI、开发工具、Agent/MCP、效率、刚发布的可动手产品更新  
- 不写：纯娱乐明星、无增量吃瓜、功效承诺、无关吵架  

## 配图：取源 vs 生成

**硬规则：图必须让人认出文中实体**（产品 / 品牌 / 模型 / 项目）。讲 MiniMax 就配 MiniMax 图标或官网视觉，禁止通用科技氛围图。详见 `SKILL.md` §6.0。

### 取源

用「实体名 + logo/UI/product」搜官网 / 报道主图 / OG → 上传 MCP → rationale 记 URL **与正文关联**。

### 生成

仅取源失败时用；提示词必须点名实体与可识别视觉特征：

```text
Widescreen 16:9 editorial cover about {实体全名},
clearly recognizable {logo OR product UI OR official motif},
scene: {与论点相关的具体场景},
style: clean product photography OR brand-faithful editorial illustration,
no watermark, no unrelated brand logos, no purple neon glow cliché,
high detail, natural or soft studio light
```

生成方式**只记 rationale**（如 `配图：AI 生成（封面/正文×N）；实体：{名}`）。  
正文图注禁止「AI 生成 / AI 生产 / 示意·AI / 非新闻现场」等字眼；图注只写画面实体信息。

### 失败回退

换同源「仍含该实体」的图 → 换第二来源（主体不变）→ 图库按实体名另搜 → AI 生成点名实体 → 仍失败则停，**不用无关氛围图**。

## 封面必填（现网）

提交前必须具备其一：

- `wechat_upload_cover` 得到的 id，填 `cover`
- 或 `wechat_list_covers` 复用 id
- 或提交时 `coverImageUrl` / `coverImageBase64`

缺封面会报错，不要反复空提交。

## rationale 最小字段

```text
- 抓取时刻 / 事件时刻 / 时差 / P0|P1
- 热点：……
- 来源：URL1 ；URL2
- 账号依据：近文《……》
- 角度：……
- 配图：AI 生成 / 取自 URL…；关联：{实体 ↔ 段落}（仅此处；勿写入正文图注）
- 作者：BANG
- （若代选）用户授权代选：是
```
