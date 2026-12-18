# Mira 封面引擎集成说明（cover-engine.js）

封面生成的所有逻辑都在 **`cover-engine.js` 一个文件**里：纯函数，零依赖，浏览器和 Node 通用。`index.html` 只是套了一层操作界面，Mira 里接入时直接复用这个文件，出图效果和套件里完全一致。

## 一、模板体系

| 维度 | 数量 | 说明 |
| :--- | :--- | :--- |
| 画面 `motif` | 24 | 玻璃卡片、点阵丝带、拱门光影、波纹沙丘、声波条、左右对比、界面卡片、月下山景、行星轨道、漂浮球体、复古网格、色彩光斑、光环弹簧、等距增长、取景框、粒子星系、漂浮方块、舞台光束、对话气泡、神经网络、胶囊阵列、网点球、等高线、胶片帧 |
| 配色 `palette` | 8 | 星紫 `violet`、深青 `teal`、蜜桃 `peach`、莓雾 `mauve`、夜航 `navy`、暮光 `dusk`、梅紫 `plum`、晚霞 `ember` |
| 栏目 `series` | 8 | `daily` AI 日报、`model` 模型更新、`tutorial` 实操教程、`case` 案例拆解、`weekly` 数据周报、`compare` 对比测评、`workflow` 工作流、`insight` 灵感观察 |
| 尺寸 `size` | 4 | `card` 1600×1000、`cover` 1200×1600、`square` 1200×1200、`wide` 1920×1080 |

**保持风格统一的规则**（写死在引擎里，集成时不要改）：所有画面共用同一个渐变底座和光晕，阴影、模糊参数一致；8 套配色属于同一色彩家族；文字层排版固定：左上角栏目标签，右上角日期和期号，底部标题加暗色渐变托底，署名放在角落。

**随机可复现**：同样的「栏目 + 日期 + seed」永远生成同一张图。想换一张，就把 seed 加 1。

## 二、浏览器端调用

```html
<script src="/static/cover/cover-engine.js"></script>
<script>
  const r = MiraCover.render({
    series: 'model',              // 栏目
    title: 'Seedream 5.5 锁脸更稳了', // 封面标题（印在图上）
    subtitle: '模特换装不再变脸',   // 可选
    date: '2026-12-18',           // 不传默认今天
    size: 'card',                 // card / cover / square / wide
    seed: 0,                      // 换一张就 +1
    // 可选：motif:'galaxy' 锁画面；palette:'teal' 锁配色；seriesPal:true 按栏目固定配色
  });
  // r.svg        → SVG 字符串，可直接 innerHTML 预览
  // r.template   → { motif, motifName, palette, paletteName }，建议存库，保证以后重出图一致
  // r.fileName   → 2026-12-18_模型更新_No097.png
  const pngBlob = await MiraCover.svgToPng(r.svg); // 浏览器内转 PNG（需要 canvas）
</script>
```

批量出图时，同一批里画面自动不重复：

```js
const list = MiraCover.batch(
  [
    { series: 'daily', title: '今天 AI 圈值得看的 5 件事', date: '2026-12-18' },
    { series: 'model', title: 'Seedream 5.5 锁脸更稳了', date: '2026-12-17' },
  ],
  { size: 'card', brand: 'Mira · miraduo.cn' }
);
```

## 三、服务端调用（Node）

```js
const MiraCover = require('./cover-engine.js');
const { svg, template, fileName } = MiraCover.render({ series: 'daily', title: '今天 AI 圈值得看的 5 件事' });
// 转 PNG 推荐用 @resvg/resvg-js（不依赖浏览器，速度快）：
// const { Resvg } = require('@resvg/resvg-js');
// const png = new Resvg(svg, { font: { fontFiles: ['/path/PingFangSC-Semibold.otf'], loadSystemFonts: true } }).render().asPng();
```

Python 后端可以通过 `node cover-engine-cli` 子进程调用，或用 Playwright 打开本页截图。服务端出图前要确认机器装了中文字体（见下一节）。

## 四、字体（重要）

- 中文和中英混排统一用 `PingFang SC → HarmonyOS Sans SC → Noto Sans SC → Microsoft YaHei`，“AI”这类英文跟着中文字体走，不会被单独换成别的字体而显得发粗。
- 大号日期数字用 `SF Pro Display → Helvetica Neue`。
- 在服务器（Linux）上出图时，请安装 `Noto Sans SC`（或把苹方字体文件传给 resvg），否则中文会回落成方块字或宋体。

## 五、建议的数据表字段

`cover_series`、`cover_title`、`cover_subtitle`、`cover_date`、`cover_seed`、`cover_motif`、`cover_palette`、`cover_size`。把 `render()` 返回的 `template.motif` 和 `template.palette` 一起存下来，以后哪怕模板库扩充了，老封面重出也是同一张。
