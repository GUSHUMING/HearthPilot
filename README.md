# HearthPilot

HearthPilot 是 Windows x64 上的《炉石传说》狂野天梯对战工具。程序从游戏日志读取局面，生成可选动作，再通过鼠标操作游戏窗口。默认在主电脑前台运行，也可使用独立的 VMware 桌面。

**启动器默认选择暗牧、离线策略网络、1 局。** 打开启动器不会自动匹配。请先阅读[本机配置与数据说明](docs/PRIVACY.md)。

## 当前支持的套牌

| 套牌 | 策略网络文件 | 配置 |
| --- | --- | --- |
| 暗牧 | [priest-shadow-0.2.0+E444.json](models/selfplay/priest-shadow-0.2.0+E444.json) | [牌表](decks/priest-shadow/list.json) · [打法](decks/priest-shadow/strategy.md) |
| 弃牌术 | [warlock-discard-0.1.0+E420.json](models/selfplay/warlock-discard-0.1.0+E420.json) | [牌表](decks/warlock-discard/list.json) · [打法](decks/warlock-discard/strategy.md) |
| 海盗战 | [warrior-pirate-0.1.0+E435.json](models/selfplay/warrior-pirate-0.1.0+E435.json) | [牌表](decks/warrior-pirate/list.json) · [打法](decks/warrior-pirate/strategy.md) |
| 海盗战 2 | [warrior-pirate-rage-0.1.0+E435.json](models/selfplay/warrior-pirate-rage-0.1.0+E435.json) | [牌表](decks/warrior-pirate-rage/list.json) · [打法](decks/warrior-pirate-rage/strategy.md) |

四副均为 30 张牌。两套海盗战的版本号相同，牌表和权重各自独立。对战程序按照[模型清单](src/policy-models.mjs)核验牌表和权重摘要。仓库中的其他权重用于离线研究、历史对照或兼容旧版本。

<details>
<summary>展开四套狂野导入代码</summary>

**暗牧**

```text
AAEBAZqrBALXzgO79wMOoQSRD7q2A/TxA6P3A633A92kBYWOBsSoBtXBBuTqBuH6B+T6B/yJCAAA
```

**弃牌术**

```text
AAEBAf0GBM4H1LMCj4ID9qEGDbW5A9XRA9DhA5iSBauSBZXKBteXB4SZB6StB8ayB9a+B9m+B8+/BwAA
```

**海盗战**

```text
AAEBAQcGkbwC3a0D69YHstgHp+AHq+AHDPsPgrAC6bADpLYDlaoFtNEF/KgGrcUGpuAHqOAHqeAH++AHAAA=
```

**海盗战 2**

```text
AAEBAQcEkbwC69YHstgHq+AHDfsP6bADpLYD/9sE9PIF/KgGrcUGtI8HpuAHqOAHqeAH8OAH++AHAAA=
```

</details>

## 主电脑前台版（默认）

### 首次安装

