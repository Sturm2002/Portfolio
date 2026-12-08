import tkinter as tk
from globs import *


def InitTK():
    
    root = tk.Tk()
    #root.geometry("800x600+300+300")
    root.configure(background=ct["BGColor"])
    return root

class MainDC(tk.Frame):
    
    def __init__(self,master):
        """Wird Ausgeführt wenn man eine instanz von MainWindow Erstellt"""
        super().__init__(master)
        self.master = master
        self.configure(width=ScreenSize[0],height=ScreenSize[1],bg=ct["BGColor"])
        #master.attributes("-fullscreen",True)

        self.OilTempPerc = 50
        self.GasVal = 50
        self.controllights = []
        self.ShowSplash()

        self.pack()


    def ShowSplash(self):
        # No unverified splash media is distributed.
        self.after(0,self.ShowMainDC)
        
    def DrawSpeedo(self):
        self.canv.create_oval(pos("w",100),pos("n",0),pos("w",580),pos("s",0),outline=ct["TachoBorderColor"],fill=ct["TachoBGColor"],width=4,tags=["speedo"])

    def DrawTacho(self):
        self.canv.create_oval(pos("e",100),pos("n",0),pos("e",580),pos("s",0),outline=ct["TachoBorderColor"],fill=ct["TachoBGColor"],width=4,tags=["tacho"])

    def DrawOilTemp(self):
        self.canv.delete("temp")
        
        for temp in range(int(self.OilTempPerc/5)):
            self.canv.create_rectangle(0,480-(temp-1)*24,340,480-temp*24,width=4,fill=self.rgb((int(255/20)*temp,255-int(255/20)*temp,0)),tags=["temp"])

        self.canv.tag_raise("speedo")

    def DrawGasVal(self):
        self.canv.delete("gas")
        
        for temp in range(int(self.GasVal/5)):
            self.canv.create_rectangle(pos("e",0),480-(temp-1)*24,pos("e",340),480-temp*24,width=4,fill=self.rgb((int(255/20)*temp,255-int(255/20)*temp,0)),tags=["gas"])

        self.canv.tag_raise("tacho")

    def DrawAllControlLights(self):
        # Warning icon artwork was omitted; no warning indicators are shown.
        pass



    def ShowMainDC(self):
        self.ClearFrame()
        self.canv = tk.Canvas(self,background=ct["BGColor"],highlightthickness=0,width=ScreenSize[0],height=ScreenSize[1])
        self.canv.pack()
        self.DrawSpeedo()
        self.DrawTacho()
        self.DrawOilTemp()
        self.DrawGasVal()
        self.DrawAllControlLights()
        

    def rgb(self,rgb):
        return '#{:02x}{:02x}{:02x}'.format(*rgb)

    def ClearFrame(self):
        """leert alle Tkinter Elemente (Canvas mit eingeschlossen)"""
        for child in self.winfo_children():
            child.destroy()

    def Testplus(self):
        self.OilTempPerc += 5
        self.DrawOilTemp()
        self.canv.tag_raise("speedo")
        self.update()

    def Testminus(self):
        self.OilTempPerc -= 5
        self.DrawOilTemp()
        self.canv.tag_raise("speedo")
        self.update()
    

        
        
    




