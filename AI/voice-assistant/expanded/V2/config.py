from collections import defaultdict

# ===== UDP AUDIO PROTOCOL (wie dein ESP32) =====
MAGIC = 0xA1B2
SAMPLE_RATE = 16000
AUDIO_BYTES = 640              # 20ms @ 16kHz mono s16le
PKT_BYTES = 8 + AUDIO_BYTES

LISTEN_IP = "127.0.0.1"  # Configure explicitly for remote nodes
LISTEN_PORT = 50000

# ===== VAD (energy-based) =====
VAD_RMS_START = 2600
VAD_RMS_STOP  = 1100
HANGOVER_MS   = 250
MIN_UTTER_MS  = 200
MAX_UTTER_SEC = 10

# ===== Room mapping =====
NODE_ROOMS = {}  # Configure node-to-room mapping locally

# ===== Wakeword gate (tolerant) =====
WAKE_ENABLED = True
WAKE_ALIASES = [
    "jarvis", "jervis", "jarwis", "djarvis",
    "dschärwis", "schärwis", "schaerwis",
    "service", "schervis", "charvis",
    "ja was", "jawis", "javis"
]

# ===== Cooldown gegen Doppeltrigger =====
COOLDOWN_MS = 1200
last_final_ts = defaultdict(lambda: 0.0)

# ===== Whisper settings =====
WHISPER_MODEL = "small"     # "base", "small", "medium" ...
WHISPER_DEVICE = "cpu"      # "cuda" falls GPU
WHISPER_COMPUTE = "int8"    # cpu: "int8" schnell; gpu oft "float16"

WHISPER_LANGUAGE = "de"

WHISPER_VAD_FILTER = True
WHISPER_VAD_MIN_SPEECH_MS = 250
WHISPER_VAD_MIN_SILENCE_MS = 200
WHISPER_VAD_SPEECH_PAD_MS = 200

WHISPER_NO_SPEECH_PROB_DROP = 0.75
# optional:
NO_SPEECH_THRESHOLD = 0.4

WHISPER_INITIAL_PROMPT = "Jarvis"

# ===== Ollama =====
OLLAMA_URL = "http://127.0.0.1:11434"
OLLAMA_MODEL = "gemma3:1b"      # oder z.B. "mistral", "qwen2.5", ...
OLLAMA_TIMEOUT_S = 20
LLM_ENABLED = True

