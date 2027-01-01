# NC-Mix-Ablation-1 · 定位、重建与保真决策

**结论**　新增 10 人的 PURSUE 注入实验中，最明显的损失来自预测事件范围。实验护栏 G7 进一步减少了改动，却没有降低注入眼电残留。没有证据支持用 G7 替换工作台。已知掩码下的局部 Mix-F 能比部分传统处理少改变背景，但这些结果不能转移到自动清洗。全窗 F 相对 T 未表现出稳定的神经保真优势。

本研究问的是 **在眼电残留相近时，选择性去噪能否比传统处理更少扭曲神经信号**。所有区间均为探索性，未做多重检验校正。没有重新训练或修改模型、工作台、阈值文件及既有实验。

![消融设计](https://raw.githubusercontent.com/HamsterLee0123/NeuroClean/36265bf0d02f98c73b8107f15d0f34026d79af21/research/ablation/results/design.png)

## 主要结果

### 1. 事件定位是最大瓶颈

PURSUE 新增测试组 10 人，每人 3 个注入块及 1 个无注入块，共 30 个已知注入事件。以下为 FP1 的事件汇总，按 IoU ≥ 0.25 一对一配对，先最大化命中数再最大化重叠度。未注入的原始记录仍可能含真实眨眼。「误报」只表示没匹配到注入，不能把背景事件都判作生理误报。

| 支持范围 | TP / FP / FN | Precision | Recall | F1 |
|---|---:|---:|---:|---:|
| 原始 blink 检测 | 4 / 51 / 26 | 7.3% | 13.3% | 9.4% |
| 定界成功、无歧义的预测事件 | 5 / 36 / 25 | 12.2% | 16.7% | 14.1% |
| G6 实际写入 | 3 / 14 / 27 | 17.6% | 10.0% | 12.8% |
| G7 实际写入 | 0 / 2 / 30 | 0% | 0% | 0% |

定界后的逐人平均召回 16.7% [3.3%, 30.0%]，掩码 IoU 8.2% [0.5%, 19.1%]，区外样本误报率 4.92% [1.78%, 8.73%]。只有 4 人存在匹配，逐人平均起止绝对误差分别为 93 [16, 197] ms 和 88 [29, 152] ms。G6 和 G7 的前端完全相同，**没有降低漏检**。表中按事件汇总的 Precision/F1 和 [逐人表](https://github.com/HamsterLee0123/NeuroClean/blob/36265bf0d02f98c73b8107f15d0f34026d79af21/research/ablation/results/detection.csv)的平均值口径不同。

![检测效果](https://raw.githubusercontent.com/HamsterLee0123/NeuroClean/36265bf0d02f98c73b8107f15d0f34026d79af21/research/ablation/results/detection.png)

### 2. 固定同一 Mix-F 候选，改变掩码和审核决定

以 30 个注入块、相同强度 α=1 为例，C、D 是逐事件固定剂量的审核，未通过的事件保留输入。下面的差异均由同一批人配对计算。R 越低越好，正交误差仍可含眼电形态变化。

| 消融 | 平均 R | 区内 RMS μV | 区外 RMS μV | 正交 RMS μV | 相对上行的 R 差，95% CI | 配对 dz |
|---|---:|---:|---:|---:|---:|---:|
| A 已知掩码 | 40.81% | 14.92 | 0 | 2.74 | — | — |
| B 预测掩码 | 89.21% | 22.92 | 6.62 | 6.76 | +48.40 个百分点 [39.01, 57.50] | 3.03 |
| C 预测掩码 + 基线检查 | 97.94% | 26.41 | 0.66 | 0.65 | +8.73 [0, 18.84] | 0.54 |
| D 预测掩码 + 实验检查 | 100% | 26.94 | 0 | 0 | +2.06 [0, 6.17] | 0.32 |

A 仍残留 40.8% [32.5%, 49.3%]。这说明即使给出真实范围，冻结重建器与边缘渐变也有局限。A→B 换掩码造成更大的损失。B→C 的正交误差减少 6.11 μV [1.59, 12.20]，代价是更高残留。D 在满档全部保留原样，零改动没有证明去噪有效。[所有 21 档](https://github.com/HamsterLee0123/NeuroClean/blob/36265bf0d02f98c73b8107f15d0f34026d79af21/research/ablation/results/chain.csv) · [逐剂量区间](https://github.com/HamsterLee0123/NeuroClean/blob/36265bf0d02f98c73b8107f15d0f34026d79af21/research/ablation/results/intervals.csv)

![固定注入起点的组平均误差波形](https://raw.githubusercontent.com/HamsterLee0123/NeuroClean/36265bf0d02f98c73b8107f15d0f34026d79af21/research/ablation/results/waves.png)

### 3. 自动策略与失败案例

G6 四档自适应输出的 R 为 96.20% [91.55%, 100%]，G7 自适应为 100% [100%, 100%]。G7 − G6 为 +3.80 个百分点 [0, 8.40]，dz 0.54。正交误差降至 0.136 μV，但未满足等残留条件。无注入 10 块中，G6 修改 3 块，G7 修改 0 块。改动采样比例下降 2.02 个百分点 [0, 4.49]。

- 40 块中定界 41 个事件，16 个节律冲突、6 个混合冲突，其余 19 个进入工作台试算，17 个实际写入。G7 对 820 个非零剂量中 651 个观察到至少 20% 代理收益，包括预筛已拦截者。仅 3 个剂量通过全部检查，最终写入 2 个事件。代理量下降不能独立确认有效。
- 相同事件和剂量比较，旧检查未放行、新检查放行且有真值收益的候选为 **0**。反方向有 32 个剂量，集中于 3 人的 4 个事件，平均每人 3.2 [0, 6.9]。这里的收益要求事件内投影小于 1 且 RMSE 下降。多个剂量不代表多个眨眼。
- 1020 的第 0 块样本 [3573,3720) 和 1022 的第 1 块 [1102,1243) 是 G7 仅有的两次修改。都在真实注入区外，局部误差分别从 0 增至 12.01、9.43 μV。两处 G6 也做了修改。G7 未新增正确恢复，也不能据此否定背景存在真实眨眼。

![护栏拦截原因](https://raw.githubusercontent.com/HamsterLee0123/NeuroClean/36265bf0d02f98c73b8107f15d0f34026d79af21/research/ablation/results/rejections.png)

### 4. 等残留是比较的前提

逐人分别用同一种方法的共同系数缩放已提交的校正量。下表为 10 人中达到目标的人数，括号列出三块输入全部可用的人数。不完整、不可达和可匹配状态分别保留。单个受试者内不删除未修改块。

| 方法 | 50% | 75% | 90% |
|---|---:|---:|---:|
| G1 回归 (8) | 2 | 4 | 4 |
| G2 ICA (9) | 1 | 5 | 9 |
| G3 Mix-T (10) | 8 | 10 | 10 |
| G4 Mix-F (10) | 7 | 10 | 10 |
| G5 已知掩码 (10) | 7 | 10 | 10 |
| B 预测掩码 (10) | 0 | 2 | 4 |
| G6 当前智能 (10) | 0 | 0 | 2 |
| G7 实验智能 (10) | 0 | 0 | 0 |

**G6 与 G7 没有可比较的目标水平。** 图中每个面板采用所有所示方法均有完整输出的人。逐人匹配另取该对方法都能达到目标的人，人数随方法变化。接近零修改的曲线端点不是有效清洗。

![共同可用组的 Pareto 曲线](https://raw.githubusercontent.com/HamsterLee0123/NeuroClean/36265bf0d02f98c73b8107f15d0f34026d79af21/research/ablation/results/pareto.png)
![完整 10 人的选择性方法曲线](https://raw.githubusercontent.com/HamsterLee0123/NeuroClean/36265bf0d02f98c73b8107f15d0f34026d79af21/research/ablation/results/selective.png)

在 75% 残留下，逐人配对差为左减右，单位 μV，方括号为 bootstrap 95% 区间。

| 对比 | 人数 | 区内 RMS 差 | 区外 RMS 差 | 正交 RMS 差 | 正交 dz |
|---|---:|---:|---:|---:|---:|
| T − F | 10 | +0.027 [−0.078, 0.149] | −0.134 [−0.326, 0.085] | −0.134 [−0.324, 0.082] | −0.39 |
| 全窗 F − 已知掩码 F | 10 | +0.094 [−0.013, 0.231] | +5.071 [2.692, 7.951] | +3.972 [2.071, 6.269] | 1.11 |
| 回归 − 已知掩码 F | 4 | +0.723 [0.242, 1.269] | +4.601 [2.304, 7.019] | +4.034 [2.059, 6.082] | 1.59 |
| ICA − 已知掩码 F | 5 | +9.744 [4.087, 15.886] | +25.173 [13.560, 37.099] | +23.621 [12.559, 34.684] | 1.59 |

50% 时同样能达到的 7 人中，F 比 T 的正交误差高 0.288 μV [0.082, 0.533]。未见 F 一致优于 T。传统方法受可达子集限制，已知掩码有额外信息优势，不能推广为自动策略优于传统方法。[逐人可达表](https://github.com/HamsterLee0123/NeuroClean/blob/36265bf0d02f98c73b8107f15d0f34026d79af21/research/ablation/results/matched.csv) · [配对差异及效应量](https://github.com/HamsterLee0123/NeuroClean/blob/36265bf0d02f98c73b8107f15d0f34026d79af21/research/ablation/results/paired-effects.csv)

### 5. 真实记录与人工标注

- PURSUE 实录的 40 个独立 8 秒块中，26 块有 69 个 HEOG R 代理峰，分布在 9 人。1017 没有合格峰，保留其输出与失败记录。相对原始 73.86 μV，G6 锁时峰平均下降 6.54 [1.78, 12.06] μV，G7 下降 2.10 [0, 6.31] μV。平均绝对相关由 0.835 降至 0.822、0.832。G7 的 3 次修改全来自 1022。方向不同的眼电参考不等价，HEOG 峰可能来自水平眼动。此处没有真值残留百分比。[代理扫描](https://github.com/HamsterLee0123/NeuroClean/blob/36265bf0d02f98c73b8107f15d0f34026d79af21/research/ablation/results/real-proxy.csv)
- [Georgia Tech BLINK](https://gnan.ece.gatech.edu/eeg-eyeblinks/) EEG-IO 由人工看视频标注。S16–S19 按完整有效区间运行原双额复核，±250 ms 内 TP/FP/FN 为 93/1/13，Precision 98.9%、Recall 87.7%、F1 93.5%。这项任务的中心容差与注入 IoU 不同。另对 45 个无坏段的完整 8 秒块中 55 个中心使用 ±300 ms 的人工中心窗，锁时峰均值从 260.43 降至 77.93 μV。中心窗不是真实边界。没有独立 EOG，该结果只支持代理幅度变化。两路额极无法提供完整空间支持，智能策略未写入。[全有效区间复核](https://github.com/HamsterLee0123/NeuroClean/blob/36265bf0d02f98c73b8107f15d0f34026d79af21/research/ablation/blink.csv)
- 没有同一记录上同时满足独立 EOG 和人工起止标签的数据。未把 PURSUE 任务码、模型命中或 ICA 输出当作真值，也没有把两套记录拼成同步证据。

### 6. 睡眠和下游任务

原生 Sleep-EDF 100 Hz，G6/G7 不适用。10 人每人每阶段两段，共 100 个八秒窗，含 20 个 N2、20 个 N3。各做一次无注入和一次注入。

![睡眠候选保留](https://raw.githubusercontent.com/HamsterLee0123/NeuroClean/36265bf0d02f98c73b8107f15d0f34026d79af21/research/ablation/results/sleep.png)

- 逐人匹配 50% 后，T、F、已知掩码 F 的慢波匹配分别为 1/39、1/39、35/39。仅计与注入重叠者为 1/10、1/10、7/10。纺锤波为 22/23、21/23、22/23。已知掩码 F 相对全窗 F 的逐人慢波匹配率差 +80.3 个百分点 [59.2, 96.4]，纺锤波 +3.1 [−3.1, 9.4]，后者仅 8 人有候选。
- 同一强度匹配条件下，N3 Delta 绝对误差 T/F/已知掩码 F 为 2.565/2.584/0.877 dB。F − T 为 +0.019 [−0.043, 0.086] dB。已知掩码 F − 全窗 F 为 −1.707 [−2.599, −0.857] dB。
- 同达 50% 的 6 人中，已知掩码 F 的区内误差比 ICA **高** 0.297 [0.151, 0.463] μV，区外低 7.075 [5.869, 8.256] μV，N3 Delta 误差低 0.992 [0.373, 1.535] dB。回归无人达到 50%。75% 时 5 人可比较，已知掩码 F 比回归区外低 3.257 [2.744, 3.771] μV，慢波匹配率差为 0。事件匹配是规则检测结果，不能推断所有真实慢波消失。
- 无注入时，已知空掩码天然不写入。另强制中央 1 秒写入 F，匹配 34/39 个慢波候选。全窗 T/F 均为 0/39。与先前 500 个完整 30 秒窗的 608 个候选分开报告。

固定分期器只在其他受试者原始数据拟合。以下为默认输出或满强度，未在等残留点重新选模型。每格为 Macro-F1 / Cohen’s κ。

| 条件 | 输入 | ICA | T | F | 已知掩码 F |
|---|---|---|---|---|---|
| 无注入 | .382 / .300 | .382 / .300 | .270 / .188 | .244 / .163 | .382 / .300 |
| 注入 | .297 / .250 | .304 / .250 | .308 / .225 | .284 / .213 | .351 / .263 |

注入时已知掩码 F 相对输入的 Macro-F1 差 +0.054 [−0.051, 0.166]。回归在两条件分别只有 7、5 人完整，单列于[各阶段召回和逐人评分](https://github.com/HamsterLee0123/NeuroClean/blob/36265bf0d02f98c73b8107f15d0f34026d79af21/research/ablation/results/staging.csv)。分期器本身较弱，分数下降也可能包含分布偏移，无法据此做临床推断。

## 下一步

下一轮优先**校准跨记录的眼电事件定界**。在新的同步视频、垂直和水平 EOG 数据上，用人工起止与无眨眼对照校准多导联事件边界，保持重建器和 G6 固定。先检验召回和区外修改，再检验能否增加达到 75% 残留的受试者数。本次测试组不再用于阈值搜索。

## 方法与复现

### 冻结和划分

- 基线 [fba27a6](https://github.com/HamsterLee0123/NeuroClean/tree/fba27a604aa7eed5ce5d64fed198d3c3bb9d41bd)。研究脚本在单独目录，不在浏览器依赖链。核对 [README](../README.md)、[训练](mix.md)、[前次冻结复核](mix-validation.md)、[基线哈希](ablation/baseline.sha256) 及 [输入哈希](ablation/data.sha256)。本地冻结未做公开预注册。
- NC-Mix-1 权重文件 SHA256 为 `5cbf3c7b9ca0fa3bfa2d47dc47563e74620eced9e3184c8b1ac82993b95c08d7`。原训练 PyTorch 2.6.0+cpu，种子 4821，五层 1/12/12/12/12/1，核长 9，膨胀 1/2/4/8/1，前四层 ReLU。Adam 0.002、批 64、20 轮，T 用 MSE，F 加 0.05 倍五带对数功率 L1，按验证误差选 T 第 19 轮、F 第 16 轮。历史抽样为眼电/肌电/无添加 40/40/20%，[完整配置与探针](mix-training.json)。没有训练新去噪器。
- 原有 PURSUE 1008、1009、1010、1011、1013 为开发组。新取公开名单后续连续 1014–1023 为测试组，未按结果选人。用开发组的注入数据选参数，比较真实记录时沿用同一冻结策略。无跨人拟合的情况不另做嵌套交叉验证。Sleep-EDF 按人 5 折，BLINK 按历史留出组。既往已研究过这些外部数据，只有新增 PURSUE 作为本次新增检验。离线样本内回归和 ICA 允许利用整段无标签信号，不等价于跨人监督训练。
- [EEGdenoiseNet](https://doi.org/10.1088/1741-2552/ac2bf8) 沿用原训练的去完全重复、去常量、按 4821/4822/4823 洗牌后切分。EEG 4514、EOG 3400 行，无整行重复；EMG 5598 行去重后 5597。双向搜索测试行与前 90% 行间连续 64 点非恒定首尾片段的精确重叠，均为 0。[核对结果](https://github.com/HamsterLee0123/NeuroClean/blob/36265bf0d02f98c73b8107f15d0f34026d79af21/research/ablation/duplicates.json)。没有原始时间戳与供体 ID，无法排除短重叠、变换后的近重复或同人来源。先切分再构窗，所有复用仅在同一集合内。此组不作按人推断。
- [配置](ablation/protocol.json)与[开发结果](ablation/lock.json)保留所有 9 个格点和文件散列。测试运行期间修正了 BLINK 读取器把通道数当样本数的问题，更新读入脚本散列后复跑开发选择，九个损失和规则均不变。没有按测试结果修改护栏。

### 输入与共同处理

所有输入为本地 float32 μV，评分用 float64。保持各库原通道参考，不另做平均参考。时间区间左闭右开。统计目标为单个主导联；网络采用统一的 **独立八秒上下文**，便于逐样本重放。与工作台处理整夜或长记录的跨窗连续状态不等价。G6 重放每次均核对重建样本与原程序完全相同。

| 数据 | 主导联及参考 | 公共处理与样本 |
|---|---|---|
| [PURSUE ds007096](https://doi.org/10.18112/openneuro.ds007096.v1.0.0) | FP1；FP2、F3/4、C3/4、P3/4、O1/2 提供空间信息；VEOG L 参与处理，HEOG R 只供评价 | 原生 500 Hz，第 11 个刺激前 1 秒起，前 32 秒实录、后 32 秒做注入对照。分开用 SciPy 二阶 0.5 Hz 双向高通、默认奇对称填充。每段分成 4 个 8 秒块。 |
| EEGdenoiseNet | 单路 EEG、模拟同步 VEOG | 16 组不重复背景，每组拼 4 行两秒片段，标准差标度 15 μV。12 个注入、4 个对照。另 4 行/组作参考噪声，标度 2 μV。拼接点可能是额外瞬态。 |
| [Sleep-EDF Expanded](https://physionet.org/content/sleep-edfx/1.0.0/) | Fpz-Cz、Pz-Oz、水平 EOG | SC 00–09 第一夜，保留 100 Hz。按 sleep.py 截取睡眠及前后 30 分钟内有效分期，N4 并入 N3。每阶段取首尾各一段的第 11–19 秒，不再滤波。 |
| [BLINK EEG-IO](https://github.com/EkanshGupta/blink_auth) | Fp1、Fp2 | 250 Hz，仅研究使用。完整区间检测沿用 validate_blink.py。另做互不重叠 8 秒块的处理，跳过与坏段相交的块、尾部不足 8 秒及距离块边缘不足 0.5 秒的中心，块内用相同 0.5 Hz 高通。引用 Agarwal 与 Sivakumar 2019、Gupta 等 2020。 |

注入源来自 EOG 测试池，开发索引 [0,15)，PURSUE 测试 [15,45)，单路 [45,61)，睡眠 [61,161)。按原 256 Hz 解读，多相重采样，线性延拓；尽量围绕绝对最大峰截取，Tukey 0.15。PURSUE 与单路以主导联注入区 RMS 定义 −5、0、+5 dB，另设无注入对照。宽度 0.4、0.7、1 秒轮换。PURSUE 起点 3.3 秒，双侧从前至后增益 1/.95、.62/.60、.34/.32、.20/.18、.09/.08。睡眠在 3.5–4.5 秒加入 50 μV RMS，后部增益 .15。三组同步 EOG 增益 1.5，属于人为构造的有利参考，不视为独立验证。

单路起点 0.02、2.5、7、3.3 秒。256 Hz 原网格与 128/500 Hz 线性延拓、128 Hz 补零重复同一批样本。R 的全窗 T/F 均值依次为 .532/.543、.533/.544、.532/.542、.533/.544。原网格的 12 个注入块，回归 R=.228、区外 1.31 μV，已知掩码 R=.548、区外为 0。定界只匹配 1/12，G6、G7 全部保持输入。单路没有独立空间支持，结果不能等同多通道记录。四次复算没有增加有效样本量。这里的补零敏感性只改变输入重采样，模型内部反射边界固定。

### 八组与候选

| 组 | 方法及额外处理 |
|---|---|
| G0 | 统一处理后的原样输入 y。 |
| G1 | 复用 eog-regression.js 整段模式，每个 8 秒块独立拟合。中心化参考、正交化、保留截距。检查平直、削顶、振幅和冗余。无可用 EOG 记缺失。PURSUE 测试注入/实录缺失 6/4 块，睡眠注入/对照缺失 6/4 块。 |
| G2 | MNE 1.13.2，μV 除以 10⁶ 后建 RawArray，输出乘回 10⁶。每人每条件串接相同块，仅拟合副本对 EEG/EOG 施加 1 Hz 高通。FastICA，种子 4821，成分数等于 EEG 路数，最多 1000 次。与输入 EOG 在 1–10 Hz 滤波后的 Pearson 绝对相关 ≥0.4 才剔除，应用于共同输入。无命中原样保留。本规则仅供实验，相关不能证明整个 IC 是伪迹。1018 注入组未收敛，4 块均记缺失。单路 EEG 或无 EOG 列为不适用。 |
| G3、G4 | 全窗 Mix-T、Mix-F。去 8 秒均值，浏览器加窗 sinc 重采样至 100 Hz，边缘反射，2 秒块、步长 1 秒，按块均值与总体标准差标准化，近常量不动。卷积零填充、Hann 重叠合成，残差线性插值回原网格。 |
| G5 | 同一 F 残差乘已知掩码。无注入掩码为空。人工中心窗另称 manualCenter，PURSUE 实录 G5 缺失。 |
| G6 | 直接调用冻结的 NC-auto-Mix，包含 EOG-adjusted-1、相邻事件检查和 25/50/75/100% 自适应。没有回退到更早的未校正护栏。 |
| G7 | 同一检测、定界和预筛，按下述规则独立审核 21 档。仅输出研究分数。 |

固定残差 r=y−MixF(y)，z=y−αmr。m 的首尾各用 50 ms 余弦渐变，短窗取两侧较小权重，重叠取最大值，端点权重为零。B 使用 blinkEvents 成功恢复的非歧义事件，包含后续被拒绝的事件。原始检测种子另记。所有候选包括 0% 原样，5% 步长到 100%。C 与 D 对同一事件、同一剂量、同一原始背景重放。C 调用冻结模块的 effect、NSR 和 contextCheck；D 在同样的检查中替换 Delta 与空间否决。C21 为在 C 上选优的辅助对照。逐事件 C 没有 G6 跨事件状态，不能把 G6→G7 全部归因为护栏。Node 仅在研究进程中暴露散列锁定的内部函数，不改项目源码。

G7 决策分为三步。

1. 沿用输入质检、原有支持度、肌电冲突、节律冲突、TCN 初筛。额外要求参考有效、同一 EOG 参与定界、额前成对同步、参考邻窗无质检标记；主导联和参考绝对峰 <1000 μV，首尾各秒均值差 <100 μV。传感器身份由固定数据通道声明。弱证据不写入。
2. 用 5 Hz 低通 EOG 模板的去均值投影 RMS 为残留代理。记录候选局部去均值峰值、投影、改动及失败原因。检查原低频降幅、TCN 下降和参考一致性。独立锁时评价另在输出上进行。未用真值选强度。
3. 不按污染区总 Delta 或导联相关变化否决。计算去均值校正量中正交于低频参考的 RMS 比例。保留新峰、斜率、幅度、Theta/Alpha/Sigma/Beta、1 秒局部频谱、形态与时长检查，增加局部 30–45 Hz 衰减 3 dB 下限、事件外不变和含两侧 250 ms 的峰值增幅上限 20%。独立慢波/纺锤波指标只用于事后评价，不把注入前信号透露给护栏。无独立真值时，即便写入也标记为效果不确定。

固定安全约束不参与调参。只在 5 名开发组受试者的数据上搜索最低代理收益 {5%,10%,20%} 与正交比例上限 {.25,.5,.75}。每人的损失为三块平均的 R 加归一化正交 RMS，再加无注入块归一化改动。按人平均，同分取较小比例上限、较高最低收益。锁定 .25、20%，三档收益同分，损失 1.0201，**甚至高于全程不动的 1**。保留这一负结果。每事件取通过者中代理残留最低档，精确同分取较弱档。无通过者回退为 0。实际没有同一 8 秒块多次 G7 写入，不能推断连续处理安全。

### 评价定义

- x 为添加眼电前的原始背景，a=y−x，e=z−x。p=〈e,a〉/〈a,a〉，R=|p|，D=RMS(e)，能量报告均方 D²，正交误差为 RMS(e−pa)，RRMSE=D/RMS(x)，SNR 增益为 20 log₁₀(RMS(a)/D)。R 允许大于 1；无注入不计算 R 或 SNR 增益。即使 R=0，正交误差仍可能很大。
- 区内外分别计算 RMS，另记相关和边界处校正量的一阶差值。Welch 窗最长 2 秒，Delta 1–4、Theta 4–8、Alpha 8–13、Sigma 11–16、Beta 13–30 Hz，左闭右开。绝对 dB 误差相对 x；区外只按长度加权连续且至少 1 秒的片段。实录只能相对输入报告变化。
- 独立候选检测在 8 秒原网格上用二阶双向 Butterworth。慢波按 0.3–2 Hz 下降过零周期 0.8–2 秒、双极至少 ±20 μV、峰峰值 ≥75 μV；纺锤波按 11–16 Hz、200 ms RMS 高于 3 μV 和两倍中位数、持续 0.5–2 秒、排除碰边段。匹配要求 IoU ≥0.5。幅度绝对差、原时段相关和起点绝对误差只计匹配者，必须同时看漏失和新增数。此检测与历史长窗评测有差异。
- 实录 HEOG R 不传给处理程序。每块取 5 Hz 低通绝对偏差 ≥30 μV 且 ≥6 MAD、至少间隔一秒的峰，要求 ±0.5 秒完整。参考平直、极端振幅或复制时不评价。首 200 ms 校正基线，先块内平均，再取中心 ±250 ms 绝对峰。绝对相关按事件平均，随后块、人等权。独立指未用于决策，不保证生理独立。
- 等残留比较按人对每种最终输出扫 z(t)=y+t(z−y)，21 个点，计算各注入块绝对投影的平均。按分段线性折点求 [0,1] 内首次达到目标的 t，重新评价实际波形。与固定剂量 A/B/C/D 不同。此处使用已知注入真值，仅作事后分析，不能用于部署。Pareto 图取平均值的非支配实测点。实录不做真值匹配。
- 区间按同一批可用受试者内先取差，种子 4821，有放回 10,000 次，取 2.5% 和 97.5% 分位；dz 为配对差均值除以样本标准差。单人不算区间，零方差不算 dz。完整性要求针对指定任务全部块。缺失不插补，条件可达性造成选择偏差。重复窗口及剂量不作为独立 n。
- 分期模型使用 sleep.py 的 Welch 对数功率与相对特征。每折用其他人的所有合格分期中央 8 秒原始信号训练 120 树平衡随机森林，同折各方法共用，不针对去噪输出再训练。每人每方法要求完整十段。

### 运行

[原始结果目录](https://github.com/HamsterLee0123/NeuroClean/tree/36265bf0d02f98c73b8107f15d0f34026d79af21/research/ablation/results)保留了本报告使用的冻结表格和图。以下命令会在本地重新生成结果。只核验已发表的表格时，请在该归档版本中运行 `verify.py`。

在仓库根目录，Linux、Python 3.12、Node 24.22.3。按 [research/requirements.txt](requirements.txt) 的科学计算版本安装 NumPy、SciPy、MNE、pyEDFlib 和 scikit-learn，另用 pandas 2.2.3、matplotlib 3.10.8。浏览器验证用 Playwright 和 /usr/bin/chromium。DATA 下需备 EEGdenoiseNet 的三份 NPY 与 sleep-cassette/ 的 10 人第一夜文件，名单见 [散列清单](ablation/data.sha256)。fetch.py 仅补充公开 PURSUE 和 BLINK。使用者须遵守数据源许可。原始波形和逐块输出 NPZ 仅写入仓库外的新工作目录。

```sh
set -e
DATA=/path/to/frozen
WORK=$(mktemp -d)
export PYTHONPATH=research OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1
A=research/ablation
python "$A/fetch.py" "$DATA"
python "$A/run.py" "$DATA" "$WORK" development
python "$A/run.py" "$DATA" "$WORK" test
python "$A/run.py" "$DATA" "$WORK" aux
python "$A/run.py" "$DATA" "$WORK" score
python "$A/report.py" "$WORK"
python "$A/supplement.py" "$WORK"
python "$A/browser_parity.py"
python "$A/verify.py"
node --test tests/*.mjs "$A/verify.mjs"
```

运行耗时依机器而变。PURSUE 注入块中位耗时，全部通道扫描 24.2 ms，G1 1.21 ms，单路 G3/G4 为 7.76/6.65 ms，G5 额外 0.10 ms，全导联 G6 615.8 ms，额外单路试算 14.2 ms，G7 选择 0.028 ms。ICA 每人四块合计中位 108.6 ms。G7 复用了 G6 的前端与日志，不能把增量耗时当成端到端性能。Chromium 与 Node 在四种采样率、两种权重上的最大偏差小于 0.000002 μV。[推理对照](https://github.com/HamsterLee0123/NeuroClean/blob/36265bf0d02f98c73b8107f15d0f34026d79af21/research/ablation/results/browser.json)

### 结果文件

- [每块](https://github.com/HamsterLee0123/NeuroClean/blob/36265bf0d02f98c73b8107f15d0f34026d79af21/research/ablation/results/blocks.csv)、[每人](https://github.com/HamsterLee0123/NeuroClean/blob/36265bf0d02f98c73b8107f15d0f34026d79af21/research/ablation/results/subjects.csv)、[采样率、时延和筛查](https://github.com/HamsterLee0123/NeuroClean/blob/36265bf0d02f98c73b8107f15d0f34026d79af21/research/ablation/results/timing.csv)、[失败和不适用](https://github.com/HamsterLee0123/NeuroClean/blob/36265bf0d02f98c73b8107f15d0f34026d79af21/research/ablation/results/failures.csv)。net 的 subject 列为采样条件，无受试者含义。
- [定位](https://github.com/HamsterLee0123/NeuroClean/blob/36265bf0d02f98c73b8107f15d0f34026d79af21/research/ablation/results/location.csv)、[事件决策](https://github.com/HamsterLee0123/NeuroClean/blob/36265bf0d02f98c73b8107f15d0f34026d79af21/research/ablation/results/events.csv)、[逐档原因](https://github.com/HamsterLee0123/NeuroClean/blob/36265bf0d02f98c73b8107f15d0f34026d79af21/research/ablation/results/trials.csv)、[候选真值复核](https://github.com/HamsterLee0123/NeuroClean/blob/36265bf0d02f98c73b8107f15d0f34026d79af21/research/ablation/results/trial-comparison.csv)、[逐人机制统计](https://github.com/HamsterLee0123/NeuroClean/blob/36265bf0d02f98c73b8107f15d0f34026d79af21/research/ablation/results/funnel.csv)。funnel 中 validProxies 和 passingDoses 属于实验审核，共享计数不可跨方法相加。
- [强度扫描](https://github.com/HamsterLee0123/NeuroClean/blob/36265bf0d02f98c73b8107f15d0f34026d79af21/research/ablation/results/sweep.csv)、[N2/N3 等残留](https://github.com/HamsterLee0123/NeuroClean/blob/36265bf0d02f98c73b8107f15d0f34026d79af21/research/ablation/results/matched-sleep.csv)、[补充配对统计](https://github.com/HamsterLee0123/NeuroClean/blob/36265bf0d02f98c73b8107f15d0f34026d79af21/research/ablation/results/secondary-effects.csv)。表内空值表示无适用分母、无匹配或该项不适用。
