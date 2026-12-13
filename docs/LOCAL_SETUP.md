# 本地 Qwen 与虚拟机部署

安装启动器后可以在持久 VMware 虚拟机中运行炉石。从 `%LOCALAPPDATA%\Programs\Lushi\炉石启动器.exe` 进入。模型选择、虚拟机对战与多局复盘见[隔离运行说明](./隔离运行.md)。

本地改造基于 Lanternko/jev-hearthstone。先验证模型与历史局面，再在独立虚拟机验证游戏；历史题分数不代表天梯胜率。

## 在主电脑上启动

在项目根目录开 PowerShell：

```powershell
powershell -ExecutionPolicy Bypass -File scripts/bootstrap.ps1
powershell -ExecutionPolicy Bypass -File scripts/lushi.ps1 start-model
powershell -ExecutionPolicy Bypass -File scripts/lushi.ps1 check
powershell -ExecutionPolicy Bypass -File scripts/lushi.ps1 benchmark -Count 5
```

`bootstrap.ps1` 从 Node 官方站下载并核对 SHA256，使用项目内的 Node 24 LTS，不修改系统 PATH。依赖安装与测试须依序执行。

本节的命令使用项目独立的 Ollama 服务，监听 `127.0.0.1:11435`，模型放在 `.local/models`。桌面启动器也能使用普通 Ollama 的 11434 端口，会按所选模型查找可用服务。首次下载模型可用：

```powershell
Invoke-RestMethod http://127.0.0.1:11435/api/pull -Method Post -ContentType application/json -Body '{"model":"qwen3:4b-instruct-2507-q4_K_M","stream":false}' -TimeoutSec 1800
```

下载和首次载入可能较久，先用 check 预热。本机 Qwen3.5 4B 的快速决策最多 5 秒。己方回合有至少三个候选、日志时钟可信且时间充足时，每回合可用一次最长 12 秒的决策，其中包含快速重答。程序按该玩家的回合时限预留 10 秒执行动作，临近到点时直接用规则。唯一动作和已证明的斩杀直接执行。

Qwen 的默认输入上限为 64,000 字符，计入系统提示和候选列表。每次最多附 8 张当前可见牌的中文互动说明，容量不足时优先保留原局面和合法动作。项目自带 Ollama 的启动参数设为 24,576 个上下文 token；已有服务沿用它启动时的设置。显式配置的 `LLM_TIMEOUT_MS`、`LLM_MAX_OUTPUT_TOKENS`、`LLM_MAX_INPUT_CHARS` 优先。

停止本项目启动的模型服务：`powershell -ExecutionPolicy Bypass -File scripts/lushi.ps1 stop-model`。此命令核对 PID、启动时间及程序路径。

## 可切换的 API

沙盒对战通过 EXE 选择服务。以下设置仅供直接在命令行运行模型客户端时使用，请保存在主电脑的 `.env.local`。默认没有付费备用。百炼主模型设置范例：

```dotenv
LLM_PROVIDER=openai
LLM_BASE_URL=https://dashscope.aliyuncs.com/compatible-mode/v1
LLM_MODEL=qwen-flash
LLM_API_KEY=填入自己的密钥
LLM_JSON_MODE=json_object
LLM_EXTRA_BODY={"enable_thinking":false}
LLM_BACKUP_PROVIDER=none
```

如使用百炼其他地域，换成账号控制台给的对应端点。DeepSeek 可使用其 OpenAI 兼容端点、`deepseek-flash`，并设置 `LLM_EXTRA_BODY={"thinking":{"type":"disabled"}}`。API 型号与价格须以供应商当日资料为准。

本地 Qwen 作主模型、API 作备用时，保留 `LLM_PROVIDER=ollama`，再明确设置：

```dotenv
LLM_BACKUP_PROVIDER=openai
LLM_BACKUP_BASE_URL=https://dashscope.aliyuncs.com/compatible-mode/v1
LLM_BACKUP_MODEL=qwen-flash
LLM_BACKUP_API_KEY=填入自己的密钥
LLM_BACKUP_JSON_MODE=json_object
LLM_BACKUP_EXTRA_BODY={"enable_thinking":false}
LLM_BACKUP_TIMEOUT_MS=5000
```

备用在主模型故障时使用，不代表按棋力自动升级。没有提供密钥时，只验证协议兼容性，不会实际调用收费服务。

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

3. 在主电脑上把虚拟机的 `.vmx` 绝对路径写入 `.local/vmware/active-vm.txt`。正式炉石启动器和「启动炉石控制台」会使用端口 17843 的 VMware 控制台。登录虚拟机里的 Windows 后，启动器会继续打开炉石。点击「关闭虚拟机」会请求 Windows 正常关机。虚拟机控制服务只接受主电脑通过 VMnet8 发来的请求，并会验证每个请求。
4. 在空闲时运行 `scripts/test-isolation.ps1 -Vmware`，确认虚拟机里的鼠标指针移动时，主电脑上的指针保持不动。再验证炉石进入狂野套牌页、正常关机重开后复用已安装的战网和炉石。

目前支持的是仓库已建模的牌组。更换为任意标准牌组仍需新增卡牌与策略适配；接通通用语言模型不等于完成所有卡牌规则。

## 隔离与已知限制

### 狂野暗牧连续对局

打开狂野天梯的套牌选择界面，选中已组好的暗牧，保持 1920×1080 窗口。以下命令会点击开始，两局结算后退出。

```powershell
$env:JEV_DECK='priest-shadow'
.\scripts\lushi.ps1 game -LocalDesktop -Count 2
```

`-Count` 是这批要打的局数。运行过程中可以在项目目录用 `New-Item runtime/stop -Force` 请求在局间停止。每局的记录位于 `runtime/ranked-*/game-*.log`，同目录的 `status.json` 保留胜负和停止原因。

暗牧的起手、伤害顺序和对局思路保存在 `decks/priest-shadow/strategy.md`。Ollama 从这份文件加载暗牧系统提示词。修改后在下一局新启动的控制器中生效。

留牌参考了 2026 年 12 月狂野暗牧的分段统计。具体取舍结合本套 30 张牌的费用、起手组合和实际对局。卡名和效果按简体中文卡表核对。[HSMonk 暗牧留牌统计](https://hsmonk.com/meta/wild/shadow-priest?period=current-season&rank=competitive) · [HearthstoneJSON 简体中文卡表](https://api.hearthstonejson.com/v1/latest/zhCN/cards.collectible.json)

### 环境

- `scripts/lushi.ps1 game` 默认在虚拟机内执行。VM 需要保持登录并提供可用桌面。
- 本机单局使用 `scripts/lushi.ps1 game -LocalDesktop`。先开启炉石并选好套牌，再执行指令。看到窗口尺寸和模型检查成功后按游戏中的「开始」。控制器使用实体鼠标，从执行中的客户端取得 Logs 路径。狂野暗牧的牌表及策略位于 `decks/priest-shadow/`。
- 原作者专用 VPN 调度默认停用；只有 `JEV_ENABLE_UPSTREAM_VPN=1` 才会启用。
- 本机已使用 1920×1080 窗口完成一局狂野暗牧测试，中途恢复过一次焦点。游戏日志确认 23 个动作、31 次鼠标操作。虚拟机环境和长期天梯胜率仍待验证。
- 虚拟机提供桌面与环境隔离；自动对战的账号处罚风险仍然存在。
