' Launches run-telegram.cmd without showing a console window.
Set sh = CreateObject("WScript.Shell")
sh.Run Chr(34) & CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName) & "\run-telegram.cmd" & Chr(34), 0, True
