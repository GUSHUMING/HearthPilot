using System;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;

internal static class WebViewBootstrap
{
    private static readonly Dictionary<string, Assembly> loaded = new Dictionary<string, Assembly>();
    private static bool registered;

    [STAThread]
    private static void Main()
    {
        try { Initialize(AppDomain.CurrentDomain.BaseDirectory); }
        catch (Exception ex) {
            MessageBox.Show("无法载入控制台组件，请重新安装启动器。\n" + ex.Message, "炉石启动器");
            return;
        }
        StartLauncher();
    }

    internal static void Initialize(string appDirectory)
    {
        if (!registered) {
            AppDomain.CurrentDomain.AssemblyResolve += Resolve;
            registered = true;
        }
        SetNativeLoader(appDirectory);
    }

    // Install the hook before the CLR resolves any WebView2 or Launcher types.
    [MethodImpl(MethodImplOptions.NoInlining)]
    private static void StartLauncher() { Launcher.Main(); }

    [MethodImpl(MethodImplOptions.NoInlining)]
    private static void SetNativeLoader(string appDirectory)
    {
        string version = typeof(CoreWebView2Environment).Assembly.GetName().Version.ToString();
        string native = Path.Combine(appDirectory, "webview2", version, "native");
        if (!File.Exists(Path.Combine(native, "WebView2Loader.dll")))
            native = Path.Combine(appDirectory, @".local\toolchain\webview2-sdk", version, "native");
        if (!File.Exists(Path.Combine(native, "WebView2Loader.dll")))
            throw new FileNotFoundException("缺少 x64 WebView2Loader.dll。");
        CoreWebView2Environment.SetLoaderDllFolderPath(native);
    }

    private static Assembly Resolve(object sender, ResolveEventArgs args)
    {
        var name = new AssemblyName(args.Name).Name;
        if (name != "Microsoft.Web.WebView2.Core" && name != "Microsoft.Web.WebView2.WinForms") return null;
        lock (loaded) {
            Assembly dll;
            if (loaded.TryGetValue(name, out dll)) return dll;
            using (var resource = typeof(WebViewBootstrap).Assembly.GetManifestResourceStream(name + ".dll")) {
                if (resource == null) throw new FileNotFoundException(name);
                using (var reader = new BinaryReader(resource))
                    dll = Assembly.Load(reader.ReadBytes(checked((int)resource.Length)));
            }
            loaded.Add(name, dll);
            return dll;
        }
    }
}
