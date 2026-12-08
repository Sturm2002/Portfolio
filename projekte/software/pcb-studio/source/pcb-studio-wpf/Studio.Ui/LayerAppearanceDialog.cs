using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;

namespace Studio.Ui;

/// <summary>Dependency-free RGB and opacity editor. Changes are previewed as sliders move.</summary>
public sealed class LayerAppearanceDialog : Border
{
    public event EventHandler? CloseRequested;
    public void Close() => CloseRequested?.Invoke(this, EventArgs.Empty);
    public LayerAppearanceDialog(LayerAppearanceSettings settings, string layerId, LayerAppearanceStore store)
    {
        Width = 330; Padding = new Thickness(16); Background = new SolidColorBrush(Color.FromRgb(28, 47, 62));
        BorderBrush = Brushes.LightSkyBlue; BorderThickness = new Thickness(2); CornerRadius = new CornerRadius(8);
        Focusable = true;
        PreviewKeyDown += (_, e) => { if (e.Key == System.Windows.Input.Key.Escape) { Close(); e.Handled = true; } };
        var current = settings.Get(layerId);
        var layout = new StackPanel();
        layout.Children.Add(new TextBlock { Text = $"Ebene: {layerId} · Darstellung", Foreground = Brushes.White, FontSize = 17, FontWeight = FontWeights.SemiBold, Margin = new Thickness(0, 0, 0, 12) });
        Child = layout;
        var swatch = new Border { Height = 26, Margin = new Thickness(0, 0, 0, 8) };
        layout.Children.Add(swatch);
        Slider Channel(string title, byte value)
        {
            layout.Children.Add(new TextBlock { Text = title, Foreground = Brushes.White });
            var slider = new Slider { Minimum = 0, Maximum = 255, Value = value, TickFrequency = 1, IsSnapToTickEnabled = true };
            layout.Children.Add(slider);
            return slider;
        }
        var red = Channel("Rot", current.Color.R);
        var green = Channel("Grün", current.Color.G);
        var blue = Channel("Blau", current.Color.B);
        layout.Children.Add(new TextBlock { Text = "Deckkraft (%)", Foreground = Brushes.White });
        var opacity = new Slider { Minimum = 0, Maximum = 100, Value = current.OpacityPercent,
            TickFrequency = 1, IsSnapToTickEnabled = true };
        layout.Children.Add(opacity);
        var valueLabel = new TextBlock { Margin = new Thickness(0, 3, 0, 0), Foreground = Brushes.White };
        layout.Children.Add(valueLabel);
        var save = new Button { Content = "Schließen", Margin = new Thickness(0, 10, 0, 0), HorizontalAlignment = HorizontalAlignment.Right };
        save.Click += (_, _) => Close();
        layout.Children.Add(save);
        void Preview(object? sender, RoutedPropertyChangedEventArgs<double> args)
        {
            var color = Color.FromRgb((byte)red.Value, (byte)green.Value, (byte)blue.Value);
            var percent = (int)opacity.Value;
            swatch.Background = new SolidColorBrush(Color.FromArgb((byte)Math.Round(percent * 255.0 / 100), color.R, color.G, color.B));
            valueLabel.Text = $"#{color.R:X2}{color.G:X2}{color.B:X2} · {percent}%";
            settings.Set(layerId, color, percent);
            store.Save(settings);
        }
        red.ValueChanged += Preview;
        green.ValueChanged += Preview;
        blue.ValueChanged += Preview;
        opacity.ValueChanged += Preview;
        swatch.Background = new SolidColorBrush(current.EffectiveColor);
        valueLabel.Text = $"#{current.Color.R:X2}{current.Color.G:X2}{current.Color.B:X2} · {current.OpacityPercent}%";
    }
}
