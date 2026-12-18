# Koubo Studio｜Mira 写稿工作台（双层 Skill 融合 AI 写稿中心）

打开即用的全公司写稿工具。底层内置公司统一的基础写稿 Skill；上层每个人可以批量上传自己本地的口吻、语感、电影感等 Skill 基因。写稿时先选好选题，再挑这次要植入哪几个基因，和基础 Skill 一起生成稿子。

同一个服务里还带了 **AI 日报封面套件**，路径是 `/cover-kit/`。

---

## 一、本地启动

```bash
./start.sh
# 打开 http://127.0.0.1:18790
```

服务端只用 Python 3.12 标准库，不需要 `pip install`。在 Apple Silicon Mac 上，如果装了 `mlx-whisper`，可以免费在本地转写语音（见 `requirements.txt`）。

## 二、服务器部署（给研发）

### 方式 A：Docker（推荐）

```bash
cp .env.example .env        # 填模型网关地址、API Key、管理员口令
docker build -t koubo-studio .
docker run -d --name koubo-studio --env-file .env -p 18790:18790 -v $(pwd)/storage:/app/storage koubo-studio
```

### 方式 B：直接运行

```bash
export KOUBO_BASE_URL=... KOUBO_MODEL=... KOUBO_API_KEY=... KOUBO_ADMIN_PASSCODE=...
PORT=18790 ./start.sh
```

### 部署要点

| 项目 | 说明 |
| :--- | :--- |
| 配置 | 全部通过环境变量注入，见 `.env.example`。环境变量优先于数据库里的设置，所以轮换密钥只要改环境变量再重启服务 |
| 数据 | SQLite 数据库和上传的录音都在 `storage/` 目录，要挂卷持久化，并纳入备份。这个目录已被 `.gitignore` 排除，不会进仓库 |
| 语音转写 | Linux 服务器上没有 Apple GPU，请设 `KOUBO_ASR_MODE=cloud_api`，并配置一个兼容 `/v1/audio/transcriptions` 接口的语音服务。不配也能用：直接粘贴文字稿和上传 `.srt` / `.txt` 都不需要语音服务 |
| 字体 | 封面套件导出 PNG 是在用户浏览器里完成的，服务器不需要字体。Docker 镜像已装 `fonts-noto-cjk`，留给以后在服务端出图用 |
| 访问控制 | 当前是**免登录**设计：每个浏览器自动分配一个工作区 ID，各自的数据互相隔离。谁能打开这个网址，谁就能用公司的模型额度。只能部署在内网，或者放在公司 VPN 和网关鉴权后面，**不要直接暴露到公网** |
| 管理员口令 | 修改「原本基础 Skill」和模型配置时需要输入口令。默认口令是 `matisse888`，上线前必须用 `KOUBO_ADMIN_PASSCODE` 改掉 |
| 反向代理 | 写稿接口用 SSE 流式返回，Nginx 要加 `proxy_buffering off;`，并把 `proxy_read_timeout` 调到 300 秒左右 |

## 三、怎么用（三步）

1. **STEP 01｜喂录音**：拖入录音（`.m4a/.mp3/.wav/.srt/.txt`）或粘贴文字。系统会区分说话人，总结今天干了哪几件事，并识别出流量款、人设款、变现款三类候选选题。
2. **STEP 02｜植入 Skill 基因**：左边是公司统一的基础 Skill，一直生效。右边是基因库，可以批量导入本地的 `SKILL.md`、`.md`、`.txt`、`.json`，也可以贴一段样稿或写一句风格描述，让它炼成新基因。每次生成可以只选一个，也可以叠加多个，比如“人物口吻 + 电影感”。
3. **STEP 03｜融合出稿**：稿子边生成边显示。同一个选题可以换不同基因出多个版本，放在一起对比。出稿后自动做去 AI 味检查，发现硬伤会自动回炉重写。另外还有全屏提词器，也能生成 5 档 B-roll 分镜单。

## 四、代码结构

| 路径 | 说明 |
| :--- | :--- |
| `server/app.py` | HTTP / REST / SSE 服务端，也负责静态资源托管 |
| `server/skill_engine.py` | Skill 基因解析、炼制、导出，以及双层融合写稿 |
| `server/asr_engine.py` | 语音转写、说话人区分、当日事件总结、选题识别 |
| `server/ai_linter.py` | 去 AI 味静态检查 |
| `server/llm_client.py` | 统一调用 OpenAI 兼容网关和 Gemini，支持流式输出 |
| `server/db.py`、`server/seed_migration.py` | SQLite 存储、首次启动初始化数据、读取环境变量配置 |
| `web/` | 写稿工作台前端 |
| `web/cover-kit/` | AI 日报封面套件。`cover-engine.js` 是可以单独集成进 Mira 的封面引擎，接入方法见 `web/cover-kit/INTEGRATION.md` |
