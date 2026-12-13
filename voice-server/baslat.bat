@echo off
rem AREM'in kendi sesini baslatir. Bu pencere acik kaldikca AREM bu sesle konusur.
cd /d "%~dp0"
if not exist .venv\Scripts\activate.bat (
  echo Once kur.bat'i calistir.
  pause
  exit /b 1
)
if not exist arem-ses.wav (
  echo arem-ses.wav bulunamadi. 10-20 saniyelik temiz bir Turkce kaydi bu klasore arem-ses.wav adiyla koy.
  pause
  exit /b 1
)
call .venv\Scripts\activate.bat
python chatterbox_server.py --voice arem-ses.wav %*
pause
