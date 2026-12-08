using OpenTK.Graphics.OpenGL4;
using OpenTK.Mathematics;
using OpenTK.Wpf;
using Studio.Core;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;

namespace Studio.Ui;

public sealed class NcMotionOverlay : Grid
{
    private readonly NcGlSurface gpu = new();
    private readonly NcFallbackSurface fallback = new() { Visibility = Visibility.Collapsed };
    private sealed record PreparedOverlay(NcGpuSegmentBuffer Buffer, int Rapid, int Cut, int Drill);
    private NcTimeline? timeline; private NcGpuSegmentBuffer buffer = NcGpuSegmentBuffer.Build(Array.Empty<NcInstruction>());
    private Task<PreparedOverlay>? bufferBuild;
    private string selectedSide = "front"; private int executed;
    private int rapidCount, cutCount, drillCount;
    public LayerCanvas? BoardCanvas { get; set; } public double OriginX { get; set; } public double OriginY { get; set; } public double ToolDiameterMm { get; set; } = .2;
    public bool IsGpuActive => gpu.IsGpuActive && gpu.BufferReady; public string RendererDiagnostic => gpu.Diagnostic;
    public int GpuPixelWidth => gpu.PixelWidth; public int GpuPixelHeight => gpu.PixelHeight;
    public int RapidCount => rapidCount;
    public int CutCount => cutCount;
    public int DrillCount => drillCount;
    public int DrawnChunkCount => gpu.DrawnBatchCount; public int CulledChunkCount => 0; public int EnvelopeDrawnCount => gpu.EnvelopeDrawnCount;
    public string SelectedSide { get => selectedSide; set { if (value is not ("front" or "back" or "both")) throw new ArgumentException("Unknown NC side", nameof(value)); selectedSide = value; if (timeline is not null) { var counts = CountMotion(timeline, selectedSide); rapidCount = counts.Rapid; cutCount = counts.Cut; drillCount = counts.Drill; } RequestRender(); } }
    public NcMotionOverlay()
    {
        ClipToBounds = true; Children.Add(gpu); Children.Add(fallback); gpu.ContextFailed += (_, message) => { gpu.Visibility = Visibility.Collapsed; fallback.Visibility = Visibility.Visible; fallback.Diagnostic = message; fallback.InvalidateVisual(); }; SizeChanged += (_, _) => RequestRender();
    }
    public Point MachineToPixel(double x, double y) => BoardCanvas?.BoardToPixel(x + OriginX, y + OriginY) ?? throw new InvalidOperationException("Review board is not available");
    public void SetTimeline(NcTimeline? value)
    {
        timeline = value; executed = 0; bufferBuild = null;
        rapidCount = cutCount = drillCount = 0;
        if (value is null) { buffer = NcGpuSegmentBuffer.Build(Array.Empty<NcInstruction>()); ApplyBuffer(); return; }
        var captured = value;
        var capturedSide = selectedSide;
        bufferBuild = Task.Run(() =>
        {
            var counts = CountMotion(captured, capturedSide);
            return new PreparedOverlay(NcGpuSegmentBuffer.Build(captured.Instructions), counts.Rapid, counts.Cut, counts.Drill);
        });
        _ = bufferBuild.ContinueWith(task => Dispatcher.BeginInvoke(() =>
        {
            if (!ReferenceEquals(timeline, captured)) return;
            if (task.IsFaulted) { gpu.Fail("GPU-NC-Puffer konnte nicht erstellt werden: " + task.Exception?.GetBaseException().Message); return; }
            InstallPrepared(task.Result);
        }), TaskScheduler.Default);
    }
    public async Task WaitForBufferReadyAsync(NcTimeline expected)
    {
        var task = bufferBuild;
        if (task is null || !ReferenceEquals(timeline, expected)) return;
        await task;
        if (!ReferenceEquals(timeline, expected)) return;
        InstallPrepared(task.Result);
    }
    private void InstallPrepared(PreparedOverlay prepared)
    {
        buffer = prepared.Buffer;
        rapidCount = prepared.Rapid;
        cutCount = prepared.Cut;
        drillCount = prepared.Drill;
        ApplyBuffer();
    }
    private static (int Rapid, int Cut, int Drill) CountMotion(NcTimeline? value, string side)
    {
        if (value is null) return default;
        var rapid = 0; var cut = 0; var drill = 0;
        foreach (var item in value.Instructions)
        {
            if (!(side == "both" || item.Operation == side || item.Operation is not ("front" or "back")) || item.DistanceMm <= 0) continue;
            var isDrill = item.Operation == "drilling" && item.Motion == "feed" && item.Position.Z < item.Before.Z;
            if (isDrill) drill++;
            else if (item.Motion == "rapid") rapid++;
            else if (item.Motion == "feed") cut++;
        }
        return (rapid, cut, drill);
    }
    private void ApplyBuffer() { gpu.Buffer = buffer; fallback.Buffer = buffer; RequestRender(); }
    public void Seek(int count) { if (timeline is null || count < 0 || count > timeline.Count) throw new ArgumentOutOfRangeException(nameof(count)); executed = count; RequestRender(); }
    public new void InvalidateVisual() { base.InvalidateVisual(); RequestRender(); }
    public void WaitForGpuCompletion() => gpu.CaptureCompletedFrame();
    public byte[] ReadGpuPixels() => gpu.CompletedPixels.ToArray();
    private void RequestRender()
    {
        if (BoardCanvas is null) return; var (scale, _, _) = BoardCanvas.Viewport; var origin = BoardCanvas.BoardToPixel(OriginX, OriginY);
        var state = new NcRenderState(buffer, selectedSide, executed, (float)scale, (float)origin.X, (float)origin.Y, (float)ToolDiameterMm, (float)Math.Max(1, ActualWidth), (float)Math.Max(1, ActualHeight)); gpu.State = state; fallback.State = state;
        if (gpu.Visibility == Visibility.Visible) gpu.InvalidateVisual(); else fallback.InvalidateVisual();
    }
}

