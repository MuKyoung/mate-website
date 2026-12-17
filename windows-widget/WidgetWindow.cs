using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Effects;
using System.Windows.Shapes;
using System.Windows.Threading;

namespace MateCalendar
{
    /// <summary>
    /// 바탕화면 캘린더 위젯. 배치 · 크기 · 색은 Calendr 의 본 화면(MainViewController · CalendarView · EventView)을 옮겼다.
    /// 모든 길이는 Calendr 의 pt 단위로 적고 화면에는 Settings.Scale 배로 그린다(기본 1.5).
    ///
    ///   머리      2026년 11월                 ‹  ○  ›
    ///   달력      일 월 화 수 목 금 토 (주말 칸 바탕 · 이번 달 테두리 · 오늘 파란 테두리 · 일정 점)
    ///   도구      📌                          ☰  📅  ⋯
    ///   요약      ▍기한 지남: 2   ▍오늘: 3
    ///   목록      ── 오늘 ──  ▍○ 작업 제목 …
    ///
    /// 넓게 펼친 화면(Settings.Layout = wide) - 왼쪽은 큰 달력 칸마다 그날 마감 작업 제목, 오른쪽은 고른 날의 목록
    ///   2026년 11월  ‹ ○ ›                    [업데이트 설치] 📌 ☰ 📅 ⤡ ⋯
    ///   일 │ 월 │ … (칸: 날짜 · ▍작업 제목 · +2개 더)          │ ▍기한 지남: 2  ▍오늘: 3
    ///                                                        │ ── 오늘 ──  ▍○ 작업 제목 …
    /// </summary>
    internal sealed class WidgetWindow : Window
    {
        // Calendr 의 값(pt)
        private const double M = 8;            // MainStackView.margin
        private const double Cell = 25;        // CalendarViewModel.cellSize
        private const double WeekRatio = 0.85; // weekNumberCellRatio
        private const double Radius = 10;      // 팝오버 모서리
        private const double Pad = 14;         // 그림자 자리
        private const double ListHeight = 196; // 목록 칸 높이(위젯이라 고정, 화면이 작으면 줄인다)
        private const double MinList = 112;    // 화면이 작아도 목록은 이만큼(작업 서너 개)
        private const double Gap = 4;          // mainStackSpacing
        private const double Edge = 16;        // 작업 영역 가장자리와 카드 사이(DIP)

        // 넓게 펼친 화면(pt)
        private const double WCell = 90;       // 날짜 칸 폭
        private const double WRow = 64;        // 날짜 칸 높이 - 작업 제목 세 줄(화면이 낮으면 WMinRow 까지 줄인다)
        private const double WMinRow = 44;
        private const double WWeekday = 18;    // 요일 줄
        private const double WWeekCol = 22;    // 주 번호 칸
        private const double WList = 260;      // 오른쪽 목록 폭
        private const double WGap = 12;        // 달력과 목록 사이
        private const double DayH = 16;        // 칸 위 날짜 줄
        private const double ChipH = 13;       // 칸 안 작업 한 줄
        private const double WideFixed = M + 22 + 2 * Gap + WWeekday + M; // 날짜 칸 여섯 줄을 뺀 카드 높이

        /// <summary>점검용(--work) - 작업 영역(DIP)을 흉내 내 작은 화면에서 맞춰지는지 본다</summary>
        internal static double? WorkOverride, WorkWidthOverride;

        /// <summary>'672' 는 높이만, '1280x672' 는 폭과 높이</summary>
        internal static void SetWorkOverride(string v)
        {
            var parts = v.ToLowerInvariant().Split('x');
            if (parts.Length == 2)
            {
                WorkWidthOverride = double.Parse(parts[0], CultureInfo.InvariantCulture);
                WorkOverride = double.Parse(parts[1], CultureInfo.InvariantCulture);
            }
            else WorkOverride = double.Parse(v, CultureInfo.InvariantCulture);
        }

        private static readonly string[] WeekDays = { "일", "월", "화", "수", "목", "금", "토" };
        private static readonly string[] Palette = { "blue", "violet", "teal", "pink", "sky", "plum", "brown", "gray" };

        private readonly Controller _c;
        private readonly DesktopPin _pin;
        private Theme _t;
        private readonly ScaleTransform _scale = new ScaleTransform(1, 1);
        private readonly Grid _outer = new Grid();
        private readonly Grid _card = new Grid();
        private readonly Border _glass = new Border();
        private readonly Border _tint = new Border();
        private readonly StackPanel _stack = new StackPanel();

        private DateTime _today = DateTime.Today;
        private DateTime _selected = DateTime.Today;
        private DateTime _month = new DateTime(DateTime.Today.Year, DateTime.Today.Month, 1);
        private DateTime? _hover;
        private readonly List<(DateTime date, Border border)> _cells = new List<(DateTime, Border)>();
        private Dictionary<DateTime, List<TaskItem>> _byDate = new Dictionary<DateTime, List<TaskItem>>();
        private Dictionary<string, int> _memberIndex = new Dictionary<string, int>();
        private Dictionary<string, string> _memberName = new Dictionary<string, string>();
        private Dictionary<string, string> _domainColor = new Dictionary<string, string>();

        private ScrollViewer? _scroll;
        private StackPanel? _list;
        private bool _dragging;
        private Native.POINT _dragStart;
        private Native.RECT _dragRect;
        private string _backdropKey = "";
        private readonly DispatcherTimer _clock = new DispatcherTimer();
        private bool _placed;
        private double _listH = ListHeight;  // 이번에 그린 목록 높이(pt)
        private double _fixedPt;             // 목록을 뺀 카드 높이(pt)
        private bool _overdueOpen;           // 기한 지난 작업을 펼쳤는지(다른 날을 고르면 다시 접는다)
        private readonly Dictionary<string, Border> _tabs = new Dictionary<string, Border>(); // 요약 줄 탭(due · work · late) - 점검용
        private FrameworkElement? _sortButton, _filterButton; // 진행 보기의 정렬 · 거르기 단추 - 점검용
        private readonly List<string> _rowTitles = new List<string>(); // 목록에 그린 작업 제목 순서 - 점검용
        private bool _fadeUp, _fadeDown;
        private string _fitKey = "";         // 이번에 맞춘 크기(화면이 바뀌어 맞춤이 달라졌는지 본다)

        public IntPtr Handle { get; private set; }

        public WidgetWindow(Controller controller)
        {
            _c = controller;
            _t = Theme.Create(_c.Settings.Appearance, _c.Settings.Transparency);

            Title = "MATE 캘린더";
            WindowStyle = WindowStyle.None;
            AllowsTransparency = true;
            Background = Brushes.Transparent;
            ResizeMode = ResizeMode.NoResize;
            ShowInTaskbar = false;
            ShowActivated = false;
            Topmost = false;
            SizeToContent = SizeToContent.WidthAndHeight;
            UseLayoutRounding = true;
            SnapsToDevicePixels = true;
            FontFamily = Theme.Font;
            Language = System.Windows.Markup.XmlLanguage.GetLanguage("ko-KR");
            TextOptions.SetTextFormattingMode(this, TextFormattingMode.Ideal);
            Left = -32000; // 자리는 처음 그린 뒤 정한다(설정의 화면 좌표)
            Top = -32000;

            _pin = new DesktopPin(this);

            _outer.LayoutTransform = _scale;
            _card.Margin = new Thickness(Pad);
            _card.Children.Add(_glass);
            _card.Children.Add(_tint);
            _card.Children.Add(_stack);
            _outer.Children.Add(_card);
            AddResizeGrips();
            Content = _outer;

            _glass.CornerRadius = new CornerRadius(Radius);
            _tint.CornerRadius = new CornerRadius(Radius);
            _tint.BorderThickness = new Thickness(0.6);
            _stack.Margin = new Thickness(0, M, 0, 0);
            _card.SizeChanged += (s, e) =>
                _stack.Clip = new RectangleGeometry(new Rect(0, -M, e.NewSize.Width, e.NewSize.Height), Radius, Radius);

            SourceInitialized += (s, e) =>
            {
                Handle = new WindowInteropHelper(this).Handle;
                HwndSource.FromHwnd(Handle)?.AddHook(WndProc);
            };
            // Loaded 는 창 핸들보다 먼저 올 수 있다(이 PC 에서 확인) - 처음 그린 뒤 크기가 정해졌을 때 자리를 잡는다
            ContentRendered += (s, e) => PlaceFirst();
            SizeChanged += (s, e) =>
            {
                if (!IsLoaded) return;
                if (_resizing) { AnchorResize(e.NewSize); return; }
                // 크기가 바뀌면(배수 · 요약 줄 · 화면 맞춤) 카드가 작업 영역 밖으로 나가지 않게
                Dispatcher.BeginInvoke(new Action(KeepOnScreen), DispatcherPriority.Loaded);
                QueueBackdrop();
            };

            // 자정이 지나면 오늘을 옮긴다
            _clock.Interval = TimeSpan.FromSeconds(30);
            _clock.Tick += (s, e) =>
            {
                if (DateTime.Today != _today)
                {
                    bool followToday = _selected == _today;
                    _today = DateTime.Today;
                    if (followToday)
                    {
                        _selected = _today;
                        _month = new DateTime(_today.Year, _today.Month, 1);
                    }
                    Render();
                }
            };
            _clock.Start();

            Render();
        }

        public DesktopPin Pin => _pin;

        /* ── 자리 ─────────────────────────────────────── */

        private void PlaceFirst()
        {
            if (Handle == IntPtr.Zero) return;
            Native.GetWindowRect(Handle, out var r);
            int w = r.Width, h = r.Height;
            int x, y;
            var s = _c.Settings;
            if (s.X.HasValue && s.Y.HasValue && OnScreen(SavedLeft(w), s.Y.Value, w, h))
            {
                x = SavedLeft(w);
                y = s.Y.Value;
            }
            else
            {
                // 주 모니터 작업 영역의 오른쪽 위 - 바탕화면 아이콘은 보통 왼쪽 위에 있다.
                // 창 둘레의 그림자 자리(Pad)는 투명하니 카드 자체가 가장자리에서 Edge 만큼 떨어지게 둔다
                var mon = Native.MonitorAt(0, 0);
                double k = Native.DpiAt(0, 0) / 96.0;
                int pad = PadPx();
                x = mon.rcWork.Right - w + pad - (int)Math.Round(Edge * k);
                y = mon.rcWork.Top - pad + (int)Math.Round(Edge * k);
            }
            ClampToWork(ref x, ref y, w, h);
            if (!Native.SetWindowPos(Handle, IntPtr.Zero, x, y, 0, 0, Native.SWP_NOSIZE | Native.SWP_NOZORDER | Native.SWP_NOACTIVATE))
                Program.Log($"place failed {x},{y}");
            _placed = true;
            _pin.ToBottom();
            QueueBackdrop();
        }

        /// <summary>창 둘레 그림자 자리(Pad)의 화면 픽셀</summary>
        private int PadPx()
        {
            double dpi = Handle != IntPtr.Zero ? Native.GetDpiForWindow(Handle) / 96.0 : 1;
            return (int)Math.Round(Pad * _scale.ScaleX * dpi);
        }

        /// <summary>카드(그림자 자리를 뺀 창)가 그 모니터 작업 영역 안에 다 들어오게 자리를 옮긴다</summary>
        private void ClampToWork(ref int x, ref int y, int w, int h)
        {
            int pad = PadPx();
            var work = Native.MonitorAt(x + w / 2, y + pad + Math.Min(h / 2, 60)).rcWork;
            if (x + w - pad > work.Right) x = work.Right - w + pad;
            if (x + pad < work.Left) x = work.Left - pad;
            if (y + h - pad > work.Bottom) y = work.Bottom - h + pad;
            if (y + pad < work.Top) y = work.Top - pad;
        }

        /// <summary>크기가 바뀐 뒤 - 기본 자리면 오른쪽 위에 다시 맞추고, 옮겨 둔 자리면 화면 안으로만 당긴다(저장한 자리는 그대로)</summary>
        private void KeepOnScreen()
        {
            if (!_placed || _dragging || Handle == IntPtr.Zero) return;
            Native.GetWindowRect(Handle, out var r);
            if (!_c.Settings.X.HasValue || !_c.Settings.Y.HasValue || !OnScreen(SavedLeft(r.Width), _c.Settings.Y.Value, r.Width, r.Height))
            {
                PlaceFirst();
                return;
            }
            // 저장한 자리에서 다시 맞춘다 - 넓게 펼쳐 화면 밖으로 밀려 당겼던 카드도 접으면 원래 자리로 돌아온다
            int x = SavedLeft(r.Width), y = _c.Settings.Y.Value;
            ClampToWork(ref x, ref y, r.Width, r.Height);
            if (x != r.Left || y != r.Top)
                Native.SetWindowPos(Handle, IntPtr.Zero, x, y, 0, 0, Native.SWP_NOSIZE | Native.SWP_NOZORDER | Native.SWP_NOACTIVATE);
        }

        /// <summary>
        /// 저장한 자리의 창 왼쪽(화면 픽셀). 화면 오른쪽 반에 옮겨 둔 카드는 오른쪽 끝을 지킨다 -
        /// 넓게 펼치거나 크기를 바꾸면 왼쪽으로 자라고, 가장자리에서 떨어진 거리는 그대로다
        /// </summary>
        private int SavedLeft(int w)
        {
            var s = _c.Settings;
            int x = s.X!.Value;
            if (!s.W.HasValue) return x;
            int cx = x + s.W.Value / 2;
            var work = Native.MonitorAt(cx, s.Y!.Value + PadPx() + 30).rcWork;
            return cx > work.Left + work.Width / 2 ? x + s.W.Value - w : x;
        }

