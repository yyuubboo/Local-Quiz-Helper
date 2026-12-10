@echo off
chcp 936 >nul
title Local Quiz Helper v1.6.1 - һ���򿪰�װҳ
echo.
echo  ==================================================
echo     Local Quiz Helper v1.6.1   ��װ����
echo  ==================================================
echo.
echo  [1] ��ַ�Ѹ��ƣ� edge://extensions/
echo.
echo  [2] Edge ����ֻ��һ���հ��±�ǩҳ��������������� edge:// ��ַ����
echo      ���ܿ�������ʲô���� Ctrl+L ���ٰ� Ctrl+V ���س���
echo.
echo  [3] װ��ʱ�򣺰ѿ�����ģʽ�򿪣�
echo      Ȼ��ѽ�ѹ������ TK_Helper_v1.6 �ļ����Ͻ�ҳ�����֡�
echo      �ϲ����͵㡸���ؽ�ѹ������չ����ѡ��ѹ������ TK_Helper_v1.6��
echo.
echo  ����ڴ��ڿ���ֱ�ӹص�����Ӱ�찲װ��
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
      echo  û�ҵ� Edge�����ֶ��� Edge �������
    )
  )
)
echo.
echo  ��������رձ�����...
pause >nul