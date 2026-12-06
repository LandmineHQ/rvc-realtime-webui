# AGENTS

本文件面向在本仓库中执行自动化修改的开发者与代码代理，说明项目边界、目录职责、版本约束与必须遵守的工程约束。所有路径均为仓库相对路径，命令默认在仓库根目录执行。

## 1. 项目定位

本仓库是检索式语音转换（Retrieval-based Voice Conversion, RVC）的完整实现，覆盖训练、离线推理与实时变声三条链路。对外提供四种运行形态：

| 形态 | 入口 | 默认端口 | 说明 |
| --- | --- | --- | --- |
| 无头实时推理控制台 | `realtime_server.py` + `realtime_web/` | `8765` | FastAPI 提供 REST 接口与静态 SPA，面向服务器常驻运行 |
| 训练与离线推理界面 | `webui.py` | `7865` | Gradio 界面，含数据处理、训练、特征索引、批量转换、人声分离 |
| 离线命令行 | `infer/cli.py` | — | 单文件转换与说话人枚举，适合脚本化调用 |
| 桌面实时窗口 / VST 插件 | `realtime_gui.py`、`RVCRealtimeVST/` | — | 桌面 GUI 与独立 CMake + iPlug2 的 VST2/VST3 工程 |

实时链路是本仓库相对上游差异最大的部分：音频经 VBAN（UDP `6980`）进出，由 PipeWire 虚拟节点承接，PortAudio 回调与推理线程通过环形缓冲解耦，控制平面与遥测通道完全带外。

## 2. 目录结构速查

| 路径 | 职责 |
| --- | --- |
| `realtime_server.py` | 实时引擎、REST API、静态文件服务、进程入口 |
| `telemetry.py` | `GpuSampler`（sysfs DRM 采样）与 `VbanMonitor`（RTT、丢包、滑动窗口统计） |
| `vban_manager.py` | `vban.env` 解析与校验、PipeWire drop-in 渲染、诊断采集 |
| `realtime_web/` | React 控制台；`src/` 为源码，`dist/` 为构建产物且随仓库跟踪 |
| `infer/` | 推理核心：`rtrvc.py` 实时管线、`vc/` 合成器与 Hubert、`rmvpe.py`/`fcpe.py` 音高、`cli.py` 命令行 |
| `configs/` | `config.json` 为本地运行态参数；`config.py` 为设备与精度选择；`v1/`、`v2/` 为训练配置模板 |
| `tools/` | `cuda_graph.py`、`torchgate/` 降噪、`file_io.py`、`pymss*` 人声分离、`multispeaker.py` |
| `train/` | 预处理、特征提取、训练、索引构建 |
| `i18n/` | Gradio 界面的多语言资源 |
| `assets/` | 底模与用户音色；`weights/`、`indices/`、`hubert_base/`、`rmvpe/`、`pretrained*/` 均不入库 |
| `docs/` | 多语言文档与 `assets/` 下的示意图 |
| `RVCRealtimeVST/` | 独立插件工程，自带 `README.md` 与 `scripts/` |
| `apply_vban_config.sh` | 依据 `vban.env` 生成 PipeWire 配置并重载 |
| `vban.env.example` | `vban.env` 的模板，入库；实际 `vban.env` 含部署地址，不入库 |
| `enable_rvc_autostart.sh` / `disable_rvc_autostart.sh` | 安装或移除 systemd 用户级单元 |
| `run_rvc_rocm.sh` | 以音频用户身份、携带 ROCm 兼容变量启动 Python |

`configs/`、`i18n/`、`infer/`、`tools/`、`train/` 均为不含 `__init__.py` 的 PEP 420 隐式命名空间包。包发现必须启用 `namespaces`，否则可编辑安装不会收录这些目录。

## 3. 技术栈与版本边界

- Python `>=3.12,<3.13`。`pyproject.toml` 固定 `[tool.uv] managed = false`，`uv run` 只负责发现并使用仓库内的 `.venv`，不参与解析或安装。严禁在已配置 GPU 或 ROCm 的环境中执行 `uv sync`：`torchfcpe` 与 `local-attention` 硬依赖 `torch`，同步会用 PyPI 通用轮子覆盖硬件专用版本。
- PyTorch 版本按硬件分档：CUDA 与 ROCm 使用 `2.7.1`，CPU 与 Windows DirectML 使用 `2.4.1`；分别对应 `cu118`、`cu128`、`rocm`、`cpu` 四个可选依赖组。
- Web 依赖受上限约束：`fastapi<0.100`、`pydantic<2`、`uvicorn<0.23`、`starlette<0.28`、`gradio<3.15`。升级这些上限会同时影响 Gradio 与实时服务的路由行为。
- 数值栈固定 `numpy<2`、`scipy<2`、`librosa<0.11`、`transformers<4.50`、`faiss-cpu<2`。
- 前端为 React 18 + TypeScript 5.7 + Vite 6 + Tailwind CSS 3 + shadcn/ui（Radix UI）。`vite.config.ts` 的 `base: "./"` 与 `outDir: "dist"` 是静态托管的前提。
- 音频与网络依赖 PortAudio（经 `sounddevice`）、Linux 下的 PipeWire 与 `pipewire-pulse`、以及 VBAN 的 UDP `6980`。

