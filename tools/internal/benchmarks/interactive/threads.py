#!/usr/bin/env python3
# Each thread's name and CPU time (ms) for the given processes, from macOS's proc_pidinfo —
# no privileges needed for a user's own processes. Prints JSON: {pid: [[tid, name, ms], ...]}.
import ctypes, json, sys

lib = ctypes.CDLL("/usr/lib/libproc.dylib")
lib.proc_pidinfo.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_uint64, ctypes.c_void_p, ctypes.c_int]
lib.proc_pidinfo.restype = ctypes.c_int
PROC_PIDLISTTHREADS, PROC_PIDTHREADINFO = 6, 5   # thread handles, and the info each names

class ThreadInfo(ctypes.Structure):
    _fields_ = [("pth_user_time", ctypes.c_uint64), ("pth_system_time", ctypes.c_uint64),
                ("pth_cpu_usage", ctypes.c_int32), ("pth_policy", ctypes.c_int32),
                ("pth_run_state", ctypes.c_int32), ("pth_flags", ctypes.c_int32),
                ("pth_sleep_time", ctypes.c_int32), ("pth_curpri", ctypes.c_int32),
                ("pth_priority", ctypes.c_int32), ("pth_maxpriority", ctypes.c_int32),
                ("pth_name", ctypes.c_char * 64)]

out = {}
for arg in sys.argv[1:]:
    pid = int(arg)
    buf = (ctypes.c_uint64 * 4096)()
    n = lib.proc_pidinfo(pid, PROC_PIDLISTTHREADS, 0, buf, ctypes.sizeof(buf))
    if n <= 0:
        continue
    rows = []
    for i in range(n // 8):
        info = ThreadInfo()
        if lib.proc_pidinfo(pid, PROC_PIDTHREADINFO, buf[i], ctypes.byref(info), ctypes.sizeof(info)) == ctypes.sizeof(info):
            rows.append([buf[i], info.pth_name.decode("utf8", "replace"), (info.pth_user_time + info.pth_system_time) / 1e6])
    out[pid] = rows
print(json.dumps(out))
