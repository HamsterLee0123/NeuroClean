# NeuroClean 每周进度

按北京时间的 Git 提交记录回顾，截至 2026 年 12 月 24 日，每七天一条。

## 12 月 11 日至 17 日｜让不同设备的脑电数据用得起来

**完成**　工作台新增多格式导入、信号质量检查和 EDF+ 导出，能在波形上标出疑似眨眼和肌电片段。部分浏览器无法启动后台处理线程，现在可以自动切换到页面内计算。

**卡点**　长时间、多通道的 BrainVision 记录可能超出浏览器单次处理容量。一次性读入整份文件会让用户在导入阶段就停下来。

**下一步**　改为按时间段读取，保留每段的起点，检查切换片段后事件能否继续对准波形。

[处理线程回退](https://github.com/HamsterLee0123/NeuroClean/commit/c81c95c) · [伪迹标记](https://github.com/HamsterLee0123/NeuroClean/commit/0bcbeed) · [多格式导入](https://github.com/HamsterLee0123/NeuroClean/commit/21ca361)

## 12 月 18 日至 24 日｜检查去噪后还保留了什么

**完成**　实现 BrainVision 大文件分段导入、波形自动居中和时间轴缩放。上线保真实验室，重训 CNN-T 和 CNN-F，并在 Sleep-EDF 的 10 名受试者、9,913 个片段上完成跨受试者五折验证。

**卡点**　固定分期器在两种去噪结果上均未识别出 1,483 个 N3 深睡片段中的任何一个。改用去噪训练集重训后，CNN-T 和 CNN-F 分别恢复到正确识别 1,104 和 1,061 个。仅凭分类结果，仍无法区分慢波衰减与分类器对输入变化的敏感性。

**下一步与导师讨论**　计划只调整原始脑电的 δ 频带功率，观察能否复现 N3 误判。希望导师帮助确定衰减范围，并推荐同时具备眼电记录和慢波标注的独立数据。

[大文件分段](https://github.com/HamsterLee0123/NeuroClean/commit/e486a01) · [保真实验室](https://github.com/HamsterLee0123/NeuroClean/commit/8eca82a) · [模型与分期验证](https://github.com/HamsterLee0123/NeuroClean/commit/9636ee1)
