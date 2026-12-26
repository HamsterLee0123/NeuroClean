# NeuroClean AI · 脑电去噪与保真分析

**去掉眨眼时，脑电慢波也被削弱了吗？** NeuroClean 让你在浏览器里并排查看原始脑电、去噪波形和移除分量。你可以逐段复核疑似伪迹，再决定保留原样，还是只修复选中的片段。

[启动网站](#启动网站) · [多通道复核](#多通道复核) · [模型训练](#模型训练) · [实验结果](#实验结果)

![NeuroClean 工作台中的合成 EEG 示例](https://raw.githubusercontent.com/HamsterLee0123/NeuroClean/c2db3da203b438d7bfd552ab3bec630b27a17528/docs/workspace.jpg)

## 启动网站

仓库已包含[预训练权重](model/)，体验网站无需重新训练或填写 API 密钥。安装 Python 后，在终端运行以下命令。已经下载源码的用户可直接在项目根目录执行最后一行。

```sh
git clone https://github.com/HamsterLee0123/NeuroClean.git
cd NeuroClean
python -m http.server 3000 --bind 127.0.0.1
```

用桌面浏览器打开[工作台](http://127.0.0.1:3000/)，点击「试用眨眼示例」。选中高亮片段，点击「查看移除分量」，比较带通、CNN-T 和 CNN-F 的处理结果。切换 Delta、Theta、Alpha 等频段，查看功率变化。只有合成示例提供干净参考，导入记录的变化量以原始输入为基准。

需要本机 MNE 预处理和 ICA 时，先按 Ctrl+C 停止静态服务器，改用以下命令，访问地址不变。

```sh
python -m pip install -r requirements-lab.txt
python -m uvicorn server:app --host 127.0.0.1 --port 3000
```

## 多通道复核

- **导入数据**　支持 CSV、EDF、BDF、BrainVision、EEGLAB 等格式。BrainVision 请同时选择同一记录的 `.vhdr`、`.eeg` 和 `.vmrk`，核对采样率、单位和导联类型。长记录可分段导入。
- **查看通道**　默认同屏叠放 8 路，可翻页、放大单路或切换到「多通道总览」。同屏数量不会限制处理和导出的通道数。
- **共同事件**　同一分组内至少两路 EEG 在同一时间窗命中同类伪迹，所有导联就会同步显示时间标记。深色表示本路命中。标记只用于提示，不能假定每条导联都受到同等污染。请检查带参考后缀的电极名，当前分组规则可能将无法识别的名称归在一起。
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

## 数据与使用边界

默认在浏览器本地处理 EEG，研究助手只用本地规则。浏览器会保存最近 8 次手动处理的记录，包含信号。使用共享设备时，导出后请清除站点数据。分享报告前请移除文件名等身份信息。网页用于研究探索，睡眠分期由独立脚本评估，不用于临床诊断。

[EEGdenoiseNet 数据许可](model/EEGdenoiseNet-LICENSE.txt) · [Ark Pixel 字体许可](assets/ark-OFL.txt) · [Jersey 10 字体许可](assets/jersey-OFL.txt)
