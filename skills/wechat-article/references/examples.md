# 选题和投稿示例（BANG）

以下是虚构的字段示例。实际调用时使用自己核对的标题、来源与时间，禁止照抄示例数据。

## 本地找题，保存候选

先用本地工具查看当日榜单和专业来源。用 wechat_get_editorial 读本号近作。下面这条公告没有可核实的热点排名和相似近作，wechat_save_candidates 仍可接收。

~~~json
{
  "items": [{
    "event": "示例云停止个人免费版，新版和企业版不受影响",
    "sourceTitle": "关于个人免费版停止服务的公告",
    "sourceUrl": "https://example.org/news/free",
    "disclosedAt": "2026-12-16T09:00:00+08:00",
    "titles": ["示例云个人免费版将于 1 月 31 日停服", "示例云个人免费版停服，文件可导出至 2 月底"],
    "reason": "公告首次明确时间和受影响版本。优先交代停服日。未在所查榜单看到该事件，本号缺少同类样本。",
    "scores": { "news": 22, "timing": 4, "headline": 23 }
  }]
}
~~~

若本地确实查到该事件，附 signals 数组。每项包含 platform、title、url、observedAt 和实际可见的 rank，再给 heat 评分。前一次同平台观测可另附 previousAt 与 previousRank。用 samples 中的 articleIds 对照后才给 interest 评分。没有同类样本就不填。

## 投稿说明 rationale

注明当前 Skill revision、拒稿反馈和近作表现、公告原文与时间、作者 BANG，以及选题、标题和配图的理由。示例中标题只说个人免费版，因为企业版仍正常服务。封面取自官方产品页，注明真实链接。稿件正文可以只有两段。

> 示例云今天公告，个人免费版将于 1 月 31 日停止服务。新版和企业版不受影响。
>
> 个人免费版用户可在 2 月底前导出已有文件。公告没有说明此后文件将保留多久。

## 提交与复核

将返回的候选 ID 填入 wechat_submit_draft 的 candidateId。先用 wechat_save_predictions 登记本篇 24h 目标，用 predictionIds 或 predictionLinks 关联。仅当有本地热度证据且目标明确时，附 forecastPair。假设历史判断未达标，加入热度后判断会达标，填入同一个 predictionId、history=false、withHeat=true。两个判断均须在提交前完成。

发表后核对真实文章链接、最终标题和时间，确认归属才关联。用 wechat_get_editorial 的 history 视图检查两种判断。若改过标题，保留修改记录，避免把原题评分归到新标题。
