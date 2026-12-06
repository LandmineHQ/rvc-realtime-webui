<div align="center">

<h1>Retrieval-based Voice Conversion WebUI</h1>

检索式语音转换框架，提供实时变声控制台、训练与离线推理界面、命令行工具与 VST 插件<br>

[![License](https://img.shields.io/badge/LICENSE-MIT-7C3AED.svg?style=for-the-badge)](./LICENSE)
[![Python](https://img.shields.io/badge/PYTHON-3.12-3B82F6.svg?style=for-the-badge)](https://www.python.org/)
[![PyTorch](https://img.shields.io/badge/PYTORCH-2.7.1-00D26A.svg?style=for-the-badge)](https://pytorch.org/)
[![Models](https://img.shields.io/badge/MODELS-HuggingFace-F59E0B.svg?style=for-the-badge)](https://huggingface.co/lj1995/VoiceConversionWebUI/tree/main)

[**更新日志**](./docs/cn/Changelog_CN.md) · [**常见问题解答**](https://github.com/RVC-Project/Retrieval-based-Voice-Conversion-WebUI/wiki/%E5%B8%B8%E8%A7%81%E9%97%AE%E9%A2%98%E8%A7%A3%E7%AD%94) · [**对照实验记录**](https://github.com/RVC-Project/Retrieval-based-Voice-Conversion-WebUI/wiki/%E5%AF%B9%E7%85%A7%E5%AE%9E%E9%AA%8C%C2%B7%E5%AE%9E%E9%AA%8C%E8%AE%B0%E5%BD%95)

[**English**](./docs/en/README.en.md) | [**中文简体**](./README.md) | [**日本語**](./docs/jp/README.ja.md) | [**한국어**](./docs/kr/README.ko.md) ([**韓國語**](./docs/kr/README.ko.han.md)) | [**Français**](./docs/fr/README.fr.md) | [**Türkçe**](./docs/tr/README.tr.md) | [**Português**](./docs/pt/README.pt.md)

</div>

> 底模使用接近 50 小时的开源高质量 VCTK 训练集训练，无版权方面的顾虑。

> 请期待 RVCv3 的底模，参数更大，数据更大，效果更好，基本持平的推理速度，需要训练数据量更少。

## 概览

本仓库在 RVC 的离线能力之上，补齐了一条面向常驻运行的实时链路：音频经 VBAN（Voicemeeter Audio Network，UDP `6980`）在局域网内进出，由 PipeWire 虚拟节点承接，PortAudio 回调与推理线程通过环形缓冲解耦，控制平面与遥测通道完全带外。浏览器侧是一个 React 控制台，可以在播放不中断的前提下调整变声参数，并实时观察引擎、GPU 与网络链路的状态。

![实时变声控制台总览](./docs/assets/overview-console.svg)

控制台由五个功能区组成：

| 编号 | 区域 | 职责 |
| :--- | :--- | :--- |
| ① | 分区导航与主题 | 六个配置分区切换，亮色 / 暗色 / 跟随设备三态主题 |
| ② | 引擎控制 | 启动、停止、重启实时音频流，显示当前采样率与通道数 |
| ③ | 五列实时遥测 | 采样率与电平、算法延迟、推理与 SOLA 与回调、GPU 占用与显存、VBAN 链路红绿灯 |
| ④ | 参数配置区 | 热参数即时下发，结构性参数变更后自动重建缓冲并重启音频流 |
| ⑤ | VBAN 链路摘要 | 流名、收发状态、Bottom 1% 延迟与丢包计数 |

六个配置分区的职责划分如下：

| 分区 | 内容 |
| :--- | :--- |
| 音色模型 | `.pth` 权重与同名 `.index` 检索索引的选择，两者按同名规则自动配对 |
| 音频设备 | 主机 API、采样率来源、输入输出设备、WASAPI 独占开关 |
| VBAN | 状态监控与配置诊断两个页签，含发包速率、丢包与路由日志 |
| 降噪 | 噪声门阈值与输入、输出双向降噪的串联顺序 |
| 常规 | 输出模式、变调、共振峰、检索比率、混音比率、音高提取方法 |
| 性能 | 块长、交叉淡化长度、上下文长度、推理预算与静音休眠 |

## 快速开始

以下流程以 `uv` 为主线。`uv` 负责解释器与依赖的解析，`uv run` 负责在仓库自带的 `.venv` 中执行入口命令。

### 0. 前置条件

需要 Python 3.12 x64 与 `uv`。Ubuntu 建议 24.04 x86_64。

```bash
# Linux / macOS
curl -LsSf https://astral.sh/uv/install.sh | sh

# Windows PowerShell
powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex"
```

系统级音频与媒体依赖：

```bash
# Ubuntu / Debian
sudo apt update
sudo apt install -y python3.12 python3.12-venv python3.12-dev \
  ffmpeg unzip libsndfile1 libportaudio2
```

Windows 用户需自行准备 FFmpeg，把 `ffmpeg.exe` 与 `ffprobe.exe` 放入仓库根目录：

- [ffmpeg.exe](https://huggingface.co/lj1995/VoiceConversionWebUI/resolve/main/ffmpeg.exe?download=true)
- [ffprobe.exe](https://huggingface.co/lj1995/VoiceConversionWebUI/resolve/main/ffprobe.exe?download=true)

### 1. 获取仓库并创建环境

```bash
git clone https://github.com/LandmineHQ/rvc-realtime-webui.git
cd rvc-realtime-webui
uv venv --python 3.12
```

`uv venv` 在仓库根目录生成 `.venv`。此后所有 `uv run` 命令都会自动发现并使用该环境。

### 2. 按硬件安装依赖

`pyproject.toml` 把 PyTorch 与推理后端拆成四个可选依赖组，`--torch-backend` 让 `uv` 在同一次解析中选中匹配的轮子，无需再分两阶段手工安装。

```bash
# NVIDIA RTX 50 系与更新的架构（CUDA 12.8）
uv pip install --torch-backend=cu128 -e ".[cu128]"

# NVIDIA RTX 50 系以前（CUDA 11.8）
uv pip install --torch-backend=cu118 -e ".[cu118]"

# AMD ROCm（以 ROCm 6.3 为例）
uv pip install --torch-backend=rocm6.3 -e ".[rocm]"

# CPU；Windows 上同时启用 DirectML
uv pip install --torch-backend=cpu -e ".[cpu]"
```

该文件同时设置了 `[tool.uv] managed = false`。这不是可选项：`torchfcpe` 与 `local-attention` 的元数据硬依赖 `torch`，若让 `uv` 接管同步，裸 `uv run` 会用 PyPI 的通用轮子覆盖掉按硬件安装的 CUDA、ROCm 或 DirectML 版本。

仍然可以使用传统的清单文件安装，两者等价：

```bash
python -m pip install -r requirments_cu128_py312.txt   # 或 cu118 / cpu
```

安装完成后核对后端：

```bash
uv run python -c "import torch; print(torch.__version__); print(torch.cuda.is_available())"
```

### 3. 准备底模与音色

WebUI 会自动创建运行目录。底模从 [Hugging Face 模型仓库](https://huggingface.co/lj1995/VoiceConversionWebUI/tree/main) 下载，并保持下列路径：

```text
assets/
├── hubert_base/
│   ├── config.json
│   ├── preprocessor_config.json
│   └── pytorch_model.bin
├── rmvpe/rmvpe.pt
├── pretrained/
├── pretrained_v2/
├── pymss_weights/
├── weights/        # 用户音色 .pth
└── indices/        # 用户检索索引 .index
logs/
└── mute/           # 训练用静音样本
```

```bash
uv run hf download lj1995/VoiceConversionWebUI --revision main \
  --include "hubert_base/*" --local-dir assets
uv run hf download lj1995/VoiceConversionWebUI rmvpe.pt --revision main \
  --local-dir assets/rmvpe

# 训练 v1 / v2 时另需
uv run hf download lj1995/VoiceConversionWebUI --revision main \
  --include "pretrained/*" "pretrained_v2/*" --local-dir assets
uv run hf download lj1995/VoiceConversionWebUI mute.zip --revision main \
  --local-dir .model-downloads
uv run python -m zipfile -e .model-downloads/mute.zip logs

# 仅人声分离功能需要
uv run hf download lj1995/VoiceConversionWebUI --revision main \
  --include "pymss_weights/*" --local-dir assets
```

仅 Windows 的 DirectML 环境还需要 ONNX 版音高模型：

```bash
uv run hf download lj1995/VoiceConversionWebUI rmvpe.onnx --revision main \
  --local-dir assets/rmvpe
```

用户音色放入 `assets/weights/`，检索索引放入 `assets/indices/`，两者同名即可自动配对。

#### 默认演示音色（`.pth` / `.index`）

原始 RVC 分发包自带的 5 个官方演示音色，连同配套检索索引，集中收录在 [licyk/rvc-model](https://huggingface.co/licyk/rvc-model/tree/main) 的 `voices/<name>/` 目录下，内容与官方 `RVC*.7z` 整合包完全一致（见该仓库的 [README](https://huggingface.co/licyk/rvc-model/blob/main/README.md)）。

| 音色 | 版本 | 采样率 | 基频引导 | 检索索引 |
| :--- | :--- | :--- | :--- | :--- |
| `kikiV1` | v1 | 40 kHz | 有 | 有 |
| `keruanV1` | v1 | 40 kHz | 有 | 有 |
| `guanguanV1` | v1 | 40 kHz | 有 | 有 |
| `zhanzhanv2-xi` | v2 | 40 kHz | 有 | 有 |
| `youzhanv2-xi` | v2 | 48 kHz | 有 | 官方从未发布 |

`realtime_server.py` 与 `enable_rvc_autostart.sh` 的默认音色均为 `kikiV1`。取回并放置：

```bash
uv run hf download licyk/rvc-model \
  voices/kikiV1/kikiV1.pth voices/kikiV1/kikiV1.index \
  --revision main --local-dir .model-downloads

mkdir -p assets/weights assets/indices
cp .model-downloads/voices/kikiV1/kikiV1.pth assets/weights/
cp .model-downloads/voices/kikiV1/kikiV1.index assets/indices/
```

其余音色按同样的目录结构替换文件名即可。`youzhanv2-xi` 没有索引，使用时把检索比率保持为 `0`。

### 4. 启动实时推理 WebUI

```bash
uv run start
```

服务默认监听 `0.0.0.0:8765`，浏览器打开 `http://<主机地址>:8765` 即可进入控制台。

常用参数：

```bash
uv run start --host 127.0.0.1 --port 9000
uv run start --autostart-vc          # 服务启动后立即开始变声
```

在 ROCm 核显上运行需要声明架构兼容版本，并关闭 HIP Graph：

```bash
HSA_OVERRIDE_GFX_VERSION=11.0.2 RVC_CUDA_GRAPH=0 uv run start
```

`HSA_OVERRIDE_GFX_VERSION` 的具体取值随 GPU 架构而定，RDNA3 核显为 `11.0.2`。

### 5. 其他入口

```bash
uv run python webui.py --noautoopen   # 训练与离线推理界面，端口 7865
uv run rvc-cli --help                 # 离线命令行转换
uv run python realtime_gui.py         # 桌面实时窗口
```

VST2 / VST3 插件为独立的 CMake 工程，见 [RVCRealtimeVST/README.md](./RVCRealtimeVST/README.md)。

## 核心功能

### 实时变声与参数分层

实时链路的参数按生效代价分为两层。热参数在音频回调中逐块读取，经 `PATCH /api/params` 下发后于下一块生效，播放不中断；结构性参数决定缓冲分配，变更后会重建缓冲并自动重启音频流。

![实时变声与参数分层](./docs/assets/feature-realtime-voice.svg)

热参数共 12 项：输出模式、变调、共振峰、检索比率、混音比率、音高提取方法、噪声门阈值、输入与输出双向降噪，以及静音休眠的开关、阈值与保持时长。结构性参数共 10 项：音色权重与索引路径、主机 API、WASAPI 独占、输入输出设备、采样率来源，以及块长、交叉淡化长度、上下文长度三个缓冲几何参数。

静音休眠把空闲时的算力开销降到零。判定取 10 ms 子帧的输入峰值 RMS，而非整块 RMS：400 ms 的块若只有末尾 10 ms 有音节起始，整块 RMS 会低到 `-41 dBFS` 量级，峰值帧却是 `-25 dBFS` 量级，用块级统计量会把这个音头吞掉。进入休眠前，`_silent_frames` 只累计已经完整推理排空的静音帧，并先校验该累计量再叠加当前块，因此块长大于保持时长时也不会截断前一块的尾音；过渡块以 `sola_buffer × fade_out_window` 平滑淡出。唤醒时不拼接旧状态，而是清零 `input_wav` 与全部伴生缓冲、把音高缓存置为无声编码，再以前置 90 ms 静音衔接新块，使注意力的上下文从真正的静音开始。

界面上每个参数的中文名后都跟随一个等宽标签，标注其在 `configs/config.json` 中的原始键名，便于直接对照配置与日志。

### VBAN 网络音频流与状态监控

VBAN 页面分为状态监控与配置诊断两个页签。状态监控采用类似 Uptime Kuma 的呈现方式：顶部为链路横幅与可用率，中部为关键指标，下部可在胶囊格与曲线图之间切换。胶囊格按秒聚合成高饱和的红绿格子，曲线图同时绘制 Bottom 1%、Average 与 Top 1% 三条延迟序列。顶栏的 VBAN 列只显示 Bottom 1%，并以红绿灯标示稳定性：数值稳定时显示绿色，越界时转为高饱和红色并附上不稳定原因。

![VBAN 状态监控](./docs/assets/feature-vban-monitor.svg)

配置诊断页负责写入与验证。表单字段经归一化校验后写入 `vban.env`，由 `vban_manager.py` 渲染成 PipeWire drop-in 并重载用户级服务；诊断区同时给出本机接口、监听端口、PipeWire 节点、systemd 单元状态与路由日志尾部。

发包节奏提供与 Voicemeeter `Net Quality` 对应的五档预设。该预设决定接收缓冲深度与批次突发周期：`Optimal` 512 samples、`Fast` 1024、`Medium` 2048、`Slow` 4096、`Very Slow` 8192，界面按当前采样率折算成毫秒填入表单。单包时长受 VBAN 协议与 1408 字节以太网载荷双重约束，预设不改变该上限；选择 `Custom` 后才展开接收缓冲、最小与最大封包间隔三个原始数值输入框。

### 低开销 GPU 与引擎遥测

遥测全部走带外线程，与音频回调无共享锁。GPU 数据直接读 Linux sysfs，不调用 GPU 运行时，因此采样本身不引入驱动侧开销；显存同时读取专用显存（VRAM）与共享内存（GTT）两个计数器，在统一内存核显上，推理权重主要落在 GTT 中。

![GPU 与引擎实时遥测](./docs/assets/feature-gpu-telemetry.svg)

`GET /api/status` 返回聚合快照，`POST /api/profile?samples=N` 触发一次分段耗时剖析，给出特征提取、音高、合成器、SOLA 等阶段的占比，用于定位单块推理的瓶颈。

### 多形态运行入口

四种入口共享同一套推理实现与音色资产，区别只在宿主形态与调度方式。

![多形态运行入口](./docs/assets/feature-ecosystem.svg)

## 系统架构

![系统架构与数据流](./docs/assets/architecture.svg)

数据自左向右穿过四层：

1. **网络音频层**：远端调音台以 VBAN 双向收发，PipeWire 的 `rvc_vban_in` 与 `rvc_vban_out` 两个虚拟节点承接网络侧音频，配置由 `vban.env` 渲染为 drop-in 后生效。
2. **实时引擎层**：PortAudio 以约 20 ms 为周期回调，输入与输出各经一个环形缓冲，与独立的推理线程衔接。推理线程按块取出输入，依次完成 HuBERT 特征提取、音高提取、FAISS 近邻检索、合成器生成、SOLA 拼接与降噪混音，再写入输出环。
3. **带外遥测层**：`GpuSampler` 读取 sysfs 的占用率、显存、共享内存与核心频率；`VbanMonitor` 读取内核 UDP 计数器并做 ICMP 往返测量，按滑动窗口给出百分位统计。
4. **控制平面**：FastAPI 提供参数校验与快照聚合，`vban_manager.py` 负责网络配置的归一化与落盘，`realtime_web/dist` 作为静态资源托管。

三处工程约束值得单独说明。回调块不能取 `block_time`：PulseAudio 与 PipeWire-Pulse 的单次写入共享内存块上限为 65,472 字节，48 kHz 立体声 float32 即 8,184 帧，超出后写操作被静默拒绝并产生数字静音，故回调固定为约 20 ms。推理线程只在输入余量超过两个块时才丢弃余量，保证长期输入输出帧数相等，否则比例非整数时会持续丢帧。停流先 `stop()` 后 `close()`，避免未完成的写操作触发共享内存引用计数断言。

### REST 接口

| 方法 | 路径 | 用途 |
| :--- | :--- | :--- |
| GET | `/api/status` | 引擎与遥测聚合快照 |
| GET | `/api/models` | 可用权重与索引列表 |
| GET | `/api/devices` | 主机 API 与设备枚举，可按 `hostapi` 过滤 |
| POST | `/api/devices/reload` | 重新枚举音频设备 |
| PATCH | `/api/params` | 下发热参数或结构性参数 |
| POST | `/api/start` | 启动音频流，可携带初始参数 |
| POST | `/api/stop` | 停止音频流 |
| POST | `/api/restart` | 重建并重启音频流 |
| GET | `/api/vban` | VBAN 配置与链路快照 |
| PUT | `/api/vban` | 归一化写入配置并重载 PipeWire |
| POST | `/api/vban/diagnose` | 采集诊断信息 |
| GET | `/api/vban/monitor` | 监控窗口数据，`window` 取 10–180 秒 |
| POST | `/api/vban/monitor/reset` | 清空监控窗口 |
| POST | `/api/profile` | 按 `samples` 采样分段耗时 |

## 配置说明

### 实时引擎参数

`configs/config.json` 保存实时引擎的持久化参数。仓库内这份是随附的模板，默认指向 `kikiV1`；控制台每次保存参数都会原地重写它，因此它同时也是一次部署的运行态。缺失时使用 `DEFAULT_CONFIG` 的内置默认值，无需手写。

| 键名 | 中文名 | 生效方式 | 范围 | 默认值 |
| :--- | :--- | :--- | :--- | :--- |
| `pth_path` | 音色权重 | 结构性 | — | `assets/weights/kikiV1.pth` |
| `index_path` | 检索索引 | 结构性 | — | `assets/indices/kikiV1.index` |
| `sg_hostapi` | 主机 API | 结构性 | — | `PulseAudio` |
| `sg_wasapi_exclusive` | WASAPI 独占 | 结构性 | 布尔 | `false` |
| `sg_input_device` | 输入设备 | 结构性 | — | `rvc_vban_in.monitor` |
| `sg_output_device` | 输出设备 | 结构性 | — | `rvc_vban_out` |
| `sr_type` | 采样率来源 | 结构性 | `sr_model` / `sr_device` | `sr_model` |
| `block_time` | 块长 | 结构性 | 0.02–1.5 s | `0.28` |
| `crossfade_length` | 交叉淡化 | 结构性 | 0.01–0.15 s | `0.08` |
| `extra_time` | 上下文长度 | 结构性 | 0.05–5.0 s | `2.0` |
| `function` | 输出模式 | 热 | `vc` / `im` | `vc` |
| `pitch` | 变调 | 热 | -16–16 半音 | `0.0` |
| `formant` | 共振峰 | 热 | -2–2 | `0.0` |
| `index_rate` | 检索比率 | 热 | 0–1 | `0.0` |
| `rms_mix_rate` | 混音比率 | 热 | 0–1 | `0.5` |
| `f0method` | 音高提取 | 热 | `rmvpe` / `fcpe` / `pm` | `rmvpe` |
| `threhold` | 噪声门阈值 | 热 | -60–0 dB | `-60.0` |
| `I_noise_reduce` | 输入降噪 | 热 | 布尔 | `false` |
| `O_noise_reduce` | 输出降噪 | 热 | 布尔 | `false` |
| `silence_skip` | 启用静音休眠 | 热 | 布尔 | `true` |
| `silence_threshold` | 休眠触发阈值 | 热 | -90–-20 dBFS | `-55.0` |
| `silence_hold` | 静音保持时长 | 热 | 0.2–10.0 s | `1.5` |

`rmvpe` 精度最好，`fcpe` 更快，`pm` 最省算力。`threhold` 取 `-60` 表示关闭噪声门。

`silence_threshold` 与 `silence_hold` 需要按上游链路调整。若 Voicemeeter 已经开启数字噪声门，静音段的残留电平可能低于 `-90 dBFS`，此时把阈值调到 `-90` 可缩短入睡延迟；保持时长取 `1.2–1.5 s` 即可覆盖尾音排空。上游底噪较高时则相反，应把阈值提到 `-45` 至 `-50 dBFS`，避免把轻声的句首误判为静音。

### VBAN 网络配置

`vban.env` 由 `apply_vban_config.sh` 读取并渲染为 `~/.config/pipewire/pipewire.conf.d/99-rvc-vban.conf`。该文件携带部署地址，不随仓库分发；初次部署先复制模板再填写：

```bash
cp vban.env.example vban.env
# 编辑 vban.env 中的 VOICEMEETER_IP
./apply_vban_config.sh
```

| 键名 | 说明 | 示例 |
| :--- | :--- | :--- |
| `VOICEMEETER_IP` | 远端调音台地址 | `192.0.2.10` |
| `VBAN_LOCAL_IP` | 本机绑定地址，`0.0.0.0` 监听全部接口 | `0.0.0.0` |
| `VBAN_RECV_ALLOW_IP` | 限定来源地址，留空表示不限制 | 空 |
| `VBAN_RECV_PORT` | 接收端口 | `6980` |
| `VBAN_SEND_PORT` | 发送端口 | `6980` |
| `VBAN_RECV_STREAM` | 接收流名 | `Stream1` |
| `VBAN_SEND_STREAM` | 发送流名 | `Stream1` |
| `VBAN_SAMPLE_RATE` | 采样率 | `48000` |
| `VBAN_CHANNELS` | 通道数 | `2` |
| `VBAN_FORMAT` | 采样格式 | `S16LE` |
| `VBAN_RECV_LATENCY_MS` | 接收缓冲时长 | `20` |
| `VBAN_SEND_MIN_PTIME` | 发送最小分包时长 | `2` |
| `VBAN_SEND_MAX_PTIME` | 发送最大分包时长 | `10` |
| `PIPEWIRE_USER` | 音频栈所属系统用户 | `<audio-user>` |
| `RVC_WEB_HOST` | 控制台监听地址 | `0.0.0.0` |
| `RVC_WEB_PORT` | 控制台端口 | `8765` |
| `RVC_AUTOSTART_VC` | `1` 表示随服务开始变声 | `0` |

修改后执行 `./apply_vban_config.sh`，或直接在控制台的 VBAN 配置页提交表单，两者等价。

### 环境变量

| 变量 | 默认值 | 作用 |
| :--- | :--- | :--- |
| `RVC_WEB_HOST` | `0.0.0.0` | 控制台监听地址 |
| `RVC_WEB_PORT` | `8765` | 控制台端口 |
| `RVC_AUTOSTART_VC` | `0` | 为 `1` 时随服务开始变声 |
| `RVC_ACCESS_LOG` | `0` | 为 `1` 时输出 HTTP 访问日志 |
| `RVC_CUDA_GRAPH` | 自动探测 | 为 `0` 时禁用 HIP / CUDA Graph |
| `RVC_CUDA_GRAPH_MAX_CACHE` | `8` | Graph 缓存条目上限 |
| `HSA_OVERRIDE_GFX_VERSION` | 未设置 | 非官方支持 GPU 的架构兼容声明 |
| `PIPEWIRE_USER` | 脚本内定义 | 音频栈所属系统用户 |

访问日志默认关闭：控制台每 1.5 s 轮询 `/api/status`，同步写日志会与音频回调争用解释器锁并快速填满日志文件。

### 开机自启

Linux 下可用仓库自带的脚本安装 systemd 用户级单元：

```bash
./enable_rvc_autostart.sh                 # 安装 PipeWire 路由与实时服务
RVC_MODEL_PATH=assets/weights/example.pth \
RVC_INDEX_PATH=assets/indices/example.index \
  ./enable_rvc_autostart.sh               # 指定默认音色
./disable_rvc_autostart.sh                # 停用并移除
```

单元以音频用户身份运行，携带 `HSA_OVERRIDE_GFX_VERSION` 与 `RVC_CUDA_GRAPH=0`，失败后按 `Restart=on-failure` 重试。

### 前端二次开发

`realtime_web/` 是独立的 Vite 工程，源码在 `src/`，构建产物在 `dist/`。`dist/` 随仓库跟踪，因为服务器侧不安装 Node 工具链。

```text
realtime_web/
├── src/
│   ├── App.tsx              # 分区路由、轮询与页脚
│   ├── components/          # 侧栏、顶栏与六个面板
│   ├── components/ui/       # shadcn/ui 原语
│   ├── hooks/               # 参数、状态与主题
│   └── lib/                 # API 客户端与类型
├── index.html               # Vite 源码入口
├── dist/                    # 构建产物，随仓库提交
└── vite.config.ts           # base: "./"，/api 代理到 127.0.0.1:8765
```

```bash
cd realtime_web
pnpm install
pnpm dev      # 开发服务器，/api 反向代理到 127.0.0.1:8765
pnpm build    # tsc -b && vite build
```

若包管理器的构建脚本被环境拦截，可等价地直接调用 `./node_modules/.bin/tsc -b && node node_modules/vite/bin/vite.js build`。修改 `src/` 后必须重新构建并一并提交 `dist/`，否则服务端仍在托管旧产物。

## 参考项目

- [ContentVec](https://github.com/auspicious3000/contentvec/)
- [VITS](https://github.com/jaywalnut310/vits)
- [HIFIGAN](https://github.com/jik876/hifi-gan)
- [Gradio](https://github.com/gradio-app/gradio)
- [FFmpeg](https://github.com/FFmpeg/FFmpeg)
- [Ultimate Vocal Remover](https://github.com/Anjok07/ultimatevocalremovergui)
- [pymss-project/pymss](https://github.com/pymss-project/pymss)
- [audio-slicer](https://github.com/openvpi/audio-slicer)
- [Vocal pitch extraction: RMVPE](https://github.com/Dream-High/RMVPE)，预训练模型由 [yxlllc](https://github.com/yxlllc/RMVPE) 与 [RVC-Boss](https://github.com/RVC-Boss) 训练与验证

## 许可

本项目以 MIT 协议发布，详见 [LICENSE](./LICENSE) 与 [MIT协议暨相关引用库协议](./MIT协议暨相关引用库协议)。

## 贡献者

<a href="https://github.com/RVC-Project/Retrieval-based-Voice-Conversion-WebUI/graphs/contributors" target="_blank">
  <img src="https://contrib.rocks/image?repo=RVC-Project/Retrieval-based-Voice-Conversion-WebUI" />
</a>
