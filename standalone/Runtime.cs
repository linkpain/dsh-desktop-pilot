using System;
using System.IO;
using System.IO.Compression;
using System.Text;
using System.Reflection;
using System.Diagnostics;
using System.Security.Cryptography;
using System.Web.Script.Serialization;
using System.Collections.Generic;
using System.Windows;
using System.Windows.Markup;
using System.Windows.Threading;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
using Msg = System.Collections.Generic.Dictionary<string,object>;

[assembly:AssemblyTitle("Desktop Pilot")]
[assembly:AssemblyProduct("Desktop Pilot for Windows")]
[assembly:AssemblyCompany("linkpain")]
[assembly:AssemblyInformationalVersion("4.1.3")]
[assembly:AssemblyVersion("4.1.3.0")]
[assembly:AssemblyFileVersion("4.1.3.0")]

static class Resources {
    public static Stream Open(string key) {
        return Assembly.GetExecutingAssembly().GetManifestResourceStream(key);
    }
    public static Window View(string key) {
        using (Stream s = Open(key)) return (Window)XamlReader.Load(s);
    }
    public static string Read(string key) {
        using (var reader = new StreamReader(Open(key))) return reader.ReadToEnd();
    }
}

public sealed class Profile {
    public int ProfileVersion { get; set; }
    public int Protocol { get; set; }
    public string Endpoint { get; set; }
    public string Model { get; set; }
    public string ProtectedKey { get; set; }
    public int ReviewService { get; set; }
    public string ReviewModel { get; set; }
    public string FastModel { get; set; }
    public int RouteMode { get; set; }
    public bool LocalOnly { get; set; }
    public string BackupModel { get; set; }
    public int CallLimit { get; set; }
    public int TokenLimit { get; set; }
    public int PriceRate { get; set; }
    public int CostLimit { get; set; }
    public bool Stream { get; set; }
    static readonly string folder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "DesktopPilot");
    static readonly string file = Path.Combine(folder, "profile.json");
    static readonly JavaScriptSerializer json = new JavaScriptSerializer();
    byte[] Scope() { return Encoding.UTF8.GetBytes("DesktopPilot|"+Protocol+"|"+Endpoint); }
    public void Remember(string key) {
        ProtectedKey = String.IsNullOrEmpty(key) ? null :
            Convert.ToBase64String(ProtectedData.Protect(Encoding.UTF8.GetBytes(key),Scope(),DataProtectionScope.CurrentUser));
    }
    public string Unlock() {
        if (String.IsNullOrEmpty(ProtectedKey)) return "";
        return Encoding.UTF8.GetString(ProtectedData.Unprotect(Convert.FromBase64String(ProtectedKey), Scope(), DataProtectionScope.CurrentUser));
    }
    public static Profile Load() {
        if (!File.Exists(file)) return null;
        return Parse(File.ReadAllText(file));
    }
    public static Profile Parse(string data) {
        var p=json.Deserialize<Profile>(data);
        if (p==null || p.ProfileVersion<0 || p.ProfileVersion>1 || p.Protocol<0 || p.Protocol>3 ||
            p.ReviewService<0 || p.ReviewService>2) throw new InvalidDataException();
        p.ProfileVersion=1;
        return p;
    }
    public void Save() {
        Load(); // Do not replace an unreadable or newer profile.
        ProfileVersion=1;
        Directory.CreateDirectory(folder);
        string temp = Path.Combine(folder, Guid.NewGuid().ToString("N")+".tmp");
        File.WriteAllText(temp,json.Serialize(this),new UTF8Encoding(false));
        if (File.Exists(file)) File.Replace(temp,file,null); else File.Move(temp,file);
    }
}

