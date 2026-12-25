' Launches VocalCut Audio & Video Downloader backend silently on http://127.0.0.1:7860 (proxied at http://localhost/audio/)
Option Explicit
Dim fso, shell, appDir, dataDir, pythonExe, cmd
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

appDir = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
dataDir = appDir & "\backend\temp_audio"
If Not fso.FolderExists(dataDir) Then
  fso.CreateFolder(dataDir)
End If

pythonExe = appDir & "\backend\.venv\Scripts\python.exe"
If Not fso.FileExists(pythonExe) Then
  pythonExe = "C:\Python312\python.exe"
End If
shell.CurrentDirectory = appDir & "\backend"
cmd = "cmd /S /C ""set ""PORT=7860""&& """ & pythonExe & """ app.py >> """ & dataDir & "\server.log"" 2>&1"""
shell.Run cmd, 0, False
