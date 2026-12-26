using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

// 整个界面画在一个窗口句柄上, 与多数游戏相同. 语法限于 C# 5, Windows PowerShell 5.1 也能编译.
public sealed class AliceTestWindow : Form
{
    const int Wide = 1280, High = 720;
    static readonly Rectangle Scene = new Rectangle(0, 56, 820, 414);
    static readonly string[] Orders = { "蓝色", "红色", "绿色", "蓝色", "绿色", "红色" };

    sealed class Spot
    {
        public string Id, Text;
        public RectangleF Box;
        public Color Fill = Color.FromArgb(58, 96, 148);
        public float Size = 20;
        public Func<double, PointF> Path;
        public Action Act;
        public double PressedAt = -1, HiddenUntil;
        public bool Field, Pulse;
    }

    readonly List<Spot> spots = new List<Spot>();
    readonly Stopwatch clock = Stopwatch.StartNew();
    readonly StreamWriter log;
    readonly Point corner;
    readonly bool animated;
    readonly double speed;
    readonly Bitmap lower = Waves(96, 1, Color.FromArgb(52, 84, 112), Color.FromArgb(128, 92, 140), 255);
    readonly Bitmap upper = Waves(128, -1, Color.FromArgb(30, 60, 64), Color.FromArgb(150, 130, 90), 110);
    readonly System.Windows.Forms.Timer ticker = new System.Windows.Forms.Timer();
    readonly Dictionary<float, Font> fonts = new Dictionary<float, Font>();
    readonly Dictionary<string, int> counts = new Dictionary<string, int>();

    double now;
    Spot pressed, focused;
    string message = "欢迎来到炼金工坊", typed = "", recipe = "", potion = "";
    int materials, order;
    double brewAt = -1, summonAt = -1;

    public static void Run(string logFile, string title, int x, int y, bool animated, double speed, bool dpiAware)
    {
        var ui = new Thread(delegate()
        {
            // 窗口沿用创建线程的 DPI 设置, 与宿主进程无关.
            SetThreadDpiAwarenessContext(new IntPtr(dpiAware ? -4 : -1));
            // 出错时直接退出. 默认做法是在屏幕上弹出一个对话框.
            Application.ThreadException += delegate(object sender, ThreadExceptionEventArgs e) { Fail(e.Exception); };
            try
            {
                using (var window = new AliceTestWindow(logFile, title, new Point(x, y), animated, speed)) Application.Run(window);
            }
            catch (Exception error) { Fail(error); }
        });
        ui.SetApartmentState(ApartmentState.STA);
        ui.Start();
        ui.Join();
    }

    static void Fail(Exception error)
    {
        Console.Error.WriteLine(error);
        Environment.Exit(1);
    }

