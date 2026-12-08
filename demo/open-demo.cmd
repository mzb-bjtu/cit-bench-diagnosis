@echo off
python -B -X utf8 "%~dp0serve.py" --port 0
if errorlevel 1 pause