需要 Windows x64、Windows PowerShell、Node.js 24、战网及炉石客户端。首次安装需要联网获取工具和依赖。请在项目根目录执行以下命令。

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\bootstrap.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\build-launcher.ps1 -InstallForCurrentUser
& "$env:LOCALAPPDATA\Programs\Lushi\炉石启动器.exe"
```

安装脚本会准备 Node.js 和项目依赖。构建脚本会下载并校验 WebView2 SDK。也可在安装依赖后双击 `启动炉石控制台.cmd`，从当前项目编译并启动。移动项目目录后，重新执行用户级安装命令。

### 开始和停止

1. 退出炉石，按[日志配置说明](docs/LOCAL_SETUP.md#启用游戏日志)开启日志，然后重新打开游戏。只保留一个炉石窗口，客户端画面应为 16∶9，建议 1920×1080。
2. 进入狂野天梯的套牌选择页，在游戏中选好套牌。在启动器中选择**同一副牌**。前台版使用游戏当前选择，无法凭启动器中的名称确认游戏内的实际牌表。
3. 选择策略和局数，点击「开始对战」，在 6 秒内切回炉石。程序会使用主机鼠标。请保持游戏窗口可见且位于前台，切走或遮挡可能导致本批提前结束。
4. 需要停止续局时，点击「本局结束后停止」并立即切回游戏。该操作会阻止下一次匹配。查看 `runtime/ranked-*/status.json` 可确认实际完成局数及停止原因。

### 决策方式

| 前台选项 | 动作来源 | 外部 API |
| --- | --- | --- |
| 策略网络 · 离线 | 所选套牌的网络与本地规则 | 无需配置，决策不会调用 API |
| 自动匹配 | 根据套牌加载上表中的网络，可由 API 辅助换牌或处理网络无法决策的局面 | 启动前需配置，可能产生费用 |
| 外部 API | 将局面和可选动作提交给配置的语言模型，校验返回的动作编号 | 启动前需配置，可能产生费用 |

三种方式都保留本地合法性检查和确定性规则。离线指决策在本机完成，联网对战仍需要正常的游戏连接。

语言模型仅使用一个 OpenAI 兼容的 Chat Completions 服务。在「模型设置」填写模型 ID、基础地址（例如 `https://api.example.org/v1`）及服务所需的密钥，点击「验证并保存 API」。验证本身会发出测试请求。密钥由当前 Windows 账户通过 DPAPI 加密，保存在 `.local/launcher/`。更改地址后需重新填写密钥。

## 虚拟机版（可选）

另需 VMware Workstation、Windows 虚拟机、VMware Tools 和 WebView2 运行时。按[虚拟机准备](docs/LOCAL_SETUP.md#虚拟机准备)配置共享目录与活动虚拟机，再在启动器中点击「虚拟机版」。

- **登记套牌**。在虚拟机的狂野天梯页选好套牌，按名称和 ID 登记。改名或换牌后需要重新核对。只支持与清单一致的牌表。
- **选择批次**。可以固定一副牌，也可以从已登记的套牌中每局随机。按局数或按时长运行。随机模式使用自动匹配或语言模型。无可用 API 时，支持离线运行的来宾需要固定一副已核验的套牌。
- **升级旧版**。主机和来宾应使用同一版控制服务及权重。旧来宾仍登记了停用的套牌时，主机会阻止随机开局。请在空闲时同步来宾。
- **停止和恢复**。停止续局或到达截止时间后，程序会等待已匹配的对局结束。断线、客户端异常或无法核实结算可能导致提前停止。启用了断线保护的定时批次可能重启游戏或虚拟机，请勿在来宾中保留未保存的工作。

详见[隔离运行与复盘](docs/隔离运行.md)和[控制台说明](dashboard/README.md)。

## 结果与限制

控制台的胜率为胜场数除以已结算的胜、负、平局总数。未确认结果的对局单独处理。历史记录可能来自其他版本、牌表和运行环境。比较前请核对批次、套牌、模型编号和样本量。

模拟器只覆盖已实现的卡牌与交互，客户端更新也可能改变日志、画面或操作时序。[弃牌术 E415 的离线对照](docs/wild-candidates.md#弃牌术-e415)仅描述当时的测试条件。当前 E420 的实战表现需要单独统计。

## 开发与验证

在项目根目录使用 Node.js 24。以下命令安装依赖、运行测试，并在模拟器中执行 20 局固定种子的对战，不操作游戏窗口。

```powershell
npm ci
npm test
npm run selfplay -- 20 1 warrior-pirate-rage priest-shadow
```

程序测试检查功能与回归约束，不能据此推断胜率。离线模拟命令用于检查模拟器流程。模型评估还需明确加载对应权重，并记录对手、种子和先后手。Python 训练与导出工具位于 `train/`，部分研究脚本依赖自行采集的数据或检查点。

本项目基于 [Lanternko/jev-hearthstone](https://github.com/Lanternko/jev-hearthstone)。发布前请检查[隐私说明](docs/PRIVACY.md)，避免提交密钥、原始日志和虚拟机连接信息。
