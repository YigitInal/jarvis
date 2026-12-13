@echo off
rem AREM'in kendi sesi icin tek seferlik kurulum (Windows, NVIDIA ekran karti).
rem Python 3.11 gerekir: https://www.python.org/downloads/release/python-3119/
cd /d "%~dp0"
py -3.11 -m venv .venv || goto :hata
call .venv\Scripts\activate.bat || goto :hata
python -m pip install --upgrade pip
pip install torch==2.6.0 torchaudio==2.6.0 --index-url https://download.pytorch.org/whl/cu124 || goto :hata
pip install -r requirements.txt || goto :hata
python -c "import torch; print('Ekran karti:', torch.cuda.get_device_name(0) if torch.cuda.is_available() else 'BULUNAMADI')"
echo.
echo Kurulum tamam. Ses kaydini bu klasore arem-ses.wav adiyla koy, sonra baslat.bat'i calistir.
pause
exit /b 0
:hata
echo.
echo Kurulum yarida kaldi. Yukaridaki hatayi kopyalayip Claude'a gonder.
pause
exit /b 1
