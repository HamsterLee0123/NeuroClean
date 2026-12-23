# NeuroClean 深度去噪与睡眠分期实验

**核心结果**　配对片段上的重建误差下降，未带来更高的睡眠分期分数。两项实验来自不同数据分布，不能据此把分数变化归因于特定神经活动被移除。这是单种子、小样本的探索性研究，未验证临床用途。

## 1 · 污染量已知时的重建

[EEGdenoiseNet](https://github.com/ncclabsustech/EEGdenoiseNet/tree/8d290661146c7189c98cc04812d37371d4b9426c/data) 提供实测 EEG、EOG、EMG 片段。参考 [Zhang 等](https://doi.org/10.1088/1741-2552/ac2bf8) 和[数据许可](../model/EEGdenoiseNet-LICENSE.txt)。这里用三组 256 Hz、2 秒数组。按行去重，重采样到 100 Hz，逐片段去均值并标准化。三类数据分别打乱，先划分再混合。缺少受试者编号，无法保证跨受试者独立。

|来源|训练|验证|测试池|
|---|---:|---:|---:|
|EEG|3611|451|452|
|EOG|2720|340|340|
|EMG|4477|560|560|

对每条训练 EEG 随机抽取一条眼电或肌电，按 −5 至 +5 dB 均匀抽取混合信噪比，20% 的概率保留干净样本。训练和验证目标均为原 EEG，输入和目标共用混合后的 RMS 缩放。两模型使用相同的训练配对序列和固定验证集。PyTorch CPU，种子 4821，Adam 学习率 0.003，批量 64，25 轮，保存验证 MSE 最低的权重。

- 1D-CNN 用 5 层宽度为 9 的卷积估计噪声，膨胀率依次为 1、2、4、2、1。
- 轻量 1D U-Net 用两次平均池化、最近邻上采样和两条跳跃连接估计噪声。两模型隐藏层均为 6 通道，输出为输入减去估计噪声。
- 每个测试条件将 452 条 EEG 与同类伪迹循环配对。EOG 有复用，EMG 用测试池前 452 条。三个强度复用相同配对，不能把所有组合视为独立样本。测试时直接预测单个 2 秒窗，带通调用工作台同一份固定频响代码。

**0 dB 输入，100% 强度，逐片段指标的算术平均**

|污染|方法|RRMSE ↓|CC ↑|ΔSNR ↑ (dB)|PSD RRMSE ↓|
|---|---|---:|---:|---:|---:|
|眼电|带通|0.677|0.807|3.73|1.026|
|眼电|1D-CNN|0.400|0.914|8.25|0.372|
|眼电|U-Net|0.399|0.916|8.26|0.366|
|肌电|带通|0.819|0.749|1.79|0.703|
|肌电|1D-CNN|0.600|0.807|4.51|0.449|
|肌电|U-Net|0.591|0.812|4.65|0.455|

RRMSE 为误差 RMS 除以参考 RMS，CC 为 Pearson 相关，ΔSNR 为 20 log10(输入误差 RMS / 输出误差 RMS)。使用 Welch 功率谱（1 秒 Hann 窗，50% 重叠）计算谱向量 RRMSE。频带误差为 |10 log10(输出功率 / 参考功率)|，频带左闭右开。详见[三档信噪比和四频段 CSV](metrics.csv) 与[逐轮验证和数据校验值](benchmark.json)。

例如在 0 dB 肌电污染下，U-Net 的波形 RRMSE 比 CNN 低，但 Alpha 功率绝对误差更大（0.741 对 0.670 dB）。不能仅靠重建误差选择模型。

## 2 · 没有干净参考时的睡眠分期

使用 [Sleep-EDF Expanded 1.0.0](https://physionet.org/content/sleep-edfx/1.0.0/) Sleep Cassette 的 SC400 至 SC409 各一晚。请遵循 PhysioNet 数据许可及引用要求。选 Fpz-Cz，100 Hz，按标注对齐 30 秒片段，合并 3、4 期为 N3，排除运动和未知阶段，仅保留首末睡眠之间及前后各最多 30 分钟。共 9,913 个片段，五类为 W、N1、N2、N3、REM。去噪强度 100%，逐个 30 秒片段独立处理，边界反射，2 秒窗、1 秒步长、Hann 加权拼接。

按受试者五折交叉验证，每折 8 人训练、2 人测试。使用 4 秒 Welch 谱的九个频带对数功率及相对功率，训练 120 棵树的类别平衡随机森林。固定条件在原始信号训练后直接切换测试输入。匹配条件在同一折的去噪训练集重新拟合分期器。去噪模型始终冻结。下表合并所有折外预测后计分。

|测试输入|分期器训练输入|准确率|Macro-F1|Cohen κ|
|---|---|---:|---:|---:|
|原始|原始|0.772|0.675|0.682|
|CNN|原始|0.554|0.380|0.356|
|U-Net|原始|0.524|0.356|0.314|
|CNN|CNN|0.750|0.644|0.649|
|U-Net|U-Net|0.748|0.645|0.644|

匹配训练能恢复大部分降幅。输入分布变化可能影响固定分期器。该实验无法分离残余伪迹、睡眠信号特征变化与分类器局限。未做显著性检验。详见[分组和混淆矩阵](sleep.json)，行是真实阶段，列是预测阶段，subjects 按 0 至 9 排列。

## 3 · 网站中的使用边界

在「通用去噪」选择实验模型，展开「查看模型测试结果」。页面显示预计算基准。普通导入没有干净参考，不会凭空计算参考型指标。模型至少需要 100 Hz 和 2 秒，逐 EEG 通道运行，辅助通道原样保留。工作台用 100 Hz 副本估计残差，再线性插值回原采样点扣除，保留原采样率与时间位置。高于工作频带的伪迹可能保留。连续记录用重叠窗拼接，与独立测试片段或逐个睡眠片段的边缘处理不同。实验室的 CNN-T、CNN-F 是另外两套眼电模型。

## 4 · 复现

使用 Python 3.12、Node.js 24 和 Bash，从仓库根目录运行。原始数据放在仓库外。脚本会重新生成权重、结果和离线版。

```bash
python -m pip install -r research/requirements.txt
data=$(mktemp -d)
mkdir -p "$data/sleep-cassette"
for kind in EEG EOG EMG; do
  name="${kind}_all_epochs.npy"
  curl -fLsS "https://raw.githubusercontent.com/ncclabsustech/EEGdenoiseNet/8d290661146c7189c98cc04812d37371d4b9426c/data/$name" -o "$data/$name"
done
while read -r digest name; do
  curl -fLsS "https://physionet.org/files/sleep-edfx/1.0.0/$name" -o "$data/$name"
done < research/sleep.sha256
python research/train.py "$data"
python research/sleep.py "$data"
python research/report.py
python tests/test_deep.py
python tools/build_offline.py
```

Sleep-EDF 下载校验值来自 [PhysioNet 清单](https://physionet.org/files/sleep-edfx/1.0.0/SHA256SUMS.txt)。训练与分期均可离线执行。网站运行时无需 Python 或外部 API。