// A private process tree, never a network listener. A closed window, crash or
// lost parent must not leave an autonomous worker or a screen watcher behind.
sealed class PilotRuntime : IDisposable {
    [DllImport("kernel32.dll")] static extern SafeFileHandle CreateJobObject(IntPtr attrs, string name);
    [DllImport("kernel32.dll")] static extern bool SetInformationJobObject(SafeFileHandle job, int kind, IntPtr info, uint size);
    [DllImport("kernel32.dll")] static extern bool AssignProcessToJobObject(SafeFileHandle job, IntPtr process);
    readonly string dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
        "DesktopPilot","runtime",Guid.NewGuid().ToString("N"));
    readonly JavaScriptSerializer json = new JavaScriptSerializer();
    readonly SafeFileHandle job = CreateJobObject(IntPtr.Zero,null);
    Process process;
    StreamWriter input;
    volatile bool closing;
    public Action<Msg> Received;
    public bool Online { get { return !closing && process != null && !process.HasExited && input != null; } }

    public void Start(Dispatcher dispatcher) {
        if (Online) return;
        if (closing || process != null) throw new InvalidOperationException("运行组件已退出，请重新打开应用。");
        // JOBOBJECT_EXTENDED_LIMIT_INFORMATION on x64: LimitFlags is at offset 16.
        byte[] limits = new byte[144];
        BitConverter.GetBytes(0x2000).CopyTo(limits,16);
        var handle = GCHandle.Alloc(limits,GCHandleType.Pinned);
        try {
            if (job.IsInvalid || !SetInformationJobObject(job,9,handle.AddrOfPinnedObject(),(uint)limits.Length))
                throw new InvalidOperationException("无法启用进程退出保护。");
        } finally { handle.Free(); }
        Directory.CreateDirectory(dir);
        using (Stream data = Resources.Open("payload"))
        using (var zip = new ZipArchive(data, ZipArchiveMode.Read)) {
            foreach (var item in zip.Entries) {
                var dest = Path.GetFullPath(Path.Combine(dir,item.FullName));
                if (!dest.StartsWith(dir+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase))
                    throw new InvalidDataException();
                Directory.CreateDirectory(Path.GetDirectoryName(dest));
                using (var f = new FileStream(dest,FileMode.CreateNew,FileAccess.Write))
                using (var src = item.Open()) src.CopyTo(f);
            }
        }
        var info = new ProcessStartInfo(Path.Combine(dir,"node.exe"),"standalone/worker.mjs");
        info.WorkingDirectory = dir;
        info.UseShellExecute = false;
        info.CreateNoWindow = true;
        info.RedirectStandardInput = info.RedirectStandardOutput = info.RedirectStandardError = true;
        info.StandardOutputEncoding = new UTF8Encoding(false);
        info.EnvironmentVariables.Remove("NODE_OPTIONS");
        info.EnvironmentVariables.Remove("NODE_PATH");
        info.EnvironmentVariables.Remove("NODE_TLS_REJECT_UNAUTHORIZED");
        // Isolate the native helper's short-lived frame files from other sessions.
        info.EnvironmentVariables["TEMP"] = dir;
        info.EnvironmentVariables["TMP"] = dir;
        info.EnvironmentVariables["PATH"] = Environment.SystemDirectory + @"\WindowsPowerShell\v1.0;" + Environment.SystemDirectory;
        process = new Process { StartInfo = info, EnableRaisingEvents = true };
        process.OutputDataReceived += delegate(object sender, DataReceivedEventArgs e) {
            if (closing || e.Data == null) return;
            dispatcher.BeginInvoke(new Action(delegate {
                if (closing) return;
                Msg value;
                try { value = json.Deserialize<Msg>(e.Data); }
                catch { Dispose(); Received(new Msg{{"type","exit"}}); return; }
                if (value != null) Received(value);
            }));
        };
        process.ErrorDataReceived += delegate { }; // Don't persist command text or model output.
        process.Exited += delegate {
            if (!closing) dispatcher.BeginInvoke(new Action(delegate {
                if (!closing) { Dispose(); Received(new Msg{{"type","exit"}}); }
            }));
        };
        if (!process.Start()) throw new InvalidOperationException("无法启动运行组件。");
        if (!AssignProcessToJobObject(job,process.Handle)) {
            process.Kill();
            throw new InvalidOperationException("无法启用子进程保护。");
        }
        input = new StreamWriter(process.StandardInput.BaseStream,new UTF8Encoding(false)) { AutoFlush=true };
        process.BeginOutputReadLine();
        process.BeginErrorReadLine();
    }
    public void Send(object message) {
        if (!Online) throw new InvalidOperationException("运行组件不可用。");
        input.WriteLine(json.Serialize(message));
    }
    public void Dispose() {
        if (closing) return;
        closing = true;
        if (process != null) {
            try { if (input != null) input.Close(); process.WaitForExit(1700); } catch {}
            process.Dispose();
        }
        job.Dispose();
        try { if (Directory.Exists(dir)) Directory.Delete(dir,true); } catch (IOException) {} catch (UnauthorizedAccessException) {}
    }
}
