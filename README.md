# 极光圣诞树 · Aurora Noël

一棵在极光下会落雪的圣诞树：上传照片、写下祝福、选一首音乐，打包成一个链接送给朋友。手机打开就是 3D 场景，摄像头识别握拳可以「绽放星光」。

线上：**https://ggtips.xyz**

## 能做什么

- **3D 圣诞树**：6000 颗粒子、双股灯带、礼盒与彩球、极光天空、地面暖光、bloom 后期
- **相框**：毛玻璃雪地上围成一圈的相框照片墙，点开可翻牌预览（最多 12 张）
- **手势**：MediaPipe Hands，握拳绽放星光（需 HTTPS + 摄像头授权）
- **配色与亮度**：主色/点缀色、礼盒与彩球配色、圣诞树与相框亮度（30–160%）都能自己调
- **分享**：照片（自动压缩，≤900KB/张）+ 祝福语 + 音乐（≤5MB）打包成 `https://ggtips.xyz/gift/<id>`，30 天有效；带 `og:` 卡片，微信里能出图
- **祝福墙**：分享时可勾选公开名字和祝福语（照片不公开），见 https://ggtips.xyz/wall
- **运维页**：`/admin?token=…` 看礼盒列表、删除、统计

## 目录

```
index.html            首屏骨架 + og 卡片 + 入口
src/
  main.jsx            React 状态、面板、分享表单
  scene.js            three.js 世界（相机、雾、光、后期、WorldPass）
  tree.js             树体粒子、灯带、礼物盒、彩球
  sky.js              天空与极光（独立 scene，不吃雾）
  gallery.js          相框墙、预览、亮度
  hand.jsx            手势：模型预取、分阶段超时、错误文案
  sound.js            音乐播放与礼物音频
  share.js            分享载荷压缩与上传
server/server.mjs     零依赖 Node 服务：/api/gift、/gift/<id>、/wall、/admin、静态托管
deploy/               nginx、systemd、Docker、安装脚本
docs/                 部署说明、服务器部署方案
scripts/              构建辅助（拷贝 MediaPipe 资源等）
```

## 本地开发

```bash
npm install          # 会顺带把 MediaPipe 资源拷到 public/mediapipe
npm run dev          # http://127.0.0.1:5173
```

手势在 `http://127.0.0.1` 可用；局域网 IP 走 HTTP 时浏览器禁用摄像头，应用会直接提示改用 HTTPS。

## 构建

```bash
npm run build        # 产物在 dist/
```

Windows 上如果 esbuild 报 `Access is denied`，先设 `TEMP`/`TMP` 到一个可写目录再构建。

## 部署（自有服务器）

```bash
# 1) 站点
rsync -a dist/ user@host:/srv/aurora/site/

# 2) 后端
install -m 0644 server/server.mjs /srv/aurora/server/server.mjs
install -d /var/lib/aurora-gifts
systemctl restart aurora-api

# 3) 反向代理：deploy/nginx-ggtips-443.conf → /etc/nginx/conf.d/
nginx -t && systemctl reload nginx
```

环境变量见 `server/.env.example`（`PORT/HOST/PUBLIC_DIR/DATA_DIR/TTL_DAYS/ADMIN_TOKEN/APP_ORIGIN/...`）。

## 运维

```bash
systemctl status aurora-api
curl -s localhost/api/health
# 礼盒数据
ls /var/lib/aurora-gifts/gifts | wc -l
# 备份 + 探活（deploy 里带 cron 示例）
/usr/local/bin/aurora-backup.sh
```

`/admin?token=<ADMIN_TOKEN>` 可以按时间看所有礼盒、预览、删除；`ADMIN_TOKEN` 为空时该页面关闭。

## 许可

MIT。场景与交互源自 [wdaaaa/aurora-noel](https://github.com/wdaaaa/aurora-noel)，本仓库在其基础上做了中文文案、手机端取景与手势、亮度调节、分享后端自托管、祝福墙、运维页等改动。
