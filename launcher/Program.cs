using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Web.Script.Serialization;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

internal sealed class Launcher : Form
{
    private readonly string root = ProjectRoot(AppDomain.CurrentDomain.BaseDirectory);
    private readonly Label detail = new Label();
    private readonly Button retry = new Button();
    private readonly ComboBox provider = new ComboBox();
    private readonly ComboBox localModel = new ComboBox();
    private readonly TextBox remoteModel = new TextBox();
    private readonly TextBox baseUrl = new TextBox();
    private readonly TextBox apiKey = new TextBox();
    private readonly Label keyInfo = new Label();
    internal static readonly Color Canvas = Color.FromArgb(16, 16, 23);
    internal static readonly Color Ink = Color.FromArgb(244, 240, 249);
    internal static readonly Color Muted = Color.FromArgb(191, 184, 204);
    private readonly Panel settings = new Panel { AccessibleName = "模型设置", Dock = DockStyle.Fill, AutoScroll = true, BackColor = Canvas, Visible = false };
    private readonly Panel consolePage = new Panel { AccessibleName = "对战控制台", Dock = DockStyle.Fill, BackColor = Canvas };
    private readonly Button switchPage = new Button { Text = "模型设置", AutoSize = true };
    private readonly TableLayoutPanel fields = new TableLayoutPanel();
    private readonly Label urlLabel, keyLabel;
    private readonly Button showSandbox = new Button { Text = "显示沙盒窗口", AutoSize = true };
    private readonly Button hideSandbox = new Button { Text = "隐藏沙盒窗口", AutoSize = true };
    private readonly Button restartGame = new Button { Text = "重启炉石", AutoSize = true };
    private readonly Button loginBattleNet = new Button { Text = "登录战网", AutoSize = true };
    private readonly Button stopSandbox = new Button { Text = "关闭沙盒", AutoSize = true };
    private readonly CheckBox sandboxMute = new CheckBox { Text = "沙盒静音", Checked = true, AutoCheck = false,
        AutoSize = true, Anchor = AnchorStyles.Left };
    private readonly Label sandboxStatus = new Label { AutoSize = true, Anchor = AnchorStyles.Left };
    private bool changingWindow, closeRequested, sandboxShown;
    private const string DefaultModel = "qwen3:4b-instruct-2507-q4_K_M";
    private string sealedKey = "", sealedFor = "";
    private bool keyChanged;
    private Process worker;
    private Guid request;

    internal static bool UsesVmware(string root)
    {
        return File.Exists(Path.Combine(root, @".local\vmware\active-vm.txt"));
    }

    private static string ProjectRoot(string appDirectory)
    {
        // The portable build lives beside scripts. A per-user installation keeps
        // its original project path beside the EXE so double-click works from anywhere.
        if (File.Exists(Path.Combine(appDirectory, @"scripts\launch-game.ps1"))) return appDirectory;
        var locator = Path.Combine(appDirectory, "project-root.txt");
        if (File.Exists(locator)) {
            try {
                var path = File.ReadAllText(locator, Encoding.UTF8).Trim();
                if (Path.IsPathRooted(path) && File.Exists(Path.Combine(path, @"scripts\launch-game.ps1")))
                    return Path.GetFullPath(path);
            } catch (IOException) { }
            catch (UnauthorizedAccessException) { }
            catch (ArgumentException) { }
            catch (NotSupportedException) { }
        }
        return appDirectory;
    }

    [STAThread]
    internal static void Main()
    {
        bool first;
        using (var mutex = new Mutex(true, @"Local\LushiSandboxLauncher", out first))
        using (var activate = new EventWaitHandle(false, EventResetMode.AutoReset, @"Local\LushiSandboxLauncherActivate"))
        {
            Application.EnableVisualStyles();
            if (!first) {
                if (!activate.Set()) MessageBox.Show("请在任务栏中打开炉石启动器。", "炉石启动器");
                return;
            }
            using (var form = new Launcher()) {
                var handle = form.Handle;
                var wait = ThreadPool.RegisterWaitForSingleObject(activate, delegate {
                    try { form.BeginInvoke((Action)delegate {
                        form.closeRequested = false;
                        form.Show();
                        if (form.WindowState == FormWindowState.Minimized) form.WindowState = FormWindowState.Normal;
                        form.Activate();
                    }); } catch (InvalidOperationException) { }
                }, null, Timeout.Infinite, false);
                try { Application.Run(form); } finally { wait.Unregister(null); }
            }
        }
    }

