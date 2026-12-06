@echo off
setlocal
set "SCRIPT_DIR=%~dp0"
set "HOST_BAT=%SCRIPT_DIR%dloader_host.bat"
set "MANIFEST_FF=%SCRIPT_DIR%com.dloader.host.firefox.json"

> "%HOST_BAT%" echo @echo off
>> "%HOST_BAT%" echo python "%SCRIPT_DIR%dloader_host.py" %%*

set "ESC_BAT=%HOST_BAT:\=\\%"
> "%MANIFEST_FF%" echo {
>> "%MANIFEST_FF%" echo   "name": "com.dloader.host",
>> "%MANIFEST_FF%" echo   "description": "Dloader Native Companion (yt-dlp + ffmpeg)",
>> "%MANIFEST_FF%" echo   "path": "%ESC_BAT%",
>> "%MANIFEST_FF%" echo   "type": "stdio",
>> "%MANIFEST_FF%" echo   "allowed_extensions": ["dloader@local.extension"]
>> "%MANIFEST_FF%" echo }

reg add "HKCU\Software\Mozilla\NativeMessagingHosts\com.dloader.host" /ve /t REG_SZ /d "%MANIFEST_FF%" /f >nul
echo Registered Firefox native host: %MANIFEST_FF%
echo Make sure python, yt-dlp, and ffmpeg are in PATH.
pause
