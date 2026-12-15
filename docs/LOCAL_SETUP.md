# 在 Windows 主机运行

## 启用游戏日志

先退出炉石。检查 `%LOCALAPPDATA%\Blizzard\Hearthstone\log.config`。如果已有这些区段，请核对设置并保留其他项目使用的配置。如果文件不存在，创建它并写入以下内容，然后重新启动游戏。

```ini
[Power]
LogLevel=1
FilePrinting=True
ConsolePrinting=False
ScreenPrinting=False
Verbose=True

[LoadingScreen]
LogLevel=1
FilePrinting=True
ConsolePrinting=False
ScreenPrinting=False
Verbose=True

[BattleNet]
LogLevel=1
FilePrinting=True
ConsolePrinting=False
ScreenPrinting=False
Verbose=True

[Decks]
LogLevel=1
FilePrinting=True
ConsolePrinting=False
ScreenPrinting=False
Verbose=True
```

启动器根据炉石进程自动定位游戏目录中的 `Logs`。请打开一个游戏窗口，并保持窗口可见。前台版不会启动 VMware 或额外启动记牌器。开局后会占用鼠标，窗口被遮挡、焦点丢失或无法确认天梯页时可能提前停止。前台对局的 `status.json` 和分局日志保存在 `runtime/ranked-*/`。

## 选择决策方式

- 四套牌共用同一套模型选择规则。暗牧使用 E444，弃牌术使用 E420，海盗战与海盗战 2 分别使用各自的 E435。前台离线模式只使用所选策略网络和本地规则。
- 前台自动匹配和外部 API 模式需要先在启动器填写一个 OpenAI 兼容 Chat Completions 地址（例如 `https://api.example.org/v1`）、模型 ID 和所需密钥。主机用当前 Windows 账户的 DPAPI 加密保存密钥，变更域名或路径后需要重填。验证会发送测试请求。API 服务商可能按调用收费。
- 命令行测试使用 `.env.example` 中的 `LLM_PROVIDER=openai`、`LLM_BASE_URL`、`LLM_MODEL`、`LLM_API_KEY`。桌面前台版由启动器管理模型，不依赖此文件。虚拟机使用内部中继，主机负责访问同一外部 API。不要把密钥写进虚拟机模板。
- [返回启动说明](../README.md#主电脑前台版默认)

## 虚拟机准备

按本机磁盘空间选择 Windows 11 虚拟机目录。规格示例见 `vm/profile.json`。使用 VMware Workstation 的 vTPM 和 NAT，Windows 和游戏记录保存在虚拟磁盘中。

1. 在主电脑上运行 `scripts/prepare-vmware.ps1`。按输出路径在 VMware 虚拟机设置里建立以下共享，并选择始终启用。安装 VMware Tools 后，虚拟机可从 `\\vmware-host\Shared Folders` 访问。

   | 共享名 | 主电脑上的路径 | 权限 |
   | --- | --- | --- |
   | `LushiSeed` | `Seed` | 只读 |
   | `HearthstoneSeed` | `Game` | 只读 |
   | `LushiExchange` | `Exchange` | 读写 |
   | `LushiSecret` | `Secret` | 只读 |

2. 登录虚拟机的 Windows 桌面后，以当前用户的管理员 PowerShell 执行下列命令。首次配置把炉石复制到 `C:\Games\Hearthstone`，设置登录时运行的控制服务，并打开国服战网安装程序。请在官方窗口完成账号验证。

   ```powershell
   powershell.exe -NoProfile -ExecutionPolicy Bypass -File '\\vmware-host\Shared Folders\LushiSeed\vm\vmware-boot.ps1'
   ```

3. 在主电脑上把虚拟机的 `.vmx` 绝对路径写入 `.local/vmware/active-vm.txt`。点击启动器的「虚拟机版」后，会使用端口 17843 的 VMware 控制台。登录虚拟机里的 Windows 后，启动器会继续打开炉石。点击「关闭虚拟机」会请求 Windows 正常关机。虚拟机控制服务只接受主电脑通过 VMnet8 发来的请求，并会验证每个请求。
4. 在空闲时运行 `scripts/test-isolation.ps1 -Vmware`，确认虚拟机里的鼠标指针移动时，主电脑上的指针保持不动。再验证炉石进入狂野套牌页、正常关机重开后复用已安装的战网和炉石。

目前支持的是仓库已建模的牌组。更换为任意标准牌组仍需新增卡牌与策略适配；接通通用语言模型不等于完成所有卡牌规则。