    private Launcher()
    {
        Text = "炉石启动器";
        Font = new Font("Microsoft YaHei UI", 10);
        BackColor = Canvas;
        ForeColor = Ink;
        var area = Screen.PrimaryScreen.WorkingArea;
        ClientSize = new Size(Math.Min(1160, area.Width - 60), Math.Min(780, area.Height - 80));
        MinimumSize = new Size(640, 510);
        StartPosition = FormStartPosition.CenterScreen;
        var pages = new Panel { Dock = DockStyle.Fill, BackColor = Canvas };
        pages.Controls.AddRange(new Control[] { consolePage, settings });
        var bar = new FlowLayoutPanel { Dock = DockStyle.Bottom, AutoSize = true, WrapContents = true,
            Padding = new Padding(12, 6, 12, 6), BackColor = Color.FromArgb(21, 21, 30), ForeColor = Ink };
        StyleButton(switchPage, false);
        switchPage.ForeColor = Color.FromArgb(213, 188, 255);
        switchPage.Margin = new Padding(3, 3, 16, 3);
        switchPage.Click += delegate {
            bool openSettings = !settings.Visible;
            settings.Visible = openSettings;
            consolePage.Visible = !openSettings;
            switchPage.Text = openSettings ? "返回对战台" : "模型设置";
            if (openSettings) provider.Focus();
            else consolePage.SelectNextControl(null, true, true, true, false);
        };
        StyleButton(showSandbox, false);
        StyleButton(hideSandbox, false);
        StyleButton(restartGame, false);
        StyleButton(loginBattleNet, false);
        StyleButton(stopSandbox, false);
        stopSandbox.Margin = new Padding(18, 3, 3, 3);
        stopSandbox.ForeColor = Color.FromArgb(247, 173, 181);
        stopSandbox.FlatAppearance.BorderColor = Color.FromArgb(103, 57, 69);
        stopSandbox.FlatAppearance.MouseOverBackColor = Color.FromArgb(67, 40, 50);
        var vmware = UsesVmware(root);
        if (vmware) {
            showSandbox.Text = "显示虚拟机";
            hideSandbox.Text = "隐藏虚拟机";
            stopSandbox.Text = "关闭虚拟机";
            sandboxMute.Visible = false;
        }
        sandboxMute.Margin = new Padding(15, 3, 10, 3);
        sandboxStatus.ForeColor = Muted;
        bar.Controls.AddRange(new Control[] { switchPage, loginBattleNet, showSandbox, hideSandbox, restartGame, sandboxMute, stopSandbox, sandboxStatus });
        bar.Resize += delegate { sandboxStatus.MaximumSize = new Size(Math.Max(220, bar.ClientSize.Width - 40), 0); };
        Controls.AddRange(new Control[] { pages, bar });
        showSandbox.Click += async delegate { await SetSandboxWindow(true); };
        hideSandbox.Click += async delegate { await SetSandboxWindow(false); };
        restartGame.Click += async delegate { await RunSandboxCommand("RestartGame"); };
        loginBattleNet.Click += async delegate { await RunSandboxCommand("LoginBattleNet"); };
        stopSandbox.Click += async delegate {
            var question = vmware ? "要正常关闭炉石虚拟机吗？战网和炉石文件会保存在虚拟磁盘。" :
                "关闭沙盒会结束正在进行的对局，并清除仅保存在沙盒内的数据。确定关闭？";
            var choice = MessageBox.Show(this, question, stopSandbox.Text, MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2);
            if (choice == DialogResult.Yes) await RunSandboxCommand("StopSandbox");
        };
        sandboxMute.Click += async delegate {
            RefreshSandboxMute();
            await RunSandboxCommand(sandboxMute.Checked ? "Unmute" : "Mute");
        };
        settings.Padding = new Padding(28, 22, 28, 18);
        settings.ForeColor = Ink;
        fields.Dock = DockStyle.Top;
        fields.AutoSize = true;
        fields.AutoSizeMode = AutoSizeMode.GrowAndShrink;
        fields.MaximumSize = new Size(760, 0);
        fields.ColumnCount = 2;
        fields.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 118));
        fields.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        settings.Controls.Add(fields);
        var title = new Label { Text = "模型设置", AutoSize = true,
            Font = new Font(Font.FontFamily, 20, FontStyle.Bold), Margin = new Padding(0, 0, 0, 22) };
        fields.Controls.Add(title, 0, 0);
        fields.SetColumnSpan(title, 2);
        provider.DropDownStyle = ComboBoxStyle.DropDownList;
        provider.FlatStyle = localModel.FlatStyle = FlatStyle.Flat;
        foreach (Control input in new Control[] { provider, localModel, remoteModel, baseUrl, apiKey }) {
            input.BackColor = Color.FromArgb(49, 45, 60);
            input.ForeColor = Ink;
        }
        provider.Items.AddRange(new object[] { "本机 Ollama", "自定义 OpenAI 兼容 API" });
        AddField("模型服务", provider, 1);
        var modelBox = new Panel { Height = Math.Max(localModel.PreferredHeight, remoteModel.PreferredHeight) + 3 };
        localModel.Dock = remoteModel.Dock = DockStyle.Fill;
        modelBox.Controls.AddRange(new Control[] { localModel, remoteModel });
        AddField("模型 ID", modelBox, 2);
        localModel.Items.AddRange(new object[] { DefaultModel, "qwen3.5:4b" });
        localModel.Text = DefaultModel;
        urlLabel = AddField("API 基础地址", baseUrl, 3);
        keyLabel = AddField("API 密钥", apiKey, 4);
        apiKey.UseSystemPasswordChar = true;
        apiKey.MaxLength = 4096;
        keyInfo.AutoSize = detail.AutoSize = true;
        keyInfo.Dock = detail.Dock = DockStyle.Fill;
        keyInfo.ForeColor = Muted;
        keyInfo.Margin = new Padding(0, 0, 0, 18);
        detail.Margin = new Padding(0, 12, 0, 0);
        detail.Text = "选择策略网络时，语言模型负责换牌和兜底。切换出牌策略请返回对战台。";
        retry.Text = "验证并应用兜底模型";
        retry.AutoSize = true;
        StyleButton(retry, true);
        retry.Click += delegate { StartGame(); };
        fields.Controls.Add(keyInfo, 1, 5);
        fields.Controls.Add(retry, 1, 6);
        fields.Controls.Add(detail, 1, 7);
        provider.SelectedIndexChanged += delegate { RefreshFields(); };
        apiKey.TextChanged += delegate { keyChanged = true; RefreshKeyInfo(); };
        baseUrl.TextChanged += delegate {
            // Never reuse a stored key after changing the endpoint.
            if (sealedFor.Length != 0 && baseUrl.Text.Trim() != sealedFor) {
                sealedFor = ""; sealedKey = ""; keyChanged = true;
            }
            apiKey.Clear();
            RefreshKeyInfo();
        };
        provider.SelectedIndex = 0;
        LoadModel();
        Shown += async delegate {
            LoadLocalModels();
            OpenDashboard();
            if (!vmware) {
                RefreshSandboxMute();
                var refresh = new System.Windows.Forms.Timer { Interval = 2000 };
                refresh.Tick += delegate { if (Visible && !changingWindow) RefreshSandboxMute(); };
                Disposed += delegate { refresh.Dispose(); };
                refresh.Start();
                await SetSandboxWindow(false);
            }
        };
        FormClosing += delegate(object sender, FormClosingEventArgs e) {
            if (e.CloseReason == CloseReason.WindowsShutDown) return;
            if (worker != null || changingWindow || sandboxShown) {
                e.Cancel = true;
                closeRequested = true;
                Hide();
                if (sandboxShown && !changingWindow) HideSandboxOnClose();
            }
        };
    }

    private async void HideSandboxOnClose() { await SetSandboxWindow(false); }

    private void OpenDashboard()
    {
        var view = new DashboardView(root) { Dock = DockStyle.Fill };
        consolePage.Controls.Add(view);
        view.Open();
    }

    internal static Task<string> RunControlScript(string root, string switches)
    {
        return Task.Run(delegate {
            var script = Path.Combine(root, @"scripts\start-isolated.ps1");
            var start = new ProcessStartInfo {
                FileName = Path.Combine(Environment.SystemDirectory, @"WindowsPowerShell\v1.0\powershell.exe"),
                Arguments = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File \"" + script + "\" " + switches,
                WorkingDirectory = root, UseShellExecute = false, CreateNoWindow = true,
                RedirectStandardError = true, StandardErrorEncoding = Encoding.UTF8,
                RedirectStandardOutput = true, StandardOutputEncoding = Encoding.UTF8
            };
            // The dashboard server can outlive its PowerShell parent and inherit
            // its pipe handles. Waiting for EOF would block until Node exits.
            if (switches == "-NoBrowser") {
                start.StandardOutputEncoding = start.StandardErrorEncoding = null;
                start.RedirectStandardError = start.RedirectStandardOutput = false;
                using (var bootstrap = Process.Start(start)) {
                    if (!bootstrap.WaitForExit(60000))
                        throw new TimeoutException("启动脚本等待超过 60 秒。请重新连接控制台。");
                    if (bootstrap.ExitCode != 0)
                        throw new InvalidOperationException("控制台启动脚本退出，代码 " + bootstrap.ExitCode + "。");
                }
                return "";
            }
            using (var process = Process.Start(start)) {
                var error = process.StandardError.ReadToEndAsync();
                var output = process.StandardOutput.ReadToEnd();
                process.WaitForExit();
                if (process.ExitCode != 0) {
                    var first = error.Result.Split(new[] { '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries).FirstOrDefault();
                    throw new InvalidOperationException(first ?? "操作失败，请重试。");
                }
                return output.Trim();
            }
        });
    }

    private void RefreshSandboxMute()
    {
        if (UsesVmware(root)) return;
        var area = Path.Combine(root, @".local\sandbox");
        var idFile = Path.Combine(area, "instance-id.txt");
        try {
            using (var stream = new FileStream(idFile, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
            using (var reader = new StreamReader(stream)) {
                Guid id;
                if (Guid.TryParse(reader.ReadToEnd().Trim(), out id))
                    sandboxMute.Checked = !File.Exists(Path.Combine(area, "sound-on-" + id + ".flag"));
            }
        } catch (FileNotFoundException) { sandboxMute.Checked = true; }
        catch (DirectoryNotFoundException) { sandboxMute.Checked = true; }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }

    private Task SetSandboxWindow(bool show) { return RunSandboxCommand(show ? "Show" : "Hide"); }

    private async Task RunSandboxCommand(string mode)
    {
        if (changingWindow) return;
        bool audio = mode == "Mute" || mode == "Unmute";
        bool restarting = mode == "RestartGame";
        bool stopping = mode == "StopSandbox";
        bool loggingIn = mode == "LoginBattleNet";
        if ((restarting || stopping || loggingIn) && worker != null) return;
        changingWindow = true;
        showSandbox.Enabled = hideSandbox.Enabled = restartGame.Enabled = loginBattleNet.Enabled = stopSandbox.Enabled = sandboxMute.Enabled = false;
        var guest = UsesVmware(root) ? "虚拟机" : "沙盒";
        sandboxStatus.Text = loggingIn ? "正在打开" + guest + "，请在战网窗口完成网易验证…" : stopping ? "正在关闭" + guest + "…" : restarting ? "正在重启炉石…" : audio ? "正在切换沙盒声音…" : mode == "Show" ? "正在显示" + guest + "窗口…" : "正在切换到后台…";
        if (loggingIn) sandboxShown = true;
        try {
            var switches = loggingIn ? "-LoginBattleNet" : stopping ? "-StopSandbox" : restarting ? "-RestartGame" : audio ? "-SandboxAudio " + mode : "-SandboxWindow " + mode + " -SkipLocalModel";
            var status = await RunControlScript(root, switches);
            if (!audio && !restarting && !loggingIn) sandboxShown = mode == "Show";
            sandboxStatus.Text = status;
        } catch (Exception ex) {
            sandboxStatus.Text = ex.Message;
            if (closeRequested && mode == "Hide") sandboxShown = false;
        } finally {
            changingWindow = false;
            RefreshSandboxMute();
            showSandbox.Enabled = hideSandbox.Enabled = sandboxMute.Enabled = true;
            restartGame.Enabled = loginBattleNet.Enabled = stopSandbox.Enabled = worker == null;
            FinishClose();
        }
    }

    private void FinishClose()
    {
        if (closeRequested && !changingWindow && worker == null && !IsDisposed)
            BeginInvoke((Action)delegate { if (closeRequested) Close(); });
    }

    internal static void StyleButton(Button button, bool primary)
    {
        button.FlatStyle = FlatStyle.Flat;
        button.FlatAppearance.BorderColor = primary ? Color.FromArgb(198, 164, 255) : Color.FromArgb(62, 60, 77);
        button.BackColor = primary ? Color.FromArgb(198, 164, 255) : Color.FromArgb(33, 33, 45);
        button.FlatAppearance.MouseOverBackColor = primary ? Color.FromArgb(214, 190, 255) : Color.FromArgb(49, 46, 65);
        button.ForeColor = primary ? Canvas : Ink;
        button.Padding = new Padding(9, 3, 9, 3);
    }

    private Label AddField(string text, Control input, int row)
    {
        var label = new Label { Text = text, AutoSize = true, ForeColor = Muted,
            Margin = new Padding(0, 5, 8, 12) };
        input.Anchor = AnchorStyles.Top | AnchorStyles.Left | AnchorStyles.Right;
        input.Margin = new Padding(0, 0, 0, 14);
        fields.Controls.Add(label, 0, row);
        fields.Controls.Add(input, 1, row);
        return label;
    }

    private void RefreshFields()
    {
        bool remote = provider.SelectedIndex == 1;
        localModel.Visible = !remote;
        remoteModel.Visible = remote;
        baseUrl.Visible = apiKey.Visible = remote;
        urlLabel.Visible = keyLabel.Visible = remote;
        baseUrl.Enabled = apiKey.Enabled = remote && worker == null;
        localModel.Enabled = remoteModel.Enabled = provider.Enabled = worker == null;
        RefreshKeyInfo();
    }

    private void RefreshKeyInfo()
    {
        keyInfo.Text = provider.SelectedIndex == 1
            ? (!keyChanged && sealedKey.Length > 0 ? "已保存密钥，留空沿用。" : "密钥可留空，填写后使用当前 Windows 账户加密保存。")
                + "启动测试和对战会调用此 API。"
            : "可选择已安装的模型，或输入本机 Ollama 模型 ID。";
    }

    private sealed class ModelSettings {
        public string provider { get; set; }
        public string model { get; set; }
        public string baseURL { get; set; }
        public string cipher { get; set; }
    }

    private string SettingsFolder() { return Path.Combine(root, @".local\launcher"); }
    private string PendingFile() { return Path.Combine(SettingsFolder(), "pending-" + request + ".json"); }

    private void LoadModel()
    {
        var file = Path.Combine(SettingsFolder(), "model.json");
        bool preset = !File.Exists(file);
        if (preset) file = Path.Combine(SettingsFolder(), "preset.json");
        if (!File.Exists(file)) return;
        try {
            var data = new JavaScriptSerializer().Deserialize<ModelSettings>(File.ReadAllText(file, Encoding.UTF8));
            if (data.provider == "openai") {
                remoteModel.Text = data.model;
                baseUrl.Text = data.baseURL;
                sealedFor = data.baseURL ?? "";
                sealedKey = preset ? "" : (data.cipher ?? "");
                keyChanged = false;
                provider.SelectedIndex = 1;
            } else if (data.provider == "ollama") localModel.Text = data.model;
            else throw new FormatException();
        } catch {
            detail.Text = "无法加载已存的模型设置。请重新选择服务与模型。";
        }
    }

    private void LoadLocalModels()
    {
        var manifests = Path.Combine(root, @".local\models\manifests");
        if (!Directory.Exists(manifests)) return;
        try {
            foreach (var file in Directory.EnumerateFiles(manifests, "*", SearchOption.AllDirectories)) {
                var parts = file.Substring(manifests.Length + 1).Split(Path.DirectorySeparatorChar);
                if (parts.Length < 3) continue;
                int start = parts[0] == "registry.ollama.ai" ? 1 : 0;
                if (start == 1 && parts.Length >= 4 && parts[1] == "library") start++;
                var name = String.Join("/", parts.Skip(start).Take(parts.Length - start - 1)) + ":" + parts.Last();
                if (!localModel.Items.Contains(name)) localModel.Items.Add(name);
            }
        } catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }

    private void SavePendingModel()
    {
        var settings = new ModelSettings { provider = provider.SelectedIndex == 1 ? "openai" : "ollama",
            model = (provider.SelectedIndex == 1 ? remoteModel.Text : localModel.Text).Trim() };
        if (settings.model.Length == 0 || settings.model.Length > 256 || settings.model.Any(Char.IsControl))
            throw new ArgumentException("请填写有效的模型 ID。");
        if (settings.provider == "openai") {
            settings.baseURL = baseUrl.Text.Trim();
            Uri uri;
            if (!Uri.TryCreate(settings.baseURL, UriKind.Absolute, out uri)
                || (uri.Scheme != "http" && uri.Scheme != "https") || uri.UserInfo.Length != 0
                || uri.Fragment.Length != 0 || uri.Query.Length != 0)
                throw new ArgumentException("请填写兼容 API 的基础地址，例如 https://api.example.com/v1。");
            if (!keyChanged && sealedFor == settings.baseURL) settings.cipher = sealedKey;
            else if (apiKey.Text.Length == 0) settings.cipher = "";
            else {
                var bytes = Encoding.UTF8.GetBytes(apiKey.Text.Trim());
                try {
                    settings.cipher = Convert.ToBase64String(ProtectedData.Protect(bytes, Encoding.UTF8.GetBytes(settings.baseURL),
                        DataProtectionScope.CurrentUser));
                } finally { Array.Clear(bytes, 0, bytes.Length); }
            }
        }
        Directory.CreateDirectory(SettingsFolder());
        File.WriteAllText(PendingFile(), new JavaScriptSerializer().Serialize(settings), new UTF8Encoding(false));
    }

    private void StartGame()
    {
        if (changingWindow || worker != null) return;
        string script = Path.Combine(root, @"scripts\launch-game.ps1");
        if (!File.Exists(script)) {
            detail.Text = File.Exists(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "project-root.txt"))
                ? "找不到项目启动脚本。请在项目新目录中重新安装启动器。" : "找不到启动脚本。请将启动器放回炉石项目文件夹。";
            retry.Enabled = true;
            return;
        }
        request = Guid.NewGuid();
        try { SavePendingModel(); }
        catch (Exception ex) { detail.Text = ex.Message; return; }
        retry.Enabled = false;
        detail.Text = "正在准备……";
        var ps = Path.Combine(Environment.SystemDirectory, @"WindowsPowerShell\v1.0\powershell.exe");
        var child = new Process { StartInfo = new ProcessStartInfo {
            FileName = ps, Arguments = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File \"" + script + "\" -Request " + request + " -SelectModel",
            WorkingDirectory = root, UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardOutput = true, RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8 } };
        try {
            child.Start();
            worker = child;
            restartGame.Enabled = loginBattleNet.Enabled = stopSandbox.Enabled = false;
            RefreshFields();
            child.SynchronizingObject = this;
            DataReceivedEventHandler update = delegate(object sender, DataReceivedEventArgs e) {
                if (worker == child && !String.IsNullOrWhiteSpace(e.Data)) detail.Text = e.Data;
            };
            child.OutputDataReceived += update;
            child.ErrorDataReceived += update;
            child.BeginOutputReadLine();
            child.BeginErrorReadLine();
            var timer = new System.Windows.Forms.Timer { Interval = 500 };
            timer.Tick += delegate {
                if (!child.HasExited) return;
                timer.Stop();
                timer.Dispose();
                retry.Enabled = true;
                worker = null;
                restartGame.Enabled = loginBattleNet.Enabled = stopSandbox.Enabled = !changingWindow;
                RefreshFields();
                child.Dispose();
                FinishClose();
            };
            timer.Start();
        } catch (Exception ex) {
            detail.Text = ex.Message;
            retry.Enabled = true;
            child.Dispose();
            worker = null;
            restartGame.Enabled = loginBattleNet.Enabled = stopSandbox.Enabled = !changingWindow;
            RefreshFields();
            try { File.Delete(PendingFile()); } catch (IOException) { }
        }
    }
}
