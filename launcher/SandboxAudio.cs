using System;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

// One hidden worker follows one verified RemoteSession process, including audio
// streams created after the launcher closes or the playback device changes.
internal static class SandboxAudio
{
    [MTAThread]
    private static int Main(string[] args)
    {
        Guid instance;
        int pid;
        long ticks;
        if (args.Length != 3 || !Guid.TryParse(args[0], out instance)
            || !Int32.TryParse(args[1], out pid) || !Int64.TryParse(args[2], out ticks)) return 2;
        try {
            using (var viewer = Process.GetProcessById(pid)) {
                var handle = viewer.Handle; // Bind the lifetime check to this process even if the PID is later reused.
                if (!String.Equals(viewer.ProcessName, "WindowsSandboxRemoteSession", StringComparison.OrdinalIgnoreCase)
                    || viewer.StartTime.ToUniversalTime().Ticks != ticks) return 2;
                var name = String.Format(CultureInfo.InvariantCulture, @"Local\LushiAudio-{0:D}-{1}-{2}", instance, pid, ticks);
                bool first;
                using (var guard = new Mutex(true, name, out first)) {
                    if (first) Watch(viewer, instance, name);
                }
            }
            return 0;
        } catch (ArgumentException) { return 2; }
        catch (InvalidOperationException) { return 2; }
        catch (System.ComponentModel.Win32Exception) { return 2; }
    }

    private static void Watch(Process viewer, Guid instance, string name)
    {
        var enabledFile = Path.Combine(Environment.CurrentDirectory, @".local\sandbox", "sound-on-" + instance + ".flag");
        using (var muted = new EventWaitHandle(false, EventResetMode.ManualReset, name + "-muted"))
        using (var audible = new EventWaitHandle(false, EventResetMode.ManualReset, name + "-on")) {
            do {
                bool soundOn = File.Exists(enabledFile);
                var ready = soundOn ? audible : muted;
                (soundOn ? muted : audible).Reset();
                try {
                    Apply(viewer.Id, !soundOn);
                    ready.Set();
                } catch (COMException) {
                    // Audio services and devices may briefly disappear during a device change.
                    ready.Reset();
                }
            } while (!viewer.WaitForExit(400));
        }
    }

    internal static int Apply(int pid, bool mute)
    {
        var enumerator = (IDevices)new DeviceEnumerator();
        IDeviceCollection devices = null;
        int changed = 0;
        try {
            enumerator.EnumAudioEndpoints(0, 1, out devices); // Active render endpoints.
            uint count;
            devices.GetCount(out count);
            for (uint index = 0; index < count; index++) {
                IDevice device;
                devices.Item(index, out device);
                try { changed += ApplyOnDevice(device, pid, mute); }
                finally { Marshal.ReleaseComObject(device); }
            }
        } finally {
            if (devices != null) Marshal.ReleaseComObject(devices);
            Marshal.ReleaseComObject(enumerator);
        }
        return changed;
    }

    private static int ApplyOnDevice(IDevice device, int pid, bool mute)
    {
        Guid iid = typeof(IManager).GUID;
        object manager;
        device.Activate(ref iid, 23, IntPtr.Zero, out manager);
        ISessions sessions = null;
        int changed = 0;
        try {
            ((IManager)manager).GetSessionEnumerator(out sessions);
            int count;
            sessions.GetCount(out count);
            for (int index = 0; index < count; index++) {
                object entry;
                sessions.GetSession(index, out entry);
                try {
                    var control = (IControl)entry;
                    int state;
                    uint owner;
                    control.GetState(out state);
                    int hr = control.GetProcessId(out owner);
                    Marshal.ThrowExceptionForHR(hr);
                    if (hr != 0 || owner != pid || state == 2) continue;
                    var volume = (IVolume)entry;
                    bool current;
                    volume.GetMute(out current);
                    if (current != mute) {
                        volume.SetMute(mute, IntPtr.Zero);
                        changed++;
                    }
                } finally { Marshal.ReleaseComObject(entry); }
            }
        } finally {
            if (sessions != null) Marshal.ReleaseComObject(sessions);
            Marshal.ReleaseComObject(manager);
        }
        return changed;
    }

    // Unused Core Audio slots are declared in vtable order.
    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
    private class DeviceEnumerator {}
    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IDevices { void EnumAudioEndpoints(int flow, uint states, out IDeviceCollection devices); }
    [ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IDeviceCollection { void GetCount(out uint count); void Item(uint index, out IDevice device); }
    [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IDevice { void Activate(ref Guid iid, uint context, IntPtr options, [MarshalAs(UnmanagedType.IUnknown)] out object obj); }
    [ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IManager { void GetAudioSessionControl(); void GetSimpleAudioVolume(); void GetSessionEnumerator(out ISessions sessions); }
    [ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface ISessions { void GetCount(out int count); void GetSession(int index, [MarshalAs(UnmanagedType.IUnknown)] out object session); }
    [ComImport, Guid("BFB7FF88-7239-4FC9-8FA2-07C950BE9C6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IControl {
        void GetState(out int state);
        void GetDisplayName(); void SetDisplayName(); void GetIconPath(); void SetIconPath();
        void GetGroupingParam(); void SetGroupingParam(); void RegisterAudioSessionNotification(); void UnregisterAudioSessionNotification();
        void GetSessionIdentifier(); void GetSessionInstanceIdentifier();
        [PreserveSig] int GetProcessId(out uint pid);
    }
    [ComImport, Guid("87CE5498-68D6-44E5-9215-6DA47EF883D8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IVolume {
        void SetMasterVolume(float level, IntPtr context); void GetMasterVolume(out float level);
        void SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, IntPtr context);
        void GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);
    }
}
