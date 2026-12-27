# NeuroClean AI · 脑电去噪与保真分析

**去掉眨眼时，脑电慢波也被削弱了吗？** NeuroClean 让你在浏览器里并排查看原始脑电、去噪波形和移除分量。你可以逐段复核疑似伪迹，再决定保留原样，还是只修复选中的片段。

[文献与开源许可](REFERENCES.md) · [启动网站](#启动网站) · [多通道复核](#多通道复核) · [模型训练](#模型训练) · [实验结果](#实验结果)

![NeuroClean 工作台中的合成 EEG 示例](https://raw.githubusercontent.com/HamsterLee0123/NeuroClean/c2db3da203b438d7bfd552ab3bec630b27a17528/docs/workspace.jpg)

## 启动网站

仓库已包含[预训练权重](model/)，体验网站无需重新训练或填写 API 密钥。安装 Python 后，在终端运行以下命令。已经下载源码的用户可直接在项目根目录执行最后一行。

```sh
git clone https://github.com/HamsterLee0123/NeuroClean.git
cd NeuroClean
python -m http.server 3000 --bind 127.0.0.1
```

用桌面浏览器打开[工作台](http://127.0.0.1:3000/)，点击「试用眨眼示例」。选中高亮片段，点击「查看移除分量」，比较带通、CNN-T 和 CNN-F 的处理结果。切换 Delta、Theta、Alpha 等频段，查看功率变化。只有合成示例提供干净参考，导入记录的变化量以当前输入为基准。

如需制作可直接打开的离线 HTML，请安装 [esbuild](https://esbuild.github.io/getting-started/) 命令行工具，在项目根目录执行 `python tools/build_offline.py`。生成的 `NeuroClean.html` 已内嵌前端、模型、后台处理程序和许可信息，可独立使用浏览器功能。

需要本机 MNE 预处理和 ICA 时，先按 Ctrl+C 停止静态服务器，改用以下命令，访问地址不变。

```sh
python -m pip install -r requirements-lab.txt
python -m uvicorn server:app --host 127.0.0.1 --port 3000
```

## 导入前心电校正

在「导入 EEG 数据」里点「试用检查」，选「用 ECG 校正 EEG」再确认。示例仅向 C3 混入心电。工作台勾选「对比心电校正前后」，观察 C3 的尖峰与 ECG 对齐的时间，比较没有注入心电的 Fp1。此时可直接导出校正结果。继续运行 CNN 后，导出的是进一步去噪的结果。切换对比只改变显示。

真实记录默认保留原样。请确认选中的是与 EEG 同步的独立心电电压导联。若设备用 EXG 等名称，在通道表中手动指定 ECG。PPG、心率数值、脉搏及含义不明的「心跳」列请保留为 AUX。研究心搏诱发电位（HEP）时建议关闭校正。回归可能同时削弱真实的心搏锁定脑活动，也无法保证去除存在时延的脉搏伪迹。

- **参考筛查**　[浏览器实现](cardiac.js)要求至少 100 Hz、8 秒。用 25 Hz 低通减去其 5 Hz 低通分量，找绝对值超过 3 倍 RMS 的局部峰，300 ms 内保留较强峰。至少 6 个候选，0.33–1.7 秒的峰间隔合计覆盖记录的 70% 以上，且各峰 ±80 ms 内至少包含回归参考能量的一半。显示的每分钟次数按峰间隔中位数估算，仅供质控。
- **逐导联回归**　参考先做双向 30 Hz 低通，参考和拟合用 EEG 副本均扣除 0.7 Hz 低通趋势并去均值。两半各自拟合带截距的最小二乘直线，两段 Pearson |r| 均 ≥0.15、斜率同号且相差不超过两倍时，用全段斜率乘以参考，从原 EEG 减去该投影。其余导联逐点保留。以上是探索性阈值。JSON 检查报告的 `cardiac.leads` 记录每路证据和实际系数。
- **处理顺序**　校正在首次绘图、伪迹检测及保真分析前完成，后续结果以校正后信号为输入。工作台保留校正前副本，重新导入时选「保留原始 EEG」即可从头分析。分段载入时逐段重估。原有手动专项心电回归为独立基线，导入已校正时禁用重复回归。

### 心电验证范围

[复测脚本](research/validate_ecg.py)使用 MIT-BIH 100–105 各自第一导联，按 ±50 ms 一对一匹配标注。共 13,210 个标注心搏，匹配 13,069 个，误报 84 个，漏报 141 个。合并计数后精确率 99.36%，召回率 98.93%。这是小样本开发检查，仅针对心搏定位。

每条真实心电去均值后以 0.06 倍叠加至模拟的 10 Hz、3 Hz 双正弦信号。六条记录的平均 RMSE 从 16.22 降至 6.50 μV。未注入的同波形对照均保持原样。该测试假设线性同步混合，缺少真实同步 EEG 和专家伪迹标注，不能据此判断临床效果或神经活动保真度。

复现时将 [MIT-BIH 1.0.0](https://physionet.org/content/mitdb/1.0.0/) 中 100 至 105 的 `.hea`、`.dat`、`.atr` 文件放在同一目录，安装 Node.js 24 与 Python 包 `wfdb==4.3.0`，运行 `python research/validate_ecg.py /path/to/mitdb`。网站本身无需这些依赖。

## 现场演示

1. 打开[眨眼示例](http://127.0.0.1:3000/#demo)。点击电极示意图上的 Fp1 和 O1，比较同一次合成眨眼在额区和枕区的差异。着色表示检测器命中，不代表电压强度或脑源位置。
2. 回到 Fp1，用「隐藏干净参考」和「查看移除分量」对照带通、CNN-T 与 CNN-F。选择「仅修复此段」，再撤销，观察绿色审核结果。
3. 打开[研究结果](http://127.0.0.1:3000/#research)，对照波形误差和睡眠分期，再看「眨眼实测」和「肌电实测」。这些是预先计算的实验结果，与当前导入记录分开显示。

## NeuroClean 2.0 · 节律保护实验

在工作台点「慢波冲突示例」，或打开 [合成对照](http://127.0.0.1:3000/#conflict) 进入「节律保护」。约 4.15 s 的眨眼与 0.83 Hz 模拟慢周期重叠。比较「全窗」和「节律保护」的移除分量。共有的色标是输入时频图峰值，1 秒周期 Hann 窗、0.1 秒步长、1–45 Hz 单边功率谱密度，按帧中心定位。图示为 100 Hz 副本，窗边留白。移除分量可能包含真实脑电。

- **哪些时段需要处理？** 全局色条显示同区共同事件，电极颜色深浅标出该时刻命中的单路事件最高分，未作概率校准。两种原有门控的区域选项只接受本路和同区另一 EEG 同类命中的交集。保护分支单独运行 [联合规则](joint.js)，对本路候选按同区命中边界切分，区间两侧各扩 250 ms，限实验窗。比较眼电的 5 Hz 低通波形或肌电的高频绝对值包络（25 Hz 低通残差取绝对值，再 8 Hz 低通）。同区其他命中导联零延迟 Pearson r 中位数 ≥0.65 或首个对应 EOG/EMG 参考达标可支持修复。眼电参考取绝对值。有效参考 |r| <0.25 时暂停。共同参考、体积传导和节律同步均可能提高相关性。
- **哪些时段应保留？** [候选检测](rhythm.js)独立检查局部 Alpha 优势、双相慢周期、短暂纺锤样爆发。具体形态和阈值在图下展开。证据不足、伪迹与节律冲突时优先保留，只有得到支持且无冲突时才混入 CNN-T 或 CNN-F 输出。其余样本与 100 Hz 输入逐点一致。此分支不使用论文分数，未更换权重，不会自动改写工作台、人工复核或其余门控输出。实验室单路注入模式缺少同步参考，停用保护分支。
- **改变了什么？** CSV 中 `protected_uV`、`protected_active`、`rhythm_candidate`、`conflict`、`review_required` 分别给出输出和逐点掩码。JSON 的 `selective.protection` 保存分段证据、候选事件和所选输出的比较。候选区间以窗内采样点计，左闭右开。HTML 包含三张同标尺时频图。候选复测仅描述规则输出变化，不能代替专家标注。所有阈值为探索性设置，不判定睡眠阶段或神经来源。

### 复现实验与局限

使用下方研究环境，在仓库根目录运行。BLINK 仅需 NumPy 和 Node.js。Sleep-EDF 另需 pyEDFlib。命令只读取本地公开数据，第二条会更新网站中的汇总结果。

```sh
python research/validate_blink.py /path/to/blink_auth/data > blink.csv
python research/protection.py /path/to/sleep-edf
```

**BLINK** · 数据与引用见下方「多通道检测复测」，另引 Gupta 等 [Blink to Get In](https://github.com/EkanshGupta/blink_auth)。有效 116.17 分钟。评分脚本提供 ±125、250、500 ms 三种容差。以 ±250 ms 为主，在相同 46 段上要求 Fp1、Fp2 共同命中并且慢波相关 r ≥0.65，误报从 690 降至 671（5.94 → 5.78 次/分钟），漏报从 267 增至 293，F1 从 0.786 降至 0.782。单纯减少报警不等于提高准确性。按整段计算参考相关性，页面只使用当前 8 秒的相关性上下文，边缘可有差异。仅验证双路眼电候选，未测试肌电、临床泛化或节律保护。

**Sleep-EDF** · [配对实验](research/protection.py)复用已有 10 人，每人 N2、N3 各等距抽取 10 个 30 秒分期片段的中央 8 秒。每窗独立检测。Fpz-Cz 仅使用水平 EOG 作辅助，无同区 EEG。原记录可能已有伪迹。另一条件给 EEG 和 EOG 分别同步加入 ±100 和 ±150 μV、σ 为 0.13 秒的高斯脉冲，正负极性平均。共享合成波形可能夸大参考的作用。比较同一 CNN-F 加入保护前后，按人配对 bootstrap 10,000 次，种子 4821，未校正多重比较。[逐人数据](model/protection-study.js)按输入、全窗、本路门控、参考门控、再加节律保护排序。N3 无注入相对改动均值从 0.162 降至 0.110，注入后相对原记录的 RRMSE 从 0.525 升至 0.644。N2 与完整区间见「研究结果 → 节律保护」。该结果未用于睡眠分期训练，不证明临床获益或睡眠事件保留。

## 查看近似峰频

在「保真实验室 → 频带保真」并排查看输入、带通、CNN-T 与 CNN-F 的五频带候选峰频。括号里的差值以当前输入为基准，HTML 和 JSON 同步导出。8 秒分析窗采用 Welch 法，4 秒 Hann 窗、50% 重叠，频点间隔 0.25 Hz。每个频带左闭右开，保留相对两侧相距 1–2 Hz 的可用正频率点平均功率突出至少 6 dB 的最突出局部峰。未达阈值显示「—」。JSON 的 `stats[].peaks` 保存频率 `hz`、突出程度 `db` 和相对输入的差值 `shiftHz`。

同一峰可能落入重叠频带。频点间隔不能当作测量精度。短窗频谱仅供筛查，无法单独确认睡眠纺锤波或睡眠阶段。

## 选择性去噪实验

在「保真实验室」运行 8 秒对照，点击「模型对照」查看同一标尺下的波形。灰色虚线表示输入，色带表示各自实际处理的区间。默认使用 NeuroClean 自训的眼电与肌电检测器。勾选「加入论文 TCN 对照」后，两种检测方法并行运行，使用同一个自训 CNN 重建，分别保留输出。原记录不修改，取消勾选即关闭论文推理。

| 参数 | 用途 | 独立文件 |
| --- | --- | --- |
| 自训逻辑回归 | 约 125 ms 检测一次，分数阈值 0.5 | [detector-weights.js](model/detector-weights.js) |
| 自训 CNN-T / CNN-F | 100 Hz 波形重建，两组共用 | [lab-weights.js](model/lab-weights.js) |
| Shaikh 等 [7] 双头 TCN | 125 Hz、2 秒窗估计噪信比，按需启用 | [tcn-weights.js](model/tcn-weights.js) |

[作者的训练代码](https://github.com/usmanqamarshaikh/EEG-Multi-Head-Noise-Regression/blob/main/scripts/train_all_models.py)默认 Adam、初始学习率 0.001、批量 256、最多 60 轮，验证损失连续 10 轮未改善则早停。权重文件可确认两路 Huber 损失的权重为 1.2 和 1.0。运行 9 的实际训练轮数和样本划分未确认。不要将训练脚本默认值当作作者实跑日志。

1. 选择 CNN-T 或 CNN-F，开启论文对照后可调整 −3、0、3、6 或 9 dB 阈值，仅影响论文路径。任何一项噪信比达到阈值时，才使用该窗的 CNN 输出。0 dB 是实验起点，尚未做设备校准。
2. 勾选「仅处理本路与同区其他 EEG 同类命中的重叠时段」，用多通道同步标记限制处理时间。单导联、无共同事件或无法分区时，勾选后会全部保留。受控注入时关闭这一条件。
3. 对比改动比例、Alpha 峰及有参考时的 RRMSE。门控输出是 100 Hz 实验副本，边缘 5 点渐变，未命中区间逐点保留输入。它不改变工作台的整段导出，也不覆盖人工复核。
4. 下载窗口 CSV 查看自训结果 `selective_uV` 和 `gate_active`，论文对照另存为 `paper_uV` 和 `paper_active`，JSON 包含参数、逐窗分数与导联质控，HTML 包含参考文献。「研究结果」可下载十篇文献的 RIS。新门控有独立对照表，未用于既有的睡眠分期成绩。

导入时额外标注窗内标准差超过 50 μV 的完整 2 秒 EEG 窗。门控、频谱与质量提示均需人工判断。详见[十篇研究及复用范围](REFERENCES.md)。

### 初步门控对照

在 452 个 EEGdenoiseNet 无注入窗口上，0 dB 阈值下全部保留。0 dB 眼电和肌电污染下，达到该阈值的分别为 339 窗和 2 窗。**尤其注意肌电漏检**。100 Hz 数据上采样至 125 Hz 的结果不能外推到其他设备。外部 TCN 与测试样本可能重叠，触发数也不能替代准确率。

在装好下方研究环境后，用 `python research/gate.py "/path/to/data"` 重建 [门控对照数据](model/gate-study.js)。每个两秒片段独立评估，无多导联条件。用 `node --test tests/*.mjs` 检查 BrainVision 分段导入、事件定位、模型推理与引用导出。

## 多通道复核

- **导入数据**　支持 CSV、EDF、BDF、BrainVision、EEGLAB 等格式。BrainVision 请同时选择同一记录的 `.vhdr`、`.eeg` 和 `.vmrk`，核对采样率、单位和导联类型。长记录可分段导入。跨段标记按当前片段裁剪，检查报告 JSON 的 `sourceOnset` 和 `sourceDuration` 保留原始起点与时长（秒）。
- **查看通道**　默认同屏叠放 8 路，可翻页、放大单路或切换到「多通道总览」。同屏数量不会限制处理和导出的通道数。
- **共同事件**　同一分组内至少两路 EEG 在同一时间窗命中同类伪迹，所有导联就会同步显示时间标记。深色表示本路命中。标记只用于提示，不能假定每条导联都受到同等污染。所有 EEG 导联均带 `-Cz` 后缀时，按共同参考处理。无法识别的导联和重复电极的后续记录保留单路标记，不参与区域计票。
- **定位复核**　点击橙色眼电或紫色肌电条带，圆点标出当前事件的最大支持时刻，边框随时间轴缩放。点「复核此事件」进入 8 秒实验窗，优先使用当前命中导联，否则选择首个命中导联。此入口需要至少 100 Hz 和 8 秒数据。
- **取消处理**　运行过程中可以取消。若已有完整结果，取消后仍可导出该结果。修改参数后，工作台会提示正在显示哪次结果。
- **ICA**　先检查独立成分与 EOG、ECG 参考导联的相关性，再预览移除效果并决定是否应用。

## 模型训练

默认模型为 **CNN-F**。CNN-T 和 CNN-F 使用相同的卷积结构。CNN-T 优化波形均方误差，CNN-F 额外约束五个频段的对数功率。两者各训练 45 轮，按验证集时域误差选择权重。

| 模型 | 训练入口 | 网站读取的权重 |
| --- | --- | --- |
| 1D-CNN、1D U-Net | [research/train.py](research/train.py) | [deep-weights.js](model/deep-weights.js) |
| CNN-T、CNN-F | [tools/train_lab.py](tools/train_lab.py) | [lab-weights.js](model/lab-weights.js) |
| 频谱掩码 MLP 与纯合成对照 | [research/upgrade.py](research/upgrade.py) | [mask.js](model/mask.js) |
| 眨眼、肌电逻辑回归检测器 | [research/detect.py](research/detect.py) | [detector-weights.js](model/detector-weights.js) |

### 准备数据与环境

使用 Python 3.12、Node.js 22.7 或更新版本。下载 [EEGdenoiseNet 数据](https://github.com/ncclabsustech/EEGdenoiseNet/tree/8d290661146c7189c98cc04812d37371d4b9426c/data)中的 `EEG_all_epochs.npy`、`EOG_all_epochs.npy`、`EMG_all_epochs.npy`，放在同一个目录。训练使用实测信号片段，在已知信噪比下混合生成半合成样本。去重后按片段划分训练集、验证集和测试集，无法保证受试者跨集合独立。

从项目根目录运行，把下方的 `/path/to/data` 换成数据所在目录。**训练命令会覆盖本地对应的权重和实验记录**，建议在单独的仓库副本中运行。只训练 CNN-T 和 CNN-F 时，安装依赖后直接运行 `tools/train_lab.py` 那一行即可。

```sh
python -m pip install -r research/requirements.txt
python research/train.py "/path/to/data"
python tools/train_lab.py "/path/to/data"
python research/upgrade.py "/path/to/data"
python research/detect.py "/path/to/data"
```

[benchmark.json](research/benchmark.json) 和 [lab.json](research/lab.json) 保存训练记录和数据校验值。新版 MLP 和伪迹检测器会读取这两份文件。旧版[合成 MLP](model/train.py)和[合成检测器](model/train-detector.mjs)保留用于对照，运行上面的流程无需执行这两个旧脚本。

### 可选的模型比较与睡眠分期

完成以上训练后，可用 [compare.py](research/compare.py) 比较统一分窗下的去噪效果。[sleep.py](research/sleep.py) 使用 [Sleep-EDF Expanded 1.0.0](https://physionet.org/content/sleep-edfx/1.0.0/) 训练和评估随机森林分期器。按[文件清单](research/sleep.sha256)下载对应的 PSG 与 Hypnogram 文件，保留 `sleep-cassette/` 子目录。最后一条命令用本次结果更新网站的「研究结果」页面。

```sh
python research/compare.py "/path/to/data"
python research/sleep.py "/path/to/sleep-edfx"
python research/sleep.py "/path/to/sleep-edfx" --lab
python research/sleep.py "/path/to/sleep-edfx" --upgrade
python research/dashboard.py
```

## 实验结果

在 0 dB 眼电污染的 2 秒片段上，CNN-F 的 Delta 功率绝对误差低于 CNN-T，但波形相对误差略高。另一项 Sleep-EDF 初步实验使用 10 人、9,913 个片段，按受试者做五折验证。

| 指标 | CNN-T | CNN-F |
| --- | ---: | ---: |
| 波形 RRMSE，越低越好 | 0.371 | 0.376 |
| Delta 功率绝对误差，越低越好 | 2.365 dB | 2.082 dB |
| 重训睡眠分期器后的 Macro-F1，越高越好 | 0.643 | 0.636 |

原始 EEG 的睡眠分期 Macro-F1 为 0.675。两项实验使用不同数据，不能由此推断哪种神经活动被移除。上表的单片段误差来自[训练评估记录](research/lab.json)。[工作台评估](model/study.js)使用镜像边界与重叠拼接，数值会有差异。

### 多通道检测复测

- [Georgia Tech BLINK](https://gnan.ece.gatech.edu/eeg-eyeblinks/) · Agarwal 与 Sivakumar，2019。[公开副本](https://github.com/EkanshGupta/blink_auth/tree/bfbc8db45ed96b11bd2aac64de96959281288bfb/data)中的 46 段双通道记录，按视频人工标记中心 ±250 ms 一对一匹配。IO 取全段，VR/VV 评到 199.5 秒，排除损坏区间。2,025 次眨眼中，联合检测命中 1,758 次、误报 690 次、漏报 267 次。比单用 Fp1 减少 254 次误报，也多漏 113 次。
- [BREAD](https://doi.org/10.12751/g-node.44jhbz) · [Wang-Nöth 等，2024](https://arxiv.org/abs/2411.11886)，CC BY 4.0。7 人各取 20 段下颌动作和按编号排序的前 20 段足长睁眼静息，评估中央 4 秒。修正共同参考识别后，静息报警从 74/140 降为 59/140，动作报警保持 140/140。用同一批数据发现问题并复测，无法代替独立临床验证。任务标签不能确定每次肌电的起止时间。

## 数据与使用边界

默认在浏览器本地处理 EEG，研究助手只用本地规则。浏览器会保存最近 8 次手动处理的记录，包含信号。使用共享设备时，导出后请清除站点数据。分享报告前请移除文件名等身份信息。网页用于研究探索，睡眠分期由独立脚本评估，不用于临床诊断。

[EEGdenoiseNet 数据许可](model/EEGdenoiseNet-LICENSE.txt) · [Ark Pixel 字体许可](assets/ark-OFL.txt) · [Jersey 10 字体许可](assets/jersey-OFL.txt)
