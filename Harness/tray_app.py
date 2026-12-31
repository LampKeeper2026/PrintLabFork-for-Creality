#!/usr/bin/env python3
"""PrintLab Studio — Windows System Tray Resident Application.

Runs the PrintLab Studio FastAPI/uvicorn server silently (no console window)
and exposes a native Win32 system tray icon with Japanese right-click controls:
  - Open PrintLab Web UI (double-click or menu default)
  - Launch Creality Print 8.0 (manual review/slicing only — never auto-prints)
  - Open Creality Hi Fluidd WebUI (when LAN IP is configured)
  - Start / Stop / Restart PrintLab server cleanly
  - Toggle Windows Startup auto-launch shortcut
  - Open Project folder / Server log
  - Clean exit (gracefully stops server child process)
"""
from __future__ import annotations

import argparse
import atexit
import ctypes
from ctypes import wintypes
import datetime as dt
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import threading
import time
import traceback
import webbrowser

ROOT = Path(__file__).resolve().parent.parent
HARNESS_DIR = ROOT / "Harness"
ASSETS_DIR = HARNESS_DIR / "assets"
LOGS_DIR = ROOT / "Runtime" / "logs"
TRAY_LOG = LOGS_DIR / "tray.log"
SERVER_LOG = LOGS_DIR / "server.log"

if str(HARNESS_DIR) not in sys.path:
    sys.path.insert(0, str(HARNESS_DIR))

# ---------------------------------------------------------------------------
# Win32 Constants & 64-bit-safe ctypes definitions
# ---------------------------------------------------------------------------
if sys.platform != "win32":
    raise SystemExit("PrintLab tray app is for Windows only.")

LRESULT = ctypes.c_ssize_t
WPARAM = ctypes.c_size_t
LPARAM = ctypes.c_ssize_t
HWND = wintypes.HWND
HINSTANCE = wintypes.HINSTANCE
HICON = wintypes.HICON
HMENU = wintypes.HMENU
HCURSOR = wintypes.HANDLE
HBRUSH = wintypes.HANDLE
UINT = wintypes.UINT
DWORD = wintypes.DWORD
BOOL = wintypes.BOOL
LPCWSTR = wintypes.LPCWSTR

WNDPROC = ctypes.WINFUNCTYPE(LRESULT, HWND, UINT, WPARAM, LPARAM)

WM_NULL = 0x0000
WM_DESTROY = 0x0002
WM_ACTIVATE = 0x0006
WM_KILLFOCUS = 0x0008
WM_PAINT = 0x000F
WM_CLOSE = 0x0010
WM_QUERYENDSESSION = 0x0011
WM_ERASEBKGND = 0x0014
WM_ENDSESSION = 0x0016
WM_KEYDOWN = 0x0100
WM_COMMAND = 0x0111
WM_TIMER = 0x0113
WM_MOUSEMOVE = 0x0200
WM_LBUTTONDOWN = 0x0201
WM_LBUTTONUP = 0x0202
WM_LBUTTONDBLCLK = 0x0203
WM_RBUTTONUP = 0x0205
WM_MOUSELEAVE = 0x02A3
WM_APP = 0x8000
WM_TRAYICON = WM_APP + 1
WM_STATE_SYNC = WM_APP + 2

WS_POPUP = 0x80000000
WS_EX_TOPMOST = 0x00000008
WS_EX_TOOLWINDOW = 0x00000080
CS_DROPSHADOW = 0x00020000
SW_SHOW = 5
SW_HIDE = 0
WA_INACTIVE = 0
TME_LEAVE = 0x00000002
MONITOR_DEFAULTTONEAREST = 2

VK_RETURN = 0x0D
VK_ESCAPE = 0x1B
VK_UP = 0x26
VK_DOWN = 0x28

DT_LEFT = 0x0000
DT_CENTER = 0x0001
DT_VCENTER = 0x0004
DT_SINGLELINE = 0x0020
DT_NOPREFIX = 0x0800
DT_CALCRECT = 0x0400

TRANSPARENT = 1
PS_SOLID = 0
FW_NORMAL = 400
FW_SEMIBOLD = 600
FW_BOLD = 700
DEFAULT_CHARSET = 1
CLEARTYPE_QUALITY = 5
DWMWA_WINDOW_CORNER_PREFERENCE = 33
DWMWCP_ROUND = 2
DWMWA_BORDER_COLOR = 34

NIM_ADD = 0x00000000
NIM_MODIFY = 0x00000001
NIM_DELETE = 0x00000002

NIF_MESSAGE = 0x00000001
NIF_ICON = 0x00000002
NIF_TIP = 0x00000004
NIF_INFO = 0x00000010

NIIF_INFO = 0x00000001
NIIF_WARNING = 0x00000002
NIIF_ERROR = 0x00000003
NIIF_NOSOUND = 0x00000010

IMAGE_ICON = 1
LR_LOADFROMFILE = 0x00000010
LR_DEFAULTSIZE = 0x00000040

MF_STRING = 0x00000000
MF_GRAYED = 0x00000001
MF_CHECKED = 0x00000008
MF_SEPARATOR = 0x00000800

TPM_RIGHTALIGN = 0x0008
TPM_BOTTOMALIGN = 0x0020
TPM_RIGHTBUTTON = 0x0002

CREATE_NO_WINDOW = 0x08000000
ERROR_ALREADY_EXISTS = 183

# Menu command IDs
ID_OPEN_UI = 1001
ID_LAUNCH_CREALITY = 1002
ID_OPEN_FLUIDD = 1003
ID_LAUNCH_SOLIDCRAFT = 1004
ID_LAUNCH_ANTIGRAVITY = 1005
ID_STATUS_LINE = 1010
ID_RESTART_SERVER = 1011
ID_TOGGLE_SERVER = 1012
ID_OPEN_PROJECTS = 1020
ID_OPEN_LOG = 1021
ID_TOGGLE_STARTUP = 1022
ID_CHECK_UPDATE = 1030
ID_INSTALL_UPDATE = 1031
ID_EXIT = 1099


class WNDCLASSEXW(ctypes.Structure):
    _fields_ = [
        ("cbSize", UINT),
        ("style", UINT),
        ("lpfnWndProc", WNDPROC),
        ("cbClsExtra", ctypes.c_int),
        ("cbWndExtra", ctypes.c_int),
        ("hInstance", HINSTANCE),
        ("hIcon", HICON),
        ("hCursor", HCURSOR),
        ("hbrBackground", HBRUSH),
        ("lpszMenuName", LPCWSTR),
        ("lpszClassName", LPCWSTR),
        ("hIconSm", HICON),
    ]


class GUID(ctypes.Structure):
    _fields_ = [
        ("Data1", DWORD),
        ("Data2", wintypes.WORD),
        ("Data3", wintypes.WORD),
        ("Data4", ctypes.c_ubyte * 8),
    ]


class NOTIFYICONDATAW(ctypes.Structure):
    _fields_ = [
        ("cbSize", DWORD),
        ("hWnd", HWND),
        ("uID", UINT),
        ("uFlags", UINT),
        ("uCallbackMessage", UINT),
        ("hIcon", HICON),
        ("szTip", ctypes.c_wchar * 128),
        ("dwState", DWORD),
        ("dwStateMask", DWORD),
        ("szInfo", ctypes.c_wchar * 256),
        ("uTimeoutOrVersion", UINT),
        ("szInfoTitle", ctypes.c_wchar * 64),
        ("dwInfoFlags", DWORD),
        ("guidItem", GUID),
        ("hBalloonIcon", HICON),
    ]


