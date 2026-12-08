"""Secondary per-process RSS diagnostic; the host Job Object is the hard tree cap."""
import ctypes
import os
import threading
import time


def start_rss_guard(limit_bytes):
    if type(limit_bytes) is not int or limit_bytes <= 0:
        raise ValueError('memory limit must be a positive integer')
    if os.name != 'nt':
        return None

    class Counters(ctypes.Structure):
        _fields_ = [('cb', ctypes.c_ulong), ('PageFaultCount', ctypes.c_ulong),
                    ('PeakWorkingSetSize', ctypes.c_size_t), ('WorkingSetSize', ctypes.c_size_t),
                    ('QuotaPeakPagedPoolUsage', ctypes.c_size_t), ('QuotaPagedPoolUsage', ctypes.c_size_t),
                    ('QuotaPeakNonPagedPoolUsage', ctypes.c_size_t), ('QuotaNonPagedPoolUsage', ctypes.c_size_t),
                    ('PagefileUsage', ctypes.c_size_t), ('PeakPagefileUsage', ctypes.c_size_t)]

    def watch():
        kernel = ctypes.windll.kernel32
        psapi = ctypes.windll.psapi
        handle = kernel.GetCurrentProcess()
        while True:
            counters = Counters(); counters.cb = ctypes.sizeof(counters)
            if psapi.GetProcessMemoryInfo(handle, ctypes.byref(counters), counters.cb):
                if counters.PagefileUsage >= limit_bytes:
                    os.write(2, f'CAM memory diagnostic: process commit reached {counters.PagefileUsage} of {limit_bytes} bytes\n'.encode())
                    os._exit(137)
            time.sleep(.1)

    thread = threading.Thread(target=watch, name='cam-rss-guard', daemon=True)
    thread.start()
    return thread