        /// <summary>
        /// 카드가 지금 모니터의 작업 영역 높이에 들어가게 한다 - 먼저 목록을 줄이고(MinList 까지), 그래도 넘치면 배수를 줄인다.
        /// 1080p 노트북의 150% 배율처럼 작업 영역이 700 DIP 안팎이면 1.5 배 위젯이 화면 아래로 잘렸다.
        /// </summary>
        private (double list, double scale) Fit(double fixedPt)
        {
            double scale = _c.Settings.Scale;
            var work = WorkDip();
            // 폭이 작업 영역을 넘으면(끌어서 크게 했는데 다른 모니터로 옮김) 배수부터 줄인다
            double width = 2 * M + (_c.Settings.WeekNumbers ? Cell * WeekRatio : 0) + 7 * Cell;
            if (width * scale > work.Width - 2 * Edge) scale = Math.Max(0.75, (work.Width - 2 * Edge) / width);
            double room = work.Height - 2 * Edge;
            double avail = room / scale - fixedPt;
            double want = _c.Settings.ListPt ?? ListHeight; // 가장자리를 끌어 정한 목록 높이
            if (avail >= want) return (want, scale);
            if (avail >= MinList) return (Math.Floor(avail), scale);
            return (MinList, Math.Max(0.75, room / (fixedPt + MinList)));
        }

        /// <summary>
        /// 넓게 펼친 화면의 날짜 칸 높이와 배수 - 폭이 작업 영역을 넘으면 배수를 줄이고,
        /// 높이가 넘으면 날짜 칸을 WMinRow 까지 줄인 뒤 그래도 넘으면 배수를 더 줄인다
        /// </summary>
        private (double row, double scale) WideFit()
        {
            var work = WorkDip();
            double scale = _c.Settings.WideScale;
            double roomW = work.Width - 2 * Edge, roomH = work.Height - 2 * Edge;
            double w = WideWidth();
            if (w * scale > roomW) scale = roomW / w;
            double row = Math.Floor((roomH / scale - WideFixed) / 6);
            double want = _c.Settings.WideRowPt ?? WRow; // 가장자리를 끌어 정한 칸 높이
            if (row >= want) row = want;
            else if (row < WMinRow)
            {
                row = WMinRow;
                scale = Math.Min(scale, roomH / (WideFixed + 6 * WMinRow));
            }
            return (row, Math.Max(0.75, scale));
        }

        /// <summary>넓게 펼친 화면의 날짜 칸 폭 - 가장자리를 끌어 정한 값, 없으면 90pt</summary>
        private double CellW => _c.Settings.WideCellPt ?? WCell;
        private double WideGridWidth() => (_c.Settings.WeekNumbers ? WWeekCol : 0) + 7 * CellW;
        private double WideWidth() => 2 * M + WideGridWidth() + WGap + WList;

        /// <summary>위젯이 있는(아직 안 놓였으면 놓일) 모니터의 작업 영역(DIP)</summary>
        private Size WorkDip()
        {
            Native.MONITORINFOEX mon;
            if (_placed && Handle != IntPtr.Zero) mon = Native.MonitorOf(Handle);
            else if (_c.Settings.X.HasValue && _c.Settings.Y.HasValue) mon = Native.MonitorAt(_c.Settings.X.Value, _c.Settings.Y.Value);
            else mon = Native.MonitorAt(0, 0);
            var m = mon.rcMonitor;
            double dpi = Native.DpiAt(m.Left + m.Width / 2, m.Top + m.Height / 2) / 96.0;
            return new Size(WorkWidthOverride ?? mon.rcWork.Width / dpi, WorkOverride ?? mon.rcWork.Height / dpi);
        }

        private string FitKey()
        {
            if (_c.Settings.Wide)
            {
                var (row, ws) = WideFit();
                return string.Format(CultureInfo.InvariantCulture, "w{0}|{1:F3}", row, ws);
            }
            if (_fixedPt <= 0) return "";
            var (list, scale) = Fit(_fixedPt);
            return string.Format(CultureInfo.InvariantCulture, "c{0}|{1:F3}", list, scale);
        }

        /// <summary>모니터 · 배율 · 작업 표시줄이 바뀌었거나 다른 모니터로 옮겼을 때 - 맞춤이 달라졌으면 다시 그린다</summary>
        private void Refit()
        {
            if (_fitKey == "") return;
            if (FitKey() != _fitKey) Render();
            else KeepOnScreen();
        }

        private static bool OnScreen(int x, int y, int w, int h)
        {
            // 카드 가운데가 어느 모니터 작업 영역 안에 있으면 된다
            var cx = x + w / 2;
            var cy = y + Math.Min(h / 2, 60);
            foreach (var sc in System.Windows.Forms.Screen.AllScreens)
            {
                if (sc.WorkingArea.Contains(cx, cy)) return true;
            }
            return false;
        }

        /// <summary>자리를 처음(주 모니터 오른쪽 위)으로</summary>
        public void ResetPosition()
        {
            _c.Settings.X = null;
            _c.Settings.Y = null;
            _c.Settings.W = null;
            _c.Settings.Save();
            PlaceFirst();
            Refit(); // 다른 크기의 모니터로 돌아왔으면 그 화면에 맞춘다
        }

        private IntPtr WndProc(IntPtr hwnd, int msg, IntPtr wParam, IntPtr lParam, ref bool handled)
        {
            if (msg == Native.WM_SETTINGCHANGE)
            {
                if (wParam.ToInt32() == Native.SPI_SETDESKWALLPAPER) QueueBackdrop(force: true);
                // 작업 표시줄 크기 · 자리가 바뀌었다
                else if (wParam.ToInt32() == Native.SPI_SETWORKAREA) Dispatcher.BeginInvoke(new Action(Refit), DispatcherPriority.Background);
                // Windows 의 밝게/어둡게가 바뀌었을 때만 다시 칠한다(설정 변경 알림은 자주 온다)
                else if (_c.Settings.Appearance == "system" && Theme.SystemIsDark() != _t.Dark)
                    Dispatcher.BeginInvoke(new Action(ApplyTheme), DispatcherPriority.Background);
            }
            else if (msg == Native.WM_DISPLAYCHANGE || msg == Native.WM_DPICHANGED)
            {
                QueueBackdrop(force: true);
                Dispatcher.BeginInvoke(new Action(Refit), DispatcherPriority.Background);
            }
            return IntPtr.Zero;
        }

        /* ── 흐린 바탕 ─────────────────────────────────── */

        private DispatcherOperation? _backdropOp;

        public void QueueBackdrop(bool force = false)
        {
            if (force) _backdropKey = "";
            _backdropOp?.Abort();
            _backdropOp = Dispatcher.BeginInvoke(new Action(UpdateBackdrop), DispatcherPriority.ApplicationIdle);
        }

        private void UpdateBackdrop()
        {
            if (Handle == IntPtr.Zero || _dragging || _resizing) return;
            Native.GetWindowRect(Handle, out var wr);
            double dpi = Native.GetDpiForWindow(Handle) / 96.0;
            double k = _scale.ScaleX * dpi;
            int pad = (int)Math.Round(Pad * k);
            var card = new Native.RECT { Left = wr.Left + pad, Top = wr.Top + pad, Right = wr.Right - pad, Bottom = wr.Bottom - pad };
            var key = $"{card.Left},{card.Top},{card.Right},{card.Bottom}|{Backdrop.Signature(card)}";
            if (key == _backdropKey) return;
            var bmp = Backdrop.Make(card, 34 * dpi);
            _backdropKey = bmp != null ? key : ""; // 그림을 못 읽었으면(슬라이드 쇼가 쓰는 중 등) 다음에 다시 해 본다
            _glass.Background = bmp != null
                ? new ImageBrush(bmp) { Stretch = Stretch.Fill }
                : Theme.Brush(_t.Fallback);
        }

        /// <summary>바탕화면 그림이 슬라이드 쇼로 바뀌었는지 가끔 본다</summary>
        public void CheckBackdrop() => QueueBackdrop();

        /* ── 그리기 ───────────────────────────────────── */

        public void ApplyTheme()
        {
            _t = Theme.Create(_c.Settings.Appearance, _c.Settings.Transparency);
            QueueBackdrop(force: true);
            Render();
        }

        private bool _renderAfterDrag;

        public void Render()
        {
            // 끄는 동안 다시 그리면 손잡이가 없어져 끌기가 끊긴다 - 놓을 때 그린다.
            // ⋯ 메뉴가 열려 있을 때도 - 새로 읽기가 끝나 다시 그리면 메뉴가 붙은 단추가 사라진다. 메뉴가 닫힐 때 그린다
            if (_dragging || _c.MenuIsOpen)
            {
                _renderAfterDrag = true;
                return;
            }
            // 새로 읽어 다시 그릴 때 보던 목록 자리를 지킨다(고른 날이 그대로일 때)
            double? keep = _scroll != null && _listFor == _selected ? _scroll.VerticalOffset : (double?)null;
            _t = Theme.Create(_c.Settings.Appearance, _c.Settings.Transparency);
            _glass.Effect = new DropShadowEffect
            {
                BlurRadius = 16, ShadowDepth = 3, Direction = 270, Color = Colors.Black, Opacity = _t.Dark ? 0.42 : 0.2,
            };
            if (_glass.Background == null) _glass.Background = Theme.Brush(_t.Fallback);
            _tint.Background = Theme.Brush(_t.Tint);
            _tint.BorderBrush = Theme.Brush(_t.Border);

            Index();

            _stack.Children.Clear();
            if (_c.Settings.Wide) RenderWide();
            else RenderCompact();
            if (keep.HasValue && keep.Value > 0)
            {
                var sv = _scroll;
                Dispatcher.BeginInvoke(new Action(() => sv?.ScrollToVerticalOffset(keep.Value)), DispatcherPriority.Loaded);
            }
        }

        /// <summary>작게 - 달력 · 도구 · 요약 · 목록을 위아래로</summary>
        private void RenderCompact()
        {
            // 폭은 달력(7칸 + 주 번호)으로 정한다 - 긴 작업 제목 · 안내 글이 카드를 넓히지 않고 그 안에서 줄을 바꾼다
            _stack.Width = 2 * M + (_c.Settings.WeekNumbers ? Cell * WeekRatio : 0) + 7 * Cell;
            _stack.Children.Add(Spaced(Header(), 0));
            _stack.Children.Add(new Border { Margin = new Thickness(M, Gap, M, 0), Child = BuildCalendar() });
            _stack.Children.Add(Spaced(Toolbar(), Gap));
            var update = UpdateButton(false);
            if (update != null) _stack.Children.Add(Spaced(update, Gap + 2));
            var summary = Summary();
            if (summary != null) _stack.Children.Add(Spaced(summary, Gap));

            // 목록을 뺀 높이를 재고, 화면에 맞는 목록 높이와 배수를 정한다
            double listTop = summary != null ? Gap + 2 : Gap;
            _stack.Measure(new Size(double.PositiveInfinity, double.PositiveInfinity));
            _fixedPt = _stack.DesiredSize.Height + listTop + M / 2;
            var fit = Fit(_fixedPt);
            _listH = fit.list;
            _scale.ScaleX = _scale.ScaleY = fit.scale;
            _fitKey = FitKey();
            _stack.Children.Add(ListArea(new Thickness(M / 2, listTop, M / 2, M / 2)));
        }