class PAINTSTRUCT(ctypes.Structure):
    _fields_ = [
        ("hdc", wintypes.HDC),
        ("fErase", BOOL),
        ("rcPaint", wintypes.RECT),
        ("fRestore", BOOL),
        ("fIncUpdate", BOOL),
        ("rgbReserved", ctypes.c_byte * 32),
    ]


class TRACKMOUSEEVENT(ctypes.Structure):
    _fields_ = [
        ("cbSize", DWORD),
        ("dwFlags", DWORD),
        ("hwndTrack", HWND),
        ("dwHoverTime", DWORD),
    ]


class MONITORINFO(ctypes.Structure):
    _fields_ = [
        ("cbSize", DWORD),
        ("rcMonitor", wintypes.RECT),
        ("rcWork", wintypes.RECT),
        ("dwFlags", DWORD),
    ]


kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
user32 = ctypes.WinDLL("user32", use_last_error=True)
gdi32 = ctypes.WinDLL("gdi32", use_last_error=True)
shell32 = ctypes.WinDLL("shell32", use_last_error=True)
try:
    dwmapi = ctypes.WinDLL("dwmapi")
except OSError:
    dwmapi = None

kernel32.GetModuleHandleW.argtypes = [LPCWSTR]
kernel32.GetModuleHandleW.restype = HINSTANCE
kernel32.CreateMutexW.argtypes = [ctypes.c_void_p, BOOL, LPCWSTR]
kernel32.CreateMutexW.restype = wintypes.HANDLE
kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
kernel32.CloseHandle.restype = BOOL

user32.RegisterClassExW.argtypes = [ctypes.POINTER(WNDCLASSEXW)]
user32.RegisterClassExW.restype = wintypes.ATOM
user32.CreateWindowExW.argtypes = [
    DWORD, LPCWSTR, LPCWSTR, DWORD,
    ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int,
    HWND, HMENU, HINSTANCE, ctypes.c_void_p,
]
user32.CreateWindowExW.restype = HWND
user32.DestroyWindow.argtypes = [HWND]
user32.DestroyWindow.restype = BOOL
user32.DefWindowProcW.argtypes = [HWND, UINT, WPARAM, LPARAM]
user32.DefWindowProcW.restype = LRESULT
user32.PostMessageW.argtypes = [HWND, UINT, WPARAM, LPARAM]
user32.PostMessageW.restype = BOOL
user32.PostQuitMessage.argtypes = [ctypes.c_int]
user32.PostQuitMessage.restype = None
user32.GetMessageW.argtypes = [ctypes.POINTER(wintypes.MSG), HWND, UINT, UINT]
user32.GetMessageW.restype = BOOL
user32.TranslateMessage.argtypes = [ctypes.POINTER(wintypes.MSG)]
user32.TranslateMessage.restype = BOOL
user32.DispatchMessageW.argtypes = [ctypes.POINTER(wintypes.MSG)]
user32.DispatchMessageW.restype = LRESULT
user32.RegisterWindowMessageW.argtypes = [LPCWSTR]
user32.RegisterWindowMessageW.restype = UINT
user32.LoadImageW.argtypes = [HINSTANCE, LPCWSTR, UINT, ctypes.c_int, ctypes.c_int, UINT]
user32.LoadImageW.restype = wintypes.HANDLE
user32.DestroyIcon.argtypes = [HICON]
user32.DestroyIcon.restype = BOOL
user32.CreatePopupMenu.argtypes = []
user32.CreatePopupMenu.restype = HMENU
user32.AppendMenuW.argtypes = [HMENU, UINT, ctypes.c_size_t, LPCWSTR]
user32.AppendMenuW.restype = BOOL
user32.SetMenuDefaultItem.argtypes = [HMENU, UINT, UINT]
user32.SetMenuDefaultItem.restype = BOOL
user32.TrackPopupMenu.argtypes = [HMENU, UINT, ctypes.c_int, ctypes.c_int, ctypes.c_int, HWND, ctypes.c_void_p]
user32.TrackPopupMenu.restype = BOOL
user32.DestroyMenu.argtypes = [HMENU]
user32.DestroyMenu.restype = BOOL
user32.GetCursorPos.argtypes = [ctypes.POINTER(wintypes.POINT)]
user32.GetCursorPos.restype = BOOL
user32.SetForegroundWindow.argtypes = [HWND]
user32.SetForegroundWindow.restype = BOOL
user32.GetSystemMetrics.argtypes = [ctypes.c_int]
user32.GetSystemMetrics.restype = ctypes.c_int
user32.ShowWindow.argtypes = [HWND, ctypes.c_int]
user32.ShowWindow.restype = BOOL
user32.SetWindowPos.argtypes = [HWND, HWND, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, UINT]
user32.SetWindowPos.restype = BOOL
user32.InvalidateRect.argtypes = [HWND, ctypes.POINTER(wintypes.RECT), BOOL]
user32.InvalidateRect.restype = BOOL
user32.BeginPaint.argtypes = [HWND, ctypes.POINTER(PAINTSTRUCT)]
user32.BeginPaint.restype = wintypes.HDC
user32.EndPaint.argtypes = [HWND, ctypes.POINTER(PAINTSTRUCT)]
user32.EndPaint.restype = BOOL
user32.GetClientRect.argtypes = [HWND, ctypes.POINTER(wintypes.RECT)]
user32.GetClientRect.restype = BOOL
user32.FillRect.argtypes = [wintypes.HDC, ctypes.POINTER(wintypes.RECT), HBRUSH]
user32.FillRect.restype = ctypes.c_int
user32.DrawTextW.argtypes = [wintypes.HDC, LPCWSTR, ctypes.c_int, ctypes.POINTER(wintypes.RECT), UINT]
user32.DrawTextW.restype = ctypes.c_int
user32.TrackMouseEvent.argtypes = [ctypes.POINTER(TRACKMOUSEEVENT)]
user32.TrackMouseEvent.restype = BOOL
user32.MonitorFromPoint.argtypes = [wintypes.POINT, DWORD]
user32.MonitorFromPoint.restype = wintypes.HANDLE
user32.GetMonitorInfoW.argtypes = [wintypes.HANDLE, ctypes.POINTER(MONITORINFO)]
user32.GetMonitorInfoW.restype = BOOL
user32.SetFocus.argtypes = [HWND]
user32.SetFocus.restype = HWND
user32.LoadCursorW.argtypes = [HINSTANCE, ctypes.c_void_p]
user32.LoadCursorW.restype = HCURSOR
user32.GetDC.argtypes = [HWND]
user32.GetDC.restype = wintypes.HDC
user32.ReleaseDC.argtypes = [HWND, wintypes.HDC]
user32.ReleaseDC.restype = ctypes.c_int
user32.GetDpiForSystem.argtypes = []
user32.GetDpiForSystem.restype = UINT
try:
    user32.GetDpiForWindow.argtypes = [HWND]
    user32.GetDpiForWindow.restype = UINT
except AttributeError:
    pass

