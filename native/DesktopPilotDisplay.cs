// Shared by the native capture host and the standalone display selector.
// Keep the same ordering everywhere. All bounds are physical desktop pixels.
namespace DesktopPilot {
    using System;
    using System.Collections.Generic;
    using System.Drawing;
    using System.Runtime.InteropServices;

    public sealed class Display {
        [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
        struct MonitorInfo {
            public int size;
            public int left, top, right, bottom;
            public int workLeft, workTop, workRight, workBottom;
            public int flags;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst=32)] public string device;
        }
        delegate bool Callback(IntPtr handle, IntPtr dc, IntPtr rect, IntPtr data);
        [DllImport("user32.dll")] static extern bool EnumDisplayMonitors(IntPtr dc, IntPtr clip, Callback callback, IntPtr data);
        [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern bool GetMonitorInfo(IntPtr handle, ref MonitorInfo info);
        [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
        [DllImport("shcore.dll")] static extern int GetDpiForMonitor(IntPtr monitor, int type, out uint x, out uint y);

        public Rectangle Bounds { get; private set; }
        public bool Primary { get; private set; }
        public string Device { get; private set; }
        public int Dpi { get; private set; }
        public string Key { get; private set; }

        // Include the complete ordered layout, so hot-plugging another
        // monitor invalidates an in-flight target even at identical bounds.
        public static string LayoutKey(int index, string[] ids, Rectangle[] rectangles, int[] dpis) {
            if (index < 0 || index >= ids.Length || rectangles.Length != ids.Length || dpis.Length != ids.Length)
                throw new InvalidOperationException("DISPLAY_UNAVAILABLE");
            var parts = new List<string>();
            for (int i = 0; i < ids.Length; i++) {
                var b = rectangles[i];
                if (String.IsNullOrEmpty(ids[i]) || b.Width <= 0 || b.Height <= 0 || dpis[i] <= 0)
                    throw new InvalidOperationException("DISPLAY_UNAVAILABLE");
                parts.Add(String.Join("|", ids[i], b.X, b.Y, b.Width, b.Height, dpis[i]));
            }
            return index.ToString(System.Globalization.CultureInfo.InvariantCulture) + ":" + String.Join(";", parts);
        }

        public static IntPtr PhysicalPixels() {
            try {
                IntPtr previous = SetThreadDpiAwarenessContext(new IntPtr(-4));
                if (previous == IntPtr.Zero) previous = SetThreadDpiAwarenessContext(new IntPtr(-3));
                return previous;
            } catch (EntryPointNotFoundException) { return IntPtr.Zero; }
        }

        public static Display[] All() {
            var previous = PhysicalPixels();
            try {
                var list = new List<Display>();
                bool ok = EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, delegate(IntPtr h, IntPtr dc, IntPtr rect, IntPtr data) {
                    var info = new MonitorInfo { size = Marshal.SizeOf(typeof(MonitorInfo)) };
                    if (!GetMonitorInfo(h, ref info)) return false;
                    uint dx, dy;
                    if (GetDpiForMonitor(h, 0, out dx, out dy) != 0 || dx == 0) return false;
                    list.Add(new Display {
                        Device = info.device, Primary = (info.flags & 1) != 0, Dpi = (int)dx,
                        Bounds = Rectangle.FromLTRB(info.left, info.top, info.right, info.bottom)
                    });
                    return true;
                }, IntPtr.Zero);
                if (!ok || list.Count == 0) throw new InvalidOperationException("DISPLAY_UNAVAILABLE");
                // Preserve the original secondary order used by DSH.
                int primary = list.FindIndex(delegate(Display d) { return d.Primary; });
                if (primary < 0) throw new InvalidOperationException("DISPLAY_UNAVAILABLE");
                if (primary != 0) {
                    Display first = list[primary];
                    list.RemoveAt(primary);
                    list.Insert(0, first);
                }
                var ids = list.ConvertAll(d => d.Device).ToArray();
                var boxes = list.ConvertAll(d => d.Bounds).ToArray();
                var dpis = list.ConvertAll(d => d.Dpi).ToArray();
                for (int i = 0; i < list.Count; i++) list[i].Key = LayoutKey(i, ids, boxes, dpis);
                return list.ToArray();
            } finally {
                if (previous != IntPtr.Zero) SetThreadDpiAwarenessContext(previous);
            }
        }

        public static Display At(int index) {
            var list = All();
            if (index < 0 || index >= list.Length) throw new InvalidOperationException("DISPLAY_UNAVAILABLE");
            return list[index];
        }
    }
}