internal readonly record struct NcRenderState(NcGpuSegmentBuffer Buffer, string Side, int Executed, float Scale, float OriginX, float OriginY, float ToolDiameter, float Width, float Height);

internal sealed class NcGlSurface : GLWpfControl
{
    public NcGpuSegmentBuffer Buffer { get; set; } = NcGpuSegmentBuffer.Build(Array.Empty<NcInstruction>()); public NcRenderState State { get; set; }
    public bool IsGpuActive { get; private set; } public string Diagnostic { get; private set; } = "GPU-Kontext wird initialisiert"; public int DrawnBatchCount { get; private set; } public int EnvelopeDrawnCount { get; private set; }
    public bool BufferReady => ReferenceEquals(uploadedBuffer, Buffer);
    public event EventHandler<string>? ContextFailed; private bool failed, initialized, captureNext; private int vao, vbo, program; private int uploadedCount; private NcGpuSegmentBuffer? uploadedBuffer;
    public byte[] CompletedPixels { get; private set; } = Array.Empty<byte>(); public int PixelWidth { get; private set; } public int PixelHeight { get; private set; }
    private const string Vertex = "#version 330 core\nlayout(location=0) in vec2 a; layout(location=1) in vec2 b; layout(location=2) in float instruction; layout(location=3) in float pathKind; layout(location=4) in float boardSide; uniform vec2 viewport; uniform vec2 originPx; uniform float scalePx; uniform float seek; uniform float wantedSide; uniform float halfWidthPx; out float alongPx; flat out float visible; flat out float kind; vec2 clip(vec2 p){return vec2(p.x*2.0/viewport.x-1.0,1.0-p.y*2.0/viewport.y);} void main(){bool sideOk=boardSide==0||wantedSide==0||boardSide==wantedSide; visible=(instruction<seek&&sideOk)?1:0; kind=pathKind; vec2 p0=originPx+vec2(a.x,-a.y)*scalePx; vec2 p1=originPx+vec2(b.x,-b.y)*scalePx; vec2 dpx=p1-p0; float len=max(length(dpx),.001); vec2 npx=vec2(-dpx.y,dpx.x)/len; int corner[6]=int[6](0,1,2,2,1,3); int k=corner[gl_VertexID]; float endp=float(k>=2); float side=(k==0||k==2)?-1:1; vec2 q=clip(mix(p0,p1,endp)+npx*side*halfWidthPx); gl_Position=visible>0?vec4(q,0,1):vec4(2,2,0,1); alongPx=endp*len;}";
    private const string Fragment = "#version 330 core\nuniform float envelope; in float alongPx; flat in float visible; flat in float kind; out vec4 c; void main(){if(visible<.5) discard; bool swept=kind==2||kind==3||kind==4; if(envelope>.5&&!swept)discard; if(envelope<.5&&kind==0&&mod(alongPx,12.0)>=7.0)discard; if(envelope>.5){c=kind==2?vec4(1,.38,.25,.28):vec4(.77,.38,1,.28);return;} if(kind==0)c=vec4(0,.75,1,1);else if(kind==1)c=vec4(1,.27,0,1);else if(kind==2)c=vec4(1,.38,.25,1);else if(kind==5)c=vec4(1,1,0,1);else c=vec4(.77,.38,1,1);}";
    public NcGlSurface()
    {
        try { Start(new GLWpfControlSettings { MajorVersion = 3, MinorVersion = 3, RenderContinuously = false, TransparentBackground = true }); Render += _ => RenderFrame(); Unloaded += (_, _) => ReleaseGl(); Visibility = Visibility.Collapsed; Visibility = Visibility.Visible; }
        catch (Exception ex) { Fail("OpenGL-WPF-Kontext konnte nicht starten: " + ex.Message); }
    }
    public void Fail(string message) { if (failed) return; failed = true; Diagnostic = message; ContextFailed?.Invoke(this, message); }
    private void InitializeGl()
    {
        program = GL.CreateProgram(); var vs = Compile(ShaderType.VertexShader, Vertex); var fs = Compile(ShaderType.FragmentShader, Fragment); GL.AttachShader(program, vs); GL.AttachShader(program, fs); GL.LinkProgram(program); GL.GetProgram(program, GetProgramParameterName.LinkStatus, out var linked); if (linked == 0) throw new InvalidOperationException(GL.GetProgramInfoLog(program)); GL.DeleteShader(vs); GL.DeleteShader(fs);
        vao = GL.GenVertexArray(); vbo = GL.GenBuffer(); GL.BindVertexArray(vao); GL.BindBuffer(BufferTarget.ArrayBuffer, vbo);
        const int stride = 7 * sizeof(float); GL.EnableVertexAttribArray(0); GL.VertexAttribPointer(0, 2, VertexAttribPointerType.Float, false, stride, 0); GL.VertexAttribDivisor(0, 1);
        GL.EnableVertexAttribArray(1); GL.VertexAttribPointer(1, 2, VertexAttribPointerType.Float, false, stride, 2 * sizeof(float)); GL.VertexAttribDivisor(1, 1);
        GL.EnableVertexAttribArray(2); GL.VertexAttribPointer(2, 1, VertexAttribPointerType.Float, false, stride, 4 * sizeof(float)); GL.VertexAttribDivisor(2, 1);
        GL.EnableVertexAttribArray(3); GL.VertexAttribPointer(3, 1, VertexAttribPointerType.Float, false, stride, 5 * sizeof(float)); GL.VertexAttribDivisor(3, 1);
        GL.EnableVertexAttribArray(4); GL.VertexAttribPointer(4, 1, VertexAttribPointerType.Float, false, stride, 6 * sizeof(float)); GL.VertexAttribDivisor(4, 1); initialized = true;
    }
    private static int Compile(ShaderType type, string source) { var shader = GL.CreateShader(type); GL.ShaderSource(shader, source); GL.CompileShader(shader); GL.GetShader(shader, ShaderParameter.CompileStatus, out var ok); if (ok == 0) throw new InvalidOperationException(GL.GetShaderInfoLog(shader)); return shader; }
    private void RenderFrame()
    {
        if (failed) return;
        try
        {
            if (!initialized) InitializeGl(); IsGpuActive = true; Diagnostic = "OpenTK OpenGL 3.3 GPU · " + GL.GetString(StringName.Renderer); GL.Viewport(0, 0, FrameBufferWidth, FrameBufferHeight); GL.ClearColor(0, 0, 0, 0); GL.Clear(ClearBufferMask.ColorBufferBit); DrawnBatchCount = EnvelopeDrawnCount = 0; var state = State; if (state.Executed == 0) return;
            if (!ReferenceEquals(uploadedBuffer, state.Buffer))
            {
                var vertices = state.Buffer.PackedVertices;
                GL.BindBuffer(BufferTarget.ArrayBuffer, vbo); GL.BufferData(BufferTarget.ArrayBuffer, vertices.Length * sizeof(float), vertices, BufferUsageHint.StaticDraw); uploadedCount = state.Buffer.SegmentCount; uploadedBuffer = state.Buffer;
            }
            GL.UseProgram(program); GL.BindVertexArray(vao);
            GL.Uniform2(GL.GetUniformLocation(program, "originPx"), state.OriginX, state.OriginY); GL.Uniform1(GL.GetUniformLocation(program, "scalePx"), state.Scale);
            GL.Uniform1(GL.GetUniformLocation(program, "seek"), (float)state.Executed);
            GL.Uniform1(GL.GetUniformLocation(program, "wantedSide"), state.Side == "front" ? 1f : state.Side == "back" ? 2f : 0f);
            GL.Uniform2(GL.GetUniformLocation(program, "viewport"), (float)FrameBufferWidth, (float)FrameBufferHeight); GL.Enable(EnableCap.Blend); GL.BlendFunc(BlendingFactor.SrcAlpha, BlendingFactor.OneMinusSrcAlpha);
            if (state.ToolDiameter * state.Scale >= 3f)
            {
                EnvelopeDrawnCount = DrawRanges(state, state.ToolDiameter * state.Scale * .5f, true);
            }
            DrawnBatchCount = DrawRanges(state, .75f, false);
            if (captureNext) { GL.Finish(); PixelWidth = FrameBufferWidth; PixelHeight = FrameBufferHeight; CompletedPixels = new byte[PixelWidth * PixelHeight * 4]; GL.ReadPixels(0, 0, PixelWidth, PixelHeight, OpenTK.Graphics.OpenGL4.PixelFormat.Rgba, PixelType.UnsignedByte, CompletedPixels); captureNext = false; }
        }
        catch (Exception ex) { Fail("GPU-Vorschau nicht verfügbar; sichere WPF-Diagnoseansicht aktiv: " + ex.Message); }
    }
    private int DrawRanges(NcRenderState state, float halfWidth, bool envelope)
    {
        GL.Uniform1(GL.GetUniformLocation(program, "halfWidthPx"), halfWidth); GL.Uniform1(GL.GetUniformLocation(program, "envelope"), envelope ? 1f : 0f);
        var side = state.Side == "front" ? NcGpuSide.Front : state.Side == "back" ? NcGpuSide.Back : NcGpuSide.Common;
        var minX = -state.OriginX / state.Scale; var maxX = (FrameBufferWidth - state.OriginX) / state.Scale;
        var minY = (state.OriginY - FrameBufferHeight) / state.Scale; var maxY = state.OriginY / state.Scale;
        var drawn = 0;
        foreach (var range in state.Buffer.DrawRanges)
        {
            if (state.Side != "both" && range.Side != NcGpuSide.Common && range.Side != side) continue;
            if (range.MaxX < minX || range.MinX > maxX || range.MaxY < minY || range.MinY > maxY) continue;
            var swept = range.Kind is NcGpuPathKind.Infill or NcGpuPathKind.Wall or NcGpuPathKind.Isolation;
            if (envelope && !swept) continue;
            GL.DrawArraysInstancedBaseInstance(PrimitiveType.Triangles, 0, 6, range.Count, (uint)range.Start); drawn++;
        }
        return drawn;
    }
    public void CaptureCompletedFrame()
    {
        captureNext = true; InvalidateVisual();
        var wait = System.Diagnostics.Stopwatch.StartNew();
        while (captureNext && wait.Elapsed < TimeSpan.FromSeconds(2))
        {
            Dispatcher.Invoke(() => { }, System.Windows.Threading.DispatcherPriority.ApplicationIdle);
            if (captureNext) { System.Threading.Thread.Sleep(1); InvalidateVisual(); }
        }
        if (captureNext) throw new InvalidOperationException("GPU frame completion was not observed");
    }
    private void ReleaseGl()
    {
        if (!initialized) return;
        try { GL.DeleteBuffer(vbo); GL.DeleteVertexArray(vao); GL.DeleteProgram(program); }
        catch { /* GLWpfControl owns context teardown; nothing safe remains to release after it is gone. */ }
        initialized = false; uploadedBuffer = null; uploadedCount = 0; vbo = vao = program = 0;
    }
}

