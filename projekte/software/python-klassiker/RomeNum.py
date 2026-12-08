NumStrArr = [[1,"I"],[5,"V"],[10,"X"],[50,"L"],[100,"C"],[500,"D"],[1000,"M"]]
def Conv_int_rom_easy(num):
    Outstr = ""
    num = int(num)
    while num > 0:
        for i in reversed(NumStrArr):
            if num % i[0] == 0:
                Outstr = i[1] + Outstr
                num -= i[0]
                break
    return Outstr
if __name__ == "__main__":
    inp = ""
    inp = input("Nummer ?\n")
    print(Conv_int_rom_easy(inp))