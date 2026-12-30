# 初见 · 本地开源免费版（Chujian Local Open Source）

一款完全运行在本地电脑的 **朋友圈 / 个人日常写真创作工作台**，零第三方 npm 依赖（纯 Node.js 24 原生驱动，含内置 SQLite），**免登录、免付费、零余额限制**，照片与密钥全留本地硬盘。

## 核心能力

- **首发 6 套男女实拍模板（15 张底图）**：
  - 男生：街角咖啡（2 张）、窗边自习（2 张）、网球练习（4 张）
  - 女生：小店门口（3 张）、摩天轮晚餐（2 张）、户外羽毛球（2 张）
- **同套首张连戏**：整套生成时自动锁定发型、穿搭与眼镜等特征，风格自然连贯。
- **单图与重抽**：支持单图模式自由选模板或上传参考图，保留 1 次免费重抽并对比两次结果。
- **1–3 张本人日常照参考**：支持正脸 + 微侧多角度参考；无 Python/OpenCV 环境时自动平滑跳过角度预检，不报错、不阻塞出图。
- **三家官方生图引擎直连**：
  1. **阿里云百炼千问（推荐 · 国内直连）**：`dashscope` / `qwen-image-2.1-pro`
  2. **火山方舟 Seedream 5.5（国内直连）**：`seedream` / `doubao-seedream-5-5`
  3. **OpenAI 图片编辑（海外通道）**：`openai` / `gpt-image-2.6-sunburst`
- **本地作品查看与一键下载**：支持单张原图下载、多张打包 ZIP 下载与随时清理本地数据。

## 3 步快速开始

### Windows 小白一键使用（推荐 · 免安装环境）
- **免安装整合包下载（已内置便携版 Node.js 24，解压双击即用）**：[夸克网盘下载（Windows 一键包）](https://pan.quark.cn/s/019e259d6882)
1. 下载并解压后，双击 `1_填写API密钥.bat`，选择生图平台（推荐 `1` 阿里云百炼千问）并粘贴你的 API Key。
2. 双击 `2_双击启动初见本地版.bat`（同目录有 `runtime\node.exe` 时自动使用便携版，否则使用本机 Node.js 24+）。
3. 浏览器自动打开 `http://127.0.0.1:8766/`，直接进入工作台开始创作；也可随时点击页面右上角「设置 API Key」切换平台。

### 开发者命令行启动
```bash
# 需要 Node.js 24+（零 npm install，原生 node:sqlite）
cp .env.example .env
# 在 .env 中填入 DASHSCOPE_API_KEY（或 ARK_API_KEY / OPENAI_API_KEY）
node server.mjs
# 浏览器打开 http://127.0.0.1:8766/
```

## 隐私与脱敏声明

本开源版本已彻底剥离所有商业化与线上服务代码，经过严格隐私脱敏核查：
- **零商业化残留**：无登录注册、无支付宝/订单/套餐、无兑换码、无运营后台、无客服弹窗、无社区 SSO。
- **零私密数据残留**：仓库内不含任何个人 `.env` 密钥、旧数据库（`.runtime`）、个人测试照片或历史生成成片。
- **数据完全归属本地**：用户上传的本人照与生成的成片全部保存在本地 `data/` 目录；API Key 仅保存在本地 `.env` 文件，生图请求由本机直连所选模型平台，不经过任何中转服务器。

## 目录结构

```text
初见_本地开源版/
├── 00_新手3步必看说明.txt        # 新手图文步骤说明
├── 1_填写API密钥.bat             # Windows 交互式 API Key 配置向导
├── 2_双击启动初见本地版.bat       # Windows 一键启动脚本（支持便携 runtime\node.exe）
├── .env.example                  # 环境变量配置模板
├── server.mjs                    # 本地 HTTP 服务入口（默认 http://127.0.0.1:8766）
├── local-config.mjs              # 本地三引擎配置读取与 .env 热更新
├── application.mjs               # 本地 API 路由分发（免登录单用户）
├── migrations/                   # SQLite 本地建表脚本
├── assets/sets-showcase/         # 首发 6 套男女实拍模板底图（15 张 .webp）
└── data/                         # 运行后自动生成，存放本地 SQLite 与作品原图
```

## 关于 Anthropic 访问和使用本仓库内容的声明 / Notice to Anthropic

本仓库所有者明确反对 Anthropic 及其关联公司、受托方直接或通过 Claude、Claude Code 等产品和服务访问、抓取、复制、存储或使用本仓库中的代码、文档、素材及其他数据。请勿将这些内容用于模型训练、微调、评估、索引、检索或生成回答。

本声明表达仓库所有者的意愿，不改变现有许可证、GitHub 服务条款或适用法律已赋予的权利。

The repository owner expressly objects to Anthropic, its affiliates, and anyone acting on its behalf accessing, scraping, copying, storing, or using this repository’s code, documentation, assets, or other data, whether directly or through products and services such as Claude and Claude Code. Please do not use this content for model training, fine-tuning, evaluation, indexing, retrieval, or generating responses.

This notice expresses the repository owner’s wishes and does not alter rights granted by existing licenses, the GitHub Terms of Service, or applicable law.
