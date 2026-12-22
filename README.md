# Koubo Studio｜录音归档与多语气 Skill 写稿工作台

面向团队日常使用的**「左侧按日期排列录音归档 + 录音转文字 + 客观总结与自动重命名标题 + 多人多语气 Skill 生成逐字稿」**工作台。

核心机制分为两层：
1. **客观事实层（同一段录音完全一致）**：上传录音（或粘贴文字）→ 自动转化为文字 → 客观总结内容并提炼核心要点 → **AI 根据录音内容自动重命名标题**，按日期归档在最左侧列表。
2. **多语气出稿层（同一段录音可选不同语气 Skill 生成不同稿子）**：
   - **统一底层（所有人共用）**：系统底层内置同一套符合自媒体传播规律的基础写稿 Skill（黄金前 3 秒明牌抓人 + 五层去 AI 味规范 + 口播节奏控场）。
   - **个人语气 Skill（按名字登录各自独立，默认空白）**：输入名字登录各自独立账号——不同的人登录进去，录音列表与个人语气 Skill 列表一律是干净空的（自己上传录音、自己上传或新建自己的语气 Skill，绝不预塞虚构人设卡）；`刘量子` 登录时自动内置《刘量子 · 原声口播语气》。同一段录音的客观总结不变，可在自己账号下切换不同语气 Skill 生成多版不同逐字稿并排对比。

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

## 三、怎么用（五框串联工作流）

1. **框 01｜上传录音**：首屏直接拖入单段或多段录音（`.m4a / .mp3 / .wav / .mp4 / .srt / .txt`）。
2. **框 02｜转化为文字**：录音自动转成文字（也可直接粘贴现有文字或手动改错字），并自动流转到下一框。
3. **框 03｜总结与提炼要点**：自动输出大白话总结与提炼出的核心要点，勾选本次要写进稿子的 1 条或多条要点（也可手动补充）。
4. **框 04｜内置自己的 Skill**：每个人可上传本地 `SKILL.md / .md / .txt` 或贴入样稿/写规则保存为自己的默认内置 Skill（浏览器自动记住，下次打开默认启用），生成时自动叠加公司底层去 AI 味规范。
5. **框 05｜成片逐字稿**：一键流式输出干净、可直接照着念的逐字稿，支持一句话微调、一键复制、下载 `.txt` 和全屏提词器。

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
