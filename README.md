# HearthPilot · 炉石启动器

默认在 Windows 主电脑前台运行《炉石传说》，也可切换到独立的 VMware 桌面。内置策略网络、离线模拟和训练工具。语言模型统一使用一个外部 OpenAI 兼容 API。

| 狂野套牌 | 策略选择 | 牌表与说明 |
| --- | --- | --- |
| 暗牧 | 正式版 0.2.0 或试用 E421 | [牌表](decks/priest-shadow/list.json) |
| 40 张防战 | 正式版 0.2.0 或试用 E424 | [牌表](decks/warrior-control/list.json) |
| 海盗战 | 固定套牌后试用 E435 | [牌表](decks/warrior-pirate/list.json) |
| 海盗战2 | 固定套牌后试用 E435 | [牌表](decks/warrior-pirate-rage/list.json) |
| 弃牌术 | 自动匹配 E415，固定套牌可试用 E420 | [牌表](decks/warlock-discard/list.json) · [导入代码与对照结果](docs/wild-candidates.md#弃牌术-e415) |

首次使用请阅读[本地配置与隐私说明](docs/PRIVACY.md)。只需离线模拟时，使用 Node.js 24 在项目目录运行 `npm ci`，然后执行 `npm run selfplay -- 20 1 warrior-pirate-rage priest-shadow`。

## 主电脑前台版（默认）

准备 x64 Windows、炉石客户端和 Node.js 24。首次使用可执行下面的脚本安装项目工具并生成启动器。已有 Node.js 24 和依赖时可直接双击 `启动炉石控制台.cmd`。首次编译会下载并校验 WebView2 SDK。

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\bootstrap.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\build-launcher.ps1 -InstallForCurrentUser
& "$env:LOCALAPPDATA\Programs\Lushi\炉石启动器.exe"
```

1. 先按[本机设置](docs/LOCAL_SETUP.md)启用炉石日志，打开游戏，在狂野天梯页选好套牌。建议使用 1920×1080 的 16∶9 窗口。
2. 在「主电脑前台」选择游戏中已选的同一套牌、策略和局数。前台版使用当前选择，不自动换牌组。默认用候选策略网络打 1 局。正式和候选网络均可离线出牌，无需配置语言模型。
3. 需要语言模型时，在「模型设置」填写外部 OpenAI 兼容 API 基础地址、模型 ID 和服务所需密钥，点击「验证并保存 API」。验证和对战请求可能产生费用。自动匹配可调用 API 换牌和兜底，海盗战如需 E435 请选候选网络。
4. 点击「开始对战」，6 秒内切回炉石。前台版会使用主机鼠标，切走窗口会中断操作。点击「本局结束后停止」后请立即切回游戏。日志位于 `runtime/ranked-*/`。

## 虚拟机版（可选）

在主电脑安装 VMware Workstation 和 WebView2 运行时，准备 Windows 虚拟机。按[虚拟机准备](docs/LOCAL_SETUP.md#虚拟机准备)设置共享目录与活动虚拟机，启动后点击「虚拟机版」。该模式保留独立桌面、按时长连打、随机套牌、战绩和复盘功能。

1. **配置外部 API。** 在主机的「模型设置」中验证并应用。密钥保留在主机。
2. **登录并导入套牌。** 按《本地准备》设置 VMware Tools、共享目录和活动虚拟机。点击「登录战网」，在虚拟机中完成 Windows 登录并按战网提示验证。进入炉石后，用下方的套牌代码建牌，再进入狂野天梯的套牌选择页。
3. **登记自己的套牌。** 先在游戏里选中一副牌，再在控制台选择名称与 ID 对应的同一副，点击「登记游戏里已选中的这副套牌」。另一副重复一次。控制台按当前账号的实际牌表识别套牌，改名后需重新登记。
4. **开始连打。** 选择固定套牌或「每局随机」，选「按局数」或「按时长」，点击「开始对战」。例如，8 小时表示从虚拟机接受批次起计时。连败场次只计入战绩，匹配按设定继续。到时或点击「停止续局」后，已匹配的对局会正常打完。模型、网络或客户端异常也可能使批次提前结束，原因显示在「上批对局结果」。

### 随机套牌的核验

选择「每局随机」时，控制器会核对套牌名和天梯模式。认不出卡槽时会重新扫描，确认没有排队或未结算对局后，最多为这一局重启一次炉石。仍然无法核验的套牌会在本批跳过。固定套牌和指定试验不会自动换牌。若没有可核验的套牌，程序停止匹配。

### 按时长运行时的断线保护

在专用 VMware 虚拟机上，控制台显示「断线保护已开」时，程序会先尝试重连，失败后重启炉石。控制器重试耗尽且再次确认仍然断线或找不到炉石窗口时，允许正常重启这台虚拟机一次。请勿在里面留有未保存的其他工作。主电脑不会重启。

虚拟机需要能恢复 Windows 桌面、控制台和战网登录。控制器在重启请求发出后 15 分钟内重新上线，才会尝试接回原批次。设定 12 小时并在第 6 小时断线，恢复花了 5 分钟，剩下约 5 小时 55 分钟。手动停止、超过截止时间、匹配或结算待核实时，不会自动重启虚拟机。若出现登录验证，请在虚拟机中完成验证。

### 套牌代码

**暗牧 · 30 张**　[牌表](decks/priest-shadow/list.json) · [打法与提示词](decks/priest-shadow/strategy.md)

```text
AAEBAZqrBALXzgO79wMOoQSRD7q2A/TxA6P3A633A92kBYWOBsSoBtXBBuTqBuH6B+T6B/yJCAAA
```

**防战 · 40 张**　[牌表](decks/warrior-control/list.json) · [打法与提示词](decks/warrior-control/strategy.md)

```text
AAEBAQcGS6CAA/nCA5PQA5fvBKrqBhGiBNQE/wepFc/nArP8AqS2A7i5A5LkA5uBBPmMBPqMBO/OBKH7BYuUBp+eBoegBgAA
```

## 战绩与复盘

「对局记录」可以按套牌查看胜率。分母是已结算的胜、负、平局。「套牌攻略」单独选择套牌，按该套牌查看打法和可复盘批次。复盘功能使用主电脑上已登录的 Codex CLI。本地已保存的打法和战绩可直接查看。[虚拟机与复盘操作](docs/隔离运行.md)

## 目录与开发

| 目录 | 用途 |
| --- | --- |
| `launcher/`、`dashboard/` | Windows 启动器、模型设置、本机 HTTP 控制台与页面 |
| `scripts/`、`vm/` | 安装、构建、虚拟机和沙盒配置、主电脑与虚拟机之间的通信 |
| `src/`、`data/` | 游戏日志解析、卡牌说明、合法动作、规则与模型选择 |
| `decks/` | 牌表、起手留牌和各套牌独立的打法 |
| `runtime/` | 连打入口与本机对局输出 |
| `test/` | 离线回归测试 |

安装依赖后用 Node.js 24 运行 `npm test`。如果使用项目自带的 Node，在同一个 PowerShell 窗口执行：

```powershell
$node = & .\scripts\host-node.ps1
& $node --test
```

本项目基于 [Lanternko/jev-hearthstone](https://github.com/Lanternko/jev-hearthstone)。`train/` 提供 Python 训练和模型导出工具，`models/` 存放推理模型。部分研究脚本需要自行采集的对局数据或训练检查点。

在已完成脱敏检查的仓库中，维护者可以用以下命令从 Git 暂存区另行生成精简版启动器源码包 `dist/lushi-launcher-source.zip`。该命令只负责打包，不检查隐私。

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\package-launcher.ps1
```

模型密钥通过当前 Windows 用户的 DPAPI 加密并保存在 `.local/launcher/`。VMware 连接凭据和导出的批次在 `.local/vmware/` 下。迁移项目后，重新运行用户级安装命令，以便桌面程序定位新目录。
