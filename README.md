# Koubo Studio Enterprise｜团队录音归档与多语气 Skill 口播写稿工作台

面向团队内部使用的**「按月份/日期折叠录音归档 + 录音转文字与会议要点总结 + 自媒体三色口播选题挖掘 + 每人独立语气 Skill 与多引擎并行出稿 + 后台统一发号管理」**工作台。

---

## 一、核心设计机制

1. **后台统一发号 · 不开放公开注册（每账户 100% 独立空白隔离）**
   - 关闭外部自助注册，仅管理员在**「团队用户管理」**后台开通的账号可登录（支持单个发号、按行批量发号、一键复制微信/飞书账号通知卡、编辑部门角色、重置密码、一键停用即刻吊销在线会话、删除账号）。
   - 所有登录成员均可在左下角点击 **「改密」** 自助修改自己的密码。
   - **严格私有隔离**：新发放的团队成员首次登录时，**录音库为空、个人语气 Skill 列表也完全为空（0 个 Skill）**——每位成员各自上传录音、上传或新建自己的 `.md / .txt` 语气 Skill，跨账号零可见、零串台。
2. **两级折叠日期归档与总库全文索引**
   - 左侧支持拖拽调宽与一键收起，按 **「月份 ▾ → 日期 ▾ → 条目（`YYYYMMDD - 标题`）」** 两级折叠归档，支持月份胶囊快跳、状态快筛（`全部 / 已出稿 / 有音频`）、就地增删改名与批量改期/删除。
   - 内置 **「总库索引」** 全宽管理台，支持跨标题、会议纪要、完整转写原文与口播选题的全文秒搜。
3. **新建稿件或上传录音 → 会议要点 → 三色多选口播选题 → 多引擎并行逐字稿**
   - **双模式新建入口（`+ 新建稿件 / 录音`）**：
     - **新建稿件（直接写 / 命题）**：无需音频，直接输入选题想法、爆款参考文案或现成草稿，选定三色定位后可一键进入语气 Skill 区生成逐字稿，或直接存为现成逐字稿按日期归档。
     - **上传录音（转文字总结）**：支持 `.m4a / .mp3 / .wav / .mp4 / .srt / .txt`（Apple Silicon Mac 优先走本地 `mlx-whisper` + `ffmpeg/afconvert` 免费转写并自动转简体；Linux 服务器可走云端 Whisper 兼容接口），自动提炼会议摘要、核心要点并按内容自动重命名标题。
   - **自媒体三色口播选题（支持多选）**：从会议要点提炼带标题、3 秒钩子、金句与切口的口播选题，按 **流量（冰川蓝框）/ 人设（梅子靛紫框）/ 变现（琥珀香槟金框）** 分色框选，支持勾选多个选题「逐题独立批量出稿」或「多题合写一篇」。
   - **双层 Skill 融合 & 多引擎并行出稿**：底层自动运行统一的自媒体传播底座（黄金 3 秒明牌短钩 + Humanizer 五层去 AI 味规范），上层叠加当前账号选中的个人语气 Skill；支持 **`300–500 字` / `1000 字以上`** 篇幅切换，以及同时勾选 **`Claude` / `Doubao Seed 2.1` / `Gemini 4`** 等多个生成引擎并行流式出稿对比。

同一服务还内置了独立 **AI 日报封面套件**，访问路径为 `/cover-kit/`。

---

## 二、本地启动

```bash
./start.sh
# 浏览器打开 http://127.0.0.1:18790
```

- 服务端仅依赖 Python 3.12 标准库即可启动。
- 在 Apple Silicon Mac 上若安装了 `mlx-whisper`、`ffmpeg`（或 `imageio-ffmpeg`）与 `opencc-python-reimplemented`（见 `requirements.txt`），可直接免费本地 GPU 转写 `.m4a / .mp3 / .wav`。

---

## 三、服务器部署

### 方式 A：Docker（推荐）

```bash
cp .env.example .env        # 填写模型网关地址、API Key、初始管理员密码
docker build -t koubo-studio-enterprise .
docker run -d --name koubo-studio \
  --env-file .env \
  -p 18790:18790 \
  -v $(pwd)/storage:/app/storage \
  koubo-studio-enterprise
```

### 方式 B：直接运行

```bash
export KOUBO_BASE_URL=... KOUBO_MODEL=... KOUBO_API_KEY=... KOUBO_INIT_ADMIN_PASSWORD=...
PORT=18790 ./start.sh
```

### 部署与运维说明

| 项目 | 说明 |
| :--- | :--- |
| 初始管理员 | 空库首次启动时自动初始化唯一管理员账号 `matisseliu`（显示名 `刘量子`），初始密码取环境变量 `KOUBO_INIT_ADMIN_PASSWORD`（未设时默认 `123456`，上线前请务必修改或登录后立即点左下角「改密」） |
| 数据与隐私隔离 | SQLite 数据库（`storage/studio_v2.db`）与各成员私有音频目录（`storage/workspaces/<workspace_id>/`）均位于 `storage/` 下，已被 `.gitignore` 排除，不会进入 Git 仓库；生产部署请挂载持久化卷并定期备份 |
| 模型与多引擎配置 | 管理员登录后点击左栏顶部齿轮图标，可配置默认主网关及 `Claude`、`Doubao Seed 2.1`、`Gemini 4` 等多引擎各自的模型 ID、独立 Base URL 与独立 API Key（普通成员不可见） |
| 语音转写 | Linux 服务器无 Apple GPU，请设置 `KOUBO_ASR_MODE=cloud_api` 并配置兼容 `/v1/audio/transcriptions` 的语音网关；直接粘贴文字或上传 `.srt / .txt` 无需语音服务 |
| 反向代理 | 写稿接口采用 SSE 流式传输，Nginx 反代请配置 `proxy_buffering off;` 并将 `proxy_read_timeout` 设为 `300s` |

---

## 四、目录结构

| 路径 | 说明 |
| :--- | :--- |
| `server/app.py` | HTTP / REST / SSE 服务端、登录鉴权、团队用户管理 API 与静态资源托管 |
| `server/db.py` | SQLite 存储层、用户与会话鉴权（PBKDF2-SHA256）、多引擎配置与工作区统计 |
| `server/skill_engine.py` | 个人语气 Skill 解析、上传、导出与「底层传播规范 + 个人语气 Skill」双层融合提示词引擎 |
| `server/asr_engine.py` | 本地 `mlx-whisper` / 云端 ASR 智能转写、会议要点总结、自动命名与三色口播选题挖掘 |
| `server/ai_linter.py` | Humanizer 去 AI 味静态硬伤检测 |
| `server/llm_client.py` | OpenAI 兼容网关与 Gemini 统一同步/流式客户端 |
| `server/seed_migration.py` | 底层传播规范初始化与按用户隔离初始化 |
| `web/` | 录音写稿工作台与团队用户管理前端（零构建原生 HTML/CSS/JS） |
| `web/cover-kit/` | AI 日报封面套件（`cover-engine.js` 可独立嵌入 Mira，详见 `web/cover-kit/INTEGRATION.md`） |
