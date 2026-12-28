// 未来的大模型接入点。默认关闭，不请求网络、不读取密钥。
// 如需启用，将 null 换成 async (summary) => string，在自己的后端管理密钥。
// 仅在用户查看摘要并主动点击后调用。不要传 record、原始波形或文件名。
// summary 包含 topic、baseline、lowHz、highHz、methods、counts、reviewed。
// methods 依次为输入、带通、CNN-T、CNN-F。每行依次为 RRMSE、Pearson r、ΔSNR (dB)、
// Delta/Theta/Alpha/Sigma/Beta 相对功率变化 (dB)、C、R。缺失项为 null。
// counts 依次为疑似眼电、疑似肌电、高振幅、疑似平直、低频待查、高频待查、节律保护的区间数。
export const explainSummary = null;
