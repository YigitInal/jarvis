@echo off
rem AREM'in sesini baslatir. Bu pencere acik kaldikca AREM bu sesle konusur.
rem arem-ses.wav varsa o ses kopyalanir, yoksa Chatterbox'in kendi sesi kullanilir.
cd /d "%~dp0"
if not exist .venv\Scripts\activate.bat (
  echo Once kur.bat'i calistir.
  pause
  exit /b 1
)
call .venv\Scripts\activate.bat
if exist arem-ses.wav (
  echo arem-ses.wav bulundu, bu ses kopyalanacak.
  python chatterbox_server.py --voice arem-ses.wav %*
) else (
  echo arem-ses.wav yok, Chatterbox'in kendi sesi kullanilacak.
  python chatterbox_server.py %*
)
pause
