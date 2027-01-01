# NC-Eye-2 · 相同的眼电残留下，哪种方法对脑源投影改动更小？

**当前证据未显示新版有保真优势。** 在单次物理头模 Eyes 记录上，各法都能达到的轻微抑制点之一是 98% 残留。全窗 CNN-F 的脑源投影变化约 0.05%，NC-Eye-2 约 0.16%。新版达不到 90% 残留。实录上也存在严重漏检。两版仅在保真实验室试算，不建议用于睡眠分期或临床清洗。

在「保真实验室 → 残留与失真」切换数据与残留目标。图表使用固定外部记录。下方折叠区用当前 8 秒未注入 EEG 试算 B 版，实验 JSON 的 experimentalEye2 保存导联、分数、门槛、候选与选择。在线试算沿用用户的参考方式，额区或背景导联缺失时对应输入补零，缺少可用 EOG 不做校正。肌电只用于拒绝冲突格。工作台默认流程不变。

## 1　物理头模与等残留比较

[OpenNeuro ds004784](https://openneuro.org/datasets/ds004784) 的 Eyes 记录没有独立 EOG。取 13 路近似标准位置作共同目标，C29、C16 的均值减去 13 路均值作额前代理参考。两次 65471 触发间线性对齐至 153600 点，512→100 Hz，多相重采样，0.5–40 Hz 双向 Butterworth，首尾各裁 2 秒，余 296 秒。GTdata 的 10 路脑源和 2 路眼源只用于评分。参考 [Downey 等的论文](https://doi.org/10.3390/s23198214) 和配套 compareToGT.m 的触发、源顺序及相关性思路，以下回归系数指标为项目自定义。

给定标准化源矩阵 S，对原输入 X 和各输出 Y 计算 B(X) = X S⁺。眼电残留为 B(Y) 眼源列的 Frobenius 范数相对于 B(X) 眼源列的比例。失真为脑源列系数差的范数除以原脑源列范数。该量会遗漏与源空间正交的变化，不能解释为神经信息损失率。

| 方法 | 原输出眼源残留 | 原输出脑源变化 | 98% 残留处脑源变化 |
|---|---:|---:|---:|
| MNE FastICA |43.64%|12.18%|0.30%|
| MNE EOGRegression |44.16%|15.10%|0.40%|
| 全窗 CNN-F |74.50%|0.70%|0.05%|
| NC-Eye-1 预测掩码 |86.47%|0.73%|0.10%|
| NC-Eye-2 |96.92%|0.25%|0.16%|

所有曲线对原始校正量做事后缩放 X + t(Y−X)，t 从 0 至 1 共 21 点。黑点为这些点的非支配集合，表格取第一次达到目标处的线性插值，禁止外推。它不同于算法内部四档校正。每种方法均保留零改动窗。FastICA 用 12 成分、1 Hz 高通拟合副本、1–10 Hz 参考绝对相关 ≥0.4 自动选成分。回归在同段拟合并应用，回归残余相关趋零是拟合性质。两者能使用整段数据，局部网络仅看 8 秒。单次记录不提供参与者区间。

[头模逐点](phantom.json) 同时保留 Brain 无附加眼源的对照。仅看脑源变化，A 版接近零，B 版约 0.018%。Brain 的 ICA 到 1000 次未收敛，不作结论。A 有独立头模评测，B 复用了同一头模，仅供探索，[B 版结果](aligned/phantom.json)。

## 2　真实多导联背景与已知注入

[PURSUE](https://openneuro.org/datasets/ds007096) 每人取第 11 个符合条件刺激前 1 秒开始的 64 秒，500→100 Hz，0.5–40 Hz，13 路平均参考与 VEOG L。每 8 秒的 2.5–4.5 秒按固定空间权重叠加实录眼电。注入前按 F3 的局部标准差匹配，平均参考后各导联有效 SNR 不同。定位以 F3、F4 每 250 ms 的眼电分数过阈为准，未叠加护栏。下面各项按人等权。自然眼电没有穷尽标注，区外报警不能直接视为临床误报。这里的注入任务不同于 NC-Eye-1 原先的单导联测试。

| 队列与检测器 | Precision | Recall | F1 | 区外报警 |
|---|---:|---:|---:|---:|
| A · NC-Eye-1 |27.1%|65.8%|34.5%|67.4%|
| A · NC-Eye-2 |51.3%|4.4%|7.9%|1.2%|
| B · NC-Eye-1 |25.6%|86.6%|39.0%|84.0%|
| B · NC-Eye-2B |50.9%|6.4%|11.3%|2.2%|

B 版召回的参与者 95% 区间为 3.1–10.3%，区外报警为 0.9–4.0%。这说明在护栏前，检测已经漏掉大多数注入格。仅放宽护栏无法解决。训练注入采用随机增益和时间裁切，外部测试采用固定空间模板。后续需在开发集检查分布偏移，不能用这两批数据再挑阈值。

人体图横轴为 |1 + t〈Y−X,Z〉/‖Z‖²|，Z 为平均参考后的新增眼电。纵轴为 t(Y−X) 去除 Z 方向投影后的范数相对原背景范数。残留可超过 100%，正交变化可能含自然伪迹。图先逐人计算再平均，匹配群体均值不保证每个人都匹配。A、B 两批完整新版输出分别残留 98.44%、97.48%。在未注入 B 组，F3/F4 与 VEOG 的平均绝对相关仅从 0.801 降至 0.794，ICA 为 0.086。相关性低也不能独立证明保真。

[逐人 A](human.json) · [区间 A](https://github.com/HamsterLee0123/NeuroClean/blob/fba27a604aa7eed5ce5d64fed198d3c3bb9d41bd/research/eye2/intervals.json) · [逐人 B](aligned/human.json) · [区间 B](https://github.com/HamsterLee0123/NeuroClean/blob/fba27a604aa7eed5ce5d64fed198d3c3bb9d41bd/research/eye2/aligned/intervals.json)。区间为按参与者有放回抽样 10000 次，种子 4821，报告均值和 2.5%、97.5% 分位数。每组仅 5 人，只作描述。B 在看到 A 的结果后追加，两组参与者不同，不能将两组差解释为模型改进。

## 3　睡眠风险

[Sleep-EDF](https://physionet.org/content/sleep-edfx/) 第一夜原始 Fpz-Cz，用 0–9 训练固定 120 树分期器。外部每人每阶段等距取至多 10 段 30 秒，反射补齐到 32 秒后分块，评分裁回 30 秒。背景为 Pz-Oz，参考为水平 EOG，另一额区输入补零。N3 Delta 用 Welch 1–4 Hz 半开区间。

| 队列 | 总段 / N3 | 原始 → 新版 N3 召回 | 配对差 95% 区间 | 新版平均绝对 Delta 变化 | 全阶段改动采样比例 |
|---|---:|---:|---:|---:|---:|
| [A](sleep.json) |246 / 46|64.0% → 60.7%|−10 至 0 个百分点|0.073 dB|1.16%|
| [B](aligned/sleep.json) |250 / 50|80.0% → 80.0%|0 至 0 个百分点|0.026 dB|0.83%|

B 的 5 人各自召回差均为零，重抽样无法揭示未观察到的风险。没有逐次眼电真值，未验证去噪成功。全窗模型在两批的 N3 召回均为零，保留该负结果。当前流程不支持 45 Hz 以上的肌电与 Gamma 保真结论。

## 4　训练及复现

[锁定记录](lock.md) · [训练](train_tcn.py) · [护栏](../../eye2.js) · [A 校准](https://github.com/HamsterLee0123/NeuroClean/blob/fba27a604aa7eed5ce5d64fed198d3c3bb9d41bd/research/eye2/calibration.json) · [B 校准](https://github.com/HamsterLee0123/NeuroClean/blob/fba27a604aa7eed5ce5d64fed198d3c3bb9d41bd/research/eye2/calibrationb.json)

- 训练 PURSUE 1001、1002、1004、1005 与 Sleep-EDF 0–6，验证 1006、1007 与 7–9。选 N2 中 11–16 Hz、N3 中 0.5–4 Hz 能量较高的实录背景，仅标记新增污染。背景可能有自然伪迹。供体来自 [EEGdenoiseNet](https://doi.org/10.1088/1741-2552/ac2bf8) 去重后 80/10/10 片段划分，不能保证供体按人独立。真实记录受控叠加，无生成式脑电。
- 目标、额区、背景和 EOG 四输入，8 秒逐路标准化，TCN 16 个特征、核宽 5、首层步长 5、后续膨胀 1/2/4、平均池化 5、独立 sigmoid 双输出。可重叠注入 0.5–2 秒眼电和肌电，SNR 在 −5 至 5 dB，20% 隐去 EOG。A 用原参考 FP1/FP2，垂直或水平眼电。B 使用与评测相近的平均参考额区、VEOG 和反极性后部增益。模型只预测位置，重建复用 NC-Eye-1 的 CNN-F。
- Adam 0.003，批量 64，20 轮各 2048 窗。按 512 验证窗的加权 BCE 选择轮次，两版均取第 18 轮。各头在验证区外报警 ≤5% 下最大化 F0.5。分数没有概率校准。护栏只试算眼电过阈且肌电未过阈的格，边缘 50 ms 渐变。每 2 秒选首个满足参考同步、参考投影衰减和风险条件的 25/50/75/100% 强度。风险取非参考 Delta 校正量及斜率、背景同步投影、Theta/Alpha/Sigma/Beta/30–45 Hz 各带相对校正范数的最大值。27 组参数按验证眼电残差平方和相对背景能量最小选择，眼电注入外误差加倍。判据依赖 EOG，脑源和注入方向评分独立于判据。

从仓库根目录运行，依赖 [requirements.txt](../requirements.txt) 与 Node.js 24。按 [data.sha256](data.sha256) 的相对路径放实录。PURSUE 文件名去掉 sub- 和任务前缀，头模取 sub-001/eeg 去掉 sub-001_task-，另取 derivatives/Scripts/Compare_Ground_Truth 的 GTdata。nctrain 下三份数组按 [lab.json](../lab.json) 校验。仓库不含原始记录。

```bash
export PYTHONPATH=tools:research OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=2
manifest="$PWD/research/eye2/data.sha256"
(cd "$DATA" && sha256sum -c "$manifest")
for variant in eye2 eye2b; do
  args=()
  if [[ "$variant" == eye2b ]]; then args=(--aligned); fi
  # 只复测已发布权重时跳过以下两行
  python research/eye2/train_tcn.py "$DATA" "$DATA/$variant" "${args[@]}"
  node research/eye2/calibrate.mjs "$DATA/$variant" "${args[@]}"
  python research/eye2/benchmark.py "$DATA" "${args[@]}"
  python research/eye2/evaluate_sleep.py "$DATA" "${args[@]}"
done
python research/eye2/summarize.py
node --test tests/eye2.mjs
```
