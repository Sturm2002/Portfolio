"""Build the three workflow tabs without owning machine logic."""
import tkinter as tk
from tkinter import ttk
from tkinterdnd2 import DND_FILES
from interactive_preview import ImageViewport, CompositeViewport, LAYER_COLORS


def scroll_area(parent):
    wrapper=ttk.Frame(parent);wrapper.pack(fill='both',expand=True)
    canvas=tk.Canvas(wrapper,highlightthickness=0,bg='#f5f6f4')
    scroll=ttk.Scrollbar(wrapper,orient='vertical',command=canvas.yview)
    canvas.configure(yscrollcommand=scroll.set)
    scroll.pack(side='right',fill='y');canvas.pack(side='left',fill='both',expand=True)
    inner=ttk.Frame(canvas,padding=8)
    item=canvas.create_window((0,0),window=inner,anchor='nw')
    inner.bind('<Configure>',lambda e:canvas.configure(scrollregion=canvas.bbox('all')))
    canvas.bind('<Configure>',lambda e:canvas.itemconfigure(item,width=e.width))
    canvas.bind('<Enter>',lambda e:canvas.bind_all('<MouseWheel>',lambda ev:canvas.yview_scroll(-int(ev.delta/120),'units')))
    canvas.bind('<Leave>',lambda e:canvas.unbind_all('<MouseWheel>'))
    return inner


def field_grid(parent, fields, variables):
    grid=ttk.Frame(parent);grid.pack(fill='x',pady=5)
    for i,(key,value,label) in enumerate(fields):
        ttk.Label(grid,text=label).grid(row=i,column=0,sticky='w',padx=(0,7),pady=3)
        var=tk.StringVar(value=value);variables[key]=var
        ttk.Entry(grid,textvariable=var,width=12).grid(row=i,column=1,sticky='ew',pady=3)
    grid.columnconfigure(1,weight=1)


def dnd(widget, callback):
    widget.drop_target_register(DND_FILES)
    widget.dnd_bind('<<Drop>>',callback)