gdi32.CreateFontW.argtypes = [
    ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int,
    DWORD, DWORD, DWORD, DWORD, DWORD, DWORD, DWORD, DWORD, LPCWSTR,
]
gdi32.CreateFontW.restype = wintypes.HANDLE
gdi32.CreateSolidBrush.argtypes = [DWORD]
gdi32.CreateSolidBrush.restype = HBRUSH
gdi32.CreatePen.argtypes = [ctypes.c_int, ctypes.c_int, DWORD]
gdi32.CreatePen.restype = wintypes.HANDLE
gdi32.SelectObject.argtypes = [wintypes.HDC, wintypes.HANDLE]
gdi32.SelectObject.restype = wintypes.HANDLE
gdi32.DeleteObject.argtypes = [wintypes.HANDLE]
gdi32.DeleteObject.restype = BOOL
gdi32.SetBkMode.argtypes = [wintypes.HDC, ctypes.c_int]
gdi32.SetBkMode.restype = ctypes.c_int
gdi32.SetTextColor.argtypes = [wintypes.HDC, DWORD]
gdi32.SetTextColor.restype = DWORD
gdi32.CreateCompatibleDC.argtypes = [wintypes.HDC]
gdi32.CreateCompatibleDC.restype = wintypes.HDC
gdi32.CreateCompatibleBitmap.argtypes = [wintypes.HDC, ctypes.c_int, ctypes.c_int]
gdi32.CreateCompatibleBitmap.restype = wintypes.HANDLE
gdi32.BitBlt.argtypes = [wintypes.HDC, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, wintypes.HDC, ctypes.c_int, ctypes.c_int, DWORD]
gdi32.BitBlt.restype = BOOL
gdi32.DeleteDC.argtypes = [wintypes.HDC]
gdi32.DeleteDC.restype = BOOL
gdi32.RoundRect.argtypes = [wintypes.HDC, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int]
gdi32.RoundRect.restype = BOOL
gdi32.Ellipse.argtypes = [wintypes.HDC, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int]
gdi32.Ellipse.restype = BOOL

if dwmapi is not None:
    try:
        dwmapi.DwmSetWindowAttribute.argtypes = [HWND, DWORD, ctypes.c_void_p, DWORD]
        dwmapi.DwmSetWindowAttribute.restype = ctypes.c_long
    except AttributeError:
        dwmapi = None

shell32.Shell_NotifyIconW.argtypes = [DWORD, ctypes.POINTER(NOTIFYICONDATAW)]
shell32.Shell_NotifyIconW.restype = BOOL


def _rgb(r: int, g: int, b: int) -> int:
    return r | (g << 8) | (b << 16)