internal sealed class NcFallbackSurface : FrameworkElement
{
    public NcGpuSegmentBuffer Buffer { get; set; } = NcGpuSegmentBuffer.Build(Array.Empty<NcInstruction>()); public NcRenderState State { get; set; } public string Diagnostic { get; set; } = "GPU unavailable";
    protected override void OnRender(DrawingContext dc)
    {
        dc.DrawRectangle(new SolidColorBrush(Color.FromArgb(210, 45, 10, 10)), null, new Rect(RenderSize)); dc.DrawText(new FormattedText(Diagnostic, System.Globalization.CultureInfo.CurrentUICulture, FlowDirection.LeftToRight, new Typeface("Segoe UI"), 14, Brushes.White, VisualTreeHelper.GetDpi(this).PixelsPerDip), new Point(12, 12)); if (State.Executed == 0) return; dc.PushTransform(new MatrixTransform(State.Scale, 0, 0, -State.Scale, State.OriginX, State.OriginY)); var pen = new Pen(Brushes.OrangeRed, Math.Max(.03, 1 / Math.Max(State.Scale, .001))); pen.Freeze(); foreach (var s in Buffer.Visible(State.Side, State.Executed).Take(20000)) dc.DrawLine(pen, new Point(s.X0, s.Y0), new Point(s.X1, s.Y1)); dc.Pop();
    }
}