def build(app):
    root=app.root
    style=ttk.Style(root);style.theme_use('clam')
    style.configure('.',font=('Segoe UI',10),background='#f5f6f4',foreground='#27312e')
    style.configure('TFrame',background='#f5f6f4')
    style.configure('TLabel',background='#f5f6f4',foreground='#27312e')
    style.configure('TLabelframe',background='#f5f6f4')
    style.configure('TLabelframe.Label',background='#f5f6f4',font=('Segoe UI',10,'bold'))
    style.configure('TButton',padding=(10,5),background='#e9edeb')
    style.map('TButton',background=[('active','#dce6df')])
    style.configure('Accent.TButton',padding=(12,7),background='#27a46b',foreground='white',font=('Segoe UI',10,'bold'))
    style.map('Accent.TButton',background=[('active','#21895b')])
    style.configure('Danger.TButton',padding=(10,5),background='#e8d4d1',foreground='#81372c')
    style.configure('TNotebook.Tab',padding=(19,9),background='#e8eeea')
    style.map('TNotebook.Tab',background=[('selected','white')])
    style.configure('Drop.TLabel',background='#e8f2ec',foreground='#26714e',font=('Segoe UI',10,'bold'))
    shell=ttk.Frame(root,padding=(12,9));shell.pack(fill='both',expand=True)
    bar=ttk.Frame(shell);bar.pack(fill='x',pady=(0,9))
    ttk.Label(bar,text='PCB Studio',font=('Segoe UI',17,'bold')).pack(side='left',padx=(0,18))
    ttk.Label(bar,text='Gerber → CAM → GRBL / UV',font=('Segoe UI',10)).pack(side='left')
    ttk.Label(bar,text='● Experimentell · kein Maschinen-Test',foreground='#9b6528').pack(side='right')
    app.tabs=ttk.Notebook(shell);app.tabs.pack(fill='both',expand=True)
    prepare=ttk.Frame(app.tabs,padding=6);preview=ttk.Frame(app.tabs,padding=6);device=ttk.Frame(app.tabs,padding=6)
    app.tabs.add(prepare,text='01  Vorbereiten');app.tabs.add(preview,text='02  Vorschau');app.tabs.add(device,text='03  Gerät')

    # Prepare: file import, fabrication inputs and genuine Gerber copper preview.
    split=ttk.Panedwindow(prepare,orient=tk.HORIZONTAL);split.pack(fill='both',expand=True)
    controls=ttk.Frame(split);visual=ttk.Frame(split)
    split.add(controls,weight=1);split.add(visual,weight=2)
    app.prepare_tabs=ttk.Notebook(controls);app.prepare_tabs.pack(fill='both',expand=True)
    sections={}
    for title in ('NC','Material','Werkzeug','UV/PWMA','Validation'):
        frame=ttk.Frame(app.prepare_tabs)
        app.prepare_tabs.add(frame,text=title)
        sections[title]=scroll_area(frame)
    left=sections['NC']
    group=ttk.LabelFrame(left,text='Projekt / Gerber',padding=8);group.pack(fill='x',pady=5)
    app.source=tk.StringVar(value='')
    app.dropzone=ttk.Label(group,text='GERBER ZIP HIER ABLEGEN\noder klicken und Datei wählen',style='Drop.TLabel',anchor='center',relief='ridge',padding=(12,22))
    app.dropzone.pack(fill='x',pady=5)
    app.source_entry=ttk.Entry(group,textvariable=app.source);app.source_entry.pack(fill='x')
    for widget in (app.dropzone,app.source_entry):dnd(widget,app.on_drop)
    app.dropzone.bind('<Button-1>',lambda e:app.pick(app.source,'zip'))
    ttk.Button(group,text='ZIP wählen',command=lambda:app.pick(app.source,'zip')).pack(anchor='w',pady=3)
    app.inventory=tk.StringVar(value='Noch kein Gerber-Paket geladen')
    ttk.Label(group,textvariable=app.inventory,wraplength=350).pack(anchor='w')
    app.output=tk.StringVar(value=str(app.base/'output'))
    ttk.Label(group,text='Ausgabeordner').pack(anchor='w',pady=(8,0))
    ttk.Entry(group,textvariable=app.output).pack(fill='x')
    ttk.Button(group,text='Ordner wählen',command=lambda:app.pick(app.output,'dir')).pack(anchor='w',pady=3)
    cnc=ttk.LabelFrame(left,text='Wirkt auf NC',padding=8);cnc.pack(fill='x',pady=5)
    field_grid(cnc,[('tool-dia','.2','Werkzeug Ø mm'),('safe-z','2','Sichere Z mm'),('cut-z','-.05','Isolations-Z mm'),
                    ('feed','100','Vorschub mm/min'),('plunge','40','Z-Vorschub mm/min'),
                    ('rpm','10000','Spindel S')],app.inputs)
    app.profile_dirty_labels={}
    for key in ('tool-dia','feed','plunge','rpm'):
        label=ttk.Label(cnc,text='',foreground='#ed9129')
        label.pack(anchor='w')
        app.profile_dirty_labels[key]=label
        app.inputs[key].trace_add('write',lambda *_:app.update_profile_overrides())
    material=ttk.LabelFrame(sections['Material'],text='Material/Messwerte',padding=8);material.pack(fill='x',pady=5)
    field_grid(material,[('board-thickness','1.6','Platinendicke mm'),('copper-thickness','0.035','Kupferdicke mm · nur Metadaten'),
                    ('top-z-reference','','Oberseite Z mm · leer: manuelle Bohrtiefe'),
                    ('drill-z','-1.8','Bohrtiefe Z mm · nur ohne Referenz')],app.inputs)
    ttk.Label(material,text='Mit Oberseiten-Z: Bohrtiefe = Referenz − Platinendicke; manuelle Bohrtiefe wird ignoriert. Ohne Referenz: Dicken nur Metadaten. Isolations-Z bleibt manuell.',wraplength=330).pack(anchor='w')
    profiles=ttk.LabelFrame(sections['Werkzeug'],text='Werkzeugauswahl (projektbezogen)',padding=8);profiles.pack(fill='x',pady=5)
    app.profile_path=tk.StringVar(value='Kein Profil geladen · kein Bohrer verfügbar')
    ttk.Label(profiles,textvariable=app.profile_path,wraplength=330).pack(anchor='w')
    app.profile_list=ttk.Combobox(profiles,state='readonly');app.profile_list.pack(fill='x')
    app.profile_list.bind('<<ComboboxSelected>>',app.select_tool_profile)
    ttk.Label(profiles,text='Auswahl übernimmt Ø, Vorschub, Z-Vorschub und Drehzahl. Orange Änderungen bleiben nur in diesem Projekt bis zum expliziten Speichern.',wraplength=330).pack(anchor='w')
    uv=ttk.LabelFrame(sections['UV/PWMA'],text='Wirkt auf UV/PWMA',padding=8);uv.pack(fill='x',pady=5)
    field_grid(uv,[('exposure-s','15','Belichtung s'),('uv-power','50','UV % · nur Metadaten'),
                   ('uv-pad-clearance','0','UV-Pad-Abstand mm (0–2)')],app.inputs)
    app.uvtools_cmd=tk.StringVar(value='')
    ttk.Label(uv,text='UVtoolsCmd.exe wird automatisch gesucht; optionalen Pfad nur bei Bedarf angeben').pack(anchor='w')
    ttk.Entry(uv,textvariable=app.uvtools_cmd).pack(fill='x')
    ttk.Button(uv,text='UVtools wählen…',command=app.pick_uvtools).pack(anchor='w')
    app.flip_x=tk.BooleanVar();app.flip_y=tk.BooleanVar()
    ttk.Checkbutton(uv,text='LCD X spiegeln',variable=app.flip_x).pack(anchor='w')
    ttk.Checkbutton(uv,text='LCD Y spiegeln',variable=app.flip_y).pack(anchor='w')
    ttk.Label(uv,text='PWMA nur nach UVtools-Rückprüfung; Drucker und Lackprozess am Coupon testen.',wraplength=330).pack(anchor='w',pady=4)
    limits=ttk.LabelFrame(sections['Validation'],text='Validierung/Grenzen',padding=8);limits.pack(fill='x',pady=5)
    ttk.Label(limits,text='NC: nur Top-Isolation und Bohren; keine Z-/Kollisionssimulation. UV: Abstand 0–2 mm; UV-Leistung nur Metadaten. PWMA braucht UVtoolsCmd.exe und Rückprüfung. Vor Maschinenstart Werkzeug, Nullpunkt, G-Code und Freiraum unabhängig prüfen.',wraplength=330).pack(anchor='w')
    ttk.Button(sections['Validation'],text='Werkzeugpfade erzeugen · nur Vorschau',style='Accent.TButton',command=app.generate).pack(fill='x',pady=8)
    app.prepare_info=tk.StringVar(value='Gerber-ZIP ablegen, dann Parameter prüfen.')
    ttk.Label(sections['Validation'],textvariable=app.prepare_info,wraplength=340).pack(anchor='w')
    ttk.Label(visual,text='Gerber · Top-Kupfer (Eingabe, nicht gefräst)',font=('Segoe UI',12,'bold')).pack(anchor='w',pady=6)
    app.gerber_view=ImageViewport(visual,bg='#183129')
    app.gerber_view.pack(fill='both',expand=True)
    dnd(app.gerber_view,app.on_drop)
    ttk.Button(visual,text='Gerber einpassen',command=app.gerber_view.fit).pack(anchor='e')

    # Preview: one aligned board canvas with independent legend switches.
    pv=ttk.Panedwindow(preview,orient=tk.HORIZONTAL);pv.pack(fill='both',expand=True)
    pleft=ttk.Frame(pv,padding=8);pright=ttk.Frame(pv,padding=8)
    pv.add(pleft,weight=1);pv.add(pright,weight=3)
    ttk.Label(pleft,text='Erzeugte Jobs',font=('Segoe UI',12,'bold')).pack(anchor='w',pady=4)
    app.job_list=ttk.Combobox(pleft,state='readonly',width=30);app.job_list.pack(fill='x')
    app.job_list.bind('<<ComboboxSelected>>',app.select_output_job)
    app.preview_summary=tk.StringVar(value='Noch keine Werkzeugpfade erzeugt. Schätzungen sind Untergrenzen.')
    ttk.Label(pleft,textvariable=app.preview_summary,wraplength=310,justify='left').pack(anchor='w',pady=12)
    ttk.Label(pleft,text='Keine Simulation: G2/G3, Z-Kollisionen und Werkzeugwechsel prüfen.',wraplength=300).pack(anchor='w')
    app.show_rapids=tk.BooleanVar(value=True);app.show_cuts=tk.BooleanVar(value=True)

    ttk.Label(pleft,text='Ebenen / Legende',font=('Segoe UI',11,'bold')).pack(anchor='w',pady=(12,3))
    app.overlay_switches={}
    for key, label in [('copper','Kupfer'),('pads','Pads'),('mask','UV-Belichtung · Gerber-Vektor'),
                       ('outline','Kontur'),('drill','Bohrungen nach Ø'),('isolation','Isolation'),('silk','Bestückungsdruck')]:
        var=tk.BooleanVar(value=True);app.overlay_switches[key]=var
        color=LAYER_COLORS.get(key, '#ff7191' if key=='drill' else '#58e6ab')
        if isinstance(color, tuple): color='#{:02x}{:02x}{:02x}'.format(*color)
        row=ttk.Frame(pleft);row.pack(fill='x')
        tk.Label(row,text='■',fg=color,bg='#202a30').pack(side='left')
        ttk.Checkbutton(row,text=label,variable=var,command=app.update_overlay_visibility).pack(side='left')
    app.overlay_legend=tk.StringVar(value='Overlay erst nach CAM-Erzeugung verfügbar')
    ttk.Label(pleft,textvariable=app.overlay_legend,wraplength=300).pack(anchor='w',pady=5)
    app.overlay_view=CompositeViewport(pright,bg='#18211f');app.overlay_view.pack(fill='both',expand=True)
    dnd(app.overlay_view,app.on_drop)
    ttk.Button(pright,text='Board einpassen',command=app.overlay_view.fit).pack(anchor='e')
    # Device: connection, control, sender, console and read-only/editable settings subtab.
    sub=ttk.Notebook(device);sub.pack(fill='both',expand=True)
    machine=ttk.Frame(sub,padding=8);settings=ttk.Frame(sub,padding=8);tools=ttk.Frame(sub,padding=8)
    sub.add(machine,text='Steuerung / Konsole');sub.add(tools,text='Werkzeugprofile');sub.add(settings,text='Maschinenparameter')
    tool_panel=scroll_area(tools)
    ttk.Label(tool_panel,text='Werkzeugbestand · Änderungen erst mit JSON-Speichern dauerhaft',wraplength=400).pack(anchor='w')
    row=ttk.Frame(tool_panel);row.pack(fill='x')
    ttk.Button(row,text='JSON laden',command=app.load_tool_profiles).pack(side='left')
    ttk.Button(row,text='JSON speichern',command=app.save_tool_profiles).pack(side='left')
    ttk.Button(row,text='Entfernen',command=app.remove_tool_profile).pack(side='left')
    app.profile_fields={}
    field_grid(tool_panel,[('id','','ID'),('diameter_mm','','Werkzeug Ø mm'),('stock_count','1','Bestand'),
                           ('tool_length_mm','','Werkzeuglänge mm (gemessen)'),('max_depth_mm','2','Max. Tiefe mm'),
                           ('max_feed_mm_min','100','Max. Vorschub mm/min'),('max_plunge_mm_min','40','Max. Z-Vorschub mm/min'),
                           ('feed_mm_min','100','Profil-Vorschub mm/min'),('plunge_mm_min','40','Profil-Z-Vorschub mm/min'),
                           ('spindle_rpm','10000','Spindel RPM'),('stepover_mm','','Fräs-Step-over mm')],app.profile_fields)
    app.profile_fields['operation']=tk.StringVar(value='drill')
    ttk.Label(tool_panel,text='Werkzeugtyp').pack(anchor='w')
    ttk.Combobox(tool_panel,textvariable=app.profile_fields['operation'],values=('drill','mill'),state='readonly').pack(anchor='w')
    ttk.Button(tool_panel,text='Profil hinzufügen / aktualisieren',command=app.add_tool_profile).pack(anchor='w')
    ttk.Button(tool_panel,text='Projektänderungen im Profil speichern',command=app.save_profile_overrides).pack(anchor='w')
    top=ttk.Frame(machine);top.pack(fill='x',pady=5)
    ttk.Label(top,text='GRBL / TriGorilla · 115200 Baud').pack(side='left',padx=(0,8))
    app.port=tk.StringVar(value='COM5');app.port_combo=ttk.Combobox(top,textvariable=app.port,width=10)
    app.port_combo.pack(side='left')
    ttk.Button(top,text='Ports',command=app.ports).pack(side='left')
    ttk.Button(top,text='Verbinden',command=app.connect).pack(side='left')
    ttk.Button(top,text='Trennen',command=app.disconnect).pack(side='left')
    app.status=tk.StringVar(value='Getrennt');app.position=tk.StringVar(value='MPos: —   WPos: —')
    ttk.Label(machine,textvariable=app.status,font=('Segoe UI',12,'bold')).pack(anchor='w',pady=(8,0))
    ttk.Label(machine,textvariable=app.position).pack(anchor='w')
    controls=ttk.Frame(machine);controls.pack(fill='x',pady=7)
    for label,char in [('Status ?', '?'),('Feed Hold !','!'),('Weiter ~','~'),('Reset Ctrl-X','\x18')]:
        ttk.Button(controls,text=label,command=lambda c=char:app.realtime(c)).pack(side='left',padx=2)
    homes=ttk.Frame(machine);homes.pack(fill='x',pady=4)
    for label,cmd in [('Home XYZ','$H'),('Home X','$HX'),('Home Y','$HY'),('Home Z','$HZ')]:
        ttk.Button(homes,text=label,command=lambda c=cmd:app.home(c)).pack(side='left',padx=2)
    jog=ttk.LabelFrame(machine,text='Jog ($J, nur Idle; physisch beaufsichtigen)',padding=7);jog.pack(fill='x',pady=7)
    app.jog_step=tk.StringVar(value='1.0');app.jog_feed=tk.StringVar(value='100')
    ttk.Label(jog,text='Schritt mm').grid(row=0,column=0)
    ttk.Entry(jog,textvariable=app.jog_step,width=8).grid(row=0,column=1)
    ttk.Label(jog,text='F mm/min').grid(row=0,column=2)
    ttk.Entry(jog,textvariable=app.jog_feed,width=8).grid(row=0,column=3)
    for row,col,label,axis,sign in ((1,1,'Y+','Y',1),(2,0,'X−','X',-1),(2,2,'X+','X',1),(3,1,'Y−','Y',-1),(1,3,'Z+','Z',1),(3,3,'Z−','Z',-1)):
        ttk.Button(jog,text=label,command=lambda a=axis,s=sign:app.jog(a,s)).grid(row=row,column=col,sticky='ew')
    ttk.Button(jog,text='Jog STOP',command=lambda:app.realtime('\x85')).grid(row=2,column=1,sticky='ew')
    cmd=ttk.Frame(machine);cmd.pack(fill='x',pady=5)
    ttk.Label(cmd,text='Konsole').pack(side='left')
    app.manual=tk.StringVar()
    ttk.Entry(cmd,textvariable=app.manual).pack(side='left',fill='x',expand=True,padx=6)
    ttk.Button(cmd,text='Senden',command=app.manual_send).pack(side='left')
    app.logbox=tk.Text(machine,height=9,state='disabled',bg='#18211f',fg='#d7e6d9',font=('Consolas',10))
    app.logbox.pack(fill='both',expand=True,pady=5)
    job=ttk.Frame(machine);job.pack(fill='x',pady=4)
    ttk.Label(job,text='NC-Job').pack(side='left')
    app.job_path=tk.StringVar();app.job_entry=ttk.Entry(job,textvariable=app.job_path)
    app.job_entry.pack(side='left',fill='x',expand=True,padx=5);dnd(app.job_entry,app.on_drop)
    ttk.Button(job,text='NC laden & prüfen',command=app.load_job).pack(side='left')
    actions=ttk.Frame(machine);actions.pack(fill='x')
    ttk.Button(actions,text='Stream starten (Bestätigung)',command=app.start_job).pack(side='left')
    ttk.Button(actions,text='Feed Hold + Stream abbrechen',style='Danger.TButton',command=app.stop_job).pack(side='left',padx=6)
    app.progress=tk.StringVar(value='Kein Job geladen')
    ttk.Label(machine,textvariable=app.progress,wraplength=900).pack(anchor='w',pady=5)
    app.ports()
    app.settings_rows={}
    panel=scroll_area(settings)
    ttk.Label(panel,text='GRBL-EEPROM · erst lesen, dann einzelne Änderungen bewusst schreiben',font=('Segoe UI',12,'bold')).pack(anchor='w',pady=7)
    buttons=ttk.Frame(panel);buttons.pack(fill='x')
    ttk.Button(buttons,text='$$ lesen',command=app.read_settings).pack(side='left')
    ttk.Button(buttons,text='Ausgewählten Wert schreiben',command=app.write_setting).pack(side='left',padx=7)
    app.settings_state=tk.StringVar(value='Noch keine Einstellungen gelesen; Schreiben gesperrt.')
    ttk.Label(panel,textvariable=app.settings_state).pack(anchor='w',pady=7)
    from studio_features import PARAMETERS
    table=ttk.Frame(panel);table.pack(fill='x')
    for row,(key,(label,_,minimum,maximum)) in enumerate(PARAMETERS.items()):
        ttk.Label(table,text=f'${key}  {label}').grid(row=row,column=0,sticky='w',padx=4,pady=3)
        var=tk.StringVar(value='—');entry=ttk.Entry(table,textvariable=var,width=15)
        entry.grid(row=row,column=1,sticky='w',pady=3)
        app.settings_rows[key]=(var,entry)
    table.columnconfigure(0,weight=1)
    app.selected_setting=tk.IntVar(value=27)
    ttk.Label(panel,text='Parameter-Nr. zum Schreiben (z. B. 27)').pack(anchor='w',pady=(9,0))
    ttk.Entry(panel,textvariable=app.selected_setting,width=10).pack(anchor='w')
    ttk.Label(panel,text='Schreiben kann Homing, Limits und Spindelverhalten ändern. Kein Massen-Apply.',wraplength=600).pack(anchor='w',pady=9)
    app.theme=tk.StringVar(value='dark')
    app.menu=tk.Menu(root)
    file_menu=tk.Menu(app.menu,tearoff=0)
    file_menu.add_command(label='Gerber-ZIP öffnen…',command=lambda:app.pick(app.source,'zip'))
    file_menu.add_command(label='NC öffnen…',command=app.pick_job)
    file_menu.add_separator();file_menu.add_command(label='Beenden',command=app.close)
    app.menu.add_cascade(label='Datei',menu=file_menu)
    view_menu=tk.Menu(app.menu,tearoff=0)
    for i,label in enumerate(('Vorbereiten','Vorschau','Gerät')):
        view_menu.add_command(label=label,command=lambda n=i:app.tabs.select(n))
    view_menu.add_separator()
    view_menu.add_command(label='Gerber einpassen',command=app.gerber_view.fit)
    view_menu.add_command(label='Board einpassen',command=app.overlay_view.fit)
    app.menu.add_cascade(label='Ansicht',menu=view_menu)
    options=tk.Menu(app.menu,tearoff=0)
    options.add_radiobutton(label='Dark Mode',variable=app.theme,value='dark',command=lambda:apply_theme(app))
    options.add_radiobutton(label='Light Mode',variable=app.theme,value='light',command=lambda:apply_theme(app))
    app.menu.add_cascade(label='Einstellungen',menu=options)
    app.submenus=(file_menu,view_menu,options)
    root.configure(menu=app.menu)
    apply_theme(app)
