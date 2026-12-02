@echo off
rem CodePad command-line launcher (Windows), installed as INSTALLDIR\bin\codepad.cmd and added to the
rem per-user PATH by the installer. Usage: codepad .  or  codepad FOLDER  or  codepad FILE -nLINE
rem "start" detaches CodePad so the terminal returns at once; relative paths resolve against the current
rem folder, which the started process inherits as its working directory. A running CodePad receives the arguments
rem (single instance): a folder opens in a new window, files open in the focused window.
setlocal
set "CODEPAD_EXE=%~dp0..\CodePad.exe"
if not exist "%CODEPAD_EXE%" goto missing
start "" "%CODEPAD_EXE%" %*
exit /b 0

:missing
echo codepad: CodePad.exe was not found next to this script. 1>&2
exit /b 1
