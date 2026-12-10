@echo off
chcp 936 >nul
title Local Quiz Helper v1.6.1 - 一键打开安装页
echo.
echo  ==================================================
echo     Local Quiz Helper v1.6.1   安装助手
echo  ==================================================
echo.
echo  [1] 地址已复制： edge://extensions/
echo.
echo  [2] Edge 常常只弹一个空白新标签页（不认命令行里的 edge:// 地址）。
echo      不管开出来是什么：按 Ctrl+L ，再按 Ctrl+V ，回车。
echo.
echo  [3] 装的时候：把开发者模式打开，
echo      然后把解压出来的 TK_Helper_v1.6 文件夹拖进页面松手。
echo      拖不动就点「加载解压缩的扩展」，选解压出来的 TK_Helper_v1.6。
echo.
echo  这个黑窗口可以直接关掉，不影响安装。
echo.
powershell -NoProfile -ExecutionPolicy Bypass -Command "Set-Clipboard -Value 'edge://extensions/'"
where msedge >nul 2>nul
if %errorlevel%==0 (
  start "" msedge "edge://extensions/"
) else (
  if exist "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe" (
    start "" "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe" "edge://extensions/"
  ) else (
    if exist "%ProgramFiles%\Microsoft\Edge\Application\msedge.exe" (
      start "" "%ProgramFiles%\Microsoft\Edge\Application\msedge.exe" "edge://extensions/"
    ) else (
      echo.
      echo  没找到 Edge，请手动打开 Edge 浏览器。
    )
  )
)
echo.
echo  按任意键关闭本窗口...
pause >nul