## 4. 常用命令

新建环境并安装依赖，按硬件选择后端：

```bash
uv venv --python 3.12
uv pip install --torch-backend=cu128 -e ".[cu128]"
uv pip install --torch-backend=cu118 -e ".[cu118]"
uv pip install --torch-backend=rocm6.3 -e ".[rocm]"
uv pip install --torch-backend=cpu -e ".[cpu]"
```

在已就绪的环境中仅挂载入口脚本时，跳过依赖解析与构建隔离：

```bash
uv pip install --python .venv/bin/python --no-deps --no-build-isolation -e .
```

运行与自检：

```bash
uv run start                      # 实时控制台，默认 0.0.0.0:8765
uv run start --host 127.0.0.1 --port 9000 --autostart-vc
uv run python webui.py --noautoopen
uv run rvc-cli --help
curl -sS http://127.0.0.1:8765/api/status
curl -sS "http://127.0.0.1:8765/api/vban/monitor?window=60"
```

前端构建在 `realtime_web/` 内执行：

```bash
pnpm install
pnpm dev        # 开发服务器，/api 反向代理到 127.0.0.1:8765
pnpm build      # tsc -b && vite build，输出到 realtime_web/dist/
```

若环境拦截包管理器的构建脚本，改用等价的直接调用：`./node_modules/.bin/tsc -b && node node_modules/vite/bin/vite.js build`。

## 5. 架构约束与常见陷阱

**音频回调必须与推理块解耦。** PipeWire-Pulse 的共享内存块上限为 65,472 字节，48 kHz 立体声 float32 即 8,184 帧。若把 `block_time` 直接作为 PortAudio 的 `blocksize`（`0.28 s` 时为 13,440 帧、107,520 字节），写操作会被静默拒绝并产生数字静音，且不留任何错误日志。回调块固定为约 20 ms（`io_block_frame`，48 kHz 立体声为 960 帧、7,680 字节），输入与输出各自经 `_AudioRing` 与独立的推理线程衔接。

**样本守恒。** 推理线程只在 `available >= block_frame * 2` 时丢弃余量，保证长期输入输出帧数相等。直接按 `block_frame` 截断会在比例非整数时持续丢帧，表现为 `output_underruns` 单调增长。

**停流顺序。** 先 `stream.stop()` 再 `stream.close()`。使用 `abort()` 会在未完成的 `pa_stream_begin_write` 上触发 `pa_memblock` 引用计数断言并导致进程崩溃。

**热路径不写日志。** 音频回调与高频轮询路径禁止同步日志输出。`uvicorn` 访问日志默认由 `RVC_ACCESS_LOG=0` 关闭，因为控制台每 1.5 s 轮询 `/api/status` 会与音频回调争用 GIL 并写满日志文件。退出路径由 `BoundedServer` 施加 3 s 硬上限，避免长连接阻塞重启。

**参数分层。** `HOT_KEYS`（`threhold`、`pitch`、`formant`、`index_rate`、`rms_mix_rate`、`f0method`、`I_noise_reduce`、`O_noise_reduce`、`function`、`silence_skip`、`silence_threshold`、`silence_hold`）通过 `PATCH /api/params` 即时生效。`STRUCTURAL_KEYS`（`pth_path`、`index_path`、`sg_hostapi`、`sg_wasapi_exclusive`、`sg_input_device`、`sg_output_device`、`sr_type`、`block_time`、`crossfade_length`、`extra_time`）会重建缓冲并重启音频流。新增参数时必须明确归入其中一组，两组之外的键不会被持久化。

**`configs/config.py` 在导入期解析 `sys.argv`。** 该模块在导入与构造时调用 `argparse.parse_args()` 并拒绝未知参数。任何新入口必须先用 `argparse` 解析自身参数，再把 `sys.argv` 重置为 `[sys.argv[0]]`，`realtime_server.py` 与 `infer/cli.py` 均已采用该模式。

**前端产物与源码入口不可混淆。** `realtime_web/dist/` 随仓库跟踪，因为服务端不安装 Node 工具链；`realtime_web/index.html` 是 Vite 的源码入口，与 `dist/index.html` 是两个文件，后者不可替代前者。修改 `src/` 后必须重新构建并一并提交 `dist/`。

**ROCm 与核显调优。** 非官方支持的 GPU 或 APU 需要 `HSA_OVERRIDE_GFX_VERSION`（RDNA3 APU 取 `11.0.2`）。ROCm 下设置 `RVC_CUDA_GRAPH=0`；HIP Graph 对该模型无效，`torch.compile` 需要本机编译器。显存遥测同时读取 `mem_info_vram_*` 与 `mem_info_gtt_*`，在统一内存核显上推理权重主要分配于 GTT，两者并行采样以兼顾独显与核显。

**Git 卫生。** `configs/config.json` 以模板形式入库（默认指向 `kikiV1`），但控制台每次保存参数都会原地重写它，因此本地调参后不得把该文件带进业务提交；`vban.env` 含部署相关的地址信息，从 `vban.env.example` 复制而来且始终不入库；`assets/` 与 `.venv/` 体积巨大，`*.egg-info/` 为构建残留，均不应进入提交。提交前端变更时，`src/` 与 `dist/` 必须同时更新。