    AliceTestWindow(string logFile, string title, Point corner, bool animated, double speed)
    {
        this.corner = corner;
        this.animated = animated;
        this.speed = speed;
        log = new StreamWriter(new FileStream(logFile, FileMode.Create, FileAccess.Write, FileShare.Read), new UTF8Encoding(false));
        log.AutoFlush = true;
        Text = title;
        AutoScaleMode = AutoScaleMode.None;
        FormBorderStyle = FormBorderStyle.FixedSingle;
        MaximizeBox = MinimizeBox = ShowInTaskbar = false;
        StartPosition = FormStartPosition.Manual;
        Location = corner;
        ClientSize = new Size(Wide, High);
        SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint | ControlStyles.OptimizedDoubleBuffer, true);
        Lay();
        ticker.Interval = 30;
        ticker.Tick += delegate { Advance(); };
    }

    protected override bool ShowWithoutActivation { get { return true; } }

    protected override CreateParams CreateParams
    {
        get
        {
            var value = base.CreateParams;
            value.ExStyle |= 0x08000000 | 0x00000080; // WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW
            return value;
        }
    }

    void Lay()
    {
        Add("start", "开始冒险", 840, 72, 130, 42, delegate { Say("冒险 " + Count("start") + " 次"); });
        Add("map", "查看地图", 985, 72, 130, 42, delegate { Say("地图看了 " + Count("map") + " 次"); });
        Add("bag", "打开背包", 1130, 72, 130, 42, delegate { Say("背包开了 " + Count("bag") + " 次"); });
        Add("summon", "远程召唤", 840, 134, 130, 42, delegate { summonAt = now + 1.5; });
        Add("door", "锁住的门", 985, 134, 130, 42, null);
        Add("take", "领取材料", 840, 236, 130, 42, delegate
        {
            Step("take", materials < 3);
            materials = 3;
            Say("材料已备齐");
        });
        Add("red", "红色药水", 840, 292, 130, 42, delegate { Pick("红色"); }).Fill = Color.FromArgb(150, 58, 62);
        Add("blue", "蓝色药水", 985, 292, 130, 42, delegate { Pick("蓝色"); }).Fill = Color.FromArgb(52, 84, 168);
        Add("green", "绿色药水", 1130, 292, 130, 42, delegate { Pick("绿色"); }).Fill = Color.FromArgb(48, 118, 74);
        Add("brew", "合成", 840, 348, 130, 42, Brew);
        Add("submit", "提交", 985, 348, 130, 42, Submit);

        // 半透明, 背景动画会透过来.
        Add("herb", "采集草药", 330, 404, 150, 46, delegate { Say("草药 " + Count("herb") + " 份"); }).Fill = Color.FromArgb(120, 24, 52, 40);
        // 大小和颜色一直在变, 位置不动.
        Add("next", "点击继续", 600, 404, 150, 46, delegate { Say("继续 " + Count("next") + " 次"); }).Pulse = true;
        Add("merchant", "流动商人", 0, 0, 140, 44, delegate { Say("商人来访 " + Count("merchant") + " 次"); }).Path = delegate(double t)
        {
            // 在 40 到 640 之间匀速往返, 每秒 150 像素.
            double at = t * 150 % 1200;
            return new PointF((float)(40 + (at < 600 ? at : 1200 - at)), 84);
        };
        Add("chest", "漂浮宝箱", 0, 0, 140, 44, delegate { Say("宝箱打开 " + Count("chest") + " 次"); }).Path = delegate(double t)
        {
            return new PointF((float)(340 + 240 * Math.Sin(t * 0.6)), (float)(240 + 56 * Math.Sin(t * 1.3)));
        };

        Add("name", "", 96, 492, 250, 42, null).Field = true;
        Add("register", "登记", 362, 492, 90, 42, delegate { Register(); });
        Add("gift", "限时礼包", 560, 492, 130, 42, delegate
        {
            Say("礼包已领走");
            Find("gift").HiddenUntil = now + 4;
        }).Fill = Color.FromArgb(150, 104, 40);
        var help = Add("help", "帮助", 1190, 500, 44, 22, delegate { Say("帮助 " + Count("help") + " 次"); });
        help.Size = 13;

        // 两个按钮的样子, 文字和四周都一样, 只有位置不同.
        Add("same-left", "确认", 160, 636, 120, 42, delegate { Say("左边确认"); });
        Add("same-right", "确认", 1000, 636, 120, 42, delegate { Say("右边确认"); });
    }

    Spot Add(string id, string text, float x, float y, float w, float h, Action act)
    {
        var spot = new Spot { Id = id, Text = text, Box = new RectangleF(x, y, w, h), Act = act };
        spots.Add(spot);
        return spot;
    }

    Spot Find(string id) { return spots.Find(delegate(Spot spot) { return spot.Id == id; }); }

    int Count(string id)
    {
        int value;
        counts.TryGetValue(id, out value);
        return counts[id] = value + 1;
    }

    void Say(string text) { message = text; }

    void Pick(string color)
    {
        recipe = color;
        Step("recipe", color == Target());
        Say("选了" + color + "配方");
    }

    void Brew()
    {
        bool ready = materials == 3 && recipe != "" && brewAt < 0;
        Step("brew", ready);
        if (!ready) { Say(materials < 3 ? "材料不够" : recipe == "" ? "还没选配方" : "正在合成"); return; }
        materials = 0;
        brewAt = now + 0.8;
        Say("正在合成");
    }

    void Submit()
    {
        bool right = potion == Target();
        Step("submit", right);
        if (potion == "") { Say("还没有药水"); return; }
        Say(right ? "委托完成" : "药水不对");
        if (right) order++;
        potion = "";
    }

    void Register()
    {
        Say(typed == "" ? "还没写名字" : "你好, " + typed);
        Write("register", "value", typed);
    }

    string Target() { return Orders[order % Orders.Length]; }

    void Step(string step, bool ok) { Write("task", "step", step, "ok", ok, "order", order + 1, "target", Target()); }

    void Advance()
    {
        now = clock.Elapsed.TotalSeconds;
        foreach (var spot in spots)
        {
            if (spot.Path == null) continue;
            var at = spot.Path(animated ? now * speed : 0);
            spot.Box = new RectangleF(at.X, at.Y, spot.Box.Width, spot.Box.Height);
        }
        if (summonAt >= 0 && now >= summonAt)
        {
            summonAt = -1;
            Say("召唤完成 " + Count("summon") + " 次");
            Write("effect", "control", "summon");
        }
        if (brewAt >= 0 && now >= brewAt)
        {
            brewAt = -1;
            potion = recipe;
            recipe = "";
            Say("合成完成");
            Write("effect", "control", "brew");
        }
        if (animated) Invalidate();
    }

    // 斜向渐变条纹. 两层叠加并朝不同方向移动, 场景里的每个像素随时都在变.
    static Bitmap Waves(int size, int slant, Color from, Color to, int alpha)
    {
        using (var tile = new Bitmap(size, size))
        {
            for (int x = 0; x < size; x++) for (int y = 0; y < size; y++)
            {
                double part = 1 - Math.Abs(((x + slant * y + size) % size) * 2.0 / size - 1);
                Func<byte, byte, int> mix = delegate(byte a, byte b) { return (int)(a + (b - a) * part); };
                tile.SetPixel(x, y, Color.FromArgb(alpha, mix(from.R, to.R), mix(from.G, to.G), mix(from.B, to.B)));
            }
            // 预先铺满并多出一格, 每帧只需平移. 每帧重新平铺会占满界面线程, 拖慢截图.
            var sheet = new Bitmap(Scene.Width + size, Scene.Height + size, PixelFormat.Format32bppPArgb);
            using (var g = Graphics.FromImage(sheet))
            using (var brush = new TextureBrush(tile)) g.FillRectangle(brush, 0, 0, sheet.Width, sheet.Height);
            return sheet;
        }
    }

    static int Slide(double distance, int size) { return (int)((distance % size + size) % size) - size; }

    protected override void OnPaint(PaintEventArgs e)
    {
        var g = e.Graphics;
        g.SmoothingMode = SmoothingMode.AntiAlias;
        g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
        g.Clear(Color.FromArgb(28, 32, 42));

        double t = animated ? now : 0;
        g.SetClip(Scene);
        g.DrawImageUnscaled(lower, Scene.X + Slide(t * 140, 96), Scene.Y + Slide(t * 60, 96));
        g.DrawImageUnscaled(upper, Scene.X + Slide(-t * 90, 128), Scene.Y + Slide(t * 70, 128));
        for (int i = 0; i < 60; i++)
        {
            float x = (float)((i * 97 + t * (30 + i % 7 * 14)) % (Scene.Width + 40)) - 20;
            float y = Scene.Y + (float)((i * 53 + t * (50 + i % 5 * 22)) % (Scene.Height + 40)) - 20;
            int size = 16 + i % 5 * 4;
            var tint = Color.FromArgb(150, 170 + i % 4 * 20, 190, 120 + i % 6 * 20);
            using (var brush = new SolidBrush(tint)) g.FillEllipse(brush, x, y, size, size);
        }
        g.ResetClip();

        using (var bar = new SolidBrush(Color.FromArgb(38, 44, 58))) g.FillRectangle(bar, 0, 570, Wide, 150);
        Put(g, "炼金工坊", 26, 20, 10, Color.Gainsboro);
        Put(g, "委托 " + (order + 1) + ": " + Target() + "药水 1 瓶", 20, 200, 15, Color.Khaki);
        Put(g, message, 20, 840, 15, Color.LightGreen);
        Put(g, "合成台", 20, 840, 199, Color.Gainsboro);
        Put(g, "材料 " + materials + "/3", 18, 985, 200, Color.Gainsboro);
        Put(g, "药水: " + (potion == "" ? "无" : potion), 18, 1130, 200, Color.Gainsboro);
        Put(g, "配方: " + (recipe == "" ? "未选" : recipe), 18, 840, 408, Color.Gainsboro);
        Put(g, "名字", 20, 40, 500, Color.Gainsboro);

        foreach (var spot in spots)
        {
            if (now < spot.HiddenUntil) continue;
            bool lit = now - spot.PressedAt < 0.15 && spot.PressedAt >= 0 && spot.Act != null;
            double beat = spot.Pulse && animated ? Math.Sin(now * 4) : 0;
            int glow = (int)(beat * 30);
            var color = Color.FromArgb(spot.Fill.A, spot.Fill.R + glow, spot.Fill.G + glow, spot.Fill.B + glow);
            using (var shape = Round(spot.Box))
            using (var fill = new SolidBrush(spot.Field ? Color.FromArgb(18, 21, 28) : lit ? ControlPaint.Light(color) : color))
            using (var edge = new Pen(spot == focused ? Color.White : Color.FromArgb(150, 170, 200), 1.6f))
            {
                g.FillPath(fill, shape);
                g.DrawPath(edge, shape);
            }
            if (spot.Field)
            {
                Put(g, typed, 20, spot.Box.X + 10, spot.Box.Y + 8, Color.White);
                continue;
            }
            float points = (float)Math.Round((spot.Size + beat * 2) * 4) / 4;
            var area = g.MeasureString(spot.Text, FontOf(points), PointF.Empty, StringFormat.GenericTypographic);
            float left = spot.Box.X + (spot.Box.Width - area.Width) / 2, top = spot.Box.Y + (spot.Box.Height - area.Height) / 2;
            Put(g, spot.Text, points, left, top, Color.White);
        }
    }

    Font FontOf(float size)
    {
        Font font;
        if (!fonts.TryGetValue(size, out font)) fonts[size] = font = new Font("Microsoft YaHei UI", size, GraphicsUnit.Pixel);
        return font;
    }

    void Put(Graphics g, string text, float size, float x, float y, Color color)
    {
        using (var brush = new SolidBrush(color)) g.DrawString(text, FontOf(size), brush, x, y, StringFormat.GenericTypographic);
    }

    static GraphicsPath Round(RectangleF box)
    {
        var path = new GraphicsPath();
        path.AddArc(box.X, box.Y, 10, 10, 180, 90);
        path.AddArc(box.Right - 10, box.Y, 10, 10, 270, 90);
        path.AddArc(box.Right - 10, box.Bottom - 10, 10, 10, 0, 90);
        path.AddArc(box.X, box.Bottom - 10, 10, 10, 90, 90);
        path.CloseFigure();
        return path;
    }

    Spot HitAt(int x, int y)
    {
        for (int i = spots.Count - 1; i >= 0; i--)
        {
            if (now >= spots[i].HiddenUntil && spots[i].Box.Contains(x, y)) return spots[i];
        }
        return null;
    }

    void Press(int x, int y)
    {
        pressed = HitAt(x, y);
        focused = pressed != null && pressed.Field ? pressed : null;
        if (pressed != null) pressed.PressedAt = now;
        // dx 和 dy 是落点离控件中心的距离, 用来衡量跟踪移动目标的误差.
        Write("down", "x", x, "y", y, "control", pressed == null ? null : pressed.Id,
            "dx", pressed == null ? 0 : (int)(x - pressed.Box.X - pressed.Box.Width / 2),
            "dy", pressed == null ? 0 : (int)(y - pressed.Box.Y - pressed.Box.Height / 2),
            "foreground", GetForegroundWindow() == Handle);
        Invalidate();
    }

    void Release(int x, int y)
    {
        var spot = HitAt(x, y);
        Write("up", "x", x, "y", y, "control", spot == null ? null : spot.Id);
        if (spot != null && spot == pressed)
        {
            Write("click", "x", x, "y", y, "control", spot.Id, "text", spot.Text);
            if (spot.Act != null) spot.Act();
        }
        pressed = null;
        Invalidate();
    }

    void Type(char value)
    {
        Write("char", "char", value.ToString(), "control", focused == null ? null : focused.Id);
        if (focused == null) return;
        if (value == '\r') Register();
        else if (value == '\b') { if (typed.Length > 0) typed = typed.Substring(0, typed.Length - 1); }
        else if (!char.IsControl(value) && typed.Length < 40) typed += value;
        Write("text", "control", focused.Id, "value", typed);
        Invalidate();
    }

    protected override void OnShown(EventArgs e)
    {
        base.OnShown(e);
        Advance();
        ticker.Start();
        var origin = PointToScreen(Point.Empty);
        string ready = Write("ready", "pid", Process.GetCurrentProcess().Id, "title", Text,
            "width", ClientSize.Width, "height", ClientSize.Height, "x", origin.X, "y", origin.Y,
            "foreground", GetForegroundWindow() == Handle);
        Console.Out.WriteLine(ready);
        Console.Out.Flush();

        // 启动它的进程关闭标准输入或退出时, 窗口随之关闭.
        var watch = new Thread(delegate()
        {
            while (Console.In.ReadLine() != null) { }
            try { BeginInvoke(new Action(Close)); }
            catch (InvalidOperationException) { }
        });
        watch.IsBackground = true;
        watch.Start();
    }

    protected override void OnFormClosed(FormClosedEventArgs e)
    {
        ticker.Stop();
        Write("closed");
        log.Dispose();
        base.OnFormClosed(e);
    }

    string Write(string type, params object[] fields)
    {
        var line = new StringBuilder("{\"t\":").Append((long)(DateTime.UtcNow - new DateTime(1970, 1, 1)).TotalMilliseconds);
        line.Append(",\"type\":").Append(Quote(type));
        for (int i = 0; i < fields.Length; i += 2)
        {
            object value = fields[i + 1];
            line.Append(',').Append(Quote((string)fields[i])).Append(':').Append(
                value == null ? "null" : value is bool ? ((bool)value ? "true" : "false") :
                value is string ? Quote((string)value) : Convert.ToString(value, CultureInfo.InvariantCulture));
        }
        string text = line.Append('}').ToString();
        log.WriteLine(text);
        return text;
    }

    static string Quote(string value)
    {
        var text = new StringBuilder("\"");
        foreach (char c in value)
        {
            if (c == '"' || c == '\\') text.Append('\\').Append(c);
            else if (c < ' ') text.Append("\\u").Append(((int)c).ToString("x4"));
            else text.Append(c);
        }
        return text.Append('"').ToString();
    }

    // 输入消息在这里处理完, 不交给系统默认过程, 避免它捕获鼠标或移动焦点.
    protected override void WndProc(ref Message m)
    {
        int packed = unchecked((int)m.LParam.ToInt64());
        int x = (short)(packed & 0xFFFF), y = (short)(packed >> 16);
        switch (m.Msg)
        {
            case 0x0006: // WM_ACTIVATE
                Write("activate", "foreground", GetForegroundWindow() == Handle);
                m.Result = IntPtr.Zero;
                return;
            case 0x0021: // WM_MOUSEACTIVATE
                m.Result = new IntPtr(3); // MA_NOACTIVATE
                return;
            case 0x0046: // WM_WINDOWPOSCHANGING
                // 屏幕布局变化时系统会把窗口挪回可见范围, 这里固定位置.
                var place = (WindowPos)Marshal.PtrToStructure(m.LParam, typeof(WindowPos));
                place.X = corner.X;
                place.Y = corner.Y;
                place.Flags |= 0x0010; // SWP_NOACTIVATE
                Marshal.StructureToPtr(place, m.LParam, false);
                break;
            case 0x0100: // WM_KEYDOWN
            case 0x0101: // WM_KEYUP
                // 方向键和小键盘的扫描码相同, 只靠 gray 这一位区分.
                Write(m.Msg == 0x0100 ? "keydown" : "keyup", "key", ((Keys)m.WParam.ToInt64()).ToString(),
                    "control", focused == null ? null : focused.Id, "scan", packed >> 16 & 0xFF, "gray", (packed & 1 << 24) != 0);
                return;
            case 0x0102: // WM_CHAR
                Type((char)m.WParam.ToInt64());
                return;
            case 0x0200: // WM_MOUSEMOVE
                if (pressed != null) Write("move", "x", x, "y", y);
                return;
            case 0x0201: // WM_LBUTTONDOWN
                Press(x, y);
                return;
            case 0x0202: // WM_LBUTTONUP
                Release(x, y);
                return;
            case 0x020A: // WM_MOUSEWHEEL
                var spun = PointToClient(new Point(x, y));
                Write("wheel", "x", spun.X, "y", spun.Y, "delta", (int)(short)(m.WParam.ToInt64() >> 16));
                return;
            case 0x02E0: // WM_DPICHANGED
                return;
        }
        base.WndProc(ref m);
    }

    [StructLayout(LayoutKind.Sequential)]
    struct WindowPos { public IntPtr Window, After; public int X, Y, Width, Height; public uint Flags; }

    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
}
