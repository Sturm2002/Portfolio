# main.py
import tts
from config import TTS_ENABLED, TTS
from time import sleep

def main():
    tts.init(enabled=TTS_ENABLED, cfg=TTS)

    tts.talk("Hey, das ist ein Test. TTS ist jetzt bereit. Du kannst überall tts.talk(...) aufrufen, um Text sprechen zu lassen.")
    sleep(9)
    tts.talk("Ab jetzt reicht überall tts.talk.")

if __name__ == "__main__":
    main()