class DarkPopupMenu:
    """Modern dark DPI-aware rounded popup menu with large legible Japanese typography."""

    CLASS_NAME = "PrintLabDarkPopupMenuWnd"
    _class_registered = False

    def __init__(self, on_select) -> None:
        self.on_select = on_select
        self.hwnd: HWND | None = None
        self.items: list[dict] = []
        self.rects: list[tuple[int, int, int, int]] = []
        self.hover_idx: int = -1
        self.tracking_leave = False
        self.scale = 1.0
        self.win_w = 0
        self.win_h = 0
        self.font_reg = None
        self.font_bold = None
        self.font_small = None
        self._wndproc = WNDPROC(self._proc)
        self._ensure_class()

    @classmethod
    def _ensure_class(cls) -> None:
        if cls._class_registered:
            return
        hinst = kernel32.GetModuleHandleW(None)
        wc = WNDCLASSEXW()
        wc.cbSize = ctypes.sizeof(WNDCLASSEXW)
        wc.style = CS_DROPSHADOW
        wc.lpfnWndProc = cls._class_proc_stub()
        wc.hInstance = hinst
        wc.hCursor = user32.LoadCursorW(None, ctypes.c_void_p(32512))  # IDC_ARROW
        wc.lpszClassName = cls.CLASS_NAME
        user32.RegisterClassExW(ctypes.byref(wc))
        cls._class_registered = True

    _active_instance: DarkPopupMenu | None = None
    _stub_proc = None

    @classmethod
    def _class_proc_stub(cls):
        if cls._stub_proc is None:
            def _dispatch(hwnd, msg, wparam, lparam):
                inst = cls._active_instance
                if inst is not None:
                    return inst._proc(hwnd, msg, wparam, lparam)
                return user32.DefWindowProcW(hwnd, msg, wparam, lparam)
            cls._stub_proc = WNDPROC(_dispatch)
        return cls._stub_proc

    def _free_fonts(self) -> None:
        for attr in ("font_reg", "font_bold", "font_small"):
            h = getattr(self, attr)
            if h:
                gdi32.DeleteObject(h)
                setattr(self, attr, None)

    def _create_fonts(self, scale: float) -> None:
        self._free_fonts()
        # Large, crisp Japanese font (~15pt at 100% DPI, scaled cleanly for HiDPI)
        em_main = -int(round(19 * scale))
        em_sub = -int(round(16 * scale))
        face = "Yu Gothic UI"
        self.font_reg = gdi32.CreateFontW(em_main, 0, 0, 0, FW_NORMAL, 0, 0, 0, DEFAULT_CHARSET, 0, 0, CLEARTYPE_QUALITY, 0, face)
        self.font_bold = gdi32.CreateFontW(em_main, 0, 0, 0, FW_BOLD, 0, 0, 0, DEFAULT_CHARSET, 0, 0, CLEARTYPE_QUALITY, 0, face)
        self.font_small = gdi32.CreateFontW(em_sub, 0, 0, 0, FW_SEMIBOLD, 0, 0, 0, DEFAULT_CHARSET, 0, 0, CLEARTYPE_QUALITY, 0, face)

    def _dpi_scale_for_point(self, pt: wintypes.POINT) -> float:
        try:
            dpi = user32.GetDpiForSystem()
            if hasattr(user32, "GetDpiForWindow") and self.hwnd:
                wdpi = user32.GetDpiForWindow(self.hwnd)
                if wdpi:
                    dpi = wdpi
            return max(1.0, min(2.5, dpi / 96.0))
        except Exception:
            return 1.0

    def _measure_layout(self, scale: float) -> tuple[int, int, list[tuple[int, int, int, int]]]:
        pad_x = int(round(16 * scale))
        pad_y = int(round(10 * scale))
        gutter = int(round(32 * scale))
        row_h = int(round(44 * scale))
        status_h = int(round(40 * scale))
        sep_h = int(round(13 * scale))

        hdc = user32.GetDC(self.hwnd)
        max_text_w = int(round(270 * scale))
        try:
            for item in self.items:
                if item.get("sep"):
                    continue
                font = self.font_bold if item.get("bold") else (self.font_small if item.get("status") else self.font_reg)
                old = gdi32.SelectObject(hdc, font)
                rc = wintypes.RECT(0, 0, 2000, 100)
                user32.DrawTextW(hdc, item["text"], -1, ctypes.byref(rc), DT_CALCRECT | DT_SINGLELINE | DT_NOPREFIX)
                gdi32.SelectObject(hdc, old)
                tw = rc.right - rc.left
                if tw > max_text_w:
                    max_text_w = tw
        finally:
            user32.ReleaseDC(self.hwnd, hdc)

        total_w = pad_x + gutter + max_text_w + int(round(28 * scale)) + pad_x
        y = pad_y
        rects: list[tuple[int, int, int, int]] = []
        for item in self.items:
            h = sep_h if item.get("sep") else (status_h if item.get("status") else row_h)
            rects.append((pad_x, y, total_w - pad_x, y + h))
            y += h
        total_h = y + pad_y
        return total_w, total_h, rects

    def show(self, items: list[dict], anchor: wintypes.POINT) -> None:
        self.close()
        self.items = items
        self.hover_idx = -1
        self.tracking_leave = False
        DarkPopupMenu._active_instance = self

        hinst = kernel32.GetModuleHandleW(None)
        self.hwnd = user32.CreateWindowExW(
            WS_EX_TOPMOST | WS_EX_TOOLWINDOW,
            self.CLASS_NAME,
            "",
            WS_POPUP,
            0, 0, 100, 100,
            None, None, hinst, None,
        )
        if not self.hwnd:
            return

        # Windows 11 rounded corners + dark border
        if dwmapi is not None:
            try:
                pref = DWORD(DWMWCP_ROUND)
                dwmapi.DwmSetWindowAttribute(self.hwnd, DWMWA_WINDOW_CORNER_PREFERENCE, ctypes.byref(pref), ctypes.sizeof(pref))
                border = DWORD(_rgb(46, 58, 70))
                dwmapi.DwmSetWindowAttribute(self.hwnd, DWMWA_BORDER_COLOR, ctypes.byref(border), ctypes.sizeof(border))
            except Exception:
                pass

        self.scale = self._dpi_scale_for_point(anchor)
        self._create_fonts(self.scale)
        self.win_w, self.win_h, self.rects = self._measure_layout(self.scale)

        # Clamp neatly inside the monitor work area right above the tray icon
        hmon = user32.MonitorFromPoint(anchor, MONITOR_DEFAULTTONEAREST)
        mi = MONITORINFO()
        mi.cbSize = ctypes.sizeof(MONITORINFO)
        if user32.GetMonitorInfoW(hmon, ctypes.byref(mi)):
            wa = mi.rcWork
            gap = int(round(6 * self.scale))
            x = anchor.x - self.win_w + int(round(12 * self.scale))
            y = anchor.y - self.win_h - gap
            if x + self.win_w > wa.right - gap:
                x = wa.right - self.win_w - gap
            if x < wa.left + gap:
                x = wa.left + gap
            if y < wa.top + gap:
                y = min(wa.bottom - self.win_h - gap, anchor.y + gap)
            if y + self.win_h > wa.bottom - gap:
                y = wa.bottom - self.win_h - gap
        else:
            x, y = anchor.x - self.win_w, anchor.y - self.win_h

        user32.SetWindowPos(self.hwnd, ctypes.c_void_p(-1), x, y, self.win_w, self.win_h, 0x0040)  # SWP_SHOWWINDOW
        user32.SetForegroundWindow(self.hwnd)
        user32.SetFocus(self.hwnd)
        user32.InvalidateRect(self.hwnd, None, False)

    def close(self) -> None:
        if self.hwnd:
            h = self.hwnd
            self.hwnd = None
            user32.DestroyWindow(h)
        self._free_fonts()
        if DarkPopupMenu._active_instance is self:
            DarkPopupMenu._active_instance = None

    def _hit_test(self, x: int, y: int) -> int:
        for i, (l, t, r, b) in enumerate(self.rects):
            item = self.items[i]
            if item.get("sep") or item.get("disabled") or item.get("status"):
                continue
            if l <= x <= r and t <= y <= b:
                return i
        return -1

    def _paint(self, hwnd: HWND) -> None:
        ps = PAINTSTRUCT()
        hdc = user32.BeginPaint(hwnd, ctypes.byref(ps))
        try:
            rc = wintypes.RECT()
            user32.GetClientRect(hwnd, ctypes.byref(rc))
            w, h = rc.right - rc.left, rc.bottom - rc.top
            if w <= 0 or h <= 0:
                return
            mem = gdi32.CreateCompatibleDC(hdc)
            bmp = gdi32.CreateCompatibleBitmap(hdc, w, h)
            old_bmp = gdi32.SelectObject(mem, bmp)
            try:
                s = self.scale
                bg_brush = gdi32.CreateSolidBrush(_rgb(20, 26, 33))
                border_pen = gdi32.CreatePen(PS_SOLID, 1, _rgb(46, 58, 70))
                user32.FillRect(mem, ctypes.byref(rc), bg_brush)
                old_pen = gdi32.SelectObject(mem, border_pen)
                old_br = gdi32.SelectObject(mem, bg_brush)
                gdi32.RoundRect(mem, 0, 0, w, h, int(10 * s), int(10 * s))
                gdi32.SelectObject(mem, old_pen)
                gdi32.SelectObject(mem, old_br)
                gdi32.DeleteObject(bg_brush)
                gdi32.DeleteObject(border_pen)

                gdi32.SetBkMode(mem, TRANSPARENT)
                gutter = int(round(32 * s))
                rad = int(round(8 * s))

                sep_brush = gdi32.CreateSolidBrush(_rgb(42, 52, 64))
                hover_ok_brush = gdi32.CreateSolidBrush(_rgb(26, 56, 46))
                hover_ok_pen = gdi32.CreatePen(PS_SOLID, 1, _rgb(54, 186, 128))
                hover_danger_brush = gdi32.CreateSolidBrush(_rgb(58, 34, 36))
                hover_danger_pen = gdi32.CreatePen(PS_SOLID, 1, _rgb(232, 86, 72))
                accent_bar_ok = gdi32.CreateSolidBrush(_rgb(89, 229, 165))
                accent_bar_danger = gdi32.CreateSolidBrush(_rgb(255, 132, 114))

                for i, (l, t, r, b) in enumerate(self.rects):
                    item = self.items[i]
                    if item.get("sep"):
                        sy = (t + b) // 2
                        srect = wintypes.RECT(l + int(8 * s), sy, r - int(8 * s), sy + max(1, int(round(s))))
                        user32.FillRect(mem, ctypes.byref(srect), sep_brush)
                        continue

                    hovered = (i == self.hover_idx)
                    danger = bool(item.get("danger"))
                    if hovered:
                        hb = hover_danger_brush if danger else hover_ok_brush
                        hp = hover_danger_pen if danger else hover_ok_pen
                        op = gdi32.SelectObject(mem, hp)
                        ob = gdi32.SelectObject(mem, hb)
                        gdi32.RoundRect(mem, l, t + int(2 * s), r, b - int(2 * s), rad, rad)
                        gdi32.SelectObject(mem, op)
                        gdi32.SelectObject(mem, ob)
                        bar = wintypes.RECT(l, t + int(9 * s), l + max(3, int(3.5 * s)), b - int(9 * s))
                        user32.FillRect(mem, ctypes.byref(bar), accent_bar_danger if danger else accent_bar_ok)

                    # Status indicator dot or checkmark in gutter
                    mid_y = (t + b) // 2
                    if item.get("status"):
                        dot_col = item.get("dot_color", _rgb(54, 212, 138))
                        dr = max(4, int(round(5.5 * s)))
                        dcx = l + int(round(16 * s))
                        d_br = gdi32.CreateSolidBrush(dot_col)
                        d_pn = gdi32.CreatePen(PS_SOLID, 1, dot_col)
                        op = gdi32.SelectObject(mem, d_pn)
                        ob = gdi32.SelectObject(mem, d_br)
                        gdi32.Ellipse(mem, dcx - dr, mid_y - dr, dcx + dr, mid_y + dr)
                        gdi32.SelectObject(mem, op)
                        gdi32.SelectObject(mem, ob)
                        gdi32.DeleteObject(d_br)
                        gdi32.DeleteObject(d_pn)
                    elif item.get("checked"):
                        old_f = gdi32.SelectObject(mem, self.font_bold)
                        gdi32.SetTextColor(mem, _rgb(89, 229, 165))
                        crc = wintypes.RECT(l + int(4 * s), t, l + gutter, b)
                        user32.DrawTextW(mem, "✓", -1, ctypes.byref(crc), DT_CENTER | DT_VCENTER | DT_SINGLELINE | DT_NOPREFIX)
                        gdi32.SelectObject(mem, old_f)

                    # Text color & font
                    if item.get("status"):
                        col = _rgb(160, 178, 194)
                        font = self.font_small
                    elif item.get("disabled"):
                        col = _rgb(104, 118, 132)
                        font = self.font_reg
                    elif hovered and danger:
                        col = _rgb(255, 196, 188)
                        font = self.font_bold if item.get("bold") else self.font_reg
                    elif hovered:
                        col = _rgb(255, 255, 255)
                        font = self.font_bold if item.get("bold") else self.font_reg
                    elif item.get("bold"):
                        col = _rgb(138, 240, 194)
                        font = self.font_bold
                    elif danger:
                        col = _rgb(240, 148, 136)
                        font = self.font_reg
                    else:
                        col = _rgb(234, 240, 246)
                        font = self.font_reg

                    old_f = gdi32.SelectObject(mem, font)
                    gdi32.SetTextColor(mem, col)
                    trc = wintypes.RECT(l + gutter, t, r - int(10 * s), b)
                    user32.DrawTextW(mem, item["text"], -1, ctypes.byref(trc), DT_LEFT | DT_VCENTER | DT_SINGLELINE | DT_NOPREFIX)
                    gdi32.SelectObject(mem, old_f)

                gdi32.DeleteObject(sep_brush)
                gdi32.DeleteObject(hover_ok_brush)
                gdi32.DeleteObject(hover_ok_pen)
                gdi32.DeleteObject(hover_danger_brush)
                gdi32.DeleteObject(hover_danger_pen)
                gdi32.DeleteObject(accent_bar_ok)
                gdi32.DeleteObject(accent_bar_danger)

                gdi32.BitBlt(hdc, 0, 0, w, h, mem, 0, 0, 0x00CC0020)  # SRCCOPY
            finally:
                gdi32.SelectObject(mem, old_bmp)
                gdi32.DeleteObject(bmp)
                gdi32.DeleteDC(mem)
        finally:
            user32.EndPaint(hwnd, ctypes.byref(ps))

    def _move_selection(self, delta: int) -> None:
        enabled = [i for i, it in enumerate(self.items) if not it.get("sep") and not it.get("disabled") and not it.get("status")]
        if not enabled:
            return
        if self.hover_idx not in enabled:
            self.hover_idx = enabled[0] if delta > 0 else enabled[-1]
        else:
            pos = (enabled.index(self.hover_idx) + delta) % len(enabled)
            self.hover_idx = enabled[pos]
        if self.hwnd:
            user32.InvalidateRect(self.hwnd, None, False)

    def _trigger(self, idx: int) -> None:
        if 0 <= idx < len(self.items):
            cmd = self.items[idx].get("id")
            self.close()
            if cmd:
                self.on_select(cmd)

    def _proc(self, hwnd: HWND, msg: int, wparam: int, lparam: int) -> int:
        if msg == WM_ERASEBKGND:
            return 1
        if msg == WM_PAINT:
            self._paint(hwnd)
            return 0
        if msg == WM_MOUSEMOVE:
            if not self.tracking_leave:
                tme = TRACKMOUSEEVENT()
                tme.cbSize = ctypes.sizeof(TRACKMOUSEEVENT)
                tme.dwFlags = TME_LEAVE
                tme.hwndTrack = hwnd
                user32.TrackMouseEvent(ctypes.byref(tme))
                self.tracking_leave = True
            x = ctypes.c_short(lparam & 0xFFFF).value
            y = ctypes.c_short((lparam >> 16) & 0xFFFF).value
            idx = self._hit_test(x, y)
            if idx != self.hover_idx:
                self.hover_idx = idx
                user32.InvalidateRect(hwnd, None, False)
            return 0
        if msg == WM_MOUSELEAVE:
            self.tracking_leave = False
            if self.hover_idx != -1:
                self.hover_idx = -1
                user32.InvalidateRect(hwnd, None, False)
            return 0
        if msg == WM_LBUTTONDOWN:
            return 0
        if msg == WM_LBUTTONUP:
            x = ctypes.c_short(lparam & 0xFFFF).value
            y = ctypes.c_short((lparam >> 16) & 0xFFFF).value
            idx = self._hit_test(x, y)
            if idx != -1:
                self._trigger(idx)
            return 0
        if msg == WM_KEYDOWN:
            if wparam == VK_ESCAPE:
                self.close()
                return 0
            if wparam == VK_UP:
                self._move_selection(-1)
                return 0
            if wparam == VK_DOWN:
                self._move_selection(1)
                return 0
            if wparam == VK_RETURN and self.hover_idx != -1:
                self._trigger(self.hover_idx)
                return 0
        if msg == WM_ACTIVATE and (wparam & 0xFFFF) == WA_INACTIVE:
            self.close()
            return 0
        if msg == WM_KILLFOCUS:
            self.close()
            return 0
        return user32.DefWindowProcW(hwnd, msg, wparam, lparam)


