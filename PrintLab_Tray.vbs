Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
root = fso.GetParentFolderName(WScript.ScriptFullName)
pythonw = root & "\Runtime\venv\Scripts\pythonw.exe"
shell.CurrentDirectory = root
shell.Run """" & pythonw & """ -X utf8 Harness\tray_app.py", 0, False
