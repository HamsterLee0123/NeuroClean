# NeuroClean · References

下列编号对应保真实验室与研究结果页。文献中的性能数字不用于本项目评分。当前直接使用 [7] 的预训练参数，改写 [2]、[7] 的部分算法，其余仅作为设计与评价依据。

## 筛查方法

按应用场景评估每篇研究。重点核对是否有参照真值或专家比较、外部数据或下游任务、可检查的代码及权重，并比较输入导联、采样率与目标任务。相关度高表示直接支持当前功能或评测问题，中表示从其他场景借鉴。证据强弱针对具体结论，未做正式系统综述或偏倚风险评级。首选阅读 [10] 的评测框架、[6] 的负对照和 [7] 的可复用模型。

## [1] sEEGnal · 预处理质控

**相关度高 · 流程对照**　核对范围为摘要、作者项目说明。

与专家对照预处理标记和 EEG 衍生指标，并做重测。适合作为多通道流程比较的依据。与专家一致仍可能包含共同偏差。缺少本项目同一批 BrainVision 数据的盲评，暂不替换 ICA。

Ramírez-Toraño F, Hatlestad-Hall C, Drews A, Renvall H, Rossini PM, Marra C, Haraldsen IH, Maestu F, Bruña R. [sEEGnal: an automated EEG preprocessing pipeline evaluated against expert-driven preprocessing](https://doi.org/10.1016/j.compbiomed.2026.111837). Computers in Biology and Medicine, 2026. [作者代码](https://github.com/FedeRamirezT/sEEGnal)

借鉴预处理过程与生理指标分开评价的思路，将导联质控原因与功率变化一起写入实验 JSON。未集成 sEEGnal、EEG-BIDS 转换或 ICLabel。

## [2] PyLossless · 无损复核

**相关度高 · 复核设计**　核对范围为摘要、核心代码。

保留原始时序并允许复核通道、时间和成分，代码可核对到单窗标准差的计算。可追溯性支持软件设计。尚无证据说明 50 μV 对当前设备最优，因此超限只提示，不删窗。

Huberty S, Desjardins J, Collins T, Elsabbagh M, O'Reilly C. [PyLossless: A non-destructive EEG processing pipeline](https://doi.org/10.3758/s13428-026-02997-z). Behavior Research Methods, 2026. [作者代码](https://github.com/lina-usc/pylossless)

移植固定阈值检查中的窗内标准差计算，按 2 秒窗记录超过 50 μV 的导联和时间。保留时序、可撤销复核。未复刻完整异常值聚合策略或 MNE 流水线。

## [3] CLEAN · 秩与质量报告

**相关度中 · 质控参考**　核对范围为摘要。

强调多中心一致性、记录处理步骤和保留矩阵秩。适合检查多通道 ICA 的前提。MATLAB 与本项目 MNE 的实现不同。未取得可核验的原代码，不能据此判断浏览器方案等效。

Böttcher A, Wendiggensen P, Mückschel M, Hoffmann S, Buss C, Kölch M, Körte I, Li SC, Mall V, Marschik P, Pilhatsch M, Roessner V, Rusche S, Beste C. [Standardizing EEG preprocessing for cross-site integration - the CLEAN pipeline](https://doi.org/10.1016/j.neuroimage.2026.121812). NeuroImage, 2026. [作者代码](https://gitlab.mn.tu-dresden.de/actionlab/clean-eeg-preprocessing-pipeline/)

网页 ICA 在白化前检查有效秩，记录通道与处理参数。新增标记不删除导联，不承诺后续处理保持秩。未运行 MATLAB 流水线。

## [4] G3DCT · 电极空间证据

**相关度高 · 架构候选**　核对范围为摘要、作者项目说明。

三个数据集检验多类伪迹识别，电极空间布局与同步检测直接相关。公开实现需要 59 导联与 9×9 网格。缺少可变蒙太奇的外部验证，不能将分类表现解释为去噪收益。

He A, Wang X, Yu J, Wang X, Xiang W, Ge Z, Kong Y, Yang G, Yang C, Chen Y, Cao M. [G3DCT: An interpretable spatial grid-based framework with temporal convolution-transformer for EEG artifact identification](https://doi.org/10.1016/j.neuroimage.2026.122390). NeuroImage, 2026. [作者代码](https://github.com/AonanH/G3DCT)

借鉴空间证据展示，按电极分组显示共同事件，将同类区域标记作为可选时间条件。没有使用 59 通道网格、注意力图或 G3DCT 权重。

## [5] ASTI-Net · 时空信息融合

**相关度高 · 架构候选**　核对范围为摘要、作者项目说明。

单通道时序和多通道空间双分支对应不同设备布局，使用两个半模拟数据集，并定性检查任务 EEG。真实任务上的定性结果不足以证明分期改善。需在受试者独立的不同电极布局上复测后再考虑替换 CNN。

Han Y, Liu A, Cui H, Chen X. [A Flexible Spatio-Temporal Architecture Design for Artifact Removal in EEG With Arbitrary Channel-Settings](https://doi.org/10.1109/jbhi.2025.3555813). IEEE Journal of Biomedical and Health Informatics, 2025. [作者代码](https://github.com/hanyilinn/ASTI-Net)

借鉴时间与空间信息结合的思路。本地规则融合单路 TCN 估计和多路事件，保留现有 CNN 重建。未训练或调用 ASTI-Net。

## [6] ICA-S³M · 节律失真风险

**相关度高 · 优先验证**　核对范围为摘要、原文方法与局限。

有已知真值模拟、29 人半合成数据、11,025 次成分试次人工判读及自然记录。无 Alpha 对照能直接检验虚假峰。原文对照 CNN 与本站模型不同，人工成分判读有主观性，ICA 依赖整段记录。仅移用风险检查思路。

Tou SLJ, He M, Oshiro SY, Das P, Purdon PL. [ICA-S³M: switching state-space model guided automatic EEG artifact removal from independent components](https://doi.org/10.3389/fnins.2026.1865301). Frontiers in Neuroscience, 2026.

借鉴对新增 Alpha 峰的检查。网站用局部谱峰阈值提示人工复核，不能归因于模型。未实现切换状态空间模型。

## [7] 双头 TCN · 眼电与肌电估计

**相关度高 · 可选实测**　核对范围为摘要、训练与推理代码、权重。

有独立眨眼数据、ERP 和 55 人拼写任务验证，可核对预训练模型和代码。与选择性去噪直接相关。原文主要用小波去除眨眼，未验证本项目 CNN 或睡眠分期。本站 100 Hz 输入的肌电触发很少，故工作台对低于 125 Hz 的记录只初筛。合格导联使用 TCN 配合局部标记，实验室仍可手动开启对照。

Shaikh UQ, Kalra AM, Lowe A, Niazi IK. [Multi-head noise regression for single-channel EEG: estimating ocular and muscle contamination to guide artifact removal](https://doi.org/10.1088/1741-2552/ae541d). Journal of Neural Engineering, 2026. [作者代码](https://github.com/usmanqamarshaikh/EEG-Multi-Head-Noise-Regression)

直接使用作者的 best_tcn_run9.keras 权重，移植标准化和推理。每 2 秒分别估计 EOG、EMG 噪信比。应用于 CNN-T/F 的门控由本项目设计，原文的性能不能外推到本任务。

## [8] VMD · 选择性去噪

**相关度高 · 门控参考**　核对范围为摘要。

对照有无门控对干净输入、ERP 和 55 人拼写任务的影响，比只看误差更贴合保真问题。采用 VMD，不能直接转用阈值。与 [7] 作者团队相同，样本独立性未核实，不能算两次独立复现。

Shaikh UQ, Kalra AM, Lowe A, Niazi IK. [Single-channel EEG denoising with variational mode decomposition and a noise-aware gate](https://doi.org/10.1007/s11517-026-03717-7). Medical & Biological Engineering & Computing, 2026.

借鉴噪声水平控制处理强度的思路。与全窗 CNN 并排比较，未触发区间逐点保留输入。未使用 VMD 或原文回归器。

## [9] Diff-ADN · 下游任务

**相关度中 · 评估参考**　核对范围为摘要。

在不同伪迹源和四个运动想象数据集上分别考察重建和解码，支持增加下游评价。运动想象与睡眠分期任务不同，缺少本项目上的迁移证据。暂不引入扩散模型。

Jamil M, Zulkifal Aziz M, Huang B, Yu X. [Diff-ADN: a diffusion-guided artifact denoising network with deterministic residual refinement for EEG](https://doi.org/10.1088/1741-2552/aeab36). Journal of Neural Engineering, 2026.

借鉴分别报告重建和下游任务的评估方案。展示本项目的睡眠分期结果，未复现扩散训练或运动想象解码。

## [10] 单导联去噪 · 验证设计

**相关度高 · 优先验证**　核对范围为摘要。

范围综述纳入 178 篇文章、199 种方法变体，区分已知目标重建、干净输入变化和下游非退化。仅 3 种变体考察干净输入的下游非退化。该计数用于识别验证缺口，不能给模型排优劣或断言无人研究睡眠。

Shaikh UQ, Kalra AM, Lowe A, Niazi IK. [Single-channel EEG denoising and artifact removal: a systematic scoping review of methods, benchmarking, and reproducibility](https://doi.org/10.1088/1741-2552/aeb0ce). Journal of Neural Engineering, 2026.

借鉴无注入对照和可复现性检查，单列未注入伪迹的重建误差。下游试验使用另一组自然睡眠数据，不能当作干净输入无退化的证据。

## 第三方代码与权重

- [7] Shaikh 等，[训练好的 Keras 模型](https://github.com/usmanqamarshaikh/EEG-Multi-Head-Noise-Regression/blob/main/weights/best_tcn_run9.keras) 的 Git blob 为 `80227a3c4ca0953dd2d3e13b15df85eecb90d3da`。原始权重文件的 SHA-256 为 `d9cff29a153d5a961862ebb811c916df9e7ded46bd914a29dead8d3e3bb1cb25`。本项目将其转换为 float32 参数，不含优化器状态。[noise-tcn.js](noise-tcn.js) 改写自作者的 [infer.py](https://github.com/usmanqamarshaikh/EEG-Multi-Head-Noise-Regression/blob/main/scripts/infer.py)（Git blob `8368f64b47416c98a506ac940d32363b03bc3e94`）及模型结构。[MIT 许可](model/TCN-LICENSE.txt)。
- [2] Huberty 等，[pipeline.py](https://github.com/lina-usc/pylossless/blob/main/pylossless/pipeline.py) 的 Git blob 为 `f15367a11a1e9ef3556021d99e4d03dda58842d9`。本项目在 [quality.js](quality.js) 实现了其中 `_threshold_volt_std` 的时间维度标准差和上限判断，将伏特换算为微伏并保留相对记录的窗口起点。[MIT 许可](model/PyLossless-LICENSE.txt)。
- 网站直接读取已转换参数。需要重新转换时，在单独的 Python 环境中安装 Keras 3.11.1、h5py、NumPy 及兼容后端，运行 `python tools/export_tcn.py /path/to/best_tcn_run9.keras`。脚本只接受上面的文件哈希。
- 移植对照使用 3 个构造波形和 24 个固定随机窗口（每窗 250 点），Keras 3.11.1 的 PyTorch 后端与 JavaScript 输出最大绝对差小于 0.000004 dB。该检查只涉及数值一致性。原研究的 ERP 保留率、分类准确率等均未在本项目中复现。

## 浏览器 ICA

- Hyvärinen A. [Fast and robust fixed-point algorithms for independent component analysis](https://doi.org/10.1109/72.761722). IEEE Transactions on Neural Networks, 1999, 10(3), 626–634. 网页自行实现逐成分 FastICA，使用 tanh 非线性和正交化。
- [MNE-Python · Repairing artifacts with ICA](https://mne.tools/stable/auto_tutorials/preprocessing/40_artifact_correction_ica.html) 提供高通副本拟合、参考导联辅助复核与原记录重建的流程参考。浏览器实现独立运行，未验证与 MNE 数值等效。

## 心电参考与验证数据

- [MNE-Python · find_ecg_events](https://mne.tools/stable/generated/mne.preprocessing.find_ecg_events.html) 和 [EOGRegression](https://mne.tools/stable/generated/mne.preprocessing.EOGRegression.html) 分别提供心搏检测和参考通道线性回归的方法背景。NeuroClean 自行实现了 QRS 候选筛查与 ECG 回归，未调用这两个函数。后者主要用于眼电，不能为本项目的心电筛查阈值提供验证。
- Moody GB, Mark RG. [The impact of the MIT-BIH Arrhythmia Database](https://doi.org/10.1109/51.932724). IEEE Engineering in Medicine and Biology Magazine, 2001, 20(3), 45–50. [MIT-BIH Arrhythmia Database v1.0.0](https://doi.org/10.13026/C2F305) 来自 PhysioNet，按 Open Data Commons Attribution License v1.0 提供。仅使用 100–105 号的首导联和心搏标注进行开发复测，未在仓库分发原始记录。

## NC-Real-1 实录数据

- Agarwal M, Sivakumar R. [BLINK: A Fully Automated Unsupervised Algorithm for Eye-Blink Detection in EEG Signals](https://gnan.ece.gatech.edu/eeg-eyeblinks/). Allerton, 2019. EEG-IO，限研究使用。数据副本引 Gupta 等，[Blink to Get In](https://github.com/EkanshGupta/blink_auth)，ICC 2020。
- Wang-Nöth L et al. [How Much Data is Enough? Optimization of Data Collection for Artifact Detection in EEG Recordings](https://arxiv.org/abs/2411.11886). [BREAD](https://doi.org/10.12751/g-node.44jhbz)，CC BY 4.0。使用下颌动作及静息记录的四个通道，分窗并提取特征，通过传统滤波估计重建目标。
- [PhysioNet Sleep-EDF Database Expanded v1.0.0](https://physionet.org/content/sleep-edfx/1.0.0/)，用于下游睡眠分期与 N3 节律保护测试。数据划分、引用和复现命令见 [README](README.md#模型训练)。

## Python Engine

- [Pyodide 0.27.7](https://github.com/pyodide/pyodide/releases/tag/0.27.7) 在浏览器 Web Worker 中运行 Python。本机脚本生成不依赖 Pyodide。浏览器执行可使用同源运行库，默认从版本固定的 [jsDelivr 目录](https://cdn.jsdelivr.net/pyodide/v0.27.7/full/) 按需载入。
- Gramfort et al. [MEG and EEG data analysis with MNE-Python](https://doi.org/10.3389/fnins.2013.00267). Frontiers in Neuroscience, 2013. 这里实际调用 MNE 1.8 的 [BrainVision 读取](https://mne.tools/1.8/generated/mne.io.read_raw_brainvision.html)、[ICA](https://mne.tools/1.8/generated/mne.preprocessing.ICA.html)、[Epochs](https://mne.tools/1.8/generated/mne.Epochs.html) 和 [Morlet 变换](https://mne.tools/1.8/generated/mne.time_frequency.tfr_array_morlet.html)。网页的预设频率、窗长与基线属于项目选项，需按实验设计核对。

## NC-auto-2.4 补充对照

- Zhang et al. [EEGdenoiseNet](https://doi.org/10.1088/1741-2552/ac2bf8). 仅用于当前模型的已知参考短窗测试。预训练 TCN 数据可能重叠。
- Couperus, Bukach & Reed (2025). [PURSUE N170 Face Perception，OpenNeuro ds007096 v1.0.0](https://doi.org/10.18112/openneuro.ds007096.v1.0.0)，CC0。三名参与者用于独立多导联流程检查。
- Bailey et al. (2025). [EEG is better when cleaning effectively targets artifacts](https://doi.org/10.1016/j.clinph.2025.2111378). 针对眼动成分时段和肌电成分频率清理，关注任务效应与定位偏差。NeuroClean 采用传感器时间段门控，不能据此继承论文效果。与 [2] PyLossless 的区别在于自动回退和局部改写。两者均为方法学参照，本次实际多导联对照为 MNE FastICA。
- [MNE-Python ICA API](https://mne.tools/stable/generated/mne.preprocessing.ICA.html) · [Sleep-EDF Expanded](https://physionet.org/content/sleep-edfx/).

### NC-Eye-2 多导联眼电评测

- Downey 等，[物理头模研究](https://doi.org/10.3390/s23198214)，[OpenNeuro ds004784](https://openneuro.org/datasets/ds004784)。使用 Brain、Eyes 和 GTdata，参考作者 compareToGT.m 的同步方式和源顺序。项目另定义投影系数变化，未使用 iCanClean。
- [MNE EOGRegression 教程](https://mne.tools/stable/auto_tutorials/preprocessing/35_artifact_correction_regression.html)。离线对照调用 MNE 1.13.2 的 EOGRegression 和 ICA。[训练数据、划分与逐人结果](research/eye2/README.md)。
