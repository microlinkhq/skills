"""virtual_clock.py <script> [args...]

Runs a script on a clock that starts at 0 and moves only when the script
sleeps, and prints the seconds it slept on stderr. subprocess is imported
first, so its timeouts stay on the real clock.
"""
import os
import runpy
import subprocess  # noqa: F401
import sys
import types


class VirtualClock(types.ModuleType):
    elapsed = 0.0

    def monotonic(self):
        return self.elapsed

    def sleep(self, seconds):
        self.elapsed += seconds


clock = sys.modules['time'] = VirtualClock('time')
sys.argv = sys.argv[1:]
sys.path[0] = os.path.dirname(sys.argv[0])
try:
    runpy.run_path(sys.argv[0], run_name='__main__')
finally:
    print(f'SLEPT={clock.elapsed:g}', file=sys.stderr)
