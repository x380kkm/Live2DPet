"""Windows-only UGM entry point. Never fall back to desktop duplication or monitor capture."""

import ctypes
from contextlib import ExitStack
from ctypes import wintypes

import cv2
import numpy as np
import win32gui
import win32ui
from ugm import server
from ugm.core.capture import BaseCaptureBackend, CaptureManager
from ugm.core.input import pydirectinput
from ugm.core.safety import SafetyViolationError


class ClientOnly(BaseCaptureBackend):
    def capture(self, window=None, roi=None):
        if not window or not window.hwnd or not window.is_focused or window.is_minimized:
            raise SafetyViolationError("A focused game client is required.")
        width, height = window.client_width, window.client_height
        if width <= 0 or height <= 0 or width * height > 20_000_000:
            raise SafetyViolationError("Unsupported client size.")
        hwnd = window.hwnd
        if win32gui.GetForegroundWindow() != hwnd:
            raise SafetyViolationError("Target lost focus.")

        # Print only the named client, including its own render surface. There is no BitBlt fallback.
        with ExitStack() as resources:
            dc = win32gui.GetDC(hwnd)
            if not dc:
                raise SafetyViolationError("No client DC.")
            resources.callback(win32gui.ReleaseDC, hwnd, dc)
            source = win32ui.CreateDCFromHandle(dc)
            dest = source.CreateCompatibleDC()
            resources.callback(dest.DeleteDC)
            bitmap = win32ui.CreateBitmap()
            bitmap.CreateCompatibleBitmap(source, width, height)
            resources.callback(win32gui.DeleteObject, bitmap.GetHandle())
            original = dest.SelectObject(bitmap)
            resources.callback(dest.SelectObject, original)
            render = ctypes.windll.user32.PrintWindow
            render.argtypes = [wintypes.HWND, wintypes.HDC, wintypes.UINT]
            render.restype = wintypes.BOOL
            if not render(hwnd, dest.GetSafeHdc(), 0x01 | 0x02):
                raise SafetyViolationError("The client does not support window-only capture.")
            pixels = np.frombuffer(bitmap.GetBitmapBits(True), dtype=np.uint8).reshape(height, width, 4)
            frame = cv2.cvtColor(pixels, cv2.COLOR_BGRA2BGR)
        if not frame.any():
            raise SafetyViolationError("The game returned a blank frame.")
        if roi is not None:
            box = roi.to_pixel(width, height)
            frame = frame[box.y:box.bottom, box.x:box.right]
        return frame


class WindowCapture(CaptureManager):
    def _init_preferred_backend(self):
        return ClientOnly()

    def _try_next_viable_backend(self):
        return None


if __name__ == "__main__":
    import sys
    if "--fixture" in sys.argv or ("--dry-run" not in sys.argv and pydirectinput is None):
        raise SystemExit("Unavailable input backend or incorrect window launcher.")
    # This pinned UGM version constructs its manager before user tools can attach a window.
    # Select the restricted backend before construction, while preserving UGM's target checks.
    server.CaptureManager = WindowCapture
    server.main()
