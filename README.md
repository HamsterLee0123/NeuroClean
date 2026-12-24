# NeuroClean AI · 脑电去噪与保真分析

**去掉眨眼时，脑电慢波也被削弱了吗？** NeuroClean 让你在浏览器里并排查看原始脑电、去噪波形和移除分量。你可以逐段复核疑似伪迹，再决定保留原样，还是只修复选中的片段。

**[下载单文件离线版](standalone/NeuroClean-Offline.html?raw=1)** · [Hackathon 项目介绍](docs/project.md) · [使用指南](docs/guide.md) · [实验与复现](research/README.md#lab) · [每周进度](docs/weekly.md)

![NeuroClean 工作台展示合成 EEG 去噪前后的同步波形](docs/workspace.jpg)

## 一分钟体验

1. 用桌面浏览器打开下载的 `NeuroClean-Offline.html`，点击 **试用眨眼示例**。模型和合成数据已内置，无需安装 Python 或填写 API 密钥。
2. 在第一段 8 秒波形中选中高亮片段，点击 **查看移除分量**。比较带通、CNN-T 和 CNN-F 分别移除了什么，再返回处理波形。
3. 在 **神经节律保真度** 中从 Delta 切换到 Alpha。条形越靠近中线，该频段的功率越接近合成参考。功率接近仍不足以证明慢波形态完整。

要处理自己的记录，可从工作台导入 CSV、EDF、BDF、BrainVision、EEGLAB 等格式，检查单位和通道，再选择通用去噪或专项处理。长记录请先阅读[格式限制](docs/guide.md#支持哪些记录)和[分段导入与导出](docs/guide.md#容量和导出)。没有干净参考时，频带图显示相对原始输入的变化。

## 频谱误差降低，睡眠分期会更好吗？

在 EEGdenoiseNet 的 0 dB 眼电测试中，加入频谱约束的 CNN-F 比 CNN-T 更接近参考频谱。在另一项 Sleep-EDF 初步验证中，即使用去噪数据重新训练分期器，两种 CNN 的宏平均 F1 仍低于原始脑电基线。两项实验使用不同数据，尚不能据此断定模型删除了生理性慢波。

| 文件 | 内容 | 对应结论或核查方法 |
| --- | --- | --- |
| [离线工作台](standalone/NeuroClean-Offline.html?raw=1) | 内置合成眨眼示例 | 点击「试用眨眼示例」，查看移除分量并仅修复选中片段。 |
| [训练脚本](tools/train_lab.py) · [模型权重](model/lab-weights.js) · [验证历史](research/lab.json) | CNN-T 与 CNN-F 同结构，各训练 45 轮 | 两组按验证集时域误差选择权重，分别选中第 45、43 轮。 |
| [配对结果](research/lab.csv) | 眼电、肌电三档信噪比与无注入对照 | 比较 `EOG 0` 两行，CNN-F 的 δ 功率绝对误差较低（2.082 对 2.365 dB），波形 RRMSE 略高（0.376 对 0.371）。 |
| [分期脚本](research/sleep.py) · [分期结果](research/lab-sleep.json) | Sleep-EDF 10 人、9,913 个片段，按人五折验证 | 原始脑电宏平均 F1 为 0.675（`pooled.raw`）。用对应去噪数据重训分期器后，CNN-T 为 0.643、CNN-F 为 0.636（`matched`）。 |
| [工作台基准](research/metrics.csv) · [工作台权重](model/deep-weights.js) | 固定带通、1D-CNN 和 U-Net | 0 dB 眼电条件下，三者的波形 RRMSE 分别为 0.677、0.400、0.399。实验室 CNN-T 与 CNN-F 的数据另见上表。 |

## 从源码启动

克隆仓库后，在仓库根目录运行以下命令。

```sh
python -m http.server 3000 --bind 127.0.0.1
```

打开[工作台](http://127.0.0.1:3000/)或[直接进入眨眼示例](http://127.0.0.1:3000/#demo)。修改网页、模型或资源后，运行 `python tools/build_offline.py` 更新单文件版本。使用 Node.js 22.7+ 运行 `node --test tests/*.test.mjs`，其他检查见[验证指南](docs/guide.md#验证)。

| 想了解什么 | 入口 |
| --- | --- |
| 导入、伪迹检测和工作台去噪 | [格式读取](formats.js) · [检测](detector.js) · [专项处理](artifacts.js) · [处理引擎](engine.js) |
| 频段功率与人工复核 | [保真计算](preservation.js) · [实验室界面](lab.js) · [指标和限制](docs/guide.md#指标和限制) |
| 模型与训练 | [本地权重](model/) · [实验室训练](tools/train_lab.py) · [工作台训练](research/train.py) |
| 研究助手 | [API 预留位置](research-assistant.js) · [摘要字段和接入说明](docs/guide.md#研究助手的-api-预留位置) |

## 数据与使用边界

默认在浏览器本地处理 EEG，研究助手只用本地规则。浏览器会保存最近 8 次手动处理的记录，包含信号。使用共享设备时，导出后请清除站点数据。分享报告前请移除文件名等身份信息。网页用于研究探索，睡眠分期由独立脚本评估，不用于临床诊断。

[EEGdenoiseNet 数据许可](model/EEGdenoiseNet-LICENSE.txt) · [Ark Pixel 字体许可](assets/ark-OFL.txt) · [Jersey 10 字体许可](assets/jersey-OFL.txt)