        /// <summary>넓게 - 위에 머리 · 도구 한 줄, 아래 왼쪽은 큰 달력, 오른쪽은 요약 · 목록</summary>
        private void RenderWide()
        {
            var (rowH, scale) = WideFit();
            _rowH = rowH;
            _scale.ScaleX = _scale.ScaleY = scale;
            _fitKey = FitKey();
            _stack.Width = WideWidth();
            _stack.Children.Add(Spaced(WideBar(), 0));

            double colH = WWeekday + 6 * rowH;
            var body = new Grid { Margin = new Thickness(M, 2 * Gap, M, M) };
            body.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(WideGridWidth()) });
            body.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(WGap) });
            body.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(WList) });
            body.Children.Add(BuildMonthGrid(rowH));

            var side = new StackPanel { Height = colH };
            Grid.SetColumn(side, 2);
            var summary = Summary();
            double sh = 0;
            if (summary != null)
            {
                summary.Margin = new Thickness(4, 2, 4, 0);
                side.Children.Add(summary);
                summary.Measure(new Size(WList, double.PositiveInfinity));
                sh = summary.DesiredSize.Height;
            }
            double top = sh > 0 ? Gap + 2 : 0;
            _listH = Math.Floor(colH - sh - top);
            side.Children.Add(ListArea(new Thickness(0, top, 0, 0)));
            body.Children.Add(side);
            _stack.Children.Add(body);
        }

        private DateTime _listFor;

        private FrameworkElement Spaced(FrameworkElement e, double top)
        {
            e.Margin = new Thickness(M, top, M, 0);
            return e;
        }

        private void Index()
        {
            var data = _c.Data;
            _byDate = data.Tasks.GroupBy(t => t.Due.Date).ToDictionary(g => g.Key, g => g.ToList());
            _memberIndex = new Dictionary<string, int>();
            _memberName = new Dictionary<string, string>();
            for (int i = 0; i < data.Members.Count; i++)
            {
                _memberIndex[data.Members[i].Id] = i;
                _memberName[data.Members[i].Id] = data.Members[i].Name;
            }
            _domainColor = data.Domains.GroupBy(d => d.Id).ToDictionary(g => g.Key, g => g.First().Color);
        }

        /* ── 색 ── Hub 의 colorStore.ts 와 같은 규칙 */

        private string PaintName(TaskItem t)
        {
            var colors = _c.Data.Colors;
            switch (_c.Settings.ColorBy)
            {
                case "label":
                    if (t.Labels.Length == 0) return "gray";
                    return colors.TryGetValue("label:" + t.Labels[0], out var lc) ? lc : HashColor(t.Labels[0]);
                case "member":
                    if (t.Assignee == null) return "gray";
                    if (colors.TryGetValue("member:" + t.Assignee, out var mc)) return mc;
                    return _memberIndex.TryGetValue(t.Assignee, out var i) ? Palette[i % Palette.Length] : HashColor(t.Assignee);
                default:
                    return _domainColor.TryGetValue(t.Domain, out var dc) ? dc : "gray";
            }
        }

        private Color ColorOf(TaskItem t) => _t.Paint(PaintName(t));

        /// <summary>colorStore.ts 의 hashColor - 같은 이름은 웹과 같은 색</summary>
        private static string HashColor(string s)
        {
            uint h = 0;
            for (int i = 0; i < s.Length; i++)
            {
                int cp = s[i];
                if (char.IsHighSurrogate(s[i]) && i + 1 < s.Length && char.IsLowSurrogate(s[i + 1]))
                {
                    cp = char.ConvertToUtf32(s[i], s[i + 1]);
                    i++;
                }
                unchecked { h = h * 31 + (uint)cp; }
            }
            return Palette[h % (uint)Palette.Length];
        }

        /* ── 글자 ─────────────────────────────────────── */

        private TextBlock Text(string text, double size, Color color, FontWeight? weight = null)
        {
            return new TextBlock
            {
                Text = KeepWords(text), FontSize = size, Foreground = Theme.Brush(color), FontWeight = weight ?? Theme.Regular,
                FontFamily = Theme.Font,
            };
        }

        /// <summary>
        /// 한글 낱말 가운데서 줄이 바뀌지 않게('작업 / 이 없습니다' → '작업이 / 없습니다') 붙어 있는 글자 사이에
        /// 보이지 않는 낱말 이음표(U+2060)를 넣는다. WPF 는 CSS 의 word-break: keep-all 이 없다. 띄어쓰기에서만 줄이 바뀐다
        /// </summary>
        internal static string KeepWords(string s)
        {
            if (s.Length < 2) return s;
            var sb = new System.Text.StringBuilder(s.Length * 2);
            for (int i = 0; i < s.Length; i++)
            {
                char c = s[i];
                sb.Append(c);
                if (i + 1 < s.Length && Hangul(c) && !char.IsWhiteSpace(s[i + 1]) && (Hangul(s[i + 1]) || char.IsLetterOrDigit(s[i + 1]) || s[i + 1] == '.'))
                    sb.Append('⁠');
            }
            return sb.ToString();
        }

        private static bool Hangul(char c) => c >= '가' && c <= '힣';

        /* ── 머리: 달 이름 · ‹ ○ › ───────────────────── */

        private FrameworkElement Header()
        {
            var dock = new DockPanel { Height = 22, LastChildFill = true, Background = Brushes.Transparent };
            var buttons = new StackPanel { Orientation = Orientation.Horizontal };
            buttons.Children.Add(IconButton(Icons.ChevronLeft, "이전 달", () => MoveMonth(-1), 15));
            buttons.Children.Add(IconButton(Icons.Reset, "오늘", GoToday, 15));
            buttons.Children.Add(IconButton(Icons.ChevronRight, "다음 달", () => MoveMonth(1), 15));
            DockPanel.SetDock(buttons, Dock.Right);
            dock.Children.Add(buttons);

            var title = Text($"{_month.Year}년 {_month.Month}월", 14, _t.Header, Theme.Medium);
            title.VerticalAlignment = VerticalAlignment.Center;
            title.Margin = new Thickness(5, 0, 0, 0);
            dock.Children.Add(DragHandle(title));
            return dock;
        }

        /// <summary>넓게 펼친 화면의 위 줄 - 왼쪽은 달 이름 · ‹ ○ ›, 오른쪽은 업데이트 · 도구 단추, 사이 빈 자리도 끌어 옮긴다</summary>
        private FrameworkElement WideBar()
        {
            var dock = new DockPanel { Height = 22, LastChildFill = true };
            var left = new StackPanel { Orientation = Orientation.Horizontal };
            var title = Text($"{_month.Year}년 {_month.Month}월", 15, _t.Header, Theme.Medium);
            title.VerticalAlignment = VerticalAlignment.Center;
            title.Margin = new Thickness(5, 0, 10, 0);
            left.Children.Add(DragHandle(title));
            left.Children.Add(IconButton(Icons.ChevronLeft, "이전 달", () => MoveMonth(-1), 15));
            left.Children.Add(IconButton(Icons.Reset, "오늘", GoToday, 15));
            left.Children.Add(IconButton(Icons.ChevronRight, "다음 달", () => MoveMonth(1), 15));
            DockPanel.SetDock(left, Dock.Left);
            dock.Children.Add(left);

            var right = new StackPanel { Orientation = Orientation.Horizontal };
            var update = UpdateButton(true);
            if (update != null)
            {
                update.Margin = new Thickness(0, 0, 8, 0);
                right.Children.Add(update);
            }
            right.Children.Add(PinButton());
            AddActions(right);
            DockPanel.SetDock(right, Dock.Right);
            dock.Children.Add(right);
            dock.Children.Add(DragHandle(null));
            return dock;
        }

        /// <summary>눌러 끌면 위젯을 옮기는 자리(자리 고정이면 그대로)</summary>
        private Border DragHandle(UIElement? child)
        {
            bool locked = _c.Settings.Locked;
            var handle = new Border
            {
                Background = Brushes.Transparent, Child = child, Cursor = locked ? Cursors.Arrow : Cursors.SizeAll,
                ToolTip = locked ? null : "끌어서 옮기기",
            };
            handle.MouseLeftButtonDown += (s, e) => BeginDrag(handle, e);
            handle.MouseMove += (s, e) => DragMove_(handle, e);
            handle.MouseLeftButtonUp += (s, e) => EndDrag(handle);
            handle.LostMouseCapture += (s, e) => EndDrag(handle); // 다른 창이 마우스를 가져갔거나 손잡이가 사라졌다
            return handle;
        }

        private FrameworkElement IconButton(string icon, string tip, Action click, double iconSize = 16, Color? color = null, bool badge = false)
        {
            var glyph = Icons.Make(icon, iconSize, Theme.Brush(color ?? _t.Label));
            var grid = new Grid { Width = 22, Height = 22 };
            grid.Children.Add(glyph);
            glyph.HorizontalAlignment = HorizontalAlignment.Center;
            glyph.VerticalAlignment = VerticalAlignment.Center;
            if (badge)
            {
                grid.Children.Add(new Ellipse
                {
                    Width = 6, Height = 6, Fill = Theme.Brush(_t.Accent),
                    HorizontalAlignment = HorizontalAlignment.Right, VerticalAlignment = VerticalAlignment.Top, Margin = new Thickness(0, 1, 1, 0),
                });
            }
            var b = new Border { CornerRadius = new CornerRadius(5), Background = Brushes.Transparent, Child = grid, ToolTip = tip, Cursor = Cursors.Hand };
            var hover = Theme.Brush(_t.Quaternary);
            b.MouseEnter += (s, e) => b.Background = hover;
            b.MouseLeave += (s, e) => b.Background = Brushes.Transparent;
            b.MouseLeftButtonUp += (s, e) => { e.Handled = true; click(); };
            return b;
        }

        private void MoveMonth(int n)
        {
            // Calendr 처럼 고른 날을 한 달 옮긴다(그 달에 없는 날이면 마지막 날)
            var m = _month.AddMonths(n);
            int day = Math.Min(_selected.Day, DateTime.DaysInMonth(m.Year, m.Month));
            _selected = new DateTime(m.Year, m.Month, day);
            _month = m;
            Render();
        }

        /// <summary>점검 그림(--snapshot --select)용 - 그날을 고른 화면</summary>
        internal void SelectForSnapshot(DateTime d)
        {
            _selected = d.Date;
            _month = new DateTime(d.Year, d.Month, 1);
            Render();
        }

        private void GoToday()
        {
            _today = DateTime.Today;
            _selected = _today;
            _month = new DateTime(_today.Year, _today.Month, 1);
            Render();
        }

        /* ── 가장자리를 끌어 크기 바꾸기 ─────────────────
         * 카드 둘레의 그림자 자리(Pad)에 보이지 않는 손잡이를 둔다 - 왼쪽 · 오른쪽 · 아래 가장자리와 아래 두 모서리.
         * (위쪽은 달 이름 줄이 옮기는 손잡이다.) 투명 창은 알파 0 인 곳을 누를 수 없어 알파 1/255 로 칠한다.
         *   작게 보기: 옆으로 끌면 배수(달력 칸 비율은 그대로), 아래로 끌면 목록 높이
         *   넓게 보기: 옆으로 끌면 날짜 칸 폭(제목이 더 보임), 아래로 끌면 날짜 칸 높이(하루에 작업 줄이 더)
         * 왼쪽을 끌거나 기본 자리(오른쪽 위)면 오른쪽 끝을, 아니면 왼쪽 끝을 지킨다. 📌 자리 고정이면 크기도 고정. */

        [Flags]
        private enum Side { None = 0, Left = 1, Right = 2, Bottom = 4 }

        private const double Grip = 7;   // 손잡이 두께(pt) - 카드 바깥 Pad(14pt) 안
        private bool _resizing, _rsQueued;
        private Side _rsSide;
        private Native.POINT _rsStart;
        private Native.RECT _rsRect;
        private double _rsScale, _rsList, _rsFixed, _rsWidthPt, _rsCell, _rsRow;
        private double _rowH = WRow;     // 넓게 보기에서 이번에 그린 날짜 칸 높이(pt)

        private void AddResizeGrips()
        {
            var catchMouse = Theme.Brush(Color.FromArgb(1, 0, 0, 0));
            void Add(Side side, HorizontalAlignment h, VerticalAlignment v, double w, double ht, Thickness margin, Cursor cursor)
            {
                var b = new Border { Background = catchMouse, HorizontalAlignment = h, VerticalAlignment = v, Margin = margin };
                if (!double.IsNaN(w)) b.Width = w;
                if (!double.IsNaN(ht)) b.Height = ht;
                b.MouseEnter += (s, e) => b.Cursor = _c.Settings.Locked ? Cursors.Arrow : cursor;
                b.MouseLeftButtonDown += (s, e) => BeginResize(b, side, e);
                b.MouseMove += (s, e) => ResizeMove(b, e);
                b.MouseLeftButtonUp += (s, e) => EndResize(b);
                b.LostMouseCapture += (s, e) => EndResize(b);
                _outer.Children.Add(b);
            }
            double o = Pad - Grip, corner = Grip + 5, inset = Pad + 5;
            Add(Side.Left, HorizontalAlignment.Left, VerticalAlignment.Stretch, Grip, double.NaN, new Thickness(o, inset, 0, inset), Cursors.SizeWE);
            Add(Side.Right, HorizontalAlignment.Right, VerticalAlignment.Stretch, Grip, double.NaN, new Thickness(0, inset, o, inset), Cursors.SizeWE);
            Add(Side.Bottom, HorizontalAlignment.Stretch, VerticalAlignment.Bottom, double.NaN, Grip, new Thickness(inset, 0, inset, o), Cursors.SizeNS);
            Add(Side.Left | Side.Bottom, HorizontalAlignment.Left, VerticalAlignment.Bottom, corner, corner, new Thickness(o, 0, 0, o), Cursors.SizeNESW);
            Add(Side.Right | Side.Bottom, HorizontalAlignment.Right, VerticalAlignment.Bottom, corner, corner, new Thickness(0, 0, o, o), Cursors.SizeNWSE);
        }

        private void BeginResize(UIElement grip, Side side, MouseButtonEventArgs e)
        {
            if (_c.Settings.Locked || _dragging || _resizing || Handle == IntPtr.Zero) return;
            Native.GetCursorPos(out var at);
            StartResize(side, at);
            grip.CaptureMouse();
            e.Handled = true;
        }

        private void StartResize(Side side, Native.POINT at)
        {
            _rsStart = at;
            Native.GetWindowRect(Handle, out _rsRect);
            _rsSide = side;
            _rsScale = _scale.ScaleX;
            _rsList = _listH;
            _rsFixed = _fixedPt;
            _rsWidthPt = _stack.Width;
            _rsCell = CellW;
            _rsRow = _rowH;
            _resizing = true;
        }

        private static double Clamp(double v, double lo, double hi) => Math.Max(lo, Math.Min(hi, v));

        private void ResizeMove(UIElement grip, MouseEventArgs e)
        {
            if (!_resizing) return;
            if (e.LeftButton != MouseButtonState.Pressed) { EndResize(grip); return; }
            Native.GetCursorPos(out var p);
            ResizeTo(p);
        }

        private void ResizeTo(Native.POINT p)
        {
            double dpi = Native.GetDpiForWindow(Handle) / 96.0;
            double dx = (p.X - _rsStart.X) / dpi, dy = (p.Y - _rsStart.Y) / dpi; // DIP
            double grow = (_rsSide & Side.Left) != 0 ? -dx : (_rsSide & Side.Right) != 0 ? dx : 0;
            double down = (_rsSide & Side.Bottom) != 0 ? dy : 0;
            var s = _c.Settings;
            bool changed = false;
            if (s.Wide)
            {
                if (grow != 0)
                {
                    double cell = Clamp(Math.Round(_rsCell + grow / _rsScale / 7), 64, 200);
                    if (Math.Abs(cell - CellW) > 0.5) { s.WideCellPt = cell; changed = true; }
                }
                if (down != 0)
                {
                    double row = Clamp(Math.Round(_rsRow + down / _rsScale / 6), WMinRow, 240);
                    if (Math.Abs(row - (s.WideRowPt ?? WRow)) > 0.5) { s.WideRowPt = row; changed = true; }
                }
            }
            else
            {
                double scale = s.Scale;
                if (grow != 0)
                {
                    scale = Clamp(Math.Round((_rsWidthPt * _rsScale + grow) / _rsWidthPt, 2), 0.8, 2.5);
                    if (Math.Abs(scale - s.Scale) > 0.001) { s.Scale = scale; changed = true; }
                }
                if (down != 0)
                {
                    double list = Clamp(Math.Round(((_rsFixed + _rsList) * _rsScale + down) / scale - _rsFixed), MinList, 1200);
                    if (Math.Abs(list - (s.ListPt ?? ListHeight)) > 0.5) { s.ListPt = list; changed = true; }
                }
            }
            // 마우스가 움직일 때마다 다시 그리지 않고, 밀린 것은 한 번에
            if (changed && !_rsQueued)
            {
                _rsQueued = true;
                Dispatcher.BeginInvoke(new Action(() => { _rsQueued = false; Render(); }), DispatcherPriority.Background);
            }
        }

        /// <summary>끄는 동안 크기가 바뀌었다 - 왼쪽을 끌었거나 기본 자리(오른쪽 위)면 오른쪽 끝을, 아니면 왼쪽 끝을 지킨다</summary>
        private void AnchorResize(Size size)
        {
            if (Handle == IntPtr.Zero) return;
            double dpi = Native.GetDpiForWindow(Handle) / 96.0;
            int w = (int)Math.Round(size.Width * dpi);
            bool keepRight = (_rsSide & Side.Left) != 0 || !_c.Settings.X.HasValue;
            int x = keepRight ? _rsRect.Right - w : _rsRect.Left;
            Native.SetWindowPos(Handle, IntPtr.Zero, x, _rsRect.Top, 0, 0, Native.SWP_NOSIZE | Native.SWP_NOZORDER | Native.SWP_NOACTIVATE);
        }

        private void EndResize(UIElement? grip)
        {
            if (!_resizing) return;
            _resizing = false;
            grip?.ReleaseMouseCapture();
            var s = _c.Settings;
            // 옮겨 둔 자리면 지금 자리를 남긴다(기본 자리는 그대로 오른쪽 위에 붙는다)
            if (s.X.HasValue && s.Y.HasValue)
            {
                Native.GetWindowRect(Handle, out var r);
                int x = r.Left, y = r.Top;
                ClampToWork(ref x, ref y, r.Width, r.Height);
                if (x != r.Left || y != r.Top)
                    Native.SetWindowPos(Handle, IntPtr.Zero, x, y, 0, 0, Native.SWP_NOSIZE | Native.SWP_NOZORDER | Native.SWP_NOACTIVATE);
                s.X = x;
                s.Y = y;
                s.W = r.Width;
            }
            s.Save();
            Render();
            _pin.ToBottom();
            QueueBackdrop(force: true);
        }

        /// <summary>
        /// 점검용(--demo --resize-test) - 마우스 대신 커서 자리를 흉내 내 왼쪽 아래 모서리를 끌어 본다
        /// (사람의 마우스를 움직이지 않고 끄는 계산 · 다시 그리기 · 오른쪽 끝 지키기를 실제 창에서 본다)
        /// </summary>
        internal async void SelfTestResize(int dxPx, int dyPx)
        {
            await System.Threading.Tasks.Task.Delay(1200);
            if (Handle == IntPtr.Zero) return;
            Native.GetWindowRect(Handle, out var r);
            var start = new Native.POINT { X = r.Left + PadPx(), Y = r.Bottom - PadPx() };
            StartResize(Side.Left | Side.Bottom, start);
            for (int i = 1; i <= 10; i++)
            {
                ResizeTo(new Native.POINT { X = start.X + dxPx * i / 10, Y = start.Y + dyPx * i / 10 });
                await System.Threading.Tasks.Task.Delay(60);
            }
            await System.Threading.Tasks.Task.Delay(300);
            EndResize(null);
            Native.GetWindowRect(Handle, out var after);
            Program.Log($"resize-test {(_c.Settings.Wide ? "wide" : "compact")} before {r.Left},{r.Top}-{r.Right},{r.Bottom} after {after.Left},{after.Top}-{after.Right},{after.Bottom} " +
                $"scale {_c.Settings.Scale:F2} list {_c.Settings.ListPt} cell {_c.Settings.WideCellPt} row {_c.Settings.WideRowPt}");
        }

        private FrameworkElement? _moreButton;

        /// <summary>메뉴가 열려 있는 동안 미뤄 둔 다시 그리기를 지금</summary>
        public void FlushRender()
        {
            if (!_renderAfterDrag || _dragging || _c.MenuIsOpen) return;
            _renderAfterDrag = false;
            Render();
        }

        /// <summary>점검용 - ⋯ 단추 가운데의 화면 좌표(픽셀)</summary>
        internal string MoreButtonScreen()
        {
            if (_moreButton == null || PresentationSource.FromVisual(_moreButton) == null) return "-";
            var p = _moreButton.PointToScreen(new Point(_moreButton.ActualWidth / 2, _moreButton.ActualHeight / 2));
            return $"{(int)p.X},{(int)p.Y}";
        }

        /// <summary>
        /// 점검용(--demo --menu-test) - ⋯ 메뉴를 연 뒤 새로 읽기가 끝나 위젯을 다시 그린 것처럼 Render 를 불러
        /// 메뉴가 열린 채로 남는지 log.txt 에 적는다
        /// </summary>
        internal async void SelfTestMenu()
        {
            await System.Threading.Tasks.Task.Delay(1200);
            if (_moreButton == null) return;
            _c.ShowMenu(_moreButton);
            await System.Threading.Tasks.Task.Delay(400);
            bool opened = _c.MenuIsOpen;
            string before = _c.MenuRect();
            Render();
            await System.Threading.Tasks.Task.Delay(600);
            Program.Log($"menu-test opened={opened} rect {before} afterRender={_c.MenuIsOpen} rect {_c.MenuRect()}");
            _c.CloseMenu();
        }

        /// <summary>
        /// 점검용(--demo --view-test) - 요약 줄의 '진행' 탭 → 정렬 메뉴에서 '급한 순' → 거르기 메뉴에서 '백로그' 끄기(메뉴가 열린 채인지)
        /// → '마감' 탭을 차례로 눌러 보고 log.txt 에 적는다. 마우스는 움직이지 않는다(누름 이벤트 · 메뉴 항목 실행)
        /// </summary>
        internal async void SelfTestView()
        {
            async System.Threading.Tasks.Task Wait(int ms) => await System.Threading.Tasks.Task.Delay(ms);
            void Press(UIElement? el) => el?.RaiseEvent(new MouseButtonEventArgs(Mouse.PrimaryDevice, 0, MouseButton.Left) { RoutedEvent = UIElement.MouseLeftButtonUpEvent });
            string Titles() => string.Join(" | ", _rowTitles);
            void Invoke(ContextMenu? m, string header)
            {
                var mi = m?.Items.OfType<MenuItem>().FirstOrDefault(x => (x.Header as string) == header);
                if (mi == null) { Program.Log("view-test no menu item " + header); return; }
                ((System.Windows.Automation.Provider.IInvokeProvider)new System.Windows.Automation.Peers.MenuItemAutomationPeer(mi)
                    .GetPattern(System.Windows.Automation.Peers.PatternInterface.Invoke)).Invoke();
            }
            await Wait(1200);
            Program.Log($"view-test start view={_c.Settings.ListView} rows={_rowTitles.Count} [{Titles()}]");
            _tabs.TryGetValue("work", out var work);
            Press(work);
            await Wait(300);
            Program.Log($"view-test work tab view={_c.Settings.ListView} tools={_sortButton != null} rows={_rowTitles.Count} [{Titles()}]");

            Press(_sortButton);
            await Wait(500);
            Program.Log($"view-test sort menu open={_c.MenuIsOpen}");
            Invoke(_c.OpenedMenu, "급한 순");
            await Wait(600);
            Program.Log($"view-test sorted open={_c.MenuIsOpen} sort={_c.Settings.WorkSort} [{Titles()}]");

            Press(_filterButton);
            await Wait(500);
            Program.Log($"view-test filter menu open={_c.MenuIsOpen}");
            Invoke(_c.OpenedMenu, "백로그");
            await Wait(300);
            Program.Log($"view-test backlog off, menu still open={_c.MenuIsOpen} hide={string.Join(",", _c.Settings.WorkHide)}");
            _c.CloseMenu();
            await Wait(600);
            Program.Log($"view-test filtered rows={_rowTitles.Count} filtering={WorkFiltered} [{Titles()}]");

            _tabs.TryGetValue("due", out var due);
            Press(due);
            await Wait(300);
            Program.Log($"view-test due tab view={_c.Settings.ListView} rows={_rowTitles.Count} [{Titles()}]");
            _tabs.TryGetValue("late", out var late);
            Press(late);
            await Wait(300);
            Program.Log($"view-test late tab view={_c.Settings.ListView} overdueOpen={_overdueOpen} rows={_rowTitles.Count}");
        }

        /// <summary>끌어서 정한 크기를 지우고 기본 크기로(⋯ 메뉴)</summary>
        public void ResetSize()
        {
            var s = _c.Settings;
            if (s.Wide) { s.WideScale = 1.25; s.WideCellPt = null; s.WideRowPt = null; }
            else { s.Scale = 1.5; s.ListPt = null; }
            s.Save();
            Render();
            QueueBackdrop(force: true);
        }

        /* ── 끌어서 옮기기 ───────────────────────────── */

        private void BeginDrag(UIElement handle, MouseButtonEventArgs e)
        {
            if (_c.Settings.Locked || _resizing) return;
            Native.GetCursorPos(out _dragStart);
            Native.GetWindowRect(Handle, out _dragRect);
            _dragging = true;
            handle.CaptureMouse();
            e.Handled = true;
        }

        private void DragMove_(UIElement handle, MouseEventArgs e)
        {
            if (!_dragging) return;
            if (e.LeftButton != MouseButtonState.Pressed) { EndDrag(handle); return; } // 단추를 놓친 채 돌아왔다
            Native.GetCursorPos(out var p);
            Native.SetWindowPos(Handle, IntPtr.Zero, _dragRect.Left + p.X - _dragStart.X, _dragRect.Top + p.Y - _dragStart.Y, 0, 0,
                Native.SWP_NOSIZE | Native.SWP_NOZORDER | Native.SWP_NOACTIVATE);
        }

        private void EndDrag(UIElement handle)
        {
            if (!_dragging) return;
            _dragging = false;
            handle.ReleaseMouseCapture();
            // 카드가 화면 밖으로 반쯤 나가게 놓았으면 안으로 당겨 놓는다
            Native.GetWindowRect(Handle, out var r);
            int x = r.Left, y = r.Top;
            ClampToWork(ref x, ref y, r.Width, r.Height);
            if (x != r.Left || y != r.Top)
                Native.SetWindowPos(Handle, IntPtr.Zero, x, y, 0, 0, Native.SWP_NOSIZE | Native.SWP_NOZORDER | Native.SWP_NOACTIVATE);
            _c.Settings.X = x;
            _c.Settings.Y = y;
            _c.Settings.W = r.Width;
            _c.Settings.Save();
            _pin.ToBottom();
            QueueBackdrop();
            // 끄는 동안 미뤄 둔 다시 그리기가 있으면 지금(그 안에서 화면 맞춤도 한다), 없으면 옮긴 모니터에 맞춘다
            if (_renderAfterDrag)
            {
                _renderAfterDrag = false;
                Render();
            }
            else Refit();
        }

        /* ── 달력 ─────────────────────────────────────── */

        private FrameworkElement BuildCalendar()
        {
            _cells.Clear();
            bool weekNumbers = _c.Settings.WeekNumbers;
            double wkW = weekNumbers ? Cell * WeekRatio : 0;
            var g = new Grid();
            g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(wkW) });
            for (int i = 0; i < 7; i++) g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(Cell) });
            for (int i = 0; i < 7; i++) g.RowDefinitions.Add(new RowDefinition { Height = new GridLength(Cell) });

            // 주말(일 · 토) 칸 바탕 - quaternaryLabelColor, 모서리 6
            foreach (var col in new[] { 1, 7 })
            {
                var wk = new Border { CornerRadius = new CornerRadius(6), Background = Theme.Brush(_t.Quaternary) };
                Grid.SetColumn(wk, col);
                Grid.SetRow(wk, 1);
                Grid.SetRowSpan(wk, 6);
                g.Children.Add(wk);
            }

            int offset = (int)_month.DayOfWeek; // 일요일 시작
            int days = DateTime.DaysInMonth(_month.Year, _month.Month);

            // 이번 달 테두리 - 이번 달 날짜 칸을 둘러싼 둥근 선(Calendr 의 month outline)
            if (_c.Settings.MonthOutline)
            {
                var outline = new Path
                {
                    Data = MonthOutline(offset, days, wkW), Stroke = Theme.Brush(_t.Secondary), StrokeThickness = 1.5, IsHitTestVisible = false,
                };
                var canvas = new Canvas { IsHitTestVisible = false };
                canvas.Children.Add(outline);
                Grid.SetRowSpan(canvas, 7);
                Grid.SetColumnSpan(canvas, 8);
                g.Children.Add(canvas);
            }

            // 요일 - 굵게 11pt, secondaryLabelColor
            for (int i = 0; i < 7; i++)
            {
                var wd = Text(WeekDays[i], 11, _t.Secondary, Theme.Bold);
                wd.HorizontalAlignment = HorizontalAlignment.Center;
                wd.VerticalAlignment = VerticalAlignment.Center;
                Grid.SetColumn(wd, i + 1);
                g.Children.Add(wd);
            }

            var start = _month.AddDays(-offset);
            var ko = CultureInfo.GetCultureInfo("ko-KR");
            for (int row = 0; row < 6; row++)
            {
                if (weekNumbers)
                {
                    int wn = ko.Calendar.GetWeekOfYear(start.AddDays(row * 7 + 6), CalendarWeekRule.FirstDay, DayOfWeek.Sunday);
                    var tb = Text(wn.ToString(CultureInfo.InvariantCulture), 10, _t.Secondary);
                    tb.HorizontalAlignment = HorizontalAlignment.Center;
                    tb.VerticalAlignment = VerticalAlignment.Center;
                    tb.Margin = new Thickness(0, 0, 4, 0);
                    Grid.SetRow(tb, row + 1);
                    g.Children.Add(tb);
                }
                for (int col = 0; col < 7; col++)
                {
                    var d = start.AddDays(row * 7 + col);
                    var cell = MakeCell(d);
                    Grid.SetRow(cell, row + 1);
                    Grid.SetColumn(cell, col + 1);
                    g.Children.Add(cell);
                }
            }
            g.MouseLeave += (s, e) => { _hover = null; PaintCells(); };
            return g;
        }

        private Border MakeCell(DateTime d)
        {
            bool inMonth = d.Month == _month.Month && d.Year == _month.Year;
            var label = Text(d.Day.ToString(CultureInfo.InvariantCulture), 12, _t.Header);
            label.HorizontalAlignment = HorizontalAlignment.Center;
            label.Opacity = inMonth ? 1 : 0.3;

            var content = new StackPanel { HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center };
            content.Children.Add(label);
            var dots = Dots(d);
            dots.Margin = new Thickness(0, 2, 0, 0);
            content.Children.Add(dots);

            var b = new Border
            {
                CornerRadius = new CornerRadius(5), BorderThickness = new Thickness(2), Background = Brushes.Transparent, Child = content,
                Cursor = Cursors.Hand,
            };
            b.MouseEnter += (s, e) => { _hover = d; PaintCells(); };
            b.MouseLeftButtonDown += (s, e) =>
            {
                e.Handled = true;
                Select(d);
            };
            _cells.Add((d, b));
            PaintCell(d, b);
            return b;
        }

        /// <summary>넓게 펼친 화면의 달력 - 칸마다 그날 마감인 작업 제목(넘치면 '+N개 더')</summary>
        private FrameworkElement BuildMonthGrid(double rowH)
        {
            _cells.Clear();
            bool weekNumbers = _c.Settings.WeekNumbers;
            var g = new Grid();
            g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(weekNumbers ? WWeekCol : 0) });
            for (int i = 0; i < 7; i++) g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(CellW) });
            g.RowDefinitions.Add(new RowDefinition { Height = new GridLength(WWeekday) });
            for (int i = 0; i < 6; i++) g.RowDefinitions.Add(new RowDefinition { Height = new GridLength(rowH) });

            for (int i = 0; i < 7; i++)
            {
                var wd = Text(WeekDays[i], 11, _t.Secondary, Theme.Bold);
                wd.VerticalAlignment = VerticalAlignment.Center;
                wd.Margin = new Thickness(8, 0, 0, 2);
                Grid.SetColumn(wd, i + 1);
                g.Children.Add(wd);
            }

            // 칸 안쪽(테두리 · 여백)을 뺀 자리에 들어가는 작업 줄 수
            int chips = Math.Max(1, (int)Math.Floor((rowH - 9 - DayH) / ChipH));
            var start = _month.AddDays(-(int)_month.DayOfWeek);
            var ko = CultureInfo.GetCultureInfo("ko-KR");
            for (int row = 0; row < 6; row++)
            {
                if (weekNumbers)
                {
                    int wn = ko.Calendar.GetWeekOfYear(start.AddDays(row * 7 + 6), CalendarWeekRule.FirstDay, DayOfWeek.Sunday);
                    var tb = Text(wn.ToString(CultureInfo.InvariantCulture), 10, _t.Secondary);
                    tb.HorizontalAlignment = HorizontalAlignment.Center;
                    tb.Margin = new Thickness(0, 5, 2, 0);
                    Grid.SetRow(tb, row + 1);
                    g.Children.Add(tb);
                }
                for (int col = 0; col < 7; col++)
                {
                    var cell = MakeWideCell(start.AddDays(row * 7 + col), chips);
                    Grid.SetRow(cell, row + 1);
                    Grid.SetColumn(cell, col + 1);
                    g.Children.Add(cell);
                }
            }
            g.MouseLeave += (s, e) => { _hover = null; PaintCells(); };
            return g;
        }

        private Border MakeWideCell(DateTime d, int maxChips)
        {
            bool inMonth = d.Month == _month.Month && d.Year == _month.Year;
            bool weekend = d.DayOfWeek == DayOfWeek.Sunday || d.DayOfWeek == DayOfWeek.Saturday;
            var content = new StackPanel { Margin = new Thickness(5, 2, 4, 1), Opacity = inMonth ? 1 : 0.4 };

            // 날짜 - 매달 1일은 'N월 1일'로(앞뒤 달 칸에서도 어느 달인지 보이게), 오늘은 강조색
            bool today = d == _today;
            var num = Text(d.Day == 1 ? $"{d.Month}월 1일" : d.Day.ToString(CultureInfo.InvariantCulture), 11.5,
                today ? _t.Accent : _t.Header, today ? Theme.Bold : Theme.Regular);
            num.Height = DayH;
            content.Children.Add(num);

            // 끝나지 않은 것부터(목록과 같은 순서). 다 못 넣으면 마지막 줄은 '+N개 더'
            var tasks = _byDate.TryGetValue(d, out var list) ? Order(list).ToList() : new List<TaskItem>();
            int show = tasks.Count <= maxChips ? tasks.Count : Math.Max(0, maxChips - 1);
            for (int i = 0; i < show; i++) content.Children.Add(Chip(tasks[i]));
            if (tasks.Count > show)
            {
                var more = Text($"+{tasks.Count - show}개 더", 10, _t.Secondary);
                more.Height = ChipH;
                more.Margin = new Thickness(7, 0, 0, 0);
                content.Children.Add(more);
            }

            // 칸 바탕 - 평일은 옅게, 주말은 작게 보기의 주말 칸과 같은 색
            var fill = weekend ? _t.Quaternary : Theme.WithAlpha(_t.Quaternary, _t.Quaternary.A / 255.0 / 2);
            var b = new Border
            {
                CornerRadius = new CornerRadius(6), BorderThickness = new Thickness(1.5), Margin = new Thickness(1.5),
                Background = Theme.Brush(fill), Child = content, Cursor = Cursors.Hand, ClipToBounds = true,
            };
            b.MouseEnter += (s, e) => { _hover = d; PaintCells(); };
            b.MouseLeftButtonDown += (s, e) =>
            {
                e.Handled = true;
                Select(d);
            };
            _cells.Add((d, b));
            PaintCell(d, b);
            return b;
        }

        /// <summary>달력 칸 안의 작업 한 줄 - ▍!! 제목. 누르면 그날을 고르고, 두 번 누르면 Hub 에서 연다</summary>
        private FrameworkElement Chip(TaskItem t)
        {
            var color = ColorOf(t);
            var dock = new DockPanel
            {
                Height = ChipH, LastChildFill = true, Background = Brushes.Transparent, Opacity = t.Done ? 0.45 : 1,
                ToolTip = TaskTip(t, "두 번 누르면 Hub 에서 엽니다"),
            };
            var bar = new Border { Width = 3, CornerRadius = new CornerRadius(1.5), Background = Theme.Brush(color), Margin = new Thickness(0, 2, 4, 2) };
            DockPanel.SetDock(bar, Dock.Left);
            dock.Children.Add(bar);
            // 좁은 칸이라 끝난 작업에는 급함 표시를 빼고 제목에 자리를 준다
            string? marks = t.Done ? null : t.Priority == "urgent" ? "!!!" : t.Priority == "high" ? "!!" : null;
            if (marks != null)
            {
                var pr = Text(marks, 10, color, Theme.Bold);
                pr.VerticalAlignment = VerticalAlignment.Center;
                pr.Margin = new Thickness(0, 0, 2, 0);
                DockPanel.SetDock(pr, Dock.Left);
                dock.Children.Add(pr);
            }
            var title = Text(t.Title.Length > 0 ? t.Title : "(제목 없음)", 10, _t.Header);
            title.VerticalAlignment = VerticalAlignment.Center;
            title.TextTrimming = TextTrimming.CharacterEllipsis;
            if (t.Done) title.TextDecorations = TextDecorations.Strikethrough;
            dock.Children.Add(title);
            dock.MouseLeftButtonDown += (s, e) =>
            {
                if (e.ClickCount < 2) return; // 한 번은 칸으로 넘겨 그날을 고른다
                e.Handled = true;
                _c.OpenTask(t.Id);
            };
            return dock;
        }

        /// <summary>작업 툴팁 - 번호 · 제목 · 상태 · 마감(· 담당자) · 누르면 할 일</summary>
        private string TaskTip(TaskItem t, string action)
        {
            var who = _c.Settings.Scope == "all" && t.Assignee != null && _memberName.TryGetValue(t.Assignee, out var n) && n != "" ? " · " + n : "";
            var pr = t.Priority == "urgent" ? " · 급함" : t.Priority == "high" ? " · 높음" : "";
            return $"{t.Key} {t.Title}\n{TaskItem.StatusLabel(t.Status)}{pr} · 마감 {t.Due.Month}월 {t.Due.Day}일{who}\n{action}";
        }

        private void PaintCells()
        {
            foreach (var (date, border) in _cells) PaintCell(date, border);
        }

        private void PaintCell(DateTime d, Border b)
        {
            // 오늘은 강조색, 고른 날은 secondary, 마우스를 올린 날은 tertiary
            Color c = d == _today ? _t.Accent : d == _selected ? _t.Secondary : _hover == d ? _t.Tertiary : Colors.Transparent;
            b.BorderBrush = Theme.Brush(c);
        }

        private void Select(DateTime d)
        {
            bool otherMonth = d.Month != _month.Month || d.Year != _month.Year;
            _selected = d;
            if (otherMonth)
            {
                _month = new DateTime(d.Year, d.Month, 1);
                Render();
                return;
            }
            PaintCells();
            RebuildList();
            RebuildSummary();
        }

        /// <summary>그날 마감인 끝나지 않은 작업의 색 점 - 세 개까지, 넘으면 색 띠(Calendr 의 eventsGradient)</summary>
        private FrameworkElement Dots(DateTime d)
        {
            const double size = 3;
            var panel = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Center, Height = size };
            var colors = _byDate.TryGetValue(d, out var list)
                ? list.Where(t => !t.Done).Select(PaintName).Distinct().OrderBy(n => Array.IndexOf(Palette, n)).Select(_t.Paint).ToList()
                : new List<Color>();
            if (colors.Count == 0)
            {
                panel.Children.Add(new Ellipse { Width = size, Height = size, Fill = Brushes.Transparent });
            }
            else if (colors.Count <= 3)
            {
                for (int i = 0; i < colors.Count; i++)
                {
                    panel.Children.Add(new Ellipse
                    {
                        Width = size, Height = size, Fill = Theme.Brush(colors[i]), Margin = new Thickness(i == 0 ? 0 : 2, 0, 0, 0),
                    });
                }
            }
            else
            {
                var stops = new GradientStopCollection();
                for (int i = 0; i < colors.Count; i++) stops.Add(new GradientStop(colors[i], (double)i / (colors.Count - 1)));
                panel.Children.Add(new Border
                {
                    Width = size * 4, Height = size, CornerRadius = new CornerRadius(size / 2),
                    Background = new LinearGradientBrush(stops, new Point(0, 0.5), new Point(1, 0.5)),
                });
            }
            return panel;
        }

        /// <summary>
        /// 이번 달 날짜 칸들을 감싸는 둥근 선. 칸들의 합집합은 계단 모양 다각형이라 꼭짓점을 바로 구한다:
        /// 첫 주는 1일부터, 마지막 주는 말일까지. 시계 방향으로 돌며 바깥으로 1pt 넓히고 모서리를 6pt 로 둥글린다.
        /// </summary>
        private static Geometry MonthOutline(int first, int days, double x0)
        {
            int lastIndex = first + days - 1;
            int rowLast = lastIndex / 7, colLast = lastIndex % 7;
            var pts = new List<Point> { new Point(first, 0), new Point(7, 0) };
            if (colLast == 6) pts.Add(new Point(7, rowLast + 1));
            else
            {
                pts.Add(new Point(7, rowLast));
                pts.Add(new Point(colLast + 1, rowLast));
                pts.Add(new Point(colLast + 1, rowLast + 1));
            }
            pts.Add(new Point(0, rowLast + 1));
            if (first != 0)
            {
                pts.Add(new Point(0, 1));
                pts.Add(new Point(first, 1));
            }

            // 칸 단위 → pt, 바깥으로 1pt
            const double inset = 1;
            int n = pts.Count;
            var p = pts.Select(q => new Point(x0 + q.X * Cell, Cell + q.Y * Cell)).ToList();
            var outP = new List<Point>();
            for (int i = 0; i < n; i++)
            {
                var prev = p[(i - 1 + n) % n];
                var cur = p[i];
                var next = p[(i + 1) % n];
                var dIn = Unit(cur - prev);
                var dOut = Unit(next - cur);
                // 시계 방향(아래로 커지는 y)에서 바깥 법선은 (dy, -dx)
                var nIn = new Vector(dIn.Y, -dIn.X);
                var nOut = new Vector(dOut.Y, -dOut.X);
                outP.Add(cur + (nIn + nOut) * inset);
            }

            const double r = 6;
            var fig = new PathFigure { IsClosed = true };
            for (int i = 0; i < n; i++)
            {
                var prev = outP[(i - 1 + n) % n];
                var cur = outP[i];
                var next = outP[(i + 1) % n];
                var vIn = Unit(cur - prev);
                var vOut = Unit(next - cur);
                var a = cur - vIn * r;
                var b = cur + vOut * r;
                double cross = vIn.X * vOut.Y - vIn.Y * vOut.X;
                if (i == 0) fig.StartPoint = a;
                else fig.Segments.Add(new LineSegment(a, true));
                fig.Segments.Add(new ArcSegment(b, new Size(r, r), 0, false,
                    cross > 0 ? SweepDirection.Clockwise : SweepDirection.Counterclockwise, true));
            }
            var geo = new PathGeometry();
            geo.Figures.Add(fig);
            geo.Freeze();
            return geo;
        }

        private static Vector Unit(Vector v) => v.Length == 0 ? v : v / v.Length;

        /* ── 도구 줄: 📌 ··· ☰ 📅 ⋯ ─────────────────── */

        private FrameworkElement Toolbar()
        {
            var dock = new DockPanel { Height = 22, LastChildFill = true };
            var pinBtn = PinButton();
            DockPanel.SetDock(pinBtn, Dock.Left);
            dock.Children.Add(pinBtn);

            var right = new StackPanel { Orientation = Orientation.Horizontal };
            AddActions(right);
            DockPanel.SetDock(right, Dock.Right);
            dock.Children.Add(right);
            dock.Children.Add(new Border { Background = Brushes.Transparent });
            return dock;
        }

        private FrameworkElement PinButton() => IconButton(_c.Settings.Locked ? Icons.PinFill : Icons.Pin,
            _c.Settings.Locked ? "자리 고정됨. 누르면 다시 옮길 수 있습니다" : "자리 고정", () =>
            {
                _c.Settings.Locked = !_c.Settings.Locked;
                _c.Settings.Save();
                Render();
            }, 17);

        /// <summary>⚠ ☰ 📅 ⤢ ⋯ - 두 화면이 같은 단추를 쓴다</summary>
        private void AddActions(Panel panel)
        {
            var bell = BellButton();
            if (bell != null) panel.Children.Add(bell);
            if (_c.Error != null && !_c.NeedLogin)
            {
                panel.Children.Add(IconButton(Icons.Warning, _c.Error + "\n누르면 다시 읽습니다", () => _ = _c.Refresh(true, manual: true), 16, _t.Secondary));
            }
            if (!_c.NeedLogin) panel.Children.Add(RefreshButton());
            panel.Children.Add(IconButton(Icons.List, "Hub 작업 목록 열기", () => _c.OpenHub("list"), 17));
            panel.Children.Add(IconButton(Icons.Calendar, "Hub 캘린더 열기", () => _c.OpenHub("calendar"), 17));
            bool wide = _c.Settings.Wide;
            panel.Children.Add(IconButton(wide ? Icons.Collapse : Icons.Expand, wide ? "작게 접어 보기" : "넓게 펼쳐 보기",
                () => _c.SetLayout(wide ? "compact" : "wide"), 15));
            FrameworkElement? more = null;
            more = IconButton(Icons.More, "메뉴 열기", () => _c.ShowMenu(more!), 17, null, _c.UpdateReady);
            _moreButton = more;
            panel.Children.Add(more);
        }

        /// <summary>
        /// 블로그 새 소식(1.0.9) - 위젯에서 아직 안 본 소식이 있을 때만 보이는 종과 빨간 수.
        /// 누르면 Hub 블로그의 '내 글 소식'을 열고 종을 끈다
        /// </summary>
        private FrameworkElement? BellButton()
        {
            var list = _c.BlogUnseen;
            if (list.Count == 0) return null;
            var lines = list.Take(3).Select(a => "· " + BlogWatch.Line(a, _c.NameOf(a.Who)));
            string tip = $"블로그 새 소식 {list.Count}건\n" + string.Join("\n", lines)
                + (list.Count > 3 ? $"\n외 {list.Count - 3}건" : "") + "\n누르면 Hub 블로그에서 모아 봅니다";
            var b = (Border)IconButton(Icons.Bell, tip, _c.OpenBlogNews, 16);
            if (b.Child is Grid g)
            {
                var count = Text(list.Count > 9 ? "9+" : list.Count.ToString(CultureInfo.InvariantCulture), 8.5, Colors.White, Theme.Bold);
                count.HorizontalAlignment = HorizontalAlignment.Center;
                count.VerticalAlignment = VerticalAlignment.Center;
                count.Margin = new Thickness(0, -1, 0, 0);
                g.Children.Add(new Border
                {
                    Background = Theme.Brush(_t.Red), CornerRadius = new CornerRadius(5.5), Height = 11, MinWidth = 11,
                    Padding = new Thickness(2.5, 0, 2.5, 0), Child = count, IsHitTestVisible = false,
                    HorizontalAlignment = HorizontalAlignment.Right, VerticalAlignment = VerticalAlignment.Top, Margin = new Thickness(0, -1, -2, 0),
                });
            }
            return b;
        }

        /// <summary>⟳ 새로 읽기 - Hub 에서 바꾼 것을 3분 기다리지 않고 바로 가져온다. 읽는 동안 돈다</summary>
        private FrameworkElement RefreshButton()
        {
            bool busy = _c.Refreshing;
            string when = _c.Data.SyncedAt.HasValue ? "\n마지막으로 읽은 시각 " + When(_c.Data.SyncedAt.Value) : "";
            var b = (Border)IconButton(Icons.Refresh, busy ? "새로 읽는 중…" : "새로 읽기" + when, () =>
            {
                if (!_c.Refreshing) _ = _c.Refresh(true, manual: true);
            }, 15);
            if (busy && b.Child is Grid g && g.Children.Count > 0 && g.Children[0] is FrameworkElement glyph)
            {
                var spin = new RotateTransform();
                glyph.RenderTransformOrigin = new Point(0.5, 0.5);
                glyph.RenderTransform = spin;
                spin.BeginAnimation(RotateTransform.AngleProperty,
                    new System.Windows.Media.Animation.DoubleAnimation(0, 360, TimeSpan.FromSeconds(0.8)) { RepeatBehavior = System.Windows.Media.Animation.RepeatBehavior.Forever });
                b.Cursor = Cursors.Arrow;
            }
            return b;
        }

        /// <summary>새 판이 나왔을 때만 보이는 단추 - 누르면 받아서 바로 바꾼다(작게 보기는 도구 줄 아래 한 줄, 넓게 보기는 위 줄 오른쪽)</summary>
        private FrameworkElement? UpdateButton(bool inline)
        {
            if (!_c.UpdateReady) return null;
            bool busy = _c.Updating;
            var row = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center };
            var glyph = Icons.Make(Icons.Refresh, 12, Brushes.White);
            glyph.VerticalAlignment = VerticalAlignment.Center;
            glyph.Margin = new Thickness(0, 0, 5, 0);
            row.Children.Add(glyph);
            var label = Text(busy ? "새 판을 받는 중…" : $"업데이트 설치 · {_c.UpdateVersion}", 11, Colors.White, Theme.Medium);
            label.VerticalAlignment = VerticalAlignment.Center;
            row.Children.Add(label);
            string notes = _c.UpdateNotes != "" ? "\n" + _c.UpdateNotes : "";
            var b = new Border
            {
                Background = Theme.Brush(_t.Accent), CornerRadius = new CornerRadius(6), Height = 22,
                Padding = new Thickness(inline ? 10 : 8, 0, inline ? 11 : 8, 0), Child = row,
                Cursor = busy ? Cursors.Arrow : Cursors.Hand, Opacity = busy ? 0.7 : 1,
                ToolTip = busy
                    ? "받고 나면 위젯이 잠깐 꺼졌다가 새 판으로 다시 뜹니다."
                    : $"새 판 {_c.UpdateVersion}{notes}\n누르면 받아서 바로 바꿉니다. 위젯이 잠깐 꺼졌다가 다시 뜹니다.",
            };
            if (!busy)
            {
                b.MouseEnter += (s, e) => b.Opacity = 0.86;
                b.MouseLeave += (s, e) => b.Opacity = 1;
                b.MouseLeftButtonUp += (s, e) =>
                {
                    e.Handled = true;
                    _ = _c.InstallUpdate();
                };
            }
            return b;
        }

        /* ── 요약: ▍기한 지남: 2   ▍오늘: 3 ─────────── */

        private Border? _summarySlot;

        private FrameworkElement? Summary()
        {
            _summarySlot = new Border();
            RebuildSummary();
            return _c.Settings.Summary ? _summarySlot : null;
        }

        private void RebuildSummary()
        {
            if (_summarySlot == null) return;
            if (!_c.Settings.Summary || _c.NeedLogin)
            {
                _summarySlot.Child = null;
                _summarySlot.Visibility = Visibility.Collapsed;
                return;
            }
            // '마감' · '진행'은 목록 보기를 바꾸는 탭(고른 날 기준, 늘 보인다), '기한 지남'은 누르면 오늘 마감 보기에서 펼친다
            var d = _selected;
            string day = d == _today ? "오늘" : $"{d.Day}일";
            var due = _byDate.TryGetValue(d, out var l) ? l.Where(t => !t.Done).ToList() : new List<TaskItem>();
            var work = due.Concat(Ongoing(d)).ToList();
            var overdue = _c.Data.Tasks.Where(t => !t.Done && t.Due < _today).ToList();
            var items = new List<(string label, List<TaskItem> tasks, string key)>
            {
                (day + " 마감", due, "due"),
                (day + " 진행", work, "work"),
            };
            if (overdue.Count > 0) items.Add(("기한 지남", overdue, "late"));
            // 같은 폭 칸으로 나눈다. 작게 보기(달력 폭 175pt)에 세 칸이면 글자가 잘려서 두 칸씩 줄을 바꾼다
            int cols = items.Count > 2 && !_c.Settings.Wide ? 2 : items.Count;
            var grid = new Grid();
            _tabs.Clear();
            for (int i = 0; i < cols; i++) grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            for (int i = 0; i < items.Count; i++)
            {
                if (i % cols == 0) grid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
                var (label, tasks, key) = items[i];
                bool on = key == (_c.Settings.ListView == "work" ? "work" : "due");
                var row = new StackPanel { Orientation = Orientation.Horizontal };
                var bars = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(0, 0, 4, 0) };
                foreach (var c in tasks.Select(PaintName).Distinct().OrderBy(n => Array.IndexOf(Palette, n)))
                {
                    bars.Children.Add(new Border
                    {
                        Width = 2, CornerRadius = new CornerRadius(1), Background = Theme.Brush(_t.Paint(c)), Margin = new Thickness(0, 1, 2, 1),
                    });
                }
                if (bars.Children.Count == 0) bars.Children.Add(new Border { Width = 2, Margin = new Thickness(0, 1, 2, 1) }); // 0개여도 글자 자리를 맞춘다
                row.Children.Add(bars);
                row.Children.Add(Text($"{label}: {tasks.Count}", 10, on ? _t.Header : _t.Label, on ? Theme.Medium : (FontWeight?)null));
                var tab = new Border
                {
                    Child = row, CornerRadius = new CornerRadius(6), Padding = new Thickness(5, 2, 5, 2), Cursor = Cursors.Hand,
                    Margin = new Thickness(0, i < cols ? 0 : 2, i % cols == cols - 1 ? 0 : 3, 0), HorizontalAlignment = HorizontalAlignment.Stretch,
                    Background = on ? Theme.Brush(_t.Quaternary) : Brushes.Transparent,
                    ToolTip = key == "due" ? $"{day} 마감과 다가오는 마감" : key == "work" ? $"{day} 마감 + 기간 안에 든 작업(정렬 · 거르기)" : "기한 지난 작업 펼치기",
                };
                var normal = tab.Background;
                var hover = Theme.Brush(_t.Hover);
                tab.MouseEnter += (s, e) => tab.Background = hover;
                tab.MouseLeave += (s, e) => tab.Background = normal;
                tab.MouseLeftButtonUp += (s, e) =>
                {
                    e.Handled = true;
                    if (key == "late") { ShowOverdue(); return; }
                    if (_c.Settings.ListView != key)
                    {
                        _c.Settings.ListView = key;
                        _c.Settings.Save();
                    }
                    RebuildSummary();
                    RebuildList();
                };
                Grid.SetColumn(tab, i % cols);
                Grid.SetRow(tab, i / cols);
                grid.Children.Add(tab);
                _tabs[key] = tab;
            }
            _summarySlot.Child = grid;
            _summarySlot.Visibility = Visibility.Visible;
        }

        /* ── 목록 ─────────────────────────────────────── */

        private FrameworkElement ListArea(Thickness margin)
        {
            // 오른쪽은 얇은 스크롤 막대 자리 - 막대가 글자 · 단추를 덮지 않게
            _list = new StackPanel { Margin = new Thickness(0, 0, 5, 0) };
            _scroll = new ScrollViewer
            {
                Height = _listH, VerticalScrollBarVisibility = ScrollBarVisibility.Auto,
                HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled, Content = _list, Focusable = false,
                Margin = margin, Padding = new Thickness(0),
            };
            Styles.ApplyScroll(_scroll, _t);
            _fadeUp = _fadeDown = false;
            _scroll.ScrollChanged += (s, e) => UpdateFade();
            RebuildList();
            return _scroll;
        }

        /// <summary>목록이 칸 끝에서 뚝 잘려 보이지 않게, 더 있는 쪽 가장자리만 흐리게 사라지게 한다</summary>
        private void UpdateFade()
        {
            if (_scroll == null) return;
            bool up = _scroll.VerticalOffset > 0.5;
            bool down = _scroll.ScrollableHeight - _scroll.VerticalOffset > 0.5;
            if (up == _fadeUp && down == _fadeDown && (_scroll.OpacityMask != null) == (up || down)) return;
            _fadeUp = up;
            _fadeDown = down;
            if (!up && !down) { _scroll.OpacityMask = null; return; }
            double f = Math.Min(0.2, 14 / Math.Max(1, _listH));
            var mask = new LinearGradientBrush { StartPoint = new Point(0, 0), EndPoint = new Point(0, 1) };
            mask.GradientStops.Add(new GradientStop(up ? Colors.Transparent : Colors.Black, 0));
            mask.GradientStops.Add(new GradientStop(Colors.Black, f));
            mask.GradientStops.Add(new GradientStop(Colors.Black, 1 - f));
            mask.GradientStops.Add(new GradientStop(down ? Colors.Transparent : Colors.Black, 1));
            mask.Freeze();
            _scroll.OpacityMask = mask;
        }

        private void RebuildList()
        {
            if (_list == null || _scroll == null) return;
            _list.Children.Clear();
            _rowTitles.Clear();
            _sortButton = _filterButton = null;
            if (_listFor != _selected) _overdueOpen = false;
            _listFor = _selected;

            if (_c.NeedLogin)
            {
                _list.Children.Add(Message(_c.LoginMessage ?? "Hub 계정으로 로그인하면 내 작업이 여기에 보입니다.", "로그인", _c.ShowLogin));
                return;
            }
            if (!_c.Loaded)
            {
                _list.Children.Add(Message(_c.Error ?? "작업을 읽는 중…", _c.Error != null ? "다시 읽기" : null, () => _ = _c.Refresh(true, manual: true)));
                return;
            }

            if (_c.Error != null) _list.Children.Add(StaleNotice());

            bool isToday = _selected == _today;
            int sections = 0;
            bool overdue = false;

            if (isToday)
            {
                // 기한 지남 - 한 줄로 접어 두고(오늘 할 일이 먼저 보이게), 펼치면 날마다 묶어 '어제' · '그저께' · 'N일 전'
                var late = _c.Data.Tasks.Where(t => !t.Done && t.Due < _today).ToList();
                if (late.Count > 0)
                {
                    overdue = true;
                    _list.Children.Add(OverdueToggle(late));
                    if (_overdueOpen)
                    {
                        foreach (var g in late.GroupBy(t => t.Due).OrderBy(g => g.Key))
                        {
                            int ago = (int)(_today - g.Key).TotalDays;
                            _list.Children.Add(Section(ago == 1 ? "어제" : ago == 2 ? "그저께" : $"{ago}일 전"));
                            foreach (var t in Order(g)) _list.Children.Add(Row(t));
                        }
                    }
                }
            }

            if (_c.Settings.ListView == "work")
            {
                BuildWork(overdue);
                _scroll.ScrollToTop();
                return;
            }

            // 마감 보기: 고른 날 마감 → 그 뒤 날짜별 마감
            for (int i = 0; i <= _c.Settings.UpcomingDays; i++)
            {
                var d = _selected.AddDays(i);
                if (!_byDate.TryGetValue(d, out var tasks) || tasks.Count == 0) continue;
                _list.Children.Add(Section((d == _today ? "오늘" : DateLabel(d)) + " 마감"));
                foreach (var t in Order(tasks)) _list.Children.Add(Row(t));
                sections++;
            }

            if (sections == 0)
            {
                int n = _c.Settings.UpcomingDays;
                string msg = n > 0
                    ? (isToday ? $"오늘과 그 뒤 {n}일 동안 마감인 작업이 없습니다." : $"이날과 그 뒤 {n}일 동안 마감인 작업이 없습니다.")
                    : isToday ? "오늘 마감인 작업이 없습니다." : "이날 마감인 작업이 없습니다.";
                // 기한 지난 줄이 있으면 그 아래에 작게, 아니면 목록 칸 가운데에
                _list.Children.Add(Message(msg, null, null, fill: !overdue));
            }
            else
            {
                _list.Children.Add(new Border { Height = 10 }); // 끝이 흐려지는 자리
            }
            _scroll.ScrollToTop();
        }

        /// <summary>'오늘 14:02' · '어제 18:30' · '11월 21일 09:05'(해가 다르면 연도까지)</summary>
        private string When(DateTime t)
        {
            var hm = t.ToString("HH:mm", CultureInfo.InvariantCulture);
            if (t.Date == _today) return "오늘 " + hm;
            if (t.Date == _today.AddDays(-1)) return "어제 " + hm;
            return (t.Year != _today.Year ? $"{t.Year}년 " : "") + $"{t.Month}월 {t.Day}일 {hm}";
        }

        /// <summary>새로 읽지 못했다 - 까닭과 지금 보이는 작업을 언제 읽었는지, 다시 읽기(누르면)</summary>
        private FrameworkElement StaleNotice()
        {
            var body = new StackPanel();
            var head = new DockPanel { LastChildFill = true };
            var retry = Text(_c.Refreshing ? "읽는 중…" : "다시 읽기", 10.5, _t.Accent, Theme.Medium);
            retry.VerticalAlignment = VerticalAlignment.Center;
            DockPanel.SetDock(retry, Dock.Right);
            head.Children.Add(retry);
            var warn = Icons.Make(Icons.Warning, 12, Theme.Brush(_t.Secondary));
            warn.Margin = new Thickness(0, 0, 5, 0);
            DockPanel.SetDock(warn, Dock.Left);
            head.Children.Add(warn);
            var title = Text("새로 읽지 못했습니다", 11, _t.Header, Theme.Medium);
            title.TextTrimming = TextTrimming.CharacterEllipsis;
            head.Children.Add(title);
            body.Children.Add(head);
            var why = Text(_c.Error + " " + (_c.Data.SyncedAt.HasValue ? When(_c.Data.SyncedAt.Value) + "에 읽은 작업입니다." : "읽은 시각을 모르는 저장된 작업입니다."),
                10, _t.Secondary);
            why.TextWrapping = TextWrapping.Wrap;
            why.Margin = new Thickness(17, 2, 0, 0);
            body.Children.Add(why);

            var row = new Border
            {
                CornerRadius = new CornerRadius(8), Background = Theme.Brush(_t.Quaternary), Child = body, Cursor = Cursors.Hand,
                Padding = new Thickness(8, 6, 8, 6), Margin = new Thickness(0, 4, 0, 2),
            };
            var normal = row.Background;
            var hover = Theme.Brush(_t.Hover);
            row.MouseEnter += (s, e) => row.Background = hover;
            row.MouseLeave += (s, e) => row.Background = normal;
            row.MouseLeftButtonUp += (s, e) =>
            {
                e.Handled = true;
                if (!_c.Refreshing) _ = _c.Refresh(true, manual: true);
            };
            return row;
        }

        /// <summary>기한 지난 작업 한 줄 - 누르면 펼치고 접는다</summary>
        private FrameworkElement OverdueToggle(List<TaskItem> late)
        {
            var dock = new DockPanel { LastChildFill = true };
            var chevron = Icons.Make(_overdueOpen ? Icons.ChevronDown : Icons.ChevronRight, 10, Theme.Brush(_t.Secondary));
            chevron.VerticalAlignment = VerticalAlignment.Center;
            chevron.Margin = new Thickness(0, 0, 6, 0);
            DockPanel.SetDock(chevron, Dock.Left);
            dock.Children.Add(chevron);

            // 요약 줄처럼 색 막대(서로 다른 색만)
            var bars = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(0, 2, 5, 2) };
            foreach (var c in late.Select(PaintName).Distinct().OrderBy(n => Array.IndexOf(Palette, n)))
                bars.Children.Add(new Border { Width = 2, CornerRadius = new CornerRadius(1), Background = Theme.Brush(_t.Paint(c)), Margin = new Thickness(0, 0, 2, 0) });
            DockPanel.SetDock(bars, Dock.Left);
            dock.Children.Add(bars);

            var hint = Text(_overdueOpen ? "접기" : "펼치기", 10, _t.Secondary);
            hint.VerticalAlignment = VerticalAlignment.Center;
            hint.Margin = new Thickness(6, 0, 0, 0);
            DockPanel.SetDock(hint, Dock.Right);
            dock.Children.Add(hint);

            var label = Text($"기한 지난 작업 {late.Count}개", 11, _t.Header, Theme.Medium);
            label.VerticalAlignment = VerticalAlignment.Center;
            label.TextTrimming = TextTrimming.CharacterEllipsis;
            dock.Children.Add(label);

            var row = new Border
            {
                CornerRadius = new CornerRadius(8), Background = Theme.Brush(_t.Quaternary), Child = dock, Cursor = Cursors.Hand,
                Padding = new Thickness(8, 5, 8, 5), Margin = new Thickness(0, 4, 0, 2),
            };
            var normal = row.Background;
            var hover = Theme.Brush(_t.Hover);
            row.MouseEnter += (s, e) => row.Background = hover;
            row.MouseLeave += (s, e) => row.Background = normal;
            row.MouseLeftButtonUp += (s, e) =>
            {
                e.Handled = true;
                _overdueOpen = !_overdueOpen;
                RebuildList();
            };
            return row;
        }

        /// <summary>끝나지 않은 것을 위로 - 진행 중 · 리뷰 · 할 일 · 백로그 순, 같으면 급한 순, 같으면 번호 순. 완료는 맨 아래</summary>
        private static IEnumerable<TaskItem> Order(IEnumerable<TaskItem> tasks) =>
            tasks.OrderBy(t => TaskItem.StatusRank(t.Status)).ThenBy(t => TaskItem.PriorityRank(t.Priority)).ThenBy(t => t.Num);

        /// <summary>그날이 기간 안에 든 끝나지 않은 작업(시작일 ≤ 그날 < 마감일)</summary>
        private List<TaskItem> Ongoing(DateTime d) =>
            _c.Data.Tasks.Where(t => !t.Done && t.Start.HasValue && t.Start.Value.Date <= d && d < t.Due.Date).ToList();

        /* ── 진행 보기: 그날 마감 + 기간 안에 든 작업, 정렬 · 거르기 ── */

        private static readonly (string key, string label)[] WorkSorts =
        {
            ("due", "마감 가까운 순"), ("priority", "급한 순"), ("status", "상태 순"), ("start", "시작일 순"), ("title", "이름 순"),
        };
        private static readonly (string key, string label)[] WorkStatuses =
        {
            ("doing", "진행 중"), ("review", "리뷰"), ("todo", "할 일"), ("backlog", "백로그"), ("done", "완료"),
        };

        private bool WorkFiltered => _c.Settings.WorkKind != "all" || _c.Settings.WorkHide.Length > 0;

        private void BuildWork(bool overdue)
        {
            if (_list == null) return;
            var d = _selected;
            bool isToday = d == _today;
            var all = (_byDate.TryGetValue(d, out var l) ? l : new List<TaskItem>()).Concat(Ongoing(d)).ToList();
            if (all.Count == 0)
            {
                _list.Children.Add(Message(isToday ? "오늘 마감이거나 기간 안에 든 작업이 없습니다." : "이날 마감이거나 기간 안에 든 작업이 없습니다.",
                    null, null, fill: !overdue));
                return;
            }
            _list.Children.Add(WorkTools());
            var hide = new HashSet<string>(_c.Settings.WorkHide);
            var kind = _c.Settings.WorkKind;
            var shown = all.Where(t => !hide.Contains(t.Status) && (kind == "all" || (kind == "due") == (t.Due.Date <= d))).ToList();
            if (shown.Count == 0)
            {
                _list.Children.Add(Message($"거른 조건에 맞는 작업이 없습니다. (전체 {all.Count}개)", "거르기 풀기", ResetWorkFilter, fill: false));
                return;
            }
            foreach (var t in SortWork(shown)) _list.Children.Add(Row(t, d));
            _list.Children.Add(new Border { Height = 10 }); // 끝이 흐려지는 자리
        }

        /// <summary>끝난 작업은 늘 맨 아래, 같으면 번호 순</summary>
        private IEnumerable<TaskItem> SortWork(List<TaskItem> tasks)
        {
            var open = tasks.Where(t => !t.Done);
            IOrderedEnumerable<TaskItem> o = _c.Settings.WorkSort switch
            {
                "priority" => open.OrderBy(t => TaskItem.PriorityRank(t.Priority)).ThenBy(t => t.Due).ThenBy(t => TaskItem.StatusRank(t.Status)),
                "status" => open.OrderBy(t => TaskItem.StatusRank(t.Status)).ThenBy(t => t.Due).ThenBy(t => TaskItem.PriorityRank(t.Priority)),
                "start" => open.OrderBy(t => t.Start ?? t.Due).ThenBy(t => t.Due),
                "title" => open.OrderBy(t => t.Title, StringComparer.Create(CultureInfo.GetCultureInfo("ko-KR"), true)),
                _ => open.OrderBy(t => t.Due).ThenBy(t => TaskItem.StatusRank(t.Status)).ThenBy(t => TaskItem.PriorityRank(t.Priority)),
            };
            return o.ThenBy(t => t.Num).Concat(tasks.Where(t => t.Done).OrderBy(t => t.Num));
        }

        private void ResetWorkFilter()
        {
            _c.Settings.WorkKind = "all";
            _c.Settings.WorkHide = new string[0];
            _c.Settings.Save();
            RebuildList();
        }

        /// <summary>진행 보기 맨 위 한 줄 - 왼쪽 정렬, 오른쪽 거르기(누르면 메뉴)</summary>
        private FrameworkElement WorkTools()
        {
            var dock = new DockPanel { LastChildFill = false, Margin = new Thickness(0, 4, 0, 2) };
            FrameworkElement Btn(string text, Color color, Func<ContextMenu> menu, string tip)
            {
                var sp = new StackPanel { Orientation = Orientation.Horizontal };
                var tb = Text(text, 10.5, color, Theme.Medium);
                tb.VerticalAlignment = VerticalAlignment.Center;
                sp.Children.Add(tb);
                var chev = Icons.Make(Icons.ChevronDown, 9, Theme.Brush(color));
                chev.VerticalAlignment = VerticalAlignment.Center;
                chev.Margin = new Thickness(3, 1, 0, 0);
                sp.Children.Add(chev);
                var b = new Border
                {
                    Child = sp, CornerRadius = new CornerRadius(6), Padding = new Thickness(6, 2, 5, 3), Background = Brushes.Transparent,
                    Cursor = Cursors.Hand, ToolTip = tip,
                };
                var hover = Theme.Brush(_t.Hover);
                b.MouseEnter += (s, e) => b.Background = hover;
                b.MouseLeave += (s, e) => b.Background = Brushes.Transparent;
                b.MouseLeftButtonUp += (s, e) =>
                {
                    e.Handled = true;
                    _c.ShowMenu(b, menu);
                };
                return b;
            }
            var sortLabel = WorkSorts.FirstOrDefault(x => x.key == _c.Settings.WorkSort).label ?? WorkSorts[0].label;
            var sort = Btn(sortLabel, _t.Secondary, SortMenu, "정렬 바꾸기");
            DockPanel.SetDock(sort, Dock.Left);
            dock.Children.Add(sort);
            var filter = Btn(WorkFiltered ? "거르는 중" : "거르기", WorkFiltered ? _t.Accent : _t.Secondary, FilterMenu, "보일 작업 고르기");
            DockPanel.SetDock(filter, Dock.Right);
            dock.Children.Add(filter);
            _sortButton = sort;
            _filterButton = filter;
            return dock;
        }

        private ContextMenu SortMenu()
        {
            var m = _c.NewMenu();
            bool changed = false;
            foreach (var (key, label) in WorkSorts)
            {
                var mi = new MenuItem { Header = label, IsChecked = _c.Settings.WorkSort == key };
                mi.Click += (s, e) =>
                {
                    if (_c.Settings.WorkSort == key) return;
                    _c.Settings.WorkSort = key;
                    _c.Settings.Save();
                    changed = true;
                };
                m.Items.Add(mi);
            }
            // 메뉴가 닫힌 뒤에 목록을 다시 만든다(메뉴를 단 단추가 열린 동안 사라지지 않게)
            m.Closed += (s, e) => { if (changed) RebuildList(); };
            return m;
        }

        private ContextMenu FilterMenu()
        {
            var m = _c.NewMenu();
            bool changed = false;
            string day = _selected == _today ? "오늘" : "그날";
            foreach (var (key, label) in new[] { ("all", "전체"), ("due", day + " 마감만"), ("range", "기간 작업만(마감 전)") })
            {
                var mi = new MenuItem { Header = label, IsChecked = _c.Settings.WorkKind == key };
                mi.Click += (s, e) =>
                {
                    if (_c.Settings.WorkKind == key) return;
                    _c.Settings.WorkKind = key;
                    _c.Settings.Save();
                    changed = true;
                };
                m.Items.Add(mi);
            }
            m.Items.Add(new Separator());
            m.Items.Add(new MenuItem { Header = "보일 상태", IsEnabled = false });
            // 상태는 여러 개를 켜고 끄니 누른 뒤에도 메뉴를 열어 둔다
            foreach (var (key, label) in WorkStatuses)
            {
                var mi = new MenuItem { Header = label, IsChecked = !_c.Settings.WorkHide.Contains(key), StaysOpenOnClick = true };
                mi.Click += (s, e) =>
                {
                    var hide = new HashSet<string>(_c.Settings.WorkHide);
                    if (!hide.Remove(key)) hide.Add(key);
                    _c.Settings.WorkHide = WorkStatuses.Select(x => x.key).Where(hide.Contains).ToArray();
                    _c.Settings.Save();
                    mi.IsChecked = !hide.Contains(key);
                    changed = true;
                };
                m.Items.Add(mi);
            }
            m.Items.Add(new Separator());
            var reset = new MenuItem { Header = "거르기 풀기", IsEnabled = WorkFiltered };
            reset.Click += (s, e) =>
            {
                _c.Settings.WorkKind = "all";
                _c.Settings.WorkHide = new string[0];
                _c.Settings.Save();
                changed = true;
            };
            m.Items.Add(reset);
            m.Closed += (s, e) => { if (changed) RebuildList(); };
            return m;
        }

        /// <summary>요약 줄의 '기한 지남' - 오늘을 고르고 마감 보기에서 기한 지난 작업을 펼친다</summary>
        private void ShowOverdue()
        {
            if (_c.Settings.ListView != "due")
            {
                _c.Settings.ListView = "due";
                _c.Settings.Save();
            }
            if (_selected != _today) Select(_today);
            _overdueOpen = true;
            _listFor = _selected;
            RebuildSummary();
            RebuildList();
        }

        private static string DateLabel(DateTime d)
        {
            // Calendr 의 "EEEE d MMM" - 한국어로 '11월 18일 화요일'
            var ko = CultureInfo.GetCultureInfo("ko-KR");
            return $"{d.Month}월 {d.Day}일 {ko.DateTimeFormat.GetDayName(d.DayOfWeek)}";
        }

        private FrameworkElement Section(string text)
        {
            var g = new Grid { Margin = new Thickness(0, 8, 0, 3) };
            g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            g.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            var l1 = new Border { Height = 1, Background = Theme.Brush(_t.Secondary), Margin = new Thickness(8, 0, 8, 0), VerticalAlignment = VerticalAlignment.Center, Opacity = 0.6 };
            var l2 = new Border { Height = 1, Background = Theme.Brush(_t.Secondary), Margin = new Thickness(8, 0, 8, 0), VerticalAlignment = VerticalAlignment.Center, Opacity = 0.6 };
            var label = Text(text, 11, _t.Header);
            Grid.SetColumn(label, 1);
            Grid.SetColumn(l2, 2);
            g.Children.Add(l1);
            g.Children.Add(label);
            g.Children.Add(l2);
            return g;
        }

        /// <param name="ongoingOn">'진행' 칸의 줄이면 그날 - 기간 줄에 마감까지 남은 날을 붙인다</param>
        private FrameworkElement Row(TaskItem t, DateTime? ongoingOn = null)
        {
            _rowTitles.Add(t.Title);
            var color = ColorOf(t);
            var brush = Theme.Brush(color);

            var g = new Grid();
            g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(4) });
            g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(4) });
            g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(8) });
            g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(4) });

            // 왼쪽 색 막대 - 너비 4, 모서리 2, 위아래 6pt 안쪽
            var bar = new Border { CornerRadius = new CornerRadius(2), Background = brush, Margin = new Thickness(0, 6, 0, 6) };
            Grid.SetColumn(bar, 1);
            g.Children.Add(bar);

            var body = new StackPanel { Margin = new Thickness(0, 4, 0, 4) };
            Grid.SetColumn(body, 3);
            g.Children.Add(body);

            // 제목 줄: ○ !! 제목
            var titleRow = new DockPanel { LastChildFill = true };
            var check = Icons.Make(t.Done ? Icons.ReminderDone : Icons.ReminderOpen, 12, brush);
            check.VerticalAlignment = VerticalAlignment.Top;
            check.Margin = new Thickness(0, 1.5, 3, 0);
            DockPanel.SetDock(check, Dock.Left);
            titleRow.Children.Add(check);
            string? marks = t.Priority == "urgent" ? "!!!" : t.Priority == "high" ? "!!" : null;
            if (marks != null)
            {
                var pr = Text(marks, 13, color);
                pr.Margin = new Thickness(0, -1.5, 3, 0);
                pr.VerticalAlignment = VerticalAlignment.Top;
                DockPanel.SetDock(pr, Dock.Left);
                titleRow.Children.Add(pr);
            }
            // 제목은 두 줄까지, 넘치면 … (전체는 툴팁)
            var title = Text(t.Title.Length > 0 ? t.Title : "(제목 없음)", 12, _t.Header);
            title.TextWrapping = TextWrapping.Wrap;
            title.TextTrimming = TextTrimming.CharacterEllipsis;
            title.LineStackingStrategy = LineStackingStrategy.BlockLineHeight;
            title.LineHeight = 15;
            title.MaxHeight = 30;
            if (t.Done) title.TextDecorations = TextDecorations.Strikethrough;
            titleRow.Children.Add(title);
            body.Children.Add(titleRow);

            // 작은 글: MATE-12 · 진행 중 (· 담당자)
            var sub = $"{t.Key} · {TaskItem.StatusLabel(t.Status)}";
            if (!t.Done && (t.Priority == "urgent" || t.Priority == "high")) sub += t.Priority == "urgent" ? " · 급함" : " · 높음";
            if (_c.Settings.Scope == "all" && t.Assignee != null && _memberName.TryGetValue(t.Assignee, out var who) && who != "")
                sub += " · " + who;
            var subtitle = Text(sub, 10, _t.Secondary);
            subtitle.TextTrimming = TextTrimming.CharacterEllipsis;
            subtitle.Margin = new Thickness(0, 2, 0, 0);
            body.Children.Add(subtitle);

            // 여러 날에 걸친 작업이면 기간(Calendr 의 여러 날 종일 일정 표기)
            // 범위는 물결표(대시를 쓰지 않는다)
            // 진행 보기에서는 고른 날 기준 마감까지(그날 마감 · 오늘이면 하루 남은 것은 '내일 마감' · 마감까지 N일)
            string? until = null;
            if (ongoingOn.HasValue)
            {
                int left = (int)(t.Due.Date - ongoingOn.Value.Date).TotalDays;
                bool today = ongoingOn.Value == _today;
                until = left <= 0 ? (today ? "오늘 마감" : "이날 마감") : today && left == 1 ? "내일 마감" : $"마감까지 {left}일";
            }
            string? when = until;
            if (t.Start.HasValue && t.Start.Value < t.Due)
            {
                var s = t.Start.Value;
                var range = s.Year != t.Due.Year
                    ? $"{s.Year}년 {s.Month}월 {s.Day}일~{t.Due.Year}년 {t.Due.Month}월 {t.Due.Day}일"
                    : s.Month == t.Due.Month
                        ? $"{s.Month}월 {s.Day}일~{t.Due.Day}일"
                        : $"{s.Month}월 {s.Day}일~{t.Due.Month}월 {t.Due.Day}일";
                when = until != null ? range + " · " + until : range;
            }
            if (when != null)
            {
                var dur = Text(when, 10, _t.Secondary);
                dur.TextTrimming = TextTrimming.CharacterEllipsis;
                dur.Margin = new Thickness(0, 2, 0, 0);
                body.Children.Add(dur);
            }

            if (t.Labels.Length > 0)
            {
                var tags = Text(string.Join(" ", t.Labels.Select(l => "#" + l)), 10, color);
                tags.TextTrimming = TextTrimming.CharacterEllipsis;
                tags.Margin = new Thickness(0, 2, 0, 0);
                body.Children.Add(tags);
            }

            var row = new Border
            {
                CornerRadius = new CornerRadius(8), Background = Brushes.Transparent, Child = g, Cursor = Cursors.Hand,
                Opacity = t.Done ? 0.5 : 1, Margin = new Thickness(0, 1, 0, 1),
                ToolTip = TaskTip(t, "누르면 Hub 에서 엽니다"),
            };
            var hover = Theme.Brush(_t.Hover);
            row.MouseEnter += (s, e) => row.Background = hover;
            row.MouseLeave += (s, e) => row.Background = Brushes.Transparent;
            row.MouseLeftButtonUp += (s, e) => _c.OpenTask(t.Id);
            return row;
        }

        /// <summary>안내 글(+ 단추). fill 이면 목록 칸 한가운데, 아니면 위 줄 아래에 작게</summary>
        private FrameworkElement Message(string text, string? action, Action? onAction, bool fill = true)
        {
            var panel = new StackPanel
            {
                Margin = fill ? new Thickness(12, 0, 12, 14) : new Thickness(12, 12, 12, 4),
                HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center,
            };
            var tb = Text(text, 11, _t.Secondary);
            tb.TextWrapping = TextWrapping.Wrap;
            tb.TextAlignment = TextAlignment.Center;
            panel.Children.Add(tb);
            if (action != null && onAction != null)
            {
                var label = Text(action, 11, Colors.White, Theme.Medium);
                label.HorizontalAlignment = HorizontalAlignment.Center;
                var btn = new Border
                {
                    Background = Theme.Brush(_t.Accent), CornerRadius = new CornerRadius(6), Padding = new Thickness(14, 4, 14, 5),
                    Margin = new Thickness(0, 10, 0, 0), HorizontalAlignment = HorizontalAlignment.Center, Child = label, Cursor = Cursors.Hand,
                };
                btn.MouseLeftButtonUp += (s, e) => onAction();
                panel.Children.Add(btn);
            }
            if (!fill) return panel;
            var box = new Grid { Height = _listH };
            box.Children.Add(panel);
            return box;
        }
    }
}
