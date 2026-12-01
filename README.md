# 分区雪镜的雾膜消退判定与低电流切换

fixtures/program.txt 保存源声明或示例规程。fixtures/records.json 保存与之对应的合成工位或业务记录。
这个仓库是一个本地联调工具：把合成透射、亮斑、膜电流、终端回传与离线雪镜状态接起来，
回答“现在到底能证明看清到什么程度”，而不是只看亮度数字。

## 交换约定

view 为有效透射区间，flare 为图样亮斑干扰量。clear 合同需指定角度、图样及连续观测长度。
drive 表示实有电流。cmd 只为下发，不能换算成功率。received 是报文到达时刻，晚于观测结束即为迟到读数。

可选的定性字段用于把“亮”与“清”分开：

| 字段 | 含义 |
| --- | --- |
| `wet` / `condensate` / `filmWet` | 水膜尚未散去，读数会被抬高 |
| `rangeChanged` 或 `range.from !== range.to` | 探头刚换量程，读数不可比 |
| `incident` | 同一次冷凝的事件键；两片共用时只能算相关变化 |
| `received` | 迟到读数；到达前不能参与决策 |
| `sleep` / `protected` | 低温保护或休眠，实有电流不可信 |

模式里的 `viewMin`、`flareMax`、`spanMin`、`eyes` 分别是最低有效透射、最大亮斑干扰、
连续观测长度和所需眼数（1 只够室内提示，2 才适用于双侧动作演示）。

## 判定顺序

一条读数只有同时满足以下条件才算“可证清晰”，缺一即不能作为关除雾或开画面的依据：

1. 在课程点名的角度与图样频段内；
2. `view ≥ viewMin` 且 `flare ≤ flareMax`；
3. 没有水膜未散、刚换量程等会伪造亮度的条件；
4. 连续观测长度达到 `spanMin`；
5. 到达时仍属于当前这一代镜片（换片后的迟到旧读不能续命）。

`eyes=2` 还要求两片的清晰段来自不同 `incident`——同一次冷凝造成的同步变化只记为相关，不算双侧分别实清。

## 电源与除雾

两片电膜共用合成电源，冷启动电流 `startup` 与运行电流 `run` 分开计算。
同时冷启动必须按两片 `startup` 叠加，再留出 `reserve`；另一片保留的 cmd 也要计入它可能仍在加热。
行不通时给出“暂停一片、交替供电”，或保持冷态只复测；硬件回读不足时退回
`desk` 单眼模式，回读和清晰都拿不到就不承诺任何显示。

## 读取资料

fixtures/wire.json 含两次 TCP 连接的分片，十六进制内容**拼接后**才是 UTF-8 的换行分隔 JSON。
分片边界没有消息含义，不能在每个分片内各自补齐或各自校验奇偶。测试只用回环地址重新传送字节。
channel 标明记录种类，session 是来源局部键，record 为原记录。

## 用法

使用 Node.js 24.22.2 和标准库。

```sh
node --test                 # 全部测试
node input.mjs              # 输入摘要（字节数、字段、时间跨度）
node input.mjs check        # 规程与记录自检
node input.mjs scope        # 各模式下可证的清晰范围（事后回看）
node input.mjs plan         # 课程开始时可见的办理方案与保证显示
node input.mjs power 7      # 某时刻两片实有电流与预算
node input.mjs audit        # 每次调整的因果追查：哪片、为什么另一片不能加
node input.mjs after        # 事后回看：丢弃的迟到读数与全程范围
node input.mjs wire         # 解码回环报文
```

读取入口也接受同结构资料目录（`node input.mjs plan path/to/dir`）。manifest.json 保存规程和记录原件的 SHA-256；
任何字节变化都会在读取时被拒绝。

## 代码结构

| 文件 | 职责 |
| --- | --- |
| `input.mjs` | 清单校验、回环报文读取、命令行入口 |
| `lib/text.mjs` | UTF-8、十六进制分片拼接、数量级转换 |
| `lib/records.mjs` | 记录归一化、观测/到达时刻、区间运算 |
| `lib/optics.mjs` | 图样清晰判定、双侧配对、除雾建议 |
| `lib/power.mjs` | 冷启动叠加、共用电源、交替供电、回读合并 |
| `lib/course.mjs` | 课程办理方案、保证显示、审计与事后回看 |
