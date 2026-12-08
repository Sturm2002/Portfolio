namespace Studio.Core;

public sealed record MachineParameterDefinition(string Key, string Group, string Name, string Unit, string Kind, double Minimum, double Maximum, bool Risky = false);

// GRBL-TriGorilla-1.1-PCB/grbl/settings.c settings_store_global_setting and report.c.
// Bounds reflect uint8 storage and firmware nonnegative checks, not fabricated machine defaults.
public static class MachineParameterCatalog
{
    public static IReadOnlyList<MachineParameterDefinition> All { get; } = Build();
    public static IReadOnlyDictionary<string, MachineParameterDefinition> ByKey { get; } = All.ToDictionary(x => x.Key);

    private static IReadOnlyList<MachineParameterDefinition> Build()
    {
        var items = new List<MachineParameterDefinition>();
        void Add(int id, string group, string name, string unit, string kind, double min, double max, bool risky = false) =>
            items.Add(new("$" + id, group, name, unit, kind, min, max, risky));
        Add(0,"Stepper","Step pulse","µs","integer",3,255); Add(1,"Stepper","Idle lock delay","ms (255 = hold)","integer",0,255);
        Add(2,"Stepper","Step invert mask","XYZ bitmask","mask",0,7,true); Add(3,"Stepper","Direction invert mask","XYZ bitmask","mask",0,7,true);
        Add(4,"Stepper","Invert enable pin","boolean","boolean",0,1,true); Add(5,"Limits","Invert limit pins","boolean","boolean",0,1,true);
        Add(6,"Probe","Invert probe pin","boolean","boolean",0,1,true);
        Add(10,"Reporting","Status report mask","bitmask","mask",0,255); Add(11,"Motion","Junction deviation","mm","float",0,double.MaxValue);
        Add(12,"Motion","Arc tolerance","mm","float",0,double.MaxValue); Add(13,"Reporting","Report inches","boolean","boolean",0,1);
        Add(20,"Limits","Soft limits","boolean","boolean",0,1,true); Add(21,"Limits","Hard limits","boolean","boolean",0,1,true);
        Add(22,"Homing","Homing enabled","boolean","boolean",0,1,true); Add(23,"Homing","Homing direction mask","XYZ bitmask","mask",0,7,true);
        Add(24,"Homing","Homing feed","mm/min","float",0,double.MaxValue,true); Add(25,"Homing","Homing seek","mm/min","float",0,double.MaxValue,true);
        Add(26,"Homing","Homing debounce","ms","integer",0,255,true); Add(27,"Homing","Homing pull-off","mm","float",0,double.MaxValue,true);
        Add(30,"Spindle","Maximum RPM","RPM","float",0,double.MaxValue); Add(31,"Spindle","Minimum RPM","RPM","float",0,double.MaxValue);
        Add(32,"Spindle","Laser mode","boolean","boolean",0,1,true);
        foreach (var (axis, offset) in new[] { ("X",0), ("Y",1), ("Z",2) })
        {
            Add(100+offset,"Axes",axis+" steps per mm","steps/mm","float",0,double.MaxValue,true);
            Add(110+offset,"Axes",axis+" max rate","mm/min","float",0,double.MaxValue,true);
            Add(120+offset,"Axes",axis+" acceleration","mm/s²","float",0,double.MaxValue,true);
            Add(130+offset,"Axes",axis+" max travel","mm","float",0,double.MaxValue,true);
        }
        return items;
    }
}
