# NeuroClean AI

一个在浏览器本地运行的中文 EEG 去噪工作台。支持导入多通道 CSV、调节去噪强度、对比时域波形与频谱，以及导出去噪结果。

## 运行

在仓库根目录运行：

```sh
python -m http.server 3000 --bind 127.0.0.1
```

用浏览器打开 <http://127.0.0.1:3000/>。也可以下载 `standalone/NeuroClean-Offline.html`，该文件内置界面、模型和示例。

## 数据与模型

CSV 首行为通道名，信号单位为 μV。可选的第一列 `time_s` 使用秒，未提供时间列时在导入窗口填写采样率。导入文件后可选择自适应 AI 去噪或基础带通滤波。最近的处理记录保存在当前浏览器中。

自适应模式使用在合成 EEG 频谱上训练的小型神经网络，为每个频率估计保留比例。权重位于 `model/spectral-mask.json`。要使用提供的训练脚本重新生成权重，可在 Python 虚拟环境中运行：

```sh
python -m pip install numpy scikit-learn threadpoolctl
python model/train.py
```

重新训练后刷新本地网站即可使用新权重。单文件离线版包含本次发布时的权重。示例提供已知参考信号，支持计算信噪比变化；实际记录的处理效果需要根据实验任务和目标频段复核。
