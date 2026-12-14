# LingLing-AI · 零零

基于 [Derpyu520/qq-bridge](https://github.com/Derpyu520/qq-bridge) 的私人开发快照，基线为 dea3ce8。原项目说明见 [UPSTREAM.md](UPSTREAM.md)。

包含 QQ 消息桥接、陪伴与夜间对话逻辑、讲题、阅读、视频笔记、空间动态、桌面工具和 DSH Go 协作插件。此仓库只保存源码，不能还原个人记忆或登录状态。

## 开发与验证

使用 Node.js 22.13 或更新版本，执行 npm ci 后运行 npm test。基础配置模板为 config.example.json，参考 [上游安装说明](docs/DSH_SETUP.md)。实际部署前需要自行配置账号、许可名单、模型与本机路径。代码内的账号为一致替换的示例值，启动保护和角色绑定也需要对应调整。Edge 语音令牌从环境变量 EDGE_TOKEN 读取。

Windows 手机协作需要带 Tk 的 Python 3.12 和 cryptography、sympy。运行 python tools/phone_host.py --build 在桌面生成绑定本机证书的安装包，再运行 python tools/phone_host.py。只在可信局域网使用。手机端本机引擎导入 connect 包，配对后可取题、交题和验算。

本快照未收录个人素材、运行时数据、私人配置、历史备份和原仓库 Git 历史。完整部署还依赖本机 DSH、QQ 环境及个人配置。请保持仓库私有。