def enable_dpi_awareness() -> None:
    try:
        user32.SetProcessDpiAwarenessContext.argtypes = [ctypes.c_void_p]
        user32.SetProcessDpiAwarenessContext.restype = BOOL
        # DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = -4
        if user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4)):
            return
    except Exception:
        pass
    try:
        user32.SetProcessDPIAware()
    except Exception:
        pass


def log_tray(msg: str) -> None:
    try:
        LOGS_DIR.mkdir(parents=True, exist_ok=True)
        stamp = dt.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        with TRAY_LOG.open("a", encoding="utf-8") as fh:
            fh.write(f"[{stamp}] {msg}\n")
    except OSError:
        pass


def read_config() -> dict:
    try:
        return json.loads((ROOT / "Runtime" / "config.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def configured_port() -> int:
    from urllib.parse import urlsplit

    cfg = read_config()
    try:
        url = urlsplit(cfg.get("studio_url", ""))
        if url.scheme == "http" and url.hostname == "127.0.0.1" and url.port:
            return int(url.port)
    except Exception:
        pass
    return 8018


def startup_shortcut_path() -> Path:
    appdata = os.environ.get("APPDATA", "")
    return Path(appdata) / "Microsoft" / "Windows" / "Start Menu" / "Programs" / "Startup" / "PrintLab Studio.lnk"


def is_autostart_enabled() -> bool:
    return startup_shortcut_path().is_file()


def create_shortcut(lnk_path: Path) -> None:
    pythonw = ROOT / "Runtime" / "venv" / "Scripts" / "pythonw.exe"
    target = str(pythonw if pythonw.is_file() else Path(sys.executable))
    icon_path = str(ASSETS_DIR / "printlab.ico")
    lnk_path.parent.mkdir(parents=True, exist_ok=True)
    ps = (
        "$ws = New-Object -ComObject WScript.Shell; "
        "$sc = $ws.CreateShortcut($env:PL_LNK); "
        "$sc.TargetPath = $env:PL_TARGET; "
        "$sc.Arguments = '-X utf8 Harness\\tray_app.py'; "
        "$sc.WorkingDirectory = $env:PL_WORKDIR; "
        "$sc.IconLocation = $env:PL_ICON; "
        "$sc.Description = 'PrintLab Studio (Creality Hi & SolidCraft)'; "
        "$sc.Save()"
    )
    env = {
        **os.environ,
        "PL_LNK": str(lnk_path),
        "PL_TARGET": target,
        "PL_WORKDIR": str(ROOT),
        "PL_ICON": icon_path,
    }
    subprocess.run(
        ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", ps],
        env=env,
        creationflags=CREATE_NO_WINDOW,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        timeout=15,
        check=True,
    )


def set_autostart(enabled: bool) -> bool:
    lnk = startup_shortcut_path()
    try:
        if enabled:
            create_shortcut(lnk)
            log_tray(f"Enabled Windows startup shortcut: {lnk}")
        else:
            if lnk.is_file():
                lnk.unlink()
            log_tray("Removed Windows startup shortcut")
        return True
    except Exception as exc:
        log_tray(f"Failed to toggle autostart: {exc}")
        return False


def port_listening(port: int, timeout: float = 0.35) -> bool:
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=timeout):
            return True
    except OSError:
        return False


def trim_log(path: Path, max_bytes: int = 2 * 1024 * 1024) -> None:
    try:
        if path.is_file() and path.stat().st_size > max_bytes:
            tail = path.read_bytes()[-(max_bytes // 2):]
            path.write_bytes(tail)
    except OSError:
        pass


class ServerController:
    """Manages the console-less PrintLab uvicorn child process."""

    def __init__(self, port: int, on_state_change) -> None:
        self.port = port
        self.on_state_change = on_state_change
        self.lock = threading.Lock()
        self.proc: subprocess.Popen | None = None
        self.log_fp = None
        self.state = "stopped"  # starting | running | external | stopped | error
        self.last_error = ""
        self._stop_monitor = threading.Event()
        self._thread = threading.Thread(target=self._watch_loop, daemon=True)
        self._thread.start()

    def _set_state(self, new_state: str, err: str = "") -> None:
        changed = (new_state != self.state) or (err != self.last_error)
        self.state = new_state
        self.last_error = err
        if changed:
            log_tray(f"Server state -> {new_state}" + (f" ({err})" if err else ""))
            try:
                self.on_state_change()
            except Exception:
                pass

    def start(self) -> None:
        with self.lock:
            if self.proc is not None and self.proc.poll() is None:
                return
            if port_listening(self.port):
                self._set_state("external", f"ポート {self.port} で別プロセスが稼働中")
                return
            LOGS_DIR.mkdir(parents=True, exist_ok=True)
            trim_log(SERVER_LOG)
            python_exe = ROOT / "Runtime" / "venv" / "Scripts" / "python.exe"
            if not python_exe.is_file():
                self._set_state("error", "Runtime/venv Python が見つかりません")
                return
            serve_py = HARNESS_DIR / "serve.py"
            env = {
                **os.environ,
                "PRINTLAB_ROOT": str(ROOT),
                "PYTHONUTF8": "1",
                "PYTHONUNBUFFERED": "1",
            }
            try:
                if self.log_fp:
                    try:
                        self.log_fp.close()
                    except OSError:
                        pass
                self.log_fp = SERVER_LOG.open("a", encoding="utf-8", errors="replace")
                self.log_fp.write(f"\n--- PrintLab Server Start {dt.datetime.now().isoformat()} (port {self.port}) ---\n")
                self.log_fp.flush()
                self.proc = subprocess.Popen(
                    [str(python_exe), "-X", "utf8", str(serve_py), "studio", "--port", str(self.port)],
                    cwd=str(ROOT),
                    env=env,
                    stdout=self.log_fp,
                    stderr=subprocess.STDOUT,
                    creationflags=CREATE_NO_WINDOW,
                )
                self._set_state("starting")
            except Exception as exc:
                self._set_state("error", str(exc))

    def stop(self) -> None:
        with self.lock:
            proc = self.proc
            self.proc = None
            if proc is not None and proc.poll() is None:
                log_tray(f"Stopping server PID={proc.pid}")
                try:
                    proc.terminate()
                    proc.wait(timeout=3.5)
                except subprocess.TimeoutExpired:
                    try:
                        proc.kill()
                        proc.wait(timeout=2.0)
                    except Exception:
                        pass
                except Exception:
                    pass
            if self.log_fp:
                try:
                    self.log_fp.close()
                except OSError:
                    pass
                self.log_fp = None
            self._set_state("stopped")

    def restart(self) -> None:
        self.stop()
        time.sleep(0.25)
        self.start()

    def shutdown(self) -> None:
        self._stop_monitor.set()
        self.stop()

    def _watch_loop(self) -> None:
        while not self._stop_monitor.is_set():
            try:
                with self.lock:
                    proc = self.proc
                    cur = self.state
                if proc is not None:
                    rc = proc.poll()
                    if rc is not None:
                        with self.lock:
                            if self.proc is proc:
                                self.proc = None
                        self._set_state("error", f"終了コード {rc}")
                    else:
                        if port_listening(self.port, timeout=0.35):
                            if cur != "running":
                                self._set_state("running")
                        elif cur == "running":
                            self._set_state("starting")
                elif cur == "external":
                    if not port_listening(self.port, timeout=0.35):
                        self._set_state("stopped")
            except Exception as exc:
                log_tray(f"Watch loop error: {exc}")
            self._stop_monitor.wait(1.5)


class PrintLabTrayApp:
    """Native Win32 System Tray App hosting PrintLab Studio."""

    def __init__(self, port: int, open_browser: bool = False) -> None:
        self.port = port
        self.url = f"http://127.0.0.1:{port}/#/projects"
        self.open_on_ready = open_browser
        self.hwnd: HWND | None = None
        self.tray_added = False
        self.icons: dict[str, HICON] = {}
        self.wm_taskbar_created = user32.RegisterWindowMessageW("TaskbarCreated")
        self._wndproc = WNDPROC(self._handle_message)
        self.server = ServerController(port, self._notify_state_changed)
        self.menu = DarkPopupMenu(self._handle_command)
        self._opened_once = False
        self.available_update: dict | None = None
        self._update_stop = threading.Event()
        self._last_notified_tag = ""

    def _load_icons(self) -> None:
        sm_cx = user32.GetSystemMetrics(49) or 16  # SM_CXSMICON
        sm_cy = user32.GetSystemMetrics(50) or 16  # SM_CYSMICON
        mapping = {
            "running": ASSETS_DIR / "printlab_running.ico",
            "external": ASSETS_DIR / "printlab_running.ico",
            "starting": ASSETS_DIR / "printlab_starting.ico",
            "stopped": ASSETS_DIR / "printlab_stopped.ico",
            "error": ASSETS_DIR / "printlab_stopped.ico",
            "default": ASSETS_DIR / "printlab.ico",
        }
        for key, path in mapping.items():
            if path.is_file():
                h = user32.LoadImageW(None, str(path), IMAGE_ICON, sm_cx, sm_cy, LR_LOADFROMFILE)
                if h:
                    self.icons[key] = HICON(h)

    def _icon_for_state(self) -> HICON:
        return self.icons.get(self.server.state) or self.icons.get("default") or HICON(0)

    def _tooltip_text(self) -> str:
        state_map = {
            "running": f"PrintLab Studio — 稼働中 (127.0.0.1:{self.port})",
            "external": f"PrintLab Studio — 稼働中/外部起動 (127.0.0.1:{self.port})",
            "starting": f"PrintLab Studio — 起動中 (:{self.port})…",
            "stopped": "PrintLab Studio — 停止中",
            "error": "PrintLab Studio — 起動エラー（右クリックでログ確認）",
        }
        tip = state_map.get(self.server.state, "PrintLab Studio")
        return tip[:127]

    def _make_nid(self, flags: int, info_title: str = "", info_text: str = "", info_flags: int = 0) -> NOTIFYICONDATAW:
        nid = NOTIFYICONDATAW()
        nid.cbSize = ctypes.sizeof(NOTIFYICONDATAW)
        nid.hWnd = self.hwnd
        nid.uID = 1
        nid.uFlags = flags
        nid.uCallbackMessage = WM_TRAYICON
        nid.hIcon = self._icon_for_state()
        nid.szTip = self._tooltip_text()
        if flags & NIF_INFO:
            nid.szInfoTitle = info_title[:63]
            nid.szInfo = info_text[:255]
            nid.dwInfoFlags = info_flags | NIIF_NOSOUND
        return nid

    def _add_tray_icon(self, balloon: bool = False) -> None:
        if not self.hwnd:
            return
        flags = NIF_MESSAGE | NIF_ICON | NIF_TIP
        if balloon:
            flags |= NIF_INFO
        nid = self._make_nid(
            flags,
            info_title="PrintLab Studio",
            info_text=f"タスクトレイで常駐起動しました（http://127.0.0.1:{self.port}）",
            info_flags=NIIF_INFO,
        )
        if shell32.Shell_NotifyIconW(NIM_ADD, ctypes.byref(nid)):
            self.tray_added = True

    def _update_tray_icon(self, title: str = "", message: str = "", info_flags: int = NIIF_INFO) -> None:
        if not self.hwnd or not self.tray_added:
            return
        flags = NIF_ICON | NIF_TIP
        if message:
            flags |= NIF_INFO
        nid = self._make_nid(flags, info_title=title, info_text=message, info_flags=info_flags)
        shell32.Shell_NotifyIconW(NIM_MODIFY, ctypes.byref(nid))

    def _remove_tray_icon(self) -> None:
        if self.hwnd and self.tray_added:
            nid = self._make_nid(0)
            shell32.Shell_NotifyIconW(NIM_DELETE, ctypes.byref(nid))
            self.tray_added = False

    def _notify_state_changed(self) -> None:
        if self.hwnd:
            user32.PostMessageW(self.hwnd, WM_STATE_SYNC, 0, 0)

    def _open_webui(self) -> None:
        webbrowser.open(self.url)

    def _launch_creality_print(self) -> None:
        def _worker():
            try:
                from printlab import creality_hi
                res = creality_hi.launch_creality_print()
                log_tray(f"Launched {res.get('version_label', 'Creality Print')}")
            except Exception as exc:
                log_tray(f"Launch Creality Print failed: {exc}")
                self._update_tray_icon("Creality Print 起動失敗", str(exc), NIIF_WARNING)
        threading.Thread(target=_worker, daemon=True).start()

    def _launch_solidcraft(self) -> None:
        def _worker():
            try:
                from printlab import solidcraft_bridge
                res = solidcraft_bridge.launch_solidcraft(None, enable_control=True)
                log_tray(f"Launched SolidCraft: {res.get('app')}")
            except Exception as exc:
                log_tray(f"Launch SolidCraft failed: {exc}")
                self._update_tray_icon("SolidCraft 起動失敗", str(exc), NIIF_WARNING)
        threading.Thread(target=_worker, daemon=True).start()

    def _launch_antigravity(self) -> None:
        def _worker():
            try:
                from printlab import antigravity_bridge
                res = antigravity_bridge.launch_antigravity(ROOT)
                log_tray(f"Launched Antigravity CLI: {res.get('version') or 'agy'}")
            except Exception as exc:
                log_tray(f"Launch Antigravity CLI failed: {exc}")
                self._update_tray_icon("Antigravity CLI 起動失敗", str(exc), NIIF_WARNING)
        threading.Thread(target=_worker, daemon=True).start()

    def _open_fluidd(self) -> None:
        cfg = read_config()
        host = (cfg.get("creality_hi_host") or "").strip()
        fport = int(cfg.get("creality_hi_fluidd_port", 4408))
        if host:
            webbrowser.open(f"http://{host}:{fport}/")

    def _open_projects_folder(self) -> None:
        target = ROOT / "Project"
        target.mkdir(parents=True, exist_ok=True)
        os.startfile(str(target))

    def _open_log_file(self) -> None:
        LOGS_DIR.mkdir(parents=True, exist_ok=True)
        if not SERVER_LOG.is_file():
            SERVER_LOG.write_text("", encoding="utf-8")
        os.startfile(str(SERVER_LOG))

    def _show_menu(self) -> None:
        cfg = read_config()
        lan_host = (cfg.get("creality_hi_host") or "").strip()
        running = self.server.state in ("running", "external")
        starting = self.server.state == "starting"

        status_text = {
            "running": f"稼働中  ·  127.0.0.1:{self.port}",
            "external": f"外部起動中  ·  127.0.0.1:{self.port}",
            "starting": "サーバー起動中…",
            "stopped": "サーバー停止中",
            "error": f"エラー ({self.server.last_error[:30]})",
        }.get(self.server.state, "状態不明")

        dot_color = {
            "running": _rgb(54, 212, 138),
            "external": _rgb(54, 212, 138),
            "starting": _rgb(245, 184, 65),
            "stopped": _rgb(232, 86, 72),
            "error": _rgb(232, 86, 72),
        }.get(self.server.state, _rgb(160, 178, 194))

        items = []
        if self.available_update and self.available_update.get("update_available"):
            ver = self.available_update.get("latest_version")
            items.append({"id": ID_INSTALL_UPDATE, "text": f"最新バージョンへ更新 (v{ver})", "bold": True})
            items.append({"sep": True})
        items.extend([
            {"id": ID_OPEN_UI, "text": f"PrintLab Web UI を開く (:{self.port})", "bold": True},
            {"id": ID_LAUNCH_CREALITY, "text": "Creality Print 8.0 を起動"},
            {"id": ID_LAUNCH_SOLIDCRAFT, "text": "SolidCraft を起動 (CAD / MCP)"},
            {"id": ID_LAUNCH_ANTIGRAVITY, "text": "Antigravity CLI を起動"},
            {
                "id": ID_OPEN_FLUIDD,
                "text": f"Fluidd を開く ({lan_host}:4408)" if lan_host else "Fluidd（LAN IP 未設定）",
                "disabled": not bool(lan_host),
            },
            {"sep": True},
            {"id": ID_STATUS_LINE, "text": status_text, "status": True, "dot_color": dot_color},
            {"id": ID_RESTART_SERVER, "text": "サーバーを再起動"},
            {
                "id": ID_TOGGLE_SERVER,
                "text": "サーバーを停止" if (running or starting) else "サーバーを開始",
                "disabled": self.server.state == "external",
            },
            {"sep": True},
            {"id": ID_OPEN_PROJECTS, "text": "プロジェクトフォルダを開く"},
            {"id": ID_OPEN_LOG, "text": "サーバーログを開く"},
            {"id": ID_TOGGLE_STARTUP, "text": "Windows 起動時に自動起動", "checked": is_autostart_enabled()},
            {"id": ID_CHECK_UPDATE, "text": "アップデートを確認"},
            {"sep": True},
            {"id": ID_EXIT, "text": "終了（サーバー停止）", "danger": True},
        ])

        pt = wintypes.POINT()
        user32.GetCursorPos(ctypes.byref(pt))
        self.menu.show(items, pt)

    def _handle_command(self, cmd_id: int) -> None:
        if cmd_id == ID_OPEN_UI:
            self._open_webui()
        elif cmd_id == ID_LAUNCH_CREALITY:
            self._launch_creality_print()
        elif cmd_id == ID_LAUNCH_SOLIDCRAFT:
            self._launch_solidcraft()
        elif cmd_id == ID_LAUNCH_ANTIGRAVITY:
            self._launch_antigravity()
        elif cmd_id == ID_OPEN_FLUIDD:
            self._open_fluidd()
        elif cmd_id == ID_RESTART_SERVER:
            threading.Thread(target=self.server.restart, daemon=True).start()
        elif cmd_id == ID_TOGGLE_SERVER:
            if self.server.state in ("running", "starting"):
                threading.Thread(target=self.server.stop, daemon=True).start()
            else:
                threading.Thread(target=self.server.start, daemon=True).start()
        elif cmd_id == ID_OPEN_PROJECTS:
            self._open_projects_folder()
        elif cmd_id == ID_OPEN_LOG:
            self._open_log_file()
        elif cmd_id == ID_TOGGLE_STARTUP:
            want = not is_autostart_enabled()
            ok = set_autostart(want)
            if ok:
                msg = "Windows 起動時に自動起動するよう設定しました。" if want else "Windows 自動起動を解除しました。"
                self._update_tray_icon("PrintLab Studio", msg, NIIF_INFO)
        elif cmd_id == ID_CHECK_UPDATE:
            threading.Thread(target=lambda: self._check_update(manual=True), daemon=True).start()
        elif cmd_id == ID_INSTALL_UPDATE:
            threading.Thread(target=self._install_update, daemon=True).start()
        elif cmd_id == ID_EXIT:
            self.quit()

    def _check_update(self, manual: bool = False) -> None:
        try:
            from printlab import updater
            info = updater.check_for_updates()
            if not info.get("ok"):
                if manual:
                    self._update_tray_icon("PrintLab Studio", f"更新確認に失敗しました: {info.get('error')}", NIIF_WARNING)
                return
            if info.get("update_available"):
                self.available_update = info
                ver = info.get("latest_version", "")
                if manual or ver != self._last_notified_tag:
                    self._last_notified_tag = ver
                    self._update_tray_icon(
                        "PrintLab アップデートあり",
                        f"新バージョン v{ver} が公開されています。右クリックメニューから更新できます。",
                        NIIF_INFO,
                    )
            elif manual:
                cur = info.get("current_version", "")
                self._update_tray_icon("PrintLab Studio", f"最新バージョン（v{cur}）を使用中です。", NIIF_INFO)
        except Exception as exc:
            log_tray(f"Update check error: {exc}")

    def _install_update(self) -> None:
        try:
            from printlab import updater
            self._update_tray_icon("PrintLab Studio", "更新をダウンロード・SHA-256 検証中です…", NIIF_INFO)
            res = updater.download_and_launch_installer(self.available_update, silent=False)
            log_tray(f"Launched update installer v{res.get('version')} sha256={res.get('sha256')}")
            self.quit()
        except Exception as exc:
            log_tray(f"Update install error: {exc}")
            self._update_tray_icon("PrintLab 更新失敗", str(exc), NIIF_WARNING)

    def _update_loop(self) -> None:
        if self._update_stop.wait(15.0):
            return
        while not self._update_stop.is_set():
            self._check_update(manual=False)
            if self._update_stop.wait(12 * 3600):
                break

    def _handle_message(self, hwnd: HWND, msg: int, wparam: int, lparam: int) -> int:
        if msg == self.wm_taskbar_created and self.wm_taskbar_created:
            self._add_tray_icon(balloon=False)
            return 0
        if msg == WM_TRAYICON:
            ev = lparam & 0xFFFF
            if ev == WM_RBUTTONUP:
                self._show_menu()
            elif ev == WM_LBUTTONDBLCLK:
                self._open_webui()
            return 0
        if msg == WM_STATE_SYNC:
            self._update_tray_icon()
            if self.open_on_ready and not self._opened_once and self.server.state in ("running", "external"):
                self._opened_once = True
                self._open_webui()
            return 0
        if msg == WM_COMMAND:
            self._handle_command(wparam & 0xFFFF)
            return 0
        if msg in (WM_CLOSE, WM_ENDSESSION):
            self.quit()
            return 0
        if msg == WM_QUERYENDSESSION:
            return 1
        if msg == WM_DESTROY:
            self._remove_tray_icon()
            user32.PostQuitMessage(0)
            return 0
        return user32.DefWindowProcW(hwnd, msg, wparam, lparam)

    def quit(self) -> None:
        log_tray("Tray exit requested")
        self._update_stop.set()
        self.menu.close()
        self._remove_tray_icon()
        self.server.shutdown()
        if self.hwnd:
            h = self.hwnd
            self.hwnd = None
            user32.DestroyWindow(h)

    def run(self) -> int:
        enable_dpi_awareness()
        hinst = kernel32.GetModuleHandleW(None)
        class_name = f"PrintLabStudioTrayWnd_{self.port}"
        wc = WNDCLASSEXW()
        wc.cbSize = ctypes.sizeof(WNDCLASSEXW)
        wc.lpfnWndProc = self._wndproc
        wc.hInstance = hinst
        wc.lpszClassName = class_name
        user32.RegisterClassExW(ctypes.byref(wc))

        self.hwnd = user32.CreateWindowExW(
            0, class_name, "PrintLab Studio Tray", 0,
            0, 0, 0, 0, None, None, hinst, None,
        )
        if not self.hwnd:
            log_tray("Failed to create hidden message window")
            return 1

        self._load_icons()
        self._add_tray_icon(balloon=True)
        atexit.register(self.server.shutdown)
        self.server.start()
        threading.Thread(target=self._update_loop, daemon=True).start()

        msg = wintypes.MSG()
        while user32.GetMessageW(ctypes.byref(msg), None, 0, 0) > 0:
            user32.TranslateMessage(ctypes.byref(msg))
            user32.DispatchMessageW(ctypes.byref(msg))

        for hicon in self.icons.values():
            if hicon:
                user32.DestroyIcon(hicon)
        self.icons.clear()
        return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="PrintLab Studio Windows System Tray App")
    parser.add_argument("--port", type=int, default=None, help="Override studio port (default from config.json or 8018)")
    parser.add_argument("--open", action="store_true", help="Open Web UI in default browser once server is ready")
    args = parser.parse_args()

    port = args.port if args.port is not None else configured_port()
    mutex = kernel32.CreateMutexW(None, False, f"Local\\PrintLabStudioTray_{port}")
    if kernel32.GetLastError() == ERROR_ALREADY_EXISTS:
        log_tray(f"Already running on port {port}; opening Web UI")
        webbrowser.open(f"http://127.0.0.1:{port}/#/projects")
        if mutex:
            kernel32.CloseHandle(mutex)
        return 0

    try:
        log_tray(f"Starting PrintLab Tray App (port={port}, root={ROOT})")
        app = PrintLabTrayApp(port=port, open_browser=args.open)
        return app.run()
    except Exception:
        log_tray("UNCAUGHT EXCEPTION:\n" + traceback.format_exc())
        return 1
    finally:
        if mutex:
            kernel32.CloseHandle(mutex)


if __name__ == "__main__":
    raise SystemExit(main())
