from time import sleep
import os
import random


# Title graphic replaced in portfolio export: provenance unverified.
T1mEstr = 'T1ME\n'

startstr = ("By Alex Bruksch")


Events = []
EventTypesLow = [["Clear",60],["Chest",80],["Enemy",90],["Boss",100]]


AcceptedInputs = [

    ["Actions",[
        ["Attack","attack","Atk","atk"],
        ["Move","move","Mv","mv"],
        ["Use","use"]
    ]
    ],

    ["Move",[
        ["Up","up","U","u"],
        ["Right","right","R","r"],
        ["Down","down","D","d"],
        ["Left","left","L","l"]
    ]
    ],

    ["YesNo",[
        ["Yes","yes","Y","y"],
        ["No","no","N","n"]
    ]
    ]  
    ]

class Item():
    def __init__(self,InpValue=1,InpUseSpace=1, Consum=True, Equip=False, InpDmgMult = 1, InpDefMult = 1):
        self.Value = InpValue
        self.UseSpace = InpUseSpace
        self.Consumable = Consum
        self.Equipable = Equip
        self.DamageMult = InpDmgMult
        self.DefenseMult = InpDefMult

    def Use(self):
        if self.Consumable == True:
            del self

class Player():
    def __init__(self,HealthInp=100, XposInp=0,YposInp=0,DefaultDamage=10,DefaultInvSize=10):
        self.Health = HealthInp
        self.Inventory = []
        self.Equiped = []
        self.ItemDamage = 1
        self.Xpos = XposInp
        self.Ypos = YposInp
        self.DefDamage = DefaultDamage
        self.PureDamage = self.DefDamage
        self.CurDamage = self.PureDamage * self.ItemDamage
        self.DefInvSize = DefaultInvSize
        self.Level = 1
        self.NextLevelXP = 100
        self.xp = 0
        
    def GenEvent(self):
        if len(Events) >= 1:
            for i in Events:
                if i[0] != self.Xpos or i[1] != self.Ypos:
                    rnd = random.randint(1,100)
                    StrEvent = ""
                    if self.Xpos < 10 or self.Ypos < 10:
                        for i in EventTypesLow:
                            if i[1] >= rnd:
                                StrEvent = i[0]
                                Events.append([self.Xpos, self.Ypos, StrEvent])
                                return
                        StrEvent = EventTypesLow[0][0]
                        Events.append([self.Xpos, self.Ypos, StrEvent])
                        return
                else:
                    return
        else:
            
            rnd = random.randint(1,100)
            StrEvent = ""
            if self.Xpos < 10 or self.Ypos < 10:
                for i in EventTypesLow:
                    if i[1] > rnd:
                        StrEvent = i[0]
                        Events.append([self.Xpos, self.Ypos, StrEvent])
                        return
                StrEvent = EventTypesLow[0][0]
                Events.append([self.Xpos, self.Ypos, StrEvent])
                return

    def CheckPosForEvents(self):
        FoundEvent = ""
        for i in Events:
            if self.Xpos == i[0] and self.Ypos == i[1]:
                FoundEvent = i[2]
                CheckEvents(FoundEvent)

    def Action(self, strAction, strActionSpec):
        if strAction == "Attack":
            pass
        elif strAction == "Use":
            pass
        elif strAction == "Flee":
            pass
        elif strAction == "Move":
            self.Move(strActionSpec)
        elif strAction == "NoAction":
            clearS()
            Printtxt(strActionSpec)
            WaitPress()

    def GiveXP(self,amount):
        self.xp += amount
        if self.xp >= self.NextLevelXP:
            self.Level += 1
            self.xp = 0
            self.NextLevelXP *= 1.2
            self.PureDamage *= 1.1
            self.Health *= 1.3
        
    def Attack(self):
        pass
    
    def Move(self,direc):
        clearS()
        if direc == "Up":
            self.Ypos += 1
        elif direc == "Right":
            self.Xpos += 1
        elif direc == "Down":
            self.Ypos -= 1
        elif direc == "Left":
            self.Xpos -= 1

        elif direc == "Key":
            self.Inventory.append("Key")
        else:
            pass
        self.GenEvent()
        self.CheckPosForEvents()

    def UseItem(self,StrItem,amount=1):
        ItemAmount = 0
        for i in self.Inventory:
            if i == StrItem:
                ItemAmount += 1

        if ItemAmount >= amount:
            for i in range(amount):
                self.Inventory.remove(str(StrItem))
                #return True
            return True

        else:
            Printtxt("You don't have enough "+StrItem)
            WaitPress()

            return False
        #return True

def clearS():
    os.system("cls")

def WaitPress(Inpu="",Categ="",time=0):
    if Inpu != "":
        if Categ == "":
            for i in AcceptedInputs[0][1]:
                for j in i:
                    if Inpu == j:
                        Categ = i[0]
                        break
            if Categ == "":
                clearS()
                Printtxt("There's no such Action!\n")
                WaitPress()
                clearS()
                return WaitPress(Inpu, Categ, time)

            else:
                for k in AcceptedInputs:
                    if k[0] == Categ:
                        clearS()
                        for i in k[1]:
                            Printtxt(i[0] + "\n")
                        Printtxt("\n\nAction?\n")
                        kurz = input()
                        for i in k[1]:
                            for j in i:
                                if j == kurz:
                                    print(k[0],i[0])
                                    #hfjd = input()
                                    return (k[0],i[0])
                clearS()
                Printtxt("There's no such Action!\n")
                WaitPress()
                clearS()
                return WaitPress(Inpu, Categ, time)
        else:
            for k in AcceptedInputs:
                if k[0] == Categ:
                    #clearS()
                    for i in k[1]:
                        Printtxt(i[0] + "\n")
                    Printtxt("\nAction?\n")
                    kurz = input()
                    for i in k[1]:
                        for j in i:
                            if j == kurz:
                                    #print(k[0],i[0])
                                    #hfjd = input()
                                return (k[0],i[0])
            clearS()
            Printtxt("There's no such Action!\n")
            WaitPress()
            clearS()
            return WaitPress(Inpu, Categ, time)
    else:
        wait = input()

    #else:
    #    wait = input()
        
def RemoveEvent(EvXPos,EvYPos):
    for i in Events:
        if i[0] == EvXPos and i[1] == EvYPos:
            Events.remove(i)
            return

def OpenChest():
    RemoveEvent(User.Xpos,User.Ypos)
    DropRand = random.randint

def CheckEvents(EvName):
    if EvName == "Chest":
        
        while True:
            clearS 
            Printtxt("You've Found a Small Chest do you want to open it?\n\n")
            inp = WaitPress(Categ="YesNo")[1]
            if inp == "Yes":
                TryUse = User.UseItem("Key")
                if TryUse == True:
                    OpenChest()

                else:

                    WaitPress()
                    return

            if inp == "No":
                Printtxt("You're ignoring the Chest")
                WaitPress()
                return

clearS()
def Start():
    Printtxt(T1mEstr,0.00001)
    print("     ",end="")
    Printtxt(startstr,0.10)
    sleep(2)
    clearS()

    #User.Inventory.append("Key")

def Printtxt(inp,speed = 0.02):
    for i in inp:
        sleep(speed)
        print(i, end="")



User = Player(100,0,0)

Start()
   
running = True
while running: 
    clearS()
    Printtxt(str(User.Inventory) + "\n"+ str(Events) +"\nAction? " + str(User.Xpos)+ " | " + str(User.Ypos) +"\n")
    User.Action(*(WaitPress(str(input()))))