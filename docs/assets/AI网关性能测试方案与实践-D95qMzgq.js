const n=`---
title: AI 网关性能测试方案与实践：从 Mock 服务到 QPS、延迟与 TTFT
date: 2026-09-10
summary: 一次完整的 AI 网关性能测试实践：构建可控 Mock LLM，设计非流式最大 QPS 与流式 TTFT 两套方案，接入 k6、Prometheus 和 Grafana，并通过多轮 A/B 测试得到可解释的容量结论。
tags: AI网关, 性能测试, k6, Mock LLM, TTFT, SSE, Prometheus, Grafana, PostgreSQL
cover: app-purple
readingTime: 32 分钟
featured: true
---

# AI 网关性能测试方案与实践：从 Mock 服务到 QPS、延迟与 TTFT

AI 网关的性能测试不能只看一个 QPS 数字。

非流式请求关注单位时间能完成多少次请求，以及网关增加了多少端到端延迟；流式请求更关注用户多久能看到第一个 Token、后续 Token 是否连续，以及长连接能否完整结束。这两类请求的连接生命周期和资源模型差异很大，混在同一套测试里，最后往往得到一个既不能解释容量、也不能代表体验的数字。

这篇文章记录一次完整的 AI 网关测试实践：从 Rust Mock LLM、k6 压测脚本、Prometheus/Grafana 监控，到单机与分布式尝试、All-in-One 部署、文件句柄问题、TTFT 测量偏差和三轮交叉 A/B 复测。文中的吞吐、延迟和资源数据均来自实际测试。

> 为适合公开分享，本文隐去了内网 IP、登录账号和 API Key；端口、组件关系、流量模型、网关配置方式和性能数据均保留。文中的“原站”指直接访问 Mock LLM，“网关”指经过 AI 网关后访问同一个 Mock LLM。

## 一、最终结论先行

本次最终采用单台压测机、All-in-One 网关部署和同一台 Mock 上游，得到两组核心结论。

| 场景 | 原站 | All-in-One 网关 | 网关相对变化 | 判定 |
| --- | ---: | ---: | ---: | --- |
| 非流式最大吞吐，380 VU | 27,595 QPS | **24,560 QPS** | **下降 3,034 QPS，降幅 11%** | 成功率均为 100% |
| 非流式平均延迟 | 12 ms | **14 ms** | +2 ms | 无明显变化 |
| 非流式 P95 | 16 ms | **18 ms** | +2 ms | 无明显变化 |
| 非流式 P99 | 27 ms | **30 ms** | +3 ms | 无明显变化 |
| 流式稳定负载 | 1,300 QPS | **1,300 QPS** | 0 | 稳定承载 |
| 流式 TTFT 平均配对增量中位数 | — | **+6 ms** | +6 ms | 无明显变化 |
| 流式 TTFT P95 配对增量中位数 | — | **-2 ms** | -2 ms | 无明显变化 |
| 流式 TTFT P99 配对增量中位数 | — | **-6 ms** | -6 ms | 无明显变化 |

这里的 TTFT 是 Time To First Token，即“首个 Token 响应时间”，也常被称为“首字延迟”。

本项目约定所有时间按整数展示，原站与网关的绝对偏差不超过 10 ms 时记为“无明显变化”。这是一条用于本次实验降噪的业务判定线，不是适用于所有产品的行业标准。

## 二、先把问题拆开：AI 网关到底要测什么

AI 网关处于客户端和模型供应商之间，通常还承担认证、模型映射、路由、限流、健康检查、内容处理和日志记录。一次完整测试至少需要回答四组问题。

### 1. 容量

- 非流式场景最大 QPS 是多少？
- 流式场景能稳定维持多少 QPS？
- 增加并发后 QPS 是否仍线性增长？
- 错误率、P99 或系统资源在哪一个点开始明显恶化？

### 2. 网关附加开销

- 相较直连原站，吞吐下降多少？
- 平均延迟、P50、P95、P99 分别增加多少？
- 流式 TTFT、TPOT 和完整流耗时是否发生稳定变化？

### 3. 正确性

- HTTP 状态码是否正确？
- SSE 是否收到第一个有效内容 Token？
- 是否出现 \`finish_reason\` 和 \`[DONE]\`？
- 是否存在解析错误、连接中断或 k6 dropped iterations？

### 4. 可持续运行能力

- CPU、内存、Swap、磁盘 busy、IOWait 和网络是否接近极限？
- PostgreSQL 日志写入是否在测试结束后继续积压？
- 多轮测试之间，资源基线能否恢复？

将问题拆开后，测试方案自然分成两条主线：

\`\`\`mermaid
flowchart TD
    A[AI 网关性能测试] --> B[非流式最大吞吐]
    A --> C[流式体验与容量]
    B --> B1[固定 VU，不限制 QPS]
    B --> B2[QPS 与 HTTP 延迟]
    B --> B3[原站/网关 A/B]
    C --> C1[固定到达速率]
    C --> C2[TTFT / TPOT / ITL]
    C --> C3[SSE 完整性]
    B3 --> D[结合主机与数据库资源]
    C3 --> D
\`\`\`

## 三、测试系统整体设计

### 1. 最终测试拓扑

最终测试使用一台压测机，AI 网关与 PostgreSQL 部署在同一台主机，即 All-in-One 场景。原站和网关测试都访问同一个 Mock LLM，避免真实模型状态和成本干扰。

\`\`\`mermaid
flowchart LR
    K6[单台压测机<br/>k6 / k6-sse]
    GW[AI 网关<br/>监听 20160]
    PG[(PostgreSQL<br/>网关本机 5432)]
    MOCK[Mock LLM<br/>监听 9000]
    PROM[Prometheus<br/>监听 9090]
    GRAF[Grafana<br/>监听 3000]

    K6 -->|原站路径| MOCK
    K6 -->|网关路径 + API Key| GW
    GW -->|Custom Completions| MOCK
    GW -.配置与日志.-> PG
    K6 -.Remote Write.-> PROM
    GW -.Node Exporter.-> PROM
    MOCK -.Node Exporter.-> PROM
    PROM --> GRAF
\`\`\`

两条业务链路如下：

\`\`\`text
原站路径：压测机 -> Mock LLM:9000
网关路径：压测机 -> AI 网关:20160 -> Mock LLM:9000
数据库：  AI 网关 -> 127.0.0.1:5432/aigateway
\`\`\`

### 2. 主机角色、端口与数据流

部署不是简单地把四个程序启动起来。要解释测试结果，必须先明确业务流、指标流和持久化流分别经过哪里。

| 节点角色 | 部署组件 | 监听端口 | 主要职责 | 主要流向 |
| --- | --- | ---: | --- | --- |
| 单机压测节点 | k6、k6-sse、Shell 编排脚本 | 无固定服务端口 | 构造请求、维护 VU、采集客户端指标、输出 JSON | 访问原站或网关；Remote Write 到 Prometheus |
| AI 网关节点 | AI 网关、PostgreSQL、Node Exporter | 20160、5432、9100 | 认证、模型映射、加权路由、内容策略、元数据持久化 | 转发到 Mock；写入本机 PG；暴露主机指标 |
| Mock 节点 | Rust Mock LLM、Node Exporter | 9000、9100 | 模拟非流式/流式模型响应、延迟、Token 和错误 | 接收原站或网关请求；暴露 Mock 与主机指标 |
| 监控节点 | Prometheus、Grafana | 9090、3000 | 接收 k6 Remote Write、抓取 Node Exporter、展示看板 | 查询时由 Grafana 访问 Prometheus |

三类数据流要分开理解：

\`\`\`mermaid
flowchart TB
    subgraph BF[业务流]
      C1[k6] --> G1[AI 网关]
      G1 --> M1[Mock LLM]
    end
    subgraph MF[指标流]
      C2[k6 Remote Write] --> P2[Prometheus]
      N2[Node Exporter] --> P2
      P2 --> V2[Grafana]
    end
    subgraph PF[持久化流]
      G3[AI 网关日志队列] --> DB3[(PostgreSQL)]
      DB3 --> A3[索引 / WAL / autovacuum]
    end
\`\`\`

业务流停止后，指标流通常很快回落，但持久化流可能继续运行。这正是为什么 All-in-One 测试结束后仍会看到 PostgreSQL COPY、autovacuum、磁盘 busy 和内存占用。

### 3. 用到的工具与选择理由

| 工具或组件 | 本次用途 | 选择理由 |
| --- | --- | --- |
| Rust 2024 Edition | 实现高并发 Mock LLM | 内存安全、异步生态成熟，容易生成 Linux 静态可执行文件 |
| Tokio | 异步定时器和连接调度 | 大量 SSE 长连接不能用一连接一阻塞线程的方式实现 |
| Axum 0.8 | HTTP 路由、JSON、SSE | 与 Tokio 配合直接，SSE 可以逐事件 flush |
| Serde / serde_yaml | OpenAI 请求与 YAML 配置解析 | 便于做强类型配置、校验和模型覆盖 |
| Prometheus Rust client | Mock 自身业务指标 | 暴露请求数、TTFT、Token 间隔、错误数和活跃流连接 |
| k6 | 非流式 HTTP 压测 | 支持 \`constant-vus\`、\`constant-arrival-rate\`、自定义指标和 JSON summary |
| xk6-sse | 流式 SSE 事件读取 | 能在客户端捕获第一个内容事件，而不是只等完整响应结束 |
| Shell | 单节点、分布式和交叉 A/B 编排 | 负责参数、时间对齐、文件句柄、日志、结果目录和退出码 |
| Python | 分布式结果聚合 | 对 JSON summary 做请求数、QPS、成功率和节点延迟汇总 |
| Prometheus 3.14 | 时序数据存储 | 同时接收 k6 Remote Write 和抓取 Node Exporter |
| Grafana 13.2 | 实时容量与资源看板 | 将 QPS、响应码、延迟、TTFT 和主机资源放在同一时间轴 |
| Node Exporter 1.6 | Linux 主机监控 | 提供 CPU、内存、Swap、磁盘、网络、负载和 TCP 相关指标 |
| systemd | Mock 与监控服务守护 | 后台运行、失败重启、开机自启和独立文件句柄限制 |
| Docker / Compose | Mock 的可选部署方式 | 适合快速搭环境；正式高压测试使用本机二进制减少额外变量 |

\`k6\` 和 \`k6-sse\` 被保留为两个独立二进制。普通最大 QPS 使用系统 k6；流式测试使用 k6 v1.2.2 加 \`github.com/phymbert/xk6-sse v0.1.12\` 构建的 \`k6-sse\`。这样升级或排查 SSE 扩展时，不会影响非流式基线工具。

### 4. 各组件如何部署

#### Mock LLM

Mock 在开发机交叉编译为 Linux x86_64 musl 静态二进制，再安装到 Mock 节点：

\`\`\`text
/usr/local/bin/mock-llm        程序
/etc/mock-llm/config.yaml      配置
/etc/systemd/system/mock-llm.service
\`\`\`

安装脚本完成以下动作：

1. 创建无登录权限的 \`mock-llm\` 系统用户；
2. 用 root 所有权安装二进制，避免服务账号修改程序；
3. 以 \`0640\` 安装配置文件；
4. 写入 systemd unit；
5. 执行 \`daemon-reload\` 和 \`enable --now\`。

\`\`\`bash
sudo ./deploy/install-systemd.sh
systemctl status mock-llm --no-pager
curl -fsS http://127.0.0.1:9000/health
curl -fsS http://127.0.0.1:9000/v1/models
\`\`\`

systemd 单元使用 \`Restart=on-failure\`，并启用 \`NoNewPrivileges\`、\`ProtectSystem=strict\`、\`ProtectHome=true\` 等基础加固。高并发流式测试时另外通过 drop-in 设置 \`LimitNOFILE=65535\` 或更高值。

Mock 也提供 Dockerfile 和 Compose：构建阶段使用 Rust 镜像，运行阶段切到 Debian slim 和 UID 10001 的低权限用户。这个方式适合功能验证；做极限测试时必须把容器网络、cgroup 配额和文件句柄一并记录，否则 Docker 环境与本机服务结果不可直接对比。

#### AI 网关与 PostgreSQL

AI 网关和 PG 使用离线 bundle 部署到 All-in-One 节点的 \`/home\` 目录，再把网关数据库地址改为：

\`\`\`text
127.0.0.1:5432/aigateway
\`\`\`

部署后不是立刻压测，而是按以下顺序验证：

\`\`\`text
PG 容器/服务健康
  -> 网关进程和 20160 端口正常
  -> 供应商 mock-chat 可用
  -> 实体模型 mock-chat/gpt-mock 健康
  -> 虚拟模型 mock-gpt 的 weighted 路由命中
  -> API Key 冒烟返回 HTTP 200
  -> 请求日志确实写入本机 PG，而不是旧远端 PG
\`\`\`

切换数据库后必须同时核对运行中连接、数据库活动和旧 PG 的负载。如果旧数据库仍有持续写入，说明只修改了配置文件但运行实例没有真正切换。

#### 压测节点

压测目录统一部署到：

\`\`\`text
/home/<user>/gateway-benchmark/
\`\`\`

目录包含目标配置、HTTP/SSE 脚本、单节点包装脚本、A/B 编排脚本、聚合脚本和文件句柄配置。\`config.js\` 只保存地址，不保存 API Key：

\`\`\`javascript
export const TARGETS = {
  origin: { url: 'http://<mock-host>:9000' },
  gateway: { url: 'http://<gateway-host>:20160' },
};
export const API = '/v1/chat/completions';
\`\`\`

URL 必须是普通字符串，不能把 Markdown 的 \`[http://...](http://...)\` 原样复制进 JavaScript。网关密钥在执行前通过 \`read -rsp\` 输入，并在测试后 \`unset\`。

#### Prometheus、Grafana 与 Node Exporter

Prometheus 启动参数中显式开启 Remote Write Receiver：

\`\`\`ini
ExecStart=/opt/prometheus/prometheus \\
  --config.file=/etc/prometheus/prometheus.yml \\
  --storage.tsdb.path=/var/lib/prometheus \\
  --web.enable-lifecycle \\
  --web.enable-remote-write-receiver
\`\`\`

升级脚本在替换程序前会：

- 下载并校验 SHA256；
- 用 \`promtool check config\` 校验现有配置；
- 备份 Prometheus 配置、systemd unit、Grafana 配置和 \`grafana.db\`；
- 迁移 TSDB 数据目录；
- 启动后检查 Prometheus \`/-/ready\` 和 Grafana \`/api/health\`。

Node Exporter 部署在压测、网关和 Mock 主机。Prometheus 抓取 Node Exporter，k6 则直接把测试指标写到 \`/api/v1/write\`。两类数据通过统一的测试开始时间和 \`testid\` 在 Grafana 中关联。

### 5. 为什么需要 Mock LLM

直接使用真实模型测试网关有三个问题：

- 模型推理延迟远大于网关延迟，很容易掩盖网关自身开销；
- 模型输出存在随机性，连续两轮测试不一定是同一种负载；
- 成本、配额和供应商限流会让极限 QPS 测试失真。

因此我实现了一套 OpenAI Chat Completions 兼容的 Rust Mock 服务，提供：

- 普通 JSON 和 SSE 流式响应；
- 固定、正态和分位数三种延迟模型；
- 独立配置 TTFT、Token 间隔、输出 Token 数和 TPS；
- 多模型参数覆盖；
- 429、500、503、超时和慢响应故障注入；
- RPM、TPM 限流；
- \`/health\`、\`/v1/models\` 和 \`/metrics\`；
- Linux 静态可执行文件及 systemd 后台运行。

最大吞吐和固定 TTFT 对比使用下面的确定性配置：

\`\`\`yaml
server:
  address: 0.0.0.0:9000

latency:
  type: fixed
  value: 10ms

stream:
  ttft:
    type: fixed
    value: 300ms
  token_interval:
    type: fixed
    value: 50ms
  tokens: 100

fault:
  enabled: false

provider_limit:
  rpm: 0
  tpm: 0
\`\`\`

固定延迟的意义不是模仿某一个具体模型，而是建立稳定参照物。只有上游输入足够稳定，才能判断几毫秒的差值来自网关，还是来自 Mock 自身随机波动。

### 6. Mock 服务代码如何组织

Mock 项目没有把路由、延迟、故障和指标耦合在一个文件里，而是按职责拆分：

\`\`\`text
src/
├── main.rs                 # 启动、共享状态与路由注册
├── config.rs               # YAML 解析、默认值与合法性校验
├── api/
│   ├── chat.rs             # /health、/v1/models、/metrics、非流式响应
│   └── stream.rs           # SSE 事件序列与连接生命周期
├── engine/
│   ├── generator.rs        # 模拟内容生成
│   └── latency.rs          # Tokio 异步等待
├── fault/injector.rs       # 加权错误、超时与慢响应选择
├── metrics/prometheus.rs   # Mock 业务指标注册与编码
├── model/                  # OpenAI 兼容请求/响应结构
└── rate_limit.rs           # RPM/TPM 限流
\`\`\`

\`main.rs\` 将配置、指标和限流器放入共享状态，再注册兼容接口：

\`\`\`text
GET  /health
GET  /v1/models
GET  /metrics
POST /v1/chat/completions
\`\`\`

非流式请求的处理顺序是：模型校验 → RPM/TPM 检查 → 故障选择 → 异步等待 → 生成固定 Token 数 → 返回 usage。流式请求则先等待 TTFT，随后逐 Token 发送 SSE：

\`\`\`rust
wait(first_delay).await;
yield role_chunk;

for index in 0..tokens {
    if index > 0 {
        wait(interval.sample()).await;
    }
    yield content_chunk;
}

yield finish_reason_chunk;
yield done_event;
\`\`\`

这里的 \`wait()\` 使用 \`tokio::time::sleep\`，不会阻塞工作线程。SSE 连接创建时递增 \`mock_stream_connections\`，连接释放时由 guard 自动递减，并记录完整流耗时。即使客户端提前断开，Drop guard 也能修正活跃连接数。

延迟配置使用统一的 \`sample()\` 接口：

- \`fixed\` 直接返回固定 Duration；
- \`normal\` 从正态分布采样并把负数截断为 0；
- \`percentile\` 在 P50、P95、P99 锚点之间分段插值。

配置加载阶段会验证模型不能为空、TPS 必须大于 0、P50 ≤ P95 ≤ P99、全部故障概率之和不能超过 100%。把错误挡在启动期，比压测到一半才发现配置无效更可靠。

Mock 自身暴露以下指标，用来区分“客户端看到的网关端到端表现”和“Mock 实际执行的延迟”：

| 指标 | 含义 |
| --- | --- |
| \`mock_requests_total\` | 按模型和 stream 标签统计请求数 |
| \`mock_request_duration_seconds\` | 非流式响应或完整流耗时 |
| \`mock_ttft_seconds\` | Mock 从收到请求到开始流式输出的时间 |
| \`mock_token_interval_seconds\` | Mock 实际 Token 事件间隔 |
| \`mock_generated_tokens_total\` | 模拟生成 Token 数 |
| \`mock_stream_connections\` | 当前活跃 SSE 连接 |
| \`mock_errors_total\` | 按状态码和原因统计错误 |

注意：网关端到端 TTFT 必须以压测客户端的 \`llm_ttft_ms\` 为准；Mock 的 \`mock_ttft_seconds\` 只用于确认上游调度是否符合设定，二者不能互相替代。

### 7. 网关按正常业务方式配置

测试没有绕过供应商、模型和路由层，而是让请求走完整的正常配置链路。

| 配置层 | 生效配置 |
| --- | --- |
| 网关资源 | \`LLM\`，监听端口 \`20160\` |
| 配置存储 | \`hybrid\` |
| PostgreSQL | 网关本机 \`127.0.0.1:5432/aigateway\` |
| API Key | 严格校验，密钥值不记录在文章和脚本中 |
| 供应商 | \`mock-chat\`，类型为 \`custom\` |
| 接口格式 | OpenAI \`completions\` |
| 上游地址 | \`http://<mock-host>:9000\` |
| 实体模型 | \`mock-chat/gpt-mock\`，上游参数 \`model=mock-gpt\` |
| 虚拟模型 | \`mock-gpt\` |
| 路由 | \`weighted\`，单目标权重为 1 |
| 健康检查 | 主动检查；连续失败 3 次后驱逐 30 秒 |
| Token Saver | 开启，最小长度 200 |
| Cache Aligner | 关闭 |
| Prompt Injection | 配置 BM25 语料目录 |
| 请求/响应正文记录 | 关闭完整正文记录，保留配置和元数据日志 |

实际生效的模型路径可以简化为：

\`\`\`yaml
request_model: mock-gpt
routing:
  mode: weighted
  target: mock-chat/gpt-mock
  weight: 1
provider:
  name: mock-chat
  format: completions
  base_url: http://<mock-host>:9000
upstream_model: mock-gpt
\`\`\`

这点很重要。若压测时为了方便直接指定一个特殊后门地址，得出的只是代理转发性能，不能代表正常供应商、模型和路由配置下的网关性能。

## 四、如何构造接近真实业务的数据量

### 1. 请求画像

在没有生产流量统计的前提下，我先设计了一套混合画像，覆盖短对话、多轮对话、RAG、长上下文和 Agent JSON。

| 画像 | 权重 | Prompt Token | Completion Token | 消息数 | 流式比例 |
| --- | ---: | ---: | ---: | ---: | ---: |
| \`short_chat\` | 45% | 50～500 | 32～150 | 2 | 35% |
| \`multi_turn\` | 25% | 500～2,000 | 100～400 | 6 | 70% |
| \`rag\` | 20% | 2,000～8,000 | 200～800 | 2 | 80% |
| \`long_context\` | 8% | 8,000～32,000 | 300～1,000 | 2 | 85% |
| \`agent_json\` | 2% | 500～4,000 | 100～500 | 4 | 60% |

混合画像适合做日常回归，但不适合寻找网关纯转发的最大 QPS。长文本的序列化、网络带宽和上游生成时长会同时进入结果，很难解释瓶颈。因此最终容量测试选用 \`short_chat\` 单一画像。

本轮 \`short_chat\` 的实际数据分布为：

| 项目 | 实际范围或均值 |
| --- | ---: |
| 消息组成 | 2 条，System + User |
| Prompt Token | 50～500，平均约 275 |
| Completion Token | 32～150，平均约 91 |
| 请求体 | 324～2,125 Bytes，平均约 1,224 Bytes |

### 2. 请求必须不同，但分布必须相同

如果所有请求体完全一致，网关缓存可能让结果虚高；如果原站和网关使用不同随机数据，A/B 对比又不公平。

解决办法是使用“固定随机算法 + 全局迭代编号”：相同迭代号生成相同的 Token 数和消息结构，同时在正文中加入唯一请求 ID，避免请求完全相同。

\`\`\`javascript
const random = mulberry32(iterationInTest + 0x9e3779b9);
const promptTokens = randomInt(random, 50, 500);
const completionTokens = randomInt(random, 32, 150);
const requestId = \`node-a-bench-\${iterationInTest}\`;
\`\`\`

这样既能维持确定性分布，又不会因为完全相同的请求触发缓存捷径。

### 3. Token 数只是负载建模，不是精确分词

测试脚本按英文约 4 字符一个 Token 构造文本。它的目标是稳定控制请求体量，而不是复刻某个 tokenizer 的精确输出。真正用于模型计费或上下文上限验证时，应换成目标模型的 tokenizer，并以线上流量分位数校准。

## 五、压测脚本设计

### 1. 非流式：固定 VU，取消 QPS 上限

非流式最大吞吐使用 k6 的 \`constant-vus\`：每个 VU 收到响应后立即发送下一次请求，不设置 \`RATE\`。

\`\`\`javascript
export const options = {
  discardResponseBodies: true,
  scenarios: {
    llm_traffic: {
      executor: 'constant-vus',
      vus: Number(__ENV.VUS || 380),
      duration: __ENV.DURATION || '3m',
      gracefulStop: '30s',
    },
  },
};
\`\`\`

执行方式如下，API Key 通过交互读取，不写进 Shell 历史：

\`\`\`bash
read -rsp "Gateway API Key: " API_KEY && echo
export API_KEY

PROMETHEUS_RW_URL=http://<prometheus-host>:9090/api/v1/write \\
TEST_TYPE=http \\
./run-node.sh node-a 380 gateway short_chat false 3m \\
  "$(date +%s)" gateway-max-380.json

unset API_KEY
\`\`\`

原站使用完全相同的 VU、画像、时长和随机生成规则，只把 \`gateway\` 改为 \`origin\`。

在这种模式下：

\`\`\`text
实际 QPS ≈ VU / 平均迭代耗时
\`\`\`

因此延迟只增加 1～2 ms，也可能使固定 VU 下的总 QPS 明显下降。这不是统计矛盾，而是闭环负载模型的自然结果。

### 2. 流式：固定 QPS，预留足够 VU

流式 TTFT 测试使用 \`constant-arrival-rate\`。目标是让原站和网关在相同到达速率下工作，而不是让两边各自跑到不同的极限。

\`\`\`javascript
llm_stream_traffic: {
  executor: 'constant-arrival-rate',
  rate: 1300,
  timeUnit: '1s',
  duration: '3m',
  preAllocatedVUs: 12000,
  maxVUs: 12000,
  gracefulStop: '2m',
}
\`\`\`

VU 池不能凭经验随便填。流式连接平均持续约 5.4 秒时，1,300 QPS 理论上就需要：

\`\`\`text
并发连接数 ≈ 1,300 × 5.4 ≈ 7,020
\`\`\`

再考虑 TTFT 长尾、调度波动和连接排空，配置 12,000 VU 是为了给固定到达率留出余量。

### 3. k6 原生 HTTP 请求不能测真正的 TTFT

普通 \`http.post()\` 主要提供完整响应维度的指标。要测 SSE 的首个有效 Token，需要逐事件读取响应，因此使用 \`k6/x/sse\` 构建了独立的 \`k6-sse\`。

客户端记录这些关键时刻：

\`\`\`text
startedAt     请求开始
firstTokenAt 第一个非空 delta.content 到达
lastTokenAt  最后一个内容事件到达
streamEnd    SSE 结束
\`\`\`

由此计算：

| 指标 | 中文含义 | 计算方式 |
| --- | --- | --- |
| TTFT | 首个 Token 响应时间、首字延迟 | \`firstTokenAt - startedAt\` |
| ITL | 相邻 Token 到达间隔 | 相邻内容事件的时间差 |
| TPOT | 每输出 Token 平均耗时 | 首 Token 后内容事件的平均间隔 |
| Stream Duration | 完整流耗时 | 请求开始到 SSE 连接结束 |
| Stream Success | 完整流成功率 | HTTP 200、首 Token、结束原因、\`[DONE]\` 和解析全部正常 |

Mock 中一个 content event 对应一个模拟 Token，因此可以把事件间隔直接视作模拟 TPOT。真实模型的一次事件可能包含多个 Token，此时严格来说测得的是每个输出 chunk 的间隔。

### 4. 响应码必须分别统计

最初脚本只显示“200”和“其他”，当数百万请求失败时无法判断究竟是 401、429、503 还是客户端连接错误。后来为标准 HTTP 状态码建立独立 Counter：

\`\`\`text
response_status_200
response_status_401
response_status_429
response_status_503
response_status_0
response_status_other
\`\`\`

其中 \`status=0\` 不是 HTTP 响应码，表示客户端没有收到 HTTP 响应，通常需要从连接、DNS、TLS、文件句柄或超时方向排查。

这项改动对定位一次 503 路由问题和后续连接错误非常关键。

### 5. 脚本目录如何组织

整套测试脚本按“配置、发压、编排、聚合”拆分，避免把所有逻辑塞进一个 JavaScript 文件。

\`\`\`text
benchmark/
├── config.js                    # 原站、网关和 API 路径
├── benchmark.js                 # 非流式/混合 HTTP 压测
├── stream-benchmark.js          # SSE 与 TTFT/TPOT/ITL
├── run-node.sh                  # 单节点统一入口
├── run-ttft-fixed-compare.sh    # 固定 TTFT 三轮交叉 A/B
├── distributed-run.sh           # 两节点同步编排，最终方案未使用
├── aggregate-results.py         # 分布式 JSON 结果聚合
├── k6-nofile.conf               # 登录用户文件句柄限制
└── mock-llm-nofile.conf         # systemd 服务文件句柄 drop-in
\`\`\`

分层后的调用关系如下：

\`\`\`mermaid
flowchart TD
    U[执行参数 / 环境变量] --> R[run-node.sh]
    U --> AB[run-ttft-fixed-compare.sh]
    AB --> R
    R --> H[benchmark.js]
    R --> S[stream-benchmark.js]
    H --> J[summary JSON]
    S --> J
    H --> P[Prometheus Remote Write]
    S --> P
    AB --> T[comparison.tsv]
\`\`\`

每层只负责一件事：JavaScript 负责产生流量和记录指标；Shell 负责运行环境、参数、结果目录和退出码；Python 只负责离线聚合，不参与发压。

### 6. \`benchmark.js\` 是怎么写的

脚本入口先读取环境变量，把“目标”和“负载模型”解耦：

\`\`\`javascript
const TARGET_NAME = __ENV.TARGET || 'gateway';
const BASE_URL = (__ENV.BASE_URL || TARGETS[TARGET_NAME].url).replace(/\\/$/, '');
const PROFILE_FILTER = (__ENV.PROFILE || 'mixed').toLowerCase();
const LOAD_MODE = (__ENV.MODE || 'rate').toLowerCase();
\`\`\`

\`MODE=max\` 选择 \`constant-vus\`，用于寻找最大完成速率；\`MODE=rate\` 选择 \`constant-arrival-rate\`，用于验证指定 QPS。这两个模式不能混为一谈：

\`\`\`javascript
const scenarios = LOAD_MODE === 'max'
  ? {
      llm_traffic: {
        executor: 'constant-vus',
        vus: positiveInt(__ENV.VUS, 500),
        duration: __ENV.DURATION || '3m',
      },
    }
  : {
      llm_traffic: {
        executor: 'constant-arrival-rate',
        rate: positiveInt(__ENV.RATE, 20),
        timeUnit: '1s',
        preAllocatedVUs: positiveInt(__ENV.PRE_VUS, 200),
        maxVUs: positiveInt(__ENV.MAX_VUS, 2000),
      },
    };
\`\`\`

每次迭代按画像生成 \`messages\`、\`stream\` 和 \`max_tokens\`，并打上这些标签：

\`\`\`javascript
const tags = {
  target: TARGET_NAME,
  load_node: NODE_ID,
  profile: profile.name,
  stream: String(stream),
  model: MODEL,
};
\`\`\`

标签既进入本地 summary，也通过 Remote Write 进入 Prometheus。这样一个 Grafana 看板可以按测试批次、原站/网关、压测节点、画像和模型过滤。

响应体在非流式容量测试中使用 \`discardResponseBodies: true\` 和 \`responseType: 'none'\`，减少压测机保存响应带来的内存开销。但 k6 仍会等待 HTTP 响应完成，因此 QPS 和请求延迟统计不受影响。这个优化不应复制到需要检查业务响应正文的功能测试中。

阈值同时覆盖传输成功和业务成功：

\`\`\`javascript
const thresholds = {
  http_req_failed: ['rate<0.001'],
  business_success: ['rate>0.999'],
};

if (LOAD_MODE === 'rate') {
  thresholds.dropped_iterations = ['count==0'];
}
\`\`\`

### 7. \`stream-benchmark.js\` 是怎么测 TTFT 的

流式脚本不能在 \`sse.open()\` 返回后再计算 TTFT，因为那时整个流可能已经结束。它必须在事件回调中记录第一个非空 \`delta.content\`：

\`\`\`javascript
const startedAt = Date.now();
let firstTokenAt = 0;
let previousTokenAt = 0;
let lastTokenAt = 0;
let tokenChunks = 0;

client.on('event', function (event) {
  if (event.data === '[DONE]') {
    sawDone = true;
    client.close();
    return;
  }

  const chunk = JSON.parse(event.data);
  const choice = chunk.choices && chunk.choices[0];
  const content = choice && choice.delta && choice.delta.content;
  if (typeof content !== 'string' || content.length === 0) return;

  const arrivedAt = Date.now();
  if (firstTokenAt === 0) {
    firstTokenAt = arrivedAt;
    ttftMs.add(firstTokenAt - startedAt, tags);
  } else {
    itlMs.add(arrivedAt - previousTokenAt, tags);
  }
  previousTokenAt = arrivedAt;
  lastTokenAt = arrivedAt;
  tokenChunks += 1;
});
\`\`\`

一次流式请求只有同时满足下面五项才算成功：

\`\`\`javascript
const success =
  response.status === 200 &&
  firstTokenAt > 0 &&
  sawDone &&
  sawFinishReason &&
  !streamError;
\`\`\`

这样可以防止“HTTP 200 但中途断流”被计入成功请求。脚本还分别输出 \`llm_first_token_success\`、\`llm_done_success\`、\`llm_finish_reason_success\` 和 \`llm_sse_parse_errors\`，便于判断流在哪一步不完整。

### 8. \`run-node.sh\` 如何统一一次测试

单节点包装脚本接收 8 个位置参数：

\`\`\`text
NODE_ID VUS TARGET PROFILE STREAM DURATION START_EPOCH SUMMARY_FILE
\`\`\`

它根据 \`TEST_TYPE=http|stream\` 选择 \`k6 + benchmark.js\` 或 \`k6-sse + stream-benchmark.js\`，并统一完成：

- 校验 k6 二进制和参数；
- 等待指定开始 epoch；
- 生成或读取 \`TEST_ID\`；
- 设置 Prometheus Remote Write 地址；
- 写入 \`testid\`、\`load_node\`、\`target\` 标签；
- 选择固定 VU 的最大吞吐模式；
- 导出 summary JSON；
- 将 k6 退出码返回给上层脚本。

Remote Write 的核心配置为：

\`\`\`bash
export K6_PROMETHEUS_RW_SERVER_URL="\${PROMETHEUS_RW_URL}"
export K6_PROMETHEUS_RW_TREND_STATS="p(50),p(95),p(99),max"
export K6_PROMETHEUS_RW_PUSH_INTERVAL=1s
export K6_PROMETHEUS_RW_STALE_MARKERS=true
\`\`\`

\`K6_PROMETHEUS_RW_TREND_STATS\` 决定哪些 Trend 分位数被写入 Prometheus。Grafana 若查询 P99，而这里没有配置 P99，对应面板就不会有数据。

### 9. 三轮交叉 A/B 脚本如何避免偏差

\`run-ttft-fixed-compare.sh\` 在启动时完成三项保护：检查 \`k6-sse\`、把 \`nofile\` 提升到要求值、交互读取 API Key。然后按轮次奇偶数自动切换顺序：

\`\`\`bash
for ((round = 1; round <= ROUNDS; round += 1)); do
  if (( round % 2 == 1 )); then
    first_target=origin
    second_target=gateway
  else
    first_target=gateway
    second_target=origin
  fi

  run_case "\${round}" "\${first_target}"
  cooldown
  run_case "\${round}" "\${second_target}"
done
\`\`\`

每次执行都使用独立的 test ID，例如：

\`\`\`text
ttft-fixed-<timestamp>-r1-origin
ttft-fixed-<timestamp>-r1-gateway
\`\`\`

结果目录同时保存：

\`\`\`text
round-1-origin-console.log
round-1-origin-summary.json
round-1-gateway-console.log
round-1-gateway-summary.json
...
comparison.tsv
\`\`\`

脚本最后读取六个 JSON，输出请求数、成功率、dropped iterations、TTFT 平均/P50/P95/P99 和完整流平均耗时。原始数据始终保留，报告中的取整与 10 ms 判定只发生在展示层。

### 10. 分布式脚本做了什么，为什么最终不用

\`distributed-run.sh\` 曾用于验证单台压测机是否先到极限。它按照两台节点 CPU 数以 5:2 分配 VU，并在启动前通过 SSH 读取 worker 时间，计算时钟偏移，让两台机器在相同物理时刻开始。

运行时两个后台进程分别加 \`[node-a]\`、\`[node-b]\` 前缀并实时 \`tee\` 到日志；完成后用 SCP 拉回 worker summary，再由 Python 聚合：

- 请求总数与 QPS直接求和；
- 成功率按请求数计算；
- 平均延迟按请求数加权；
- P50/P95/P99 不做错误的直接平均，而是逐节点展示较差值。

分布式方案确认了压测端扩容方法有效，但本次最终目标是比较同一台压测机访问原站与网关的差异。为了减少跨节点时钟、网络路径和样本合并变量，最终报告采用单机数据。

## 六、监控体系：不能只看 k6 结果

k6 负责客户端视角，Node Exporter、Prometheus 和 Grafana 负责服务端及主机视角。

\`\`\`mermaid
flowchart LR
    K[k6 指标] --> P[Prometheus]
    N1[压测机 Node Exporter] --> P
    N2[网关主机 Node Exporter] --> P
    N3[Mock 主机 Node Exporter] --> P
    P --> G[Grafana 容量看板]
\`\`\`

Grafana 看板重点展示：

- 实时 QPS、完成请求数、失败率和各响应码；
- VU、迭代速率、dropped iterations；
- HTTP 平均延迟、P50、P95、P99、Max；
- TTFT、TPOT、ITL、完整流耗时及 SSE 完整率；
- 各节点 CPU、内存、Swap、Load、TCP 连接；
- 磁盘 busy、IOWait、读写吞吐；
- 网卡吞吐、丢包和错误。

这里踩过一个常见坑：Grafana 面板中的变量值必须和 Prometheus 标签一致。如果把 Docker 容器名、Node Exporter instance、主机名或错误的 dashboard 变量混在一起，图表会显示“无数据”，但并不代表监控端没有采集。排查顺序应该是 Prometheus Targets、PromQL 原始标签、Grafana 数据源，最后才是面板变量。

另一个坑是测试机系统时间错误。跨主机对齐监控窗口前，要确认 chrony 的真实同步源，不要只看 \`timedatectl\` 中 NTP service 是否为 active。如果 chrony 指向 \`localhost\`，即使显示服务运行，时间也可能仍然不可信。

## 七、完整实践过程与关键转折

### 阶段 1：一上来固定 2,000 QPS，得到 97.72% 失败

第一次测试直接设置 2,000 iterations/s，运行 3 分钟：

| 指标 | 结果 |
| --- | ---: |
| 总请求数 | 360,001 |
| 实际发送速率 | 2,000 QPS |
| HTTP 成功率 | 2.27% |
| HTTP 失败率 | 97.72% |
| dropped iterations | 0 |
| 成功请求平均延迟 | 11.35 ms |
| 全部请求平均延迟 | 0.63 ms |

这个结果本身已经提示：大量失败不是“上游处理很慢”。成功请求约 11 ms，而总体平均只有 0.63 ms，说明多数请求在进入正常业务处理前就快速失败了。

正确的处理顺序不是继续加压，而是：

1. 分别对原站和网关做 1 QPS 冒烟；
2. 检查 URL 是否误写成 Markdown 链接格式；
3. 检查 API Key 是否被正确传入；
4. 展开响应码，确认是 401、503 还是 \`status=0\`；
5. 验证供应商、模型与路由权重；
6. 确认 Mock 服务和目标端口确实运行；
7. 低流量通过后再开始容量测试。

### 阶段 2：尝试两台压测机，QPS 没有成倍增加

为了排除单台压测机能力不足，曾使用两台节点做分布式压测。

| 总 VU | 节点 A | 节点 B | 聚合 QPS | 成功率 | 加权平均延迟 |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 700 | 500 VU / 24,956 QPS | 200 VU / 12,847 QPS | **37,803 QPS** | 100% | 16 ms |
| 900 | 643 VU / 24,874 QPS | 257 VU / 13,492 QPS | **38,366 QPS** | 100% | 21 ms |

VU 增加 29%，聚合 QPS 只增加约 1.5%，而延迟从约 16 ms 上升到约 21 ms。节点 A 几乎固定在 24.9K QPS，新增压力主要变成了排队和延迟。

这说明“增加压测节点”只会扩大客户端发压能力，不会让共享的网关和上游容量自动翻倍。分布式压测适合确认压测端不是瓶颈，但原站与网关 A/B 最终仍应使用尽可能简单且一致的压测拓扑。因此后续收敛到单台压测机。

还有一个统计原则：两个节点的请求数和 QPS可以相加，平均延迟可以按请求数加权；P95、P99 不能直接求平均，应保留各节点分位数或合并原始样本。

### 阶段 3：切换到 All-in-One 网关部署

随后将网关和 PostgreSQL 部署到同一台主机，形成更接近交付形态的 All-in-One 场景。使用 380 VU、\`short_chat\`、非流式请求运行 3 分钟。

| 指标 | 原站 | 网关 + 远端 PG | 网关 + 本地 PG |
| --- | ---: | ---: | ---: |
| QPS | **27,595** | 25,151 | **24,560** |
| 完成请求数 | 4,967,400 | 4,527,765 | 4,421,219 |
| HTTP 200 | 100% | 100% | 100% |
| 平均延迟 | 12 ms | 13 ms | 14 ms |
| P95 | 16 ms | 18 ms | 18 ms |
| P99 | 27 ms | 30 ms | 30 ms |

All-in-One 相较远端 PG 的 QPS 再下降约 2%，相较原站下降 11%。按本项目 10 ms 判定线，非流式延迟没有可识别变化，但 QPS 损耗是真实存在的。

资源侧观察到：

| All-in-One 主机指标 | 实测值 |
| --- | ---: |
| CPU 平均 / 峰值 | 72% / 93% |
| 内存测试结束 / 后续峰值 | 55% / 63% |
| 磁盘 busy 平均 / 峰值 | 38% / 74% |
| IOWait 平均 / 峰值 | 1% / 2% |
| Load1 平均 / 峰值 | 5 / 9 |

测试后 \`agentgateway\` RSS 一度约 15 GiB，本地 PG 容器约 4.7～4.8 GiB；Swap 约占用 179 MiB，但没有明显换页风暴。数据库仍持续执行请求日志 COPY 和 autovacuum，说明测试结束并不等于系统立即恢复基线。

关闭完整请求、响应正文记录后，网关仍会保存元数据日志。因此本文的结果代表“正文记录关闭、元数据记录保留”的配置，不代表完全无日志的纯转发性能。

### 阶段 4：流式测试只有约 40 QPS

第一次流式测试看到约 40 QPS，容易误以为网关只能承载 40 QPS。实际原因是流式请求持续约 5 秒，而 VU 数只有约 200：

\`\`\`text
QPS ≈ 并发 VU / 单条流平均持续时间
QPS ≈ 200 / 5 ≈ 40
\`\`\`

这不是服务端限流，而是客户端闭环并发模型的上限。若目标是固定 2,000 QPS，平均流持续 5 秒，理论并发就接近 10,000，实际还要给长尾留余量。

流式测试不能照搬非流式的 VU 参数，也不能只看 k6 最终摘要中的 \`http_reqs/s\`。固定到达率测试在停止加压后还会等待已建立的 SSE 流排空，若用“总请求数除以包含排空时间的总运行时长”，显示值自然低于设定速率。容量判断应同时看加压窗口、请求总数、dropped iterations 和活跃 VU。

### 阶段 5：VU 起到约 4,000 后上不去

扩大 VU 池后，又遇到连接数约 4,000 附近无法继续增长。最终需要同时检查：

- Shell 的 soft/hard \`nofile\`；
- systemd 服务的 \`LimitNOFILE\`；
- k6 进程实际限制，而不是只看登录 Shell；
- 源端口和 TIME_WAIT；
- 网关、Mock 和压测机三端的文件句柄；
- k6 的 \`status=0\` 与连接错误日志。

测试脚本增加了启动前检查：

\`\`\`bash
REQUIRED_NOFILE=65535
ulimit -n "\${REQUIRED_NOFILE}" || exit 1
echo "soft=$(ulimit -Sn) hard=$(ulimit -Hn)"
\`\`\`

Linux 服务同时设置：

\`\`\`ini
[Service]
LimitNOFILE=1048576
\`\`\`

修改后必须重启服务，并从 \`/proc/<pid>/limits\` 验证运行中进程是否真正生效。只修改 \`/etc/security/limits.conf\`，对已经由 systemd 启动的进程通常没有作用。

### 阶段 6：找到 1,300 QPS 的流式容量点

文件句柄和 VU 池满足要求后，对网关执行 1,000、1,200、1,300 QPS 三档固定到达率测试，每档 3 分钟。

| 指标 | 1,000 QPS | 1,200 QPS | 1,300 QPS |
| --- | ---: | ---: | ---: |
| 请求数 | 180,001 | 216,001 | 234,001 |
| HTTP 200 / SSE 完整率 | 100% | 100% | 100% |
| dropped iterations | 0 | 0 | 0 |
| TTFT 平均 | 433 ms | 459 ms | **477 ms** |
| TTFT P50 | 355 ms | 386 ms | **403 ms** |
| TTFT P95 | 937 ms | 990 ms | **1,027 ms** |
| TTFT P99 | 1,626 ms | 1,677 ms | **1,748 ms** |
| 完整流平均耗时 | 5,134 ms | 5,246 ms | **5,430 ms** |
| 最大活跃 VU | 5,878 | 7,338 | **10,015** |
| 网关 CPU 峰值 | 77% | 81% | **87%** |

团队约定使用 CPU 约 85% 时的性能结果作为有效容量，因此 1,300 QPS 被确定为当前 All-in-One 配置的稳定流式容量点。此处的“稳定”表示本轮 3 分钟测试无 dropped iteration、业务流完整、错误率满足阈值，并不等价于已经完成数小时耐久性验证。

### 阶段 7：为什么经过网关反而更快

一次原站/网关对比中，网关的 TTFT 平均值和 P50～P95 比原站略低，P99 又略高。如果只取一轮结果，可能得出“网关让请求更快”的错误结论。

网关不会消除 Mock 设定的等待时间。出现少量负增量，通常来自：

- Mock 使用随机 TTFT 分布，两轮样本并不完全相同；
- 原站和网关不是同时请求，机器负载背景不同；
- 连接复用、SSE 调度和事件循环存在随机波动；
- 单个 Max 极值对平均值和视觉判断产生干扰。

为消除这些变量，最终采取两个修正：

1. 将 Mock TTFT 固定为 300 ms、Token 间隔固定为 50 ms；
2. 做三轮交叉测试，顺序为“原站→网关、网关→原站、原站→网关”，轮间冷却 30 秒。

## 八、最终两套测试方案

### 方案 A：非流式最大 QPS 与延迟

#### 测试目标

在相同并发和请求画像下，比较直连原站与经过 All-in-One 网关的最大完成速率，计算网关吞吐损耗和附加延迟。

#### 固定条件

| 项目 | 配置 |
| --- | --- |
| 压测模型 | \`constant-vus\` |
| VU | 380 |
| 时长 | 3 分钟 |
| Profile | \`short_chat\` |
| \`stream\` | \`false\` |
| Mock 延迟 | 固定 10 ms |
| Mock 限流与故障 | 关闭 |
| 网关路由 | \`mock-gpt\` → \`mock-chat/gpt-mock\`，权重 1 |
| 网关日志 | 关闭请求/响应正文，保留元数据 |

#### 通过条件

- HTTP 200 成功率不低于 99.9%；
- dropped iterations 为 0；
- 请求画像分布一致；
- 原站与网关分别独立执行；
- 压测机没有先达到资源极限；
- 同时记录 QPS、平均延迟、P50、P95、P99、Max 和主机资源。

#### 最终结果

| 指标 | 原站 | All-in-One 网关 | 变化 |
| --- | ---: | ---: | ---: |
| QPS | **27,595** | **24,560** | **-11%** |
| 请求数 | 4,967,400 | 4,421,219 | -546,181 |
| 成功率 | 100% | 100% | 无变化 |
| 平均延迟 | 12 ms | 14 ms | +2 ms |
| P50 | 11 ms | 13 ms | +2 ms |
| P90 | 14 ms | 16 ms | +2 ms |
| P95 | 16 ms | 18 ms | +2 ms |
| P99 | 27 ms | 30 ms | +3 ms |
| Max | 223 ms | 216 ms | -7 ms |

结论：All-in-One 网关在 380 VU 下达到 24,560 QPS，成功率 100%；相较原站 QPS 下降 11%。按 10 ms 判定线，非流式延迟无明显变化。

### 方案 B：流式 TTFT 与稳定承载能力

#### 测试目标

在固定流式到达速率下，验证 SSE 完整性并比较原站和网关的 TTFT；使用交叉轮次降低执行顺序和机器状态造成的偏差。

#### 固定条件

| 项目 | 配置 |
| --- | --- |
| 压测工具 | \`k6-sse v1.2.2\` + \`xk6-sse v0.1.12\` |
| 压测模型 | \`constant-arrival-rate\` |
| 固定负载 | 1,300 QPS |
| VU 池 | 12,000 |
| 单轮时长 | 3 分钟 |
| 测试轮次 | 3 轮，每轮原站和网关各一次 |
| 执行顺序 | O→G、G→O、O→G |
| 冷却时间 | 30 秒 |
| Mock TTFT | 固定 300 ms |
| Mock Token 间隔 | 固定 50 ms |
| 故障与限流 | 关闭 |

执行脚本的核心命令如下：

\`\`\`bash
read -rsp "Gateway API Key: " API_KEY && echo
export API_KEY

RATE=1300 \\
VUS=12000 \\
DURATION=3m \\
ROUNDS=3 \\
COOLDOWN=30 \\
PROMETHEUS_RW_URL=http://<prometheus-host>:9090/api/v1/write \\
./run-ttft-fixed-compare.sh

unset API_KEY
\`\`\`

#### 三轮原始数据

| 轮次 | 目标 | 请求数 | 成功请求 | TTFT 平均 | P50 | P95 | P99 |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 原站 | 234,001 | 234,001 | 372 ms | 341 ms | 610 ms | 698 ms |
| 1 | 网关 | 234,003 | 233,973 | 396 ms | 347 ms | 640 ms | 771 ms |
| 2 | 网关 | 234,001 | 234,001 | 384 ms | 347 ms | 628 ms | 712 ms |
| 2 | 原站 | 234,002 | 234,002 | 378 ms | 344 ms | 630 ms | 723 ms |
| 3 | 原站 | 234,001 | 234,001 | 375 ms | 344 ms | 618 ms | 704 ms |
| 3 | 网关 | 234,001 | 234,001 | 377 ms | 344 ms | 613 ms | 698 ms |

第一轮网关出现 30 次 \`status=0\`，其余 1,403,979 次请求成功；所有轮次 dropped iterations 均为 0。30 次异常占六次测试总量约 0.002%，按整数展示整体成功率为 100%，但原始异常数量仍应保留，不能因为四舍五入而删除。

#### 配对差值

| 指标 | 第 1 轮网关增量 | 第 2 轮网关增量 | 第 3 轮网关增量 | 差值中位数 | 判定 |
| --- | ---: | ---: | ---: | ---: | --- |
| TTFT 平均 | +24 ms | +6 ms | +2 ms | **+6 ms** | 无明显变化 |
| TTFT P50 | +6 ms | +3 ms | 0 ms | **+3 ms** | 无明显变化 |
| TTFT P90 | +36 ms | +4 ms | +3 ms | **+4 ms** | 无明显变化 |
| TTFT P95 | +30 ms | -2 ms | -5 ms | **-2 ms** | 无明显变化 |
| TTFT P99 | +73 ms | -11 ms | -6 ms | **-6 ms** | 无明显变化 |

第一轮出现的较大正增量没有在第二、第三轮复现，因此不应把它当作稳定的网关开销。以三轮配对差值中位数为主口径，网关在 1,300 QPS 下未产生可识别的稳定 TTFT 增量。

## 九、怎样判断“达到极限”

“测试跑完了”不等于“找到极限”。建议同时满足以下判据，才把某一档定义为容量边界：

| 维度 | 建议判据 |
| --- | --- |
| 吞吐 | 增加 10%～20% VU 后，QPS 增长低于 3%～5% |
| 错误 | HTTP/SSE 成功率低于目标，或 \`status=0\`、429、5xx 持续出现 |
| 调度 | \`dropped_iterations > 0\`，说明压测端无法维持设定到达率 |
| 延迟 | P95/P99 出现明显拐点，而非线性小幅变化 |
| CPU | 达到团队约定安全水位；本次使用约 85% 口径 |
| 内存 | 测试后不能回落，或多轮基线持续抬升 |
| 磁盘 | busy/IOWait 长时间饱和，日志队列不能排空 |
| 压测端 | 压测机 CPU、端口、句柄或网络不能先于被测系统耗尽 |

本次非流式 24,560 QPS 是 380 VU、3 分钟下的实测短时吞吐；因为网关 CPU 峰值已达 93%，它很接近当前配置的高压区，但若要宣称“绝对极限”，仍应补充 300、350、380、420、460 VU 的阶梯曲线和更长时间稳态测试。

流式场景则有更明确的容量口径：1,300 QPS 时网关 CPU 峰值约 87%，压测机 CPU 峰值也接近 88%，符合本次 CPU 约 85% 的取值规则，因此将 1,300 QPS 定义为当前稳定有效容量，不再继续用更高数字作为对外性能值。

## 十、All-in-One 场景不能忽略测试后的尾巴

请求转发停止后，系统内部工作可能还没有结束。尤其当网关把请求元数据异步批量写入 PostgreSQL 时，会出现：

- 网关内存继续保持高位；
- PostgreSQL 继续执行 COPY；
- autovacuum 在大表上运行；
- 页缓存和磁盘 busy 延迟回落；
- 下一轮测试起点与上一轮不同。

本次本地库中 \`request_logs\` 表及索引合计一度约 26 GB。即使关闭请求与响应正文，一轮 442 万请求仍可能产生同量级的元数据记录。

因此每轮测试前后都要验证：

\`\`\`text
1. agentgateway RSS 是否回到稳定基线
2. MemAvailable 是否停止持续下降
3. PostgreSQL 是否仍有长时间 COPY request_logs
4. autovacuum 是否结束或进入稳定状态
5. 磁盘 busy 和 IOWait 是否回落
6. Swap in/out 是否接近 0
7. 下一轮开始时各节点资源是否与上一轮一致
\`\`\`

如果这些条件不满足，就应等待积压排空或重启相关服务后再测。否则后一轮可能因为继承了前一轮的内存、缓存和写盘压力而失真。

## 十一、最容易误判的十个点

1. **把固定 QPS 当成最大 QPS。** \`constant-arrival-rate\` 只能证明服务是否承载设定速率；探索极限应使用阶梯 RATE 或固定 VU 最大吞吐。
2. **认为设置了 2,000 QPS 就实际成功了 2,000 QPS。** 发送速率、成功 QPS 和 dropped iterations 是三件不同的事。
3. **只统计 200 与非 200。** 必须把 401、429、503、\`status=0\` 分开，否则无法定位失败层级。
4. **把普通 HTTP 完整响应时间当 TTFT。** TTFT 必须在客户端逐个读取 SSE 事件。
5. **流式测试沿用非流式 VU。** VU 需求大致等于目标 QPS 乘以完整流时长。
6. **把 k6 排空时间算入固定速率窗口。** 应结合有效加压时长和实际请求数解释 QPS。
7. **把两个节点的 P99 直接平均。** 分位数不可直接平均，应合并样本或分别展示。
8. **看到网关比原站快就立即下结论。** 先固定 Mock 延迟，再做交叉多轮 A/B。
9. **只看 CPU，不看日志与数据库。** All-in-One 场景的磁盘、页缓存和异步日志可能决定长期稳定性。
10. **只修改当前 Shell 的 \`ulimit\`。** systemd 服务和实际进程限制必须单独验证。

## 十二、一套可复用的执行流程

\`\`\`mermaid
flowchart TD
    A[确定线上流量画像] --> B[部署确定性 Mock]
    B --> C[配置正常供应商/模型/路由]
    C --> D[原站与网关 1 QPS 冒烟]
    D --> E{响应码和完整性通过?}
    E -->|否| F[修复认证/路由/服务/句柄]
    F --> D
    E -->|是| G[非流式 VU 阶梯]
    G --> H[确定最大吞吐候选点]
    H --> I[流式 RATE 阶梯]
    I --> J[固定 TTFT 三轮交叉 A/B]
    J --> K[核对 CPU/内存/磁盘/Swap/网络]
    K --> L[等待日志与资源恢复]
    L --> M[输出容量、体验和风险结论]
\`\`\`

执行时建议保留以下产物：

- 每轮 k6 控制台日志；
- \`--summary-export\` JSON；
- test ID、开始时间、结束时间和目标标签；
- Prometheus 中对应窗口的客户端和主机指标；
- 网关供应商、模型、路由与日志开关快照；
- Mock 配置文件及版本；
- 压测脚本 Git 提交号；
- 操作系统、k6、k6-sse 和网关版本；
- 所有异常响应码及错误样本。

## 十三、最终性能结论

在本次硬件、All-in-One 部署、\`short_chat\` 流量和正常供应商/模型/加权路由配置下：

- 非流式 380 VU 实测原站 27,595 QPS、网关 24,560 QPS，网关吞吐损耗为 11%，两端成功率均为 100%；
- 非流式平均、P50、P90、P95 和 P99 延迟增量为 2～3 ms，按本次 10 ms 判定线视为无明显变化；
- 流式稳定容量为 1,300 QPS，容量档 HTTP 和 SSE 完整率按整数展示为 100%，无 dropped iterations；
- 三轮固定 TTFT 交叉 A/B 中，网关平均 TTFT 的配对增量中位数为 6 ms，P50、P90、P95、P99 的稳定差值均未超过 10 ms；
- 按测试约定，网关相较原站没有产生可识别的稳定首字延迟增量；
- All-in-One 场景的 CPU、日志写入、页缓存和测试后内存回收必须继续纳入长期稳定性评估，短时容量不能直接等同于持续安全容量。

更重要的收获不是某个数字，而是一套可解释的测量方式：先控制上游变量，再让原站和网关承受完全相同的流量；把非流式吞吐与流式体验拆开；既看客户端结果，也看服务端资源；任何反直觉结果都通过固定延迟、多轮交叉和原始错误码复核。只有这样，AI 网关的性能结论才经得起复测。
`;export{n as default};