def apply_theme(app):
    dark=app.theme.get()=='dark'
    bg,card,text,muted,entry,edge=('#141b20','#202a30','#e6efe9','#a8bbb3','#29363b','#36484b') if dark else ('#f5f6f4','#ffffff','#27312e','#61716b','#ffffff','#cbd8d0')
    style=ttk.Style(app.root)
    for name in ('.','TFrame','TLabel','TLabelframe','TLabelframe.Label','TCheckbutton','TNotebook'):
        style.configure(name,background=bg,foreground=text)
    style.configure('TButton',background=card,foreground=text,padding=(10,6))
    style.map('TButton',background=[('active',edge)])
    style.configure('Accent.TButton',background='#27a46b',foreground='white',padding=(12,7))
    style.map('Accent.TButton',background=[('active','#21895b')])
    style.configure('Danger.TButton',background='#663b39' if dark else '#e8d4d1',foreground='#fff2ee' if dark else '#81372c')
    style.configure('TNotebook.Tab',background=card,foreground=text)
    style.map('TNotebook.Tab',background=[('selected',entry)],foreground=[('selected',text)])
    style.configure('TEntry',fieldbackground=entry,foreground=text)
    style.configure('TCombobox',fieldbackground=entry,foreground=text)
    style.configure('Drop.TLabel',background='#224039' if dark else '#e8f2ec',foreground='#79deae' if dark else '#26714e',font=('Segoe UI',10,'bold'))
    app.root.configure(background=bg)
    for child in app.root.winfo_children():
        for widget in _walk(child):
            if isinstance(widget,tk.Canvas) and widget not in (app.overlay_view,app.gerber_view):widget.configure(bg=bg)
    app.logbox.configure(bg='#10181c' if dark else '#eef2ef',fg='#d7e6d9' if dark else '#27312e',insertbackground=text)
    for menu in (app.menu,*app.submenus):
        menu.configure(bg=card,fg=text,activebackground=edge,activeforeground=text)


def _walk(widget):
    yield widget
    for child in widget.winfo_children():yield from _walk(child)

