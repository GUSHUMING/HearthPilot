using System;
using System.Drawing;
using System.IO;
using System.Net.Http;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

internal sealed class DashboardView : UserControl
{
    private readonly string root;
    private readonly Panel notice = new Panel { Dock = DockStyle.Fill };
    private readonly Label message = new Label { AutoSize = true, Location = new Point(22, 22) };
    private readonly Button retry = new Button { Text = "重新连接", AutoSize = true, Location = new Point(22, 68) };
    private WebView2 browser;
    private bool loading;

    private static async Task CheckDashboard(Uri address)
    {
        using (var handler = new HttpClientHandler { UseProxy = false, AllowAutoRedirect = false })
        using (var client = new HttpClient(handler) { Timeout = TimeSpan.FromSeconds(5), MaxResponseContentBufferSize = 1048576 }) {
            var html = await client.GetStringAsync(address);
            if (!html.Contains("id=\"guest-info\"") || !html.Contains("src=\"/app.js\""))
                throw new InvalidOperationException("本机端口 " + address.Port + " 返回了其他页面。");
        }
    }

    private static async Task WithTimeout(Task operation, string stage)
    {
        if (await Task.WhenAny(operation, Task.Delay(20000)) != operation)
            throw new TimeoutException(stage + "超过 20 秒。请重新连接。");
        await operation;
    }

    internal DashboardView(string root)
    {
        this.root = root;
        notice.BackColor = Launcher.Canvas;
        message.ForeColor = Launcher.Ink;
        Launcher.StyleButton(retry, false);
        notice.Controls.AddRange(new Control[] { message, retry });
        Controls.Add(notice);
        retry.Click += delegate { Open(); };
    }

    internal async void Open()
    {
        if (loading) return;
        loading = true;
        notice.BringToFront();
        notice.Visible = true;
        retry.Visible = false;
        message.Text = "正在启动本机对战控制台…";
        try {
            var port = Launcher.UsesVmware(root) ? "17843" : Environment.GetEnvironmentVariable("LUSHI_DASHBOARD_PORT") ?? "17842";
            int number;
            if (!Int32.TryParse(port, out number) || number < 1 || number > 65535)
                throw new InvalidOperationException("控制台端口无效。");
            var address = new Uri("http://127.0.0.1:" + number + "/");
            await Launcher.RunControlScript(root, "-NoBrowser");
            if (IsDisposed) return;
            message.Text = "正在检查本机控制台端口 " + number + "…";
            await CheckDashboard(address);
            if (IsDisposed) return;
            if (browser == null) {
                message.Text = "正在初始化 WebView2…";
                var profile = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "Lushi", "WebView2");
                var environment = CoreWebView2Environment.CreateAsync(null, profile);
                await WithTimeout(environment, "WebView2 初始化");
                if (IsDisposed) return;
                browser = new WebView2 { Dock = DockStyle.Fill, DefaultBackgroundColor = Launcher.Canvas };
                Controls.Add(browser);
                notice.BringToFront();
                await WithTimeout(browser.EnsureCoreWebView2Async(await environment), "WebView2 控件加载");
                if (IsDisposed) return;
                var core = browser.CoreWebView2;
                core.Settings.AreHostObjectsAllowed = false;
                core.Settings.IsWebMessageEnabled = false;
                core.Settings.AreDefaultContextMenusEnabled = false;
                core.Settings.AreDevToolsEnabled = false;
                core.NewWindowRequested += delegate(object sender, CoreWebView2NewWindowRequestedEventArgs e) {
                    e.Handled = true;
                };
                core.NavigationStarting += delegate(object sender, CoreWebView2NavigationStartingEventArgs e) {
                    Uri target;
                    e.Cancel = !Uri.TryCreate(e.Uri, UriKind.Absolute, out target)
                        || target.Scheme != address.Scheme || target.Host != address.Host || target.Port != address.Port;
                };
            }
            message.Text = "正在加载对战控制台页面…";
            var page = browser.CoreWebView2;
            var navigation = new TaskCompletionSource<CoreWebView2NavigationCompletedEventArgs>();
            EventHandler<CoreWebView2NavigationCompletedEventArgs> completed = (sender, e) => navigation.TrySetResult(e);
            page.NavigationCompleted += completed;
            try {
                page.Navigate(address.AbsoluteUri);
                await WithTimeout(navigation.Task, "控制台页面加载");
                if (IsDisposed) return;
                var result = await navigation.Task;
                if (!result.IsSuccess)
                    throw new InvalidOperationException("页面加载失败（" + result.WebErrorStatus + "）。");
                notice.Visible = false;
                browser.BringToFront();
            } finally {
                if (!IsDisposed) page.NavigationCompleted -= completed;
            }
        } catch (Exception ex) {
            if (!IsDisposed) {
                if (browser != null) { browser.Dispose(); browser = null; }
                var reason = ex is TaskCanceledException ? "本机控制台在 5 秒内未响应。" : ex.Message;
                ShowError("无法打开对战控制台。" + reason);
            }
        } finally { loading = false; }
    }

    private void ShowError(string error)
    {
        message.MaximumSize = new Size(Math.Max(250, ClientSize.Width - 46), 0);
        message.Text = error;
        retry.Top = message.Bottom + 12;
        retry.Visible = notice.Visible = true;
        notice.BringToFront();
    }
}
