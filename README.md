# HearthPilot · 炉石启动器

在 VMware Windows 虚拟机中运行《炉石传说》，通过主电脑或虚拟机里的控制台选择套牌和策略、开始对局、查看战绩。项目也包含离线模拟器、策略网络和训练工具。

| 狂野套牌 | 策略选择 | 牌表与说明 |
| --- | --- | --- |
| 暗牧 | 正式版 0.2.0 或试用 E421 | [牌表](decks/priest-shadow/list.json) |
| 40 张防战 | 正式版 0.2.0 或试用 E379 | [牌表](decks/warrior-control/list.json) |
| 海盗战 | 固定套牌后试用 E404 | [牌表](decks/warrior-pirate/list.json) |
| 海盗战2 | 固定套牌后试用 E406 | [牌表](decks/warrior-pirate-rage/list.json) |
| 弃牌术 | 自动匹配 E415，固定套牌可试用 E420 | [牌表](decks/warlock-discard/list.json) · [导入代码与对照结果](docs/wild-candidates.md#弃牌术-e415) |

首次使用请阅读[本地配置与隐私说明](docs/PRIVACY.md)。只需离线模拟时，使用 Node.js 24 在项目目录运行 `npm ci`，然后执行 `npm run selfplay -- 20 1 warrior-pirate-rage priest-shadow`。

## 第一次使用

准备一台安装了 VMware Workstation 的 x64 Windows 电脑、WebView2 运行时、一台运行 Windows 11 的虚拟机、可复用的炉石客户端和自己的战网账号。首次构建需要联网下载 Node.js、npm 依赖和 WebView2 SDK。

在解压后的项目目录或 Git 工作区中打开 PowerShell。将下面的游戏路径换成包含 `Hearthstone.exe` 的实际目录。首次配置虚拟机时，可以通过 `-BattleNetInstaller` 传入自己的暴雪签名安装包。

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\bootstrap.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\prepare-vmware.ps1 -GameSource "C:\Games\Hearthstone" -BattleNetInstaller "C:\Downloads\Battle.net-Setup.exe"
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\build-launcher.ps1 -InstallForCurrentUser
& "$env:LOCALAPPDATA\Programs\Lushi\炉石启动器.exe"
```

1. **选择模型。** 在「模型设置」选择本机 Ollama（例如已下载的 `qwen3.5:4b`）或自定义 OpenAI 兼容 API，点击「应用模型并启动」。自定义服务需要模型 ID、基础地址和服务商要求的密钥。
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
