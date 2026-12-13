using System;
using System.Diagnostics;
using System.IO;
using System.Media;
using System.Reflection;
using System.Text;
using System.Threading;

// The probe owns the only stream it changes. The PCM buffer contains silence.
internal static class SandboxSoundProbe
{
    [MTAThread]
    private static void Main()
    {
        var id = Guid.NewGuid();
        var area = Directory.CreateDirectory(@".local\sandbox").FullName;
        var flag = Path.Combine(area, "sound-on-" + id + ".flag");
        var name = @"Local\LushiAudioProbe-" + id;
        using (var self = Process.GetCurrentProcess())
        using (var muted = new EventWaitHandle(false, EventResetMode.ManualReset, name + "-muted"))
        using (var on = new EventWaitHandle(false, EventResetMode.ManualReset, name + "-on"))
        using (var wav = new MemoryStream())
        using (var writer = new BinaryWriter(wav, Encoding.ASCII, true)) {
            var watch = typeof(SandboxAudio).GetMethod("Watch", BindingFlags.NonPublic | BindingFlags.Static);
            var worker = new Thread(delegate() { watch.Invoke(null, new object[] { self, id, name }); });
            worker.IsBackground = true;
            worker.SetApartmentState(ApartmentState.MTA);
            worker.Start();
            if (!muted.WaitOne(5000)) throw new Exception("Default mute was not armed before playback");
            writer.Write(Encoding.ASCII.GetBytes("RIFF")); writer.Write(36 + 16000);
            writer.Write(Encoding.ASCII.GetBytes("WAVEfmt ")); writer.Write(16);
            writer.Write((short)1); writer.Write((short)1); writer.Write(8000); writer.Write(16000);
            writer.Write((short)2); writer.Write((short)16);
            writer.Write(Encoding.ASCII.GetBytes("data")); writer.Write(16000); writer.Write(new byte[16000]);
            writer.Flush(); wav.Position = 0;
            using (var player = new SoundPlayer(wav)) {
                player.Load(); player.PlayLooping();
                // A change back to audible proves the newly appeared stream was muted.
                var until = Stopwatch.StartNew();
                while (SandboxAudio.Apply(self.Id, false) == 0) {
                    if (until.ElapsedMilliseconds > 8000) throw new Exception("Late render stream was not muted");
                    Thread.Sleep(75);
                }
                // Mute it again, then verify the worker handles both requests on this stream.
                SandboxAudio.Apply(self.Id, true);
                File.WriteAllText(flag, "");
                if (!on.WaitOne(5000) || SandboxAudio.Apply(self.Id, true) == 0)
                    throw new Exception("Manual unmute did not reach the render session");
                SandboxAudio.Apply(self.Id, false);
                File.Delete(flag);
                if (!muted.WaitOne(5000) || SandboxAudio.Apply(self.Id, false) == 0)
                    throw new Exception("Mute did not reach the render session");
                player.Stop();
            }
        }
    }
}
