# PRODUCT.md — Koubo Studio Enterprise（团队录音归档与多语气 Skill 口播写稿工作台）

- **Repository**: `https://github.com/lipaliu/koubo-studio-enterprise`
- **Visual System (`lipa-ui`)**:
  - Primary Action Blue `#0071E3` · Tone Skill Indigo `#5E5CE6` / `#F3F2FC` · Keypoint & Monetize Amber `#FF9500` / `#D97706`
  - Surfaces `#F5F5F7` canvas × `#FFFFFF` solid sheets · Ink `#1D1D1F` · `"PingFang SC"`-first typography · Grouped translucent pill capsules · Unified `1.75px` stroke SVG icons
- **Three-Color Topic Framing**:
  - `流量`：冰川蓝 `#0071E3`
  - `人设`：梅子靛紫 `#5E5CE6`
  - `变现`：琥珀香槟金 `#D97706`
- **Core Product Rules**:
  1. **后台统一发号 · 不开放公开注册**：仅管理员可在「团队用户管理」后台单个或批量发放账号、重置密码、停用/恢复或删除成员；全员支持左下角「改密」。
  2. **每账户 100% 独立空白隔离**：每位团队成员的录音、选题、成稿与个人语气 Skill 严格按私有 `workspace_id` 隔离；新发放账号首次登录时 **0 录音、0 个人 Skill**，各自上传/创建专属 `.md / .txt` 语气 Skill。
  3. **新建稿件 / 录音双入口 + 多引擎并行出稿**：支持无录音直接命题/贴素材建稿，或上传录音转文字总结拆题；支持多选口播选题、`300–500 字 / 1000 字以上` 篇幅切换，以及多选 `Claude / Doubao Seed 2.1 / Gemini 4` 并行流式生成逐字稿。